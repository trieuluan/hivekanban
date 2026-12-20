//! Per-turn image inputs. Only validated workspace uploads and scoped artifacts supply bytes.
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageFormat, ImageReader, Limits};
use regex::Regex;
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::HashMap,
    io::{Cursor, Write},
    path::{Path, PathBuf},
    sync::{Arc, LazyLock},
};

const EDGE: u32 = 1568;
const MAX_IMAGES: usize = 8;
const MAX_FILE: u64 = 20 * 1024 * 1024;
const MAX_ENCODED: usize = 3 * 1024 * 1024;
const MAX_TOTAL: usize = 12 * 1024 * 1024;

#[derive(Clone, Default)]
pub struct AgentInput {
    pub text: String,
    pub images: Vec<NativeImage>,
}

#[derive(Clone)]
pub struct NativeImage {
    bytes: Arc<[u8]>,
    mime: &'static str,
}

impl std::fmt::Debug for AgentInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AgentInput")
            .field("image_count", &self.images.len())
            .finish_non_exhaustive()
    }
}

impl NativeImage {
    pub(crate) fn acp_block(&self) -> Value {
        serde_json::json!({"type":"image","mimeType":self.mime,"data":STANDARD.encode(&self.bytes)})
    }

    fn read(path: &Path) -> Option<Self> {
        let metadata = path.symlink_metadata().ok()?;
        if !metadata.is_file() || metadata.len() > MAX_FILE {
            return None;
        }
        let mut reader = ImageReader::open(path).ok()?.with_guessed_format().ok()?;
        let format = reader.format()?;
        if !matches!(
            format,
            ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP | ImageFormat::Gif
        ) {
            return None;
        }
        let mut limits = Limits::default();
        limits.max_alloc = Some(128 * 1024 * 1024);
        limits.max_image_width = Some(12000);
        limits.max_image_height = Some(12000);
        reader.limits(limits);
        let mut decoder = reader.into_decoder().ok()?;
        use image::ImageDecoder;
        if decoder.total_bytes() > 128 * 1024 * 1024 {
            return None;
        }
        let orientation = decoder.orientation().ok()?;
        let mut img = image::DynamicImage::from_decoder(decoder).ok()?;
        img.apply_orientation(orientation);
        let img = if img.width().max(img.height()) > EDGE {
            img.thumbnail(EDGE, EDGE)
        } else {
            img
        };
        let mut buf = Cursor::new(Vec::new());
        if format != ImageFormat::Jpeg {
            img.write_to(&mut buf, ImageFormat::Png).ok()?;
            if buf.get_ref().len() <= MAX_ENCODED {
                return Some(Self {
                    bytes: buf.into_inner().into(),
                    mime: "image/png",
                });
            }
        }
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 88)
            .encode_image(&img.to_rgb8())
            .ok()?;
        (jpeg.len() <= MAX_ENCODED).then(|| Self {
            bytes: jpeg.into(),
            mime: "image/jpeg",
        })
    }

    pub(crate) fn stage(&self) -> std::io::Result<tempfile::TempPath> {
        let mut file = tempfile::Builder::new()
            .prefix("hive-image-")
            .suffix(if self.mime == "image/png" {
                ".png"
            } else {
                ".jpg"
            })
            .tempfile()?;
        file.write_all(&self.bytes)?;
        Ok(file.into_temp_path())
    }
}

static IMAGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"!\[(?:\\.|[^\]\\\r\n])*\]\((\.vibe-attachments/[^/\\()\s]+|/api/attachments/[a-fA-F0-9-]+/file|/api/issues/[a-fA-F0-9-]+/artifacts/file\?path=[^&\s()#]+)\)").unwrap()
});

impl AgentInput {
    pub(crate) fn link_count(&self) -> usize {
        if !Self::has_images(&self.text) {
            return 0;
        }
        IMAGE
            .captures_iter(&self.text)
            .filter_map(|c| c.get(1).map(|m| m.as_str()))
            .collect::<std::collections::HashSet<_>>()
            .len()
    }

    pub fn has_images(prompt: &str) -> bool {
        !prompt.trim_start().starts_with('/') && IMAGE.is_match(prompt)
    }

    /// Only parse explicit local Markdown image links from list_artifacts.
    /// The deployment must still check workspace and filesystem ownership.
    pub fn artifact_images(
        prompt: &str,
    ) -> impl Iterator<Item = (&str, uuid::Uuid, uuid::Uuid, String)> {
        IMAGE
            .captures_iter(prompt)
            .filter_map(|cap| {
                let raw = cap.get(1)?.as_str();
                if raw.len() > 4096 {
                    return None;
                }
                let (issue, _) = raw.strip_prefix("/api/issues/")?.split_once('/')?;
                let url = reqwest::Url::parse(&format!("http://localhost{raw}")).ok()?;
                let (_, path) = url.query_pairs().next()?;
                let (owner, rel) = path.split_once('/')?;
                Some((
                    raw,
                    issue.parse().ok()?,
                    owner.parse().ok()?,
                    rel.to_owned(),
                ))
            })
            .take(MAX_IMAGES)
    }

