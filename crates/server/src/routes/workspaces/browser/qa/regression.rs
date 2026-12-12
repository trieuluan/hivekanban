//! Only explicit recordings persist action arguments. The public report has action names only.
use std::path::{Path, PathBuf};

use image::{ImageFormat, ImageReader, RgbaImage};
use tokio::fs;

use super::*;

pub(super) fn viewport(case: &QaCase) -> (u32, u32, bool) {
    let mobile = case.mobile.unwrap_or(case.width.is_some_and(|w| w <= 480));
    (
        case.width.unwrap_or(if mobile { 390 } else { 1280 }),
        case.height.unwrap_or(if mobile { 844 } else { 800 }),
        mobile,
    )
}

#[derive(Serialize, Deserialize)]
struct Recording {
    engine: String,
    cases: Vec<QaCase>,
}

pub(super) struct Run {
    pub id: Uuid,
    pub engine: &'static str,
    pub artifacts: PathBuf,
    storage: PathBuf,
}

impl Run {
    pub fn new(workspace: Uuid, issue: Option<Uuid>, desktop: bool) -> Result<Self, ApiError> {
        Ok(Self {
            id: Uuid::new_v4(),
            engine: if desktop { "electron" } else { "chromium" },
            artifacts: utils::path::artifacts_dir()?
                .join(issue.unwrap_or(workspace).to_string())
                .join(workspace.to_string()),
            storage: utils::assets::asset_dir()
                .join("preview-qa")
                .join(workspace.to_string()),
        })
    }

    pub async fn prepare(&self, plan: &mut BrowserQa) -> Result<QaMode, ApiError> {
        if let Some(id) = plan.replay_id {
            if plan.record || !plan.cases.is_empty() || plan.viewports.is_some() {
                return Err(invalid("Use replay_id without cases, viewports or record"));
            }
            if plan
                .max_diff_percent
                .is_some_and(|p| !(0.0..=100.0).contains(&p))
            {
                return Err(invalid("max_diff_percent must be between 0 and 100"));
            }
            let bytes = fs::read(self.storage.join(id.to_string()).join("plan.json"))
                .await
                .map_err(|_| invalid("Recording unavailable in this workspace"))?;
            let saved: Recording = serde_json::from_slice(&bytes).map_err(invalid)?;
            if plan.max_diff_percent.is_some() && saved.engine != self.engine {
                return Err(invalid(
                    "Visual replay requires the same browser engine as the baseline",
                ));
            }
            plan.cases = saved.cases;
        } else if plan.max_diff_percent.is_some() {
            return Err(invalid("Visual comparison requires replay_id"));
        }
        if let Some(sizes) = plan.viewports.take() {
            let [case] = plan.cases.as_slice() else {
                return Err(invalid("viewports requires exactly one case"));
            };
            if !(1..=3).contains(&sizes.len())
                || case.width.is_some()
                || case.height.is_some()
                || case.mobile.is_some()
            {
                return Err(invalid(
                    "Specify 1-3 viewports and omit width, height and mobile on the case",
                ));
            }
            plan.cases = sizes
                .into_iter()
                .map(|v| QaCase {
                    width: Some(v.width),
                    height: Some(v.height),
                    mobile: v.mobile,
                    ..case.clone()
                })
                .collect();
        }
        validate(plan)?;
        let mode = effective_mode(plan, self.engine == "electron")?;
        fs::create_dir_all(&self.artifacts).await?;
        if plan.record {
            let dir = self.storage.join(self.id.to_string());
            fs::create_dir_all(&dir).await?;
            let bytes = serde_json::to_vec(&Recording {
                engine: self.engine.into(),
                cases: plan.cases.clone(),
            })
            .map_err(invalid)?;
            let mut options = fs::OpenOptions::new();
            options.create_new(true).write(true);
            #[cfg(unix)]
            options.mode(0o600);
            use tokio::io::AsyncWriteExt;
            let mut file = options.open(dir.join("plan.json")).await?;
            file.write_all(&bytes).await?;
            file.flush().await?;
        }
        Ok(mode)
    }

