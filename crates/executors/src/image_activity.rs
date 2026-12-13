//! Small, replayable receipts. Only adapter writes/acknowledgements are reported;
//! neither a successful write nor a file read proves model comprehension.
use crate::{
    agent_input::AgentInput,
    logs::{ActionType, NormalizedEntry, NormalizedEntryType, ToolStatus},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;

#[derive(Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Transport {
    ClaudeStdin,
    CodexTurn,
}

#[derive(Clone, Copy, Serialize, Deserialize)]
pub(crate) struct Delivery {
    transport: Transport,
    native: usize,
    links: usize,
}

impl Delivery {
    pub fn from_env(env: &crate::env::ExecutionEnv, transport: Transport) -> Self {
        Self {
            transport,
            native: env.images.len(),
            links: env.image_links,
        }
    }

    pub fn new(input: &AgentInput, transport: Transport) -> Self {
        Self {
            transport,
            native: input.images.len(),
            links: input.link_count(),
        }
    }

    pub fn line(self, ok: bool) -> Option<String> {
        (self.native != 0 || self.links != 0).then(|| {
            json!({
               "type":"hivekanban_image_delivery","delivery":self,"ok":ok
            })
            .to_string()
        })
    }
}

pub(crate) fn normalize(value: &Value) -> Option<NormalizedEntry> {
    match value.get("type")?.as_str()? {
        "hivekanban_image_delivery" => {
            let delivery: Delivery = serde_json::from_value(value.get("delivery")?.clone()).ok()?;
            let ok = value.get("ok")?.as_bool()?;
            Some(NormalizedEntry {
                timestamp: None,
                entry_type: NormalizedEntryType::SystemMessage,
                content: if ok {
                    "Image input sent"
                } else {
                    "Image input failed"
                }
                .to_owned(),
                metadata: Some(json!({"image_delivery":delivery,"ok":ok})),
            })
        }
        "hivekanban_image_unavailable" => Some(NormalizedEntry {
            timestamp: None,
            entry_type: NormalizedEntryType::SystemMessage,
            content: "Could not save generated image to Artifacts".into(),
            metadata: Some(json!({"image_unavailable":true})),
        }),
        "hivekanban_image_output" => {
            let path = value.get("path")?.as_str()?.to_owned();
            Some(NormalizedEntry {
                timestamp: None,
                entry_type: NormalizedEntryType::ToolUse {
                    tool_name: "generate_image".into(),
                    action_type: ActionType::Tool {
                        tool_name: "generate_image".into(),
                        arguments: None,
                        result: Some(crate::logs::ToolResult::json(json!({"path":path}))),
                    },
                    status: ToolStatus::Success,
                },
                content: "Generated image".into(),
                metadata: None,
            })
        }
        _ => None,
    }
}

// Only persist bytes supplied inline by a completed output. Never follow a
// model-provided path. Content hashes make repeated notifications idempotent.
pub(crate) async fn output_event(dir: Option<&Path>, encoded: &str) -> String {
    save_output(dir, encoded)
        .await
        .unwrap_or_else(|| json!({"type":"hivekanban_image_unavailable"}).to_string())
}

async fn save_output(dir: Option<&Path>, encoded: &str) -> Option<String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use sha2::{Digest, Sha256};
    let dir = dir?.to_owned();
    let data = encoded
        .strip_prefix("data:image/")
        .and_then(|s| s.split_once(";base64,"))
        .map_or(encoded, |(_, s)| s);
    if data.is_empty() || data.len() > 28 * 1024 * 1024 {
        return None;
    }
    let bytes = STANDARD.decode(data).ok()?;
    let path = tokio::task::spawn_blocking(move || {
        let format = image::guess_format(&bytes).ok()?;
        let ext = match format {
            image::ImageFormat::Png => "png",
            image::ImageFormat::Jpeg => "jpg",
            image::ImageFormat::WebP => "webp",
            image::ImageFormat::Gif => "gif",
            _ => return None,
        };
        let (w, h) = image::ImageReader::with_format(std::io::Cursor::new(&bytes), format)
            .into_dimensions()
            .ok()?;
        if w == 0 || h == 0 || w > 12000 || h > 12000 {
            return None;
        }
        let hash = format!("{:x}", Sha256::digest(&bytes));
        let path = dir.join(format!("generated-{}.{ext}", &hash[..24]));
        let mut file = tempfile::NamedTempFile::new_in(dir).ok()?;
        std::io::Write::write_all(&mut file, &bytes).ok()?;
        if let Err(error) = file.persist_noclobber(&path) {
            if error.error.kind() != std::io::ErrorKind::AlreadyExists
                || !path.symlink_metadata().ok()?.is_file()
            {
                return None;
            }
        }
        Some(path)
    })
    .await
    .ok()??;
    Some(json!({"type":"hivekanban_image_output","path":path}).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};

    #[test]
    fn links_are_unique_and_receipts_have_no_payload() {
        let mut input = AgentInput {
            text: "hi".into(),
            images: vec![],
        };
        assert!(
            Delivery::new(&input, Transport::ClaudeStdin)
                .line(true)
                .is_none()
        );
        input.text = "![a](.vibe-attachments/a.png) ![a](.vibe-attachments/a.png)".into();
        let line = Delivery::new(&input, Transport::CodexTurn)
            .line(false)
            .unwrap();
        assert!(!line.contains("a.png"));
        let meta = normalize(&serde_json::from_str(&line).unwrap())
            .unwrap()
            .metadata
            .unwrap();
        assert_eq!(meta["ok"], false);
        assert_eq!(meta["image_delivery"]["links"], 1);
    }
    #[tokio::test]
    async fn generated_output_is_bounded_and_idempotent() {
        let dir = tempfile::tempdir().unwrap();
        let mut buffer = std::io::Cursor::new(Vec::new());
        image::RgbImage::new(2, 2)
            .write_to(&mut buffer, image::ImageFormat::Png)
            .unwrap();
        let encoded = STANDARD.encode(buffer.get_ref());
        let line = output_event(Some(dir.path()), &encoded).await;
        assert_eq!(line, output_event(Some(dir.path()), &encoded).await);
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        let value: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(
            std::fs::read(value["path"].as_str().unwrap()).unwrap(),
            *buffer.get_ref()
        );
        assert!(matches!(
            normalize(&value).unwrap().entry_type,
            NormalizedEntryType::ToolUse { .. }
        ));
        assert!(output_event(None, &encoded).await.contains("unavailable"));
        assert!(save_output(Some(dir.path()), "YWJj").await.is_none());
    }
    #[test]
    fn output_frames_are_scrubbed() {
        let data = json!([{"type":"imageGeneration","result":"secret"},{"partialImageB64":"secret"},{"type":"image","mimeType":"image/png","data":"secret"}]);
        assert!(!crate::agent_input::redact_images(&data.to_string()).contains("secret"));
    }
}