    // Paths are supplied by the deployment, never resolved from arbitrary model text.
    pub async fn prepare(prompt: String, allowed: HashMap<String, PathBuf>) -> Self {
        if allowed.is_empty() || !Self::has_images(&prompt) {
            return Self {
                text: prompt,
                ..Default::default()
            };
        }
        static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
        let permit = SLOTS.acquire().await.expect("static semaphore");
        let original = prompt.clone();
        tokio::task::spawn_blocking(move || {
            let _permit = permit;
            Self::resolve(&prompt, &allowed)
        })
        .await
        .unwrap_or_else(|_| Self {
            text: original,
            ..Self::default()
        })
    }

    fn resolve(prompt: &str, allowed: &HashMap<String, PathBuf>) -> Self {
        let mut images = Vec::new();
        let mut seen = HashMap::new();
        let mut total = 0;
        let mut attempts = 0;
        let text = IMAGE
            .replace_all(prompt, |caps: &regex::Captures<'_>| {
                let fallback = || caps[0].to_owned();
                let Some(path) = allowed.get(&caps[1]) else {
                    return fallback();
                };
                if let Some(n) = seen.get(path) {
                    return format!("[Image {n}]");
                }
                if attempts >= MAX_IMAGES {
                    return fallback();
                }
                attempts += 1;
                let Some(image) = NativeImage::read(path) else {
                    return fallback();
                };
                if total + image.bytes.len() > MAX_TOTAL {
                    return fallback();
                }
                total += image.bytes.len();
                images.push(image);
                seen.insert(path, images.len());
                if caps[1].starts_with("/api/issues/") {
                    format!("[Image {}] (source {})", images.len(), &caps[1])
                } else {
                    format!("[Image {}]", images.len())
                }
            })
            .into_owned();
        Self { text, images }
    }

    pub(crate) fn claude_content(&self) -> Value {
        if self.images.is_empty() {
            return Value::String(self.text.clone());
        }
        let mut blocks = vec![json!({"type": "text", "text": self.text})];
        for image in &self.images {
            blocks.push(json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": image.mime,
                    "data": STANDARD.encode(&image.bytes)
                }
            }));
        }
        Value::Array(blocks)
    }
}