    async fn visual(&self, plan: &BrowserQa, i: usize, report: &mut Value) -> Result<(), ApiError> {
        let Some(path) = report["png"].as_str() else {
            return Ok(());
        };
        let current = PathBuf::from(path);
        let filename = format!("{i}.png");
        if plan.record && report["status"] == "PASS" {
            fs::copy(
                &current,
                self.storage.join(self.id.to_string()).join(&filename),
            )
            .await?;
            report["baseline_saved"] = json!(true);
        }
        let (Some(id), Some(limit)) = (plan.replay_id, plan.max_diff_percent) else {
            return Ok(());
        };
        let baseline = self.storage.join(id.to_string()).join(filename);
        let before = self
            .artifacts
            .join(format!("qa-{}-{i}-before.png", self.id));
        let diff = self.artifacts.join(format!("qa-{}-{i}-diff.png", self.id));
        fs::copy(baseline, &before)
            .await
            .map_err(|_| invalid("No passing baseline for this case"))?;
        report["before"] = json!(before);
        let stats = tokio::task::spawn_blocking(move || compare(&before, &current, &diff, limit))
            .await
            .map_err(invalid)?
            .map_err(invalid)?;
        if stats["passed"] == false && report["status"] == "PASS" {
            report["status"] = json!("FAIL");
            report["reason"] = json!("Visual regression");
        }
        report["visual"] = stats;
        Ok(())
    }

    pub async fn finish(
        &self,
        plan: &BrowserQa,
        mode: QaMode,
        mut reports: Vec<Value>,
    ) -> Result<Value, ApiError> {
        for (i, case) in plan.cases.iter().enumerate() {
            if i >= reports.len() {
                reports.push(
                    json!({"status":"BLOCKED","reason":"Run interrupted before case started"}),
                );
            }
            let r = &mut reports[i];
            let (width, height, mobile) = viewport(case);
            r["viewport"] = json!({"width":width,"height":height,"mobile":mobile});
            r["name"] = json!(case.name);
            r["mocked"] = json!(case.routes.is_some());
            if let Err(e) = self.visual(plan, i, r).await {
                r["visual_error"] = json!(e.to_string());
                if r["status"] == "PASS" {
                    r["status"] = json!("BLOCKED");
                }
            }
        }
        let status = if reports.iter().any(|r| r["status"] == "FAIL") {
            "FAIL"
        } else if reports.iter().all(|r| r["status"] == "PASS") {
            "PASS"
        } else {
            "BLOCKED"
        };
        let name = format!("qa-{}.html", self.id);
        let path = self.artifacts.join(&name);
        let recording = if plan.record {
            Some(self.id)
        } else {
            plan.replay_id
        };
        fs::write(
            &path,
            html(status, self.engine, recording, &plan.cases, &reports),
        )
        .await?;
        Ok(
            json!({"run_id":self.id,"recording_id":recording,"mode":mode,"engine":self.engine,"status":status,
            "report":path,"preview":format!("artifact://{name}"),"cases":reports}),
        )
    }
}

fn decode(path: &Path) -> anyhow::Result<RgbaImage> {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(5120);
    limits.max_image_height = Some(3600);
    limits.max_alloc = Some(160 * 1024 * 1024);
    let mut reader = ImageReader::with_format(
        std::io::BufReader::new(std::fs::File::open(path)?),
        ImageFormat::Png,
    );
    reader.limits(limits);
    Ok(reader.decode()?.into_rgba8())
}