// Redact echoed image blocks before the shared Codex/Claude log sink.
// The original wire event remains available to protocol handling.
pub(crate) fn redact_images(line: &str) -> Cow<'_, str> {
    if !line.contains("image/")
        && !line.contains("base64")
        && !line.contains("imageGeneration")
        && !line.contains("partialImage")
    {
        return Cow::Borrowed(line);
    }
    fn redact(v: &mut Value) {
        match v {
            Value::Object(m) => {
                if m.get("type").and_then(Value::as_str) == Some("imageGeneration")
                    && m.contains_key("result")
                {
                    m.insert("result".into(), Value::String("[image omitted]".into()));
                }
                for key in ["partialImageB64", "partialImageBase64"] {
                    if m.contains_key(key) {
                        m.insert(key.into(), Value::String("[image omitted]".into()));
                    }
                }
                if (m.get("type").and_then(Value::as_str) == Some("base64")
                    || m.get("mimeType")
                        .or_else(|| m.get("mime_type"))
                        .and_then(Value::as_str)
                        .is_some_and(|s| s.starts_with("image/")))
                    && m.contains_key("data")
                {
                    m.insert("data".into(), Value::String("[image omitted]".into()));
                }
                m.values_mut().for_each(redact)
            }
            Value::Array(a) => a.iter_mut().for_each(redact),
            Value::String(s) if s.starts_with("data:image/") => *s = "[image omitted]".into(),
            _ => {}
        }
    }
    let Ok(mut value) = serde_json::from_str::<Value>(line) else {
        return Cow::Borrowed(line);
    };
    redact(&mut value);
    Cow::Owned(value.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn artifact_images_preserve_source_and_reject_external_urls() {
        let issue = uuid::Uuid::new_v4();
        let owner = uuid::Uuid::new_v4();
        let url = format!("/api/issues/{issue}/artifacts/file?path={owner}%2Fmock+up.png");
        let prompt = format!("![source]({url}) ![x](https://example.org{url}) [link]({url})");
        assert_eq!(
            AgentInput::artifact_images(&prompt).collect::<Vec<_>>(),
            vec![(url.as_str(), issue, owner, "mock up.png".to_string())]
        );
        let tmp = tempfile::tempdir().unwrap();
        let file = tmp.path().join("mock up.png");
        image::RgbImage::new(8, 8).save(&file).unwrap();
        let input = AgentInput::resolve(&prompt, &HashMap::from([(url.clone(), file)]));
        assert_eq!(input.images.len(), 1);
        assert!(input.text.starts_with(&format!("[Image 1] (source {url})")));
    }

    #[test]
    fn bounded_native_copy_keeps_original_and_markdown_order() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sample.png");
        image::RgbImage::new(3200, 400).save(&path).unwrap();
        let second = dir.path().join("another.jpg");
        image::RgbImage::new(40, 20).save(&second).unwrap();
        let allowed = HashMap::from([
            (".vibe-attachments/one.png".into(), path.clone()),
            ("/api/attachments/ab-cd/file".into(), path.clone()),
            (".vibe-attachments/two.jpg".into(), second),
        ]);
        let prompt = r"![a\]b](.vibe-attachments/two.jpg) then ![b](.vibe-attachments/one.png) and ![c](/api/attachments/ab-cd/file) [doc](.vibe-attachments/notes.md)";
        assert!(AgentInput::has_images(prompt));
        let input = AgentInput::resolve(prompt, &allowed);
        assert_eq!(
            input.text,
            "[Image 1] then [Image 2] and [Image 2] [doc](.vibe-attachments/notes.md)"
        );
        let content = input.claude_content();
        assert_eq!(content.as_array().unwrap().len(), 3);
        assert_eq!(content[1]["source"]["media_type"], "image/jpeg");
        assert_eq!(content[2]["source"]["type"], "base64");
        let staged = input.images[1].stage().unwrap();
        let tmp = staged.to_path_buf();
        assert_eq!(
            STANDARD
                .decode(content[2]["source"]["data"].as_str().unwrap())
                .unwrap(),
            std::fs::read(&tmp).unwrap()
        );
        assert_eq!(image::image_dimensions(&tmp).unwrap(), (1568, 196));
        assert_eq!(image::image_dimensions(path).unwrap(), (3200, 400));
        drop(staged);
        assert!(!tmp.exists());
        assert!(!format!("{input:?}").contains("iVBOR"));
    }

    #[test]
    fn ordinary_text_untrusted_paths_and_corrupt_images_stay_text() {
        let dir = tempfile::tempdir().unwrap();
        let invalid = dir.path().join("broken.png");
        std::fs::write(&invalid, b"broken").unwrap();
        let allowed = HashMap::from([(".vibe-attachments/broken.png".into(), invalid)]);
        for prompt in [
            "read .vibe-attachments/a.png",
            "![x](https://example.com/a.png)",
            "![x](.vibe-attachments/../a.png)",
            "![x](/etc/file)",
            "[link](.vibe-attachments/one.png)",
            "/compact ![a](.vibe-attachments/a.png)",
        ] {
            assert!(!AgentInput::has_images(prompt));
        }
        for prompt in [
            "plain",
            "![x](.vibe-attachments/broken.png)",
            "![x](.vibe-attachments/other.png)",
        ] {
            let input = AgentInput::resolve(prompt, &allowed);
            assert_eq!(input.claude_content(), prompt);
            assert!(input.images.is_empty());
        }
    }

    #[test]
    fn keeps_excess_files_as_links() {
        let dir = tempfile::tempdir().unwrap();
        let mut allowed = HashMap::new();
        let mut text = String::new();
        for i in 0..=MAX_IMAGES {
            let key = format!(".vibe-attachments/{i}.png");
            let path = dir.path().join(format!("{i}.png"));
            image::RgbImage::new(1, 1).save(&path).unwrap();
            text.push_str(&format!("![x]({key})"));
            allowed.insert(key, path);
        }
        let input = AgentInput::resolve(&text, &allowed);
        assert_eq!(input.images.len(), MAX_IMAGES);
        assert!(
            input
                .text
                .ends_with(&format!("![x](.vibe-attachments/{MAX_IMAGES}.png)"))
        );
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symlink_in_upload_cache() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("test.png");
        let link = dir.path().join("link.png");
        image::RgbImage::new(1, 1).save(&real).unwrap();
        std::os::unix::fs::symlink(real, &link).unwrap();
        assert!(NativeImage::read(&link).is_none());
    }

    #[test]
    fn echoed_blocks_are_redacted_in_both_wire_formats() {
        let line=json!({"content":[{"type":"image","source":{"type":"base64","data":"secret"}},{"url":"data:image/png;base64,secret"},{"text":"hello"}]}).to_string();
        let safe = redact_images(&line);
        assert!(!safe.contains("secret"));
        assert!(safe.contains("hello"));
        assert_eq!(redact_images("normal text"), "normal text");
    }
}