fn compare(before: &Path, current: &Path, diff: &Path, limit: f64) -> anyhow::Result<Value> {
    let a = decode(before)?;
    let mut b = decode(current)?;
    if a.dimensions() != b.dimensions() {
        return Ok(
            json!({"passed":false,"reason":"Image sizes differ","before":a.dimensions(),"after":b.dimensions()}),
        );
    }
    let mut changed = 0u64;
    for (old, new) in a.pixels().zip(b.pixels_mut()) {
        if old != new {
            changed += 1;
            *new = image::Rgba([255, 45, 93, 255]);
        } else {
            let gray = new[1] / 3 + 24;
            *new = image::Rgba([gray, gray, gray, 255]);
        }
    }
    let percent = 100.0 * changed as f64 / (a.width() as f64 * a.height() as f64);
    let mut result = json!({"changed_pixels":changed,"diff_percent":percent,"max_diff_percent":limit,"passed":percent<=limit});
    if changed > 0 {
        b.save(diff)?;
        result["diff"] = json!(diff);
    }
    Ok(result)
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn html(
    status: &str,
    engine: &str,
    recording: Option<Uuid>,
    cases: &[QaCase],
    reports: &[Value],
) -> String {
    let mut out = String::from(include_str!("report.html"));
    out.push_str(&format!(
        "<header>HIVEKANBAN / BROWSER QA · {engine}</header><h1 class='{status}'>{status}</h1>"
    ));
    if let Some(id) = recording {
        out.push_str(&format!("<code>replay_id · {id}</code>"))
    }
    for (case, r) in cases.iter().zip(reports) {
        let (w, h, mobile) = viewport(case);
        let state = escape(r["status"].as_str().unwrap_or("BLOCKED"));
        let device = if mobile { "Mobile" } else { "Desktop" };
        let source = if case.routes.is_some() {
            "Mock API"
        } else {
            "Local"
        };
        out.push_str(&format!("<section><h2><span class='{state}'>{state}</span> {}</h2><p>{w} × {h} · {device} · {source}</p>",escape(&case.name)));
        if let Some(z) = case.native_zoom_percent {
            out.push_str(&format!("<p>Native zoom requested · {z}%</p>"));
            for key in ["before", "after", "final"] {
                let v = &r["native_zoom"][key];
                if let (Some(p), Some(w), Some(h)) = (
                    v["percent"].as_u64(),
                    v["css_width"].as_u64(),
                    v["css_height"].as_u64(),
                ) {
                    out.push_str(&format!("<code>{key} · {p}% · {w} × {h} CSS px</code> "));
                }
            }
        }
        for (label, key) in [
            ("Console", "console_errors"),
            ("Network", "network_errors"),
            ("Mock hits", "mock_hits"),
        ] {
            if let Some(n) = r[key].as_u64() {
                out.push_str(&format!("<code>{label} · {n}</code> "));
            }
        }
        for reason in [&r["reason"], &r["visual_error"], &r["visual"]["reason"]]
            .into_iter()
            .filter_map(Value::as_str)
        {
            out.push_str(&format!("<p class='FAIL'>{}</p>", escape(reason)));
        }
        if let Some(percent) = r["visual"]["diff_percent"].as_f64() {
            out.push_str(&format!(
                "<p>Δ {percent:.5}% · {} pixels · max {}%</p>",
                r["visual"]["changed_pixels"], r["visual"]["max_diff_percent"]
            ));
        }
        out.push_str("<details open><summary>Các bước kiểm thử</summary><ol>");
        for (i, step) in case.steps.iter().enumerate() {
            let v = json!(step);
            let label = escape(v["action"].as_str().unwrap_or_default());
            let condition = escape(v["condition"].as_str().unwrap_or_default());
            let mark = if i < r["steps_completed"].as_u64().unwrap_or(0) as usize {
                "✓"
            } else if r["step"] == i + 1 {
                "✕"
            } else {
                "–"
            };
            let event = &r["timeline"][i];
            out.push_str(&format!("<li>{mark} {label} {condition}"));
            if event["simulated"] == true {
                out.push_str(" · mô phỏng");
            }
            if event["frame_unavailable"] == true {
                out.push_str(" · thiếu ảnh");
            }
            if let Some(ms) = event["elapsed_ms"].as_u64() {
                out.push_str(&format!(" · {ms} ms"));
            }
            if let Some(src) = event["frame"].as_str() {
                out.push_str(&format!("<details><summary>Xem bước {}</summary><img loading='lazy' alt='{}' src='{}'></details>",i+1,label,escape(src)));
            }
            out.push_str("</li>");
        }
        out.push_str("</ol></details><div>");
        for (label, file) in [
            ("Ảnh chuẩn", &r["before"]),
            ("Hiện tại", &r["png"]),
            ("Thay đổi", &r["visual"]["diff"]),
        ] {
            if let Some(name) = file
                .as_str()
                .and_then(|p| Path::new(p).file_name())
                .and_then(|n| n.to_str())
            {
                out.push_str(&format!("<figure><figcaption>{label}</figcaption><img loading='lazy' alt='{label}' src='{}'></figure>",escape(name)));
            }
        }
        out.push_str("</div></section>");
    }
    out.push_str("</html>");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    fn run(root: &Path) -> Run {
        Run {
            id: Uuid::new_v4(),
            engine: "chromium",
            storage: root.join("private"),
            artifacts: root.join("artifacts"),
        }
    }
    fn sample() -> BrowserQa {
        serde_json::from_value(json!({"record":true,"cases":[{
            "name":"<script>","url":"http://localhost:8080/test",
            "steps":[{"action":"type","target":"#test","text":"private-string"},
                     {"action":"wait_for","target":"#test","condition":"visible"}]}],
            "viewports":[{"width":320,"height":568},{"width":1440,"height":900}]}))
        .unwrap()
    }
    #[test]
    fn preview_qa_native_zoom_report() {
        let mut plan = sample();
        plan.cases[0].native_zoom_percent = Some(200);
        let report = json!({"status":"PASS","native_zoom":{
            "before":{"percent":100,"css_width":1440,"css_height":900},
            "after":{"percent":200,"css_width":720,"css_height":450},
            "final":{"percent":200,"css_width":720,"css_height":450}
        }});
        let page = html("PASS", "electron", None, &plan.cases, &[report]);
        assert!(page.contains("before · 100% · 1440 × 900 CSS px"));
        assert!(page.contains("after · 200% · 720 × 450 CSS px"));
        assert!(page.contains("final · 200% · 720 × 450 CSS px"));
    }

    #[tokio::test]
    async fn preview_qa_record_and_compare() {
        let dir = tempfile::tempdir().unwrap();
        let baseline = run(dir.path());
        let mut plan = sample();
        baseline.prepare(&mut plan).await.unwrap();
        assert_eq!(viewport(&plan.cases[0]), (320, 568, true));
        assert_eq!(viewport(&plan.cases[1]), (1440, 900, false));
        let png = baseline.artifacts.join("current.png");
        let mut img = RgbaImage::new(10, 10);
        img.save(&png).unwrap();
        let passed = json!({"status":"PASS","steps_completed":2,"png":png});
        let report = baseline
            .finish(
                &plan,
                QaMode::Headless,
                vec![passed.clone(), passed.clone()],
            )
            .await
            .unwrap();
        assert_eq!(report["status"], "PASS");
        assert_eq!(report["recording_id"], json!(baseline.id));
        let text = fs::read_to_string(report["report"].as_str().unwrap())
            .await
            .unwrap();
        assert!(text.contains("&lt;script&gt;") && !text.contains("private-string"));
        let mut replay: BrowserQa =
            serde_json::from_value(json!({"replay_id":baseline.id,"max_diff_percent":0})).unwrap();
        let next = run(dir.path());
        next.prepare(&mut replay).await.unwrap();
        assert_eq!(json!(replay.cases), json!(plan.cases));
        img.put_pixel(0, 0, image::Rgba([12, 45, 98, 255]));
        img.save(&png).unwrap();
        let result = next
            .finish(
                &replay,
                QaMode::Headless,
                vec![passed.clone(), passed.clone()],
            )
            .await
            .unwrap();
        assert_eq!(result["status"], "FAIL");
        let visual = &result["cases"][0]["visual"];
        assert_eq!(visual["diff_percent"], 1.0);
        assert_eq!(
            decode(Path::new(visual["diff"].as_str().unwrap()))
                .unwrap()
                .get_pixel(0, 0)[0],
            255
        );
        replay.max_diff_percent = Some(1.);
        let result = run(dir.path())
            .finish(
                &replay,
                QaMode::Headless,
                vec![passed.clone(), passed.clone()],
            )
            .await
            .unwrap();
        assert_eq!(result["status"], "PASS");
        RgbaImage::new(5, 5).save(&png).unwrap();
        let result = run(dir.path())
            .finish(&replay, QaMode::Headless, vec![passed])
            .await
            .unwrap();
        assert_eq!(result["cases"][0]["visual"]["passed"], false);
        assert_eq!(result["cases"][1]["status"], "BLOCKED");
    }

    #[tokio::test]
    async fn preview_qa_missing_baseline_and_scope() {
        let dir = tempfile::tempdir().unwrap();
        let first = run(dir.path());
        let mut plan = sample();
        plan.max_diff_percent = Some(0.);
        assert!(first.prepare(&mut plan).await.is_err());
        plan.max_diff_percent = None;
        first.prepare(&mut plan).await.unwrap();
        first
            .finish(&plan, QaMode::Headless, vec![json!({"status":"FAIL"})])
            .await
            .unwrap();
        let mut replay: BrowserQa =
            serde_json::from_value(json!({"replay_id":first.id,"max_diff_percent":0})).unwrap();
        let mut other = run(&dir.path().join("another-workspace"));
        assert!(other.prepare(&mut replay).await.is_err());
        other.storage = first.storage.clone();
        other.engine = "electron";
        assert!(other.prepare(&mut replay).await.is_err());
        let next = run(dir.path());
        next.prepare(&mut replay).await.unwrap();
        let r = next
            .finish(
                &replay,
                QaMode::Headless,
                vec![json!({"status":"PASS","png":"unused"})],
            )
            .await
            .unwrap();
        assert_eq!(r["status"], "BLOCKED");
        assert!(
            r["cases"][0]["visual_error"]
                .as_str()
                .unwrap()
                .contains("baseline")
        );
    }

    #[tokio::test]
    #[ignore = "Requires Chrome"]
    async fn preview_qa_report_in_chrome() {
        let root = tempfile::tempdir().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let baseline = run(root.path());
        let assets = tower_http::services::ServeDir::new(&baseline.artifacts);
        let changed = Arc::new(AtomicBool::new(false));
        let state = changed.clone();
        let app=Router::new().route("/",get(move||async move{
            let color=if state.load(Ordering::SeqCst){"red"}else{"blue"};
            axum::response::Html(format!("<meta name=viewport content='width=device-width'><style>@media(max-width:500px){{body{{background:{color}}}}}</style><div id=test>Ready</div>"))
        })).route("/favicon.ico",get(||async{StatusCode::NO_CONTENT})).fallback_service(assets);
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let manager = services::services::browser_cdp::BrowserCdpManager::new();
        let workspace = Uuid::new_v4();
        let project = format!("qa-{workspace}");
        let mut first = sample();
        first.cases[0].url = origin.clone();
        first.cases[0].steps.remove(0);
        first.viewports.as_mut().unwrap()[1].width = 600;
        let replay: BrowserQa =
            serde_json::from_value(json!({"replay_id":baseline.id,"max_diff_percent":0})).unwrap();
        for (r, mut plan) in [(baseline, first), (run(root.path()), replay)] {
            let mode = r.prepare(&mut plan).await.unwrap();
            let mut reports = Vec::new();
            for case in &plan.cases {
                let tab = Tab {
                    workspace,
                    issue: None,
                    project: &project,
                    id: Uuid::new_v4(),
                    bridge: WorkspaceBridgeEntry::new(),
                    mode,
                    chrome: Some(manager.isolated_tab(workspace, &project).await.unwrap()),
                };
                let mut report = tab.execute(case, false, &AtomicU64::new(0)).await.unwrap();
                assert_eq!(report["status"], "PASS", "{report}");
                let path = Path::new(report["png"].as_str().unwrap());
                let dest = r.artifacts.join(path.file_name().unwrap());
                fs::copy(path, &dest).await.unwrap();
                fs::remove_file(path).await.unwrap();
                report["png"] = json!(dest);
                reports.push(report);
            }
            let result = r.finish(&plan, mode, reports).await.unwrap();
            if plan.record {
                assert_eq!(result["status"], "PASS");
                changed.store(true, Ordering::SeqCst);
            } else {
                assert_eq!(result["cases"][0]["status"], "FAIL", "{result}");
                assert_eq!(result["cases"][1]["status"], "PASS", "{result}");
                let viewer = manager.isolated_tab(workspace, &project).await.unwrap();
                viewer
                    .session
                    .navigate(&format!("{origin}/qa-{}.html", r.id))
                    .await
                    .unwrap();
                let evidence=viewer.session.eval_js(r#"(async()=>{const images=Array.from(document.images);
                    await Promise.all(images.map(img=>{img.loading='eager';return img.decode()}));
                    return [document.querySelector('h1').textContent,images.length,document.scripts.length]})()"#).await.unwrap();
                assert_eq!(evidence, json!(["FAIL", 5, 0]));
            }
        }
        let dir = utils::path::artifacts_dir()
            .unwrap()
            .join(workspace.to_string());
        fs::remove_dir(dir.join(workspace.to_string()))
            .await
            .unwrap();
        fs::remove_dir(dir).await.unwrap();
    }
}
