use super::*;
use plugins::models::{self, Install};
use serde_json::{Value, json};
use std::{process::Stdio, sync::Mutex, time::Duration};
use tokio::sync::oneshot;

type Reply = Result<Json<ApiResponse<Value>>, ApiError>;
struct Job {
    dir: PathBuf,
    name: String,
    id: String,
    path: PathBuf,
    cancel: Option<oneshot::Sender<()>>,
    failed: bool,
}
static JOBS: Mutex<Vec<Job>> = Mutex::new(Vec::new());
fn err() -> ApiError {
    ApiError::BadRequest("Model operation unavailable".into())
}
pub(super) async fn list(
    Extension(dir): Extension<PathBuf>,
    RoutePath(name): RoutePath<String>,
) -> Reply {
    let jobs = JOBS.lock().map_err(|_| err())?;
    let mut rows = models::list(&dir, &name).map_err(map_err)?;
    for row in &mut rows {
        if let Some(j) = jobs
            .iter()
            .find(|j| j.dir == dir && j.id == row["spec"]["id"] && (!j.failed || j.name == name))
        {
            row["owner"] = json!(j.name);
            row["stage"] = if j.failed {
                json!("failed")
            } else if j.cancel.is_none() {
                json!("cancel")
            } else {
                let stage = std::fs::read_to_string(j.path.join("stage")).unwrap_or_default();
                json!(match stage.as_str() {
                    "download" => "download",
                    "verify" => "verify",
                    _ => "runtime",
                })
            };
        }
    }
    Ok(Json(ApiResponse::success(Value::Array(rows))))
}

pub(super) async fn action(
    Extension(dir): Extension<PathBuf>,
    RoutePath((name, id, action)): RoutePath<(String, String, String)>,
) -> Reply {
    let mut jobs = JOBS.lock().map_err(|_| err())?;
    let ok = || Ok(Json(ApiResponse::success(json!(true))));
    if let Some(j) = jobs
        .iter_mut()
        .find(|j| j.dir == dir && j.id == id && !j.failed)
    {
        if action == "cancel" && j.name == name {
            if let Some(tx) = j.cancel.take() {
                let _ = tx.send(());
            }
            return ok();
        }
        return Err(err());
    }
    jobs.retain(|j| j.dir != dir || j.id != id);
    match action.as_str() {
        "remove" => models::remove(&dir, &name, &id).map_err(map_err)?,
        "install" => {
            if let Some(plan) = models::begin(&dir, &name, &id).map_err(map_err)? {
                let (tx, rx) = oneshot::channel();
                jobs.push(Job {
                    dir: dir.clone(),
                    name,
                    id: id.clone(),
                    path: plan.path.clone(),
                    cancel: Some(tx),
                    failed: false,
                });
                tokio::spawn(async move {
                    let failed = run(plan, rx).await.is_err();
                    if let Ok(mut jobs) = JOBS.lock() {
                        jobs.retain_mut(|j| {
                            if j.dir != dir || j.id != id {
                                return true;
                            }
                            j.failed = failed;
                            failed
                        });
                    }
                });
            }
        }
        _ => return Err(err()),
    }
    ok()
}

async fn run(plan: Install, mut cancel: oneshot::Receiver<()>) -> Result<(), ()> {
    let mut cmd = tokio::process::Command::new("node");
    cmd.arg("--")
        .arg(&plan.script)
        .current_dir(&plan.path)
        .env_clear()
        .env("HIVE_MODEL_ID", &plan.id);
    for k in [
        "PATH",
        "HOME",
        "USERPROFILE",
        "SystemRoot",
        "LANG",
        "TEMP",
        "TMPDIR",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "NO_PROXY",
        "SSL_CERT_FILE",
    ] {
        if let Some(v) = std::env::var_os(k) {
            cmd.env(k, v);
        }
    }
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(if cfg!(test) {
            Stdio::inherit()
        } else {
            Stdio::null()
        })
        .spawn()
        .map_err(|_| ())?;
    let aborted = tokio::select! {
    biased;
    _=&mut cancel=>true,
    _=tokio::time::sleep(Duration::from_secs(1800))=>false,
    status=child.wait()=>{
    if !status.is_ok_and(|s|s.success()){return Err(())}
    return tokio::task::spawn_blocking(move||plan.finish()).await.map_err(|_|())?.map_err(|_|())
    }
    };
    if let Some(pid) = child.id() {
        #[cfg(unix)]
        {
            use nix::{
                sys::signal::{Signal, killpg},
                unistd::Pid,
            };
            let _ = killpg(Pid::from_raw(pid as i32), Signal::SIGKILL);
        }
        #[cfg(windows)]
        let _ = tokio::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .status()
            .await;
    }
    let _ = child.kill().await;
    if aborted { Ok(()) } else { Err(()) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tokio::time::sleep;
    fn install(dir: &Path, name: &str, version: &str, script: &str) {
        let src = dir.join(name);
        fs::create_dir_all(&src).unwrap();
        let manifest = json!({"name":name,"version":version,"hiveModels":[{"id":"speech","version":version,"installer":"setup.mjs","label":"Voice"}],"hiveSettings":{"fields":[{"kind":"secret","key":"key","label":"Key"},{"kind":"text","key":"voice","label":"Voice","default":""}]}});
        fs::write(src.join("plugin.json"), manifest.to_string()).unwrap();
        fs::write(src.join("setup.mjs"), script).unwrap();
        if plugins::plugin_asset_dir(dir, name).is_dir() {
            let info = plugins::check_update(dir, name).unwrap().unwrap();
            assert!(
                plugins::upgrade_checked(dir, name, Default::default(), Some("wrong")).is_err()
            );
            plugins::upgrade_checked(dir, name, Default::default(), info["hash"].as_str()).unwrap();
        } else {
            plugins::install_plugin(
                dir,
                InstallPluginRequest {
                    source: src.to_string_lossy().into_owned(),
                    ..Default::default()
                },
            )
            .unwrap();
        }
        assert!(plugins::check_update(dir, name).unwrap().is_none());
    }
    #[tokio::test]
    async fn shared_download_cancel_failure_update_and_last_release() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let good = "import fs from 'node:fs';if(process.env.HIVE_MODEL_ID!=='speech') process.exit(1); fs.writeFileSync('model','test')";
        for n in ["one", "two"] {
            install(dir, n, "1.0.0", good);
        }
        let start = |n: &str| models::begin(dir, n, "speech").unwrap();
        let plan = start("one").unwrap();
        let original = plan.path.clone();
        let (_tx, rx) = oneshot::channel();
        run(plan, rx).await.unwrap();
        assert_eq!(models::list(dir, "two").unwrap()[0]["reusable"], true);
        assert!(start("two").is_none());
        assert_eq!(
            models::list(dir, "two").unwrap()[0]["users"],
            json!(["one", "two"])
        );
        plugins::settings::view(
            dir,
            "one",
            Some(
                serde_json::from_value(json!({"key":"secret-value","voice":"local-voice"}))
                    .unwrap(),
            ),
        )
        .unwrap();
        install(
            dir,
            "one",
            "2.0.0",
            "import fs from 'node:fs';fs.writeFileSync('stage','download');setInterval(()=>{},1000)",
        );
        let saved = plugins::settings::view(dir, "one", None).unwrap();
        assert_eq!(saved["values"]["voice"], "local-voice");
        assert_eq!(saved["configured"], json!(["key"]));
        let plan = start("one").unwrap();
        let partial = plan.path.clone();
        let (tx, rx) = oneshot::channel();
        let task = tokio::spawn(run(plan, rx));
        for _ in 0..200 {
            if partial.join("stage").exists() {
                break;
            }
            sleep(Duration::from_millis(20)).await;
        }
        assert!(partial.join("stage").exists());
        tx.send(()).unwrap();
        task.await.unwrap().unwrap();
        assert!(!partial.exists());
        install(dir, "one", "2.1.0", "process.exit(2)");
        let (_tx, rx) = oneshot::channel();
        assert!(run(start("one").unwrap(), rx).await.is_err());
        assert_eq!(
            models::list(dir, "one").unwrap()[0]["current"]["version"],
            "1.0.0"
        );
        install(dir, "one", "3.0.0", good);
        let plan = start("one").unwrap();
        let newer = plan.path.clone();
        let (_tx, rx) = oneshot::channel();
        run(plan, rx).await.unwrap();
        assert!(original.exists() && newer.exists());
        install(dir, "two", "3.0.0", good);
        assert_eq!(models::list(dir, "two").unwrap()[0]["reusable"], true);
        assert!(start("two").is_none());
        assert!(!original.exists());
        models::remove(dir, "one", "speech").unwrap();
        assert!(newer.exists());
        plugins::uninstall_plugin(dir, "two").unwrap();
        assert!(!newer.exists());
    }
    #[tokio::test]
    #[ignore = "requires trusted HIVEDECK_PLUGINS_DIR, Python 3.12, Node, PyPI and Piper downloads"]
    async fn real_piper_cancel_retry_and_shared_release() {
        let root =
            PathBuf::from(std::env::var_os("HIVEDECK_PLUGINS_DIR").unwrap()).join("text-to-speech");
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let id = "piper-vi_VN-vais1000-medium";
        let name = "text-to-speech";
        let add = |src: &Path| {
            plugins::install_plugin(
                dir,
                InstallPluginRequest {
                    source: src.to_string_lossy().into_owned(),
                    ..Default::default()
                },
            )
            .unwrap()
        };
        add(&root);
        let plan = models::begin(dir, name, id).unwrap().unwrap();
        let partial = plan.path.clone();
        let (tx, rx) = oneshot::channel();
        let task = tokio::spawn(run(plan, rx));
        for _ in 0..2400 {
            if partial.join("vi_VN-vais1000-medium.onnx").exists() || task.is_finished() {
                break;
            }
            sleep(Duration::from_millis(100)).await;
        }
        assert!(partial.join("vi_VN-vais1000-medium.onnx").exists());
        tx.send(()).unwrap();
        task.await.unwrap().unwrap();
        assert!(!partial.exists());
        let plan = models::begin(dir, name, id).unwrap().unwrap();
        let slot = plan.path.clone();
        let (_tx, rx) = oneshot::channel();
        run(plan, rx).await.unwrap();
        let src = dir.join("other-source");
        fs::create_dir(&src).unwrap();
        let source: Value =
            serde_json::from_slice(&fs::read(root.join("plugin.json")).unwrap()).unwrap();
        let model = source["hiveModels"]
            .as_array()
            .unwrap()
            .iter()
            .find(|m| m["id"] == id)
            .unwrap();
        fs::write(
            src.join("plugin.json"),
            json!({"name":"other","version":"1.0.0","hiveModels":[model]}).to_string(),
        )
        .unwrap();
        fs::copy(root.join("install-onnx.mjs"), src.join("install-onnx.mjs")).unwrap();
        add(&src);
        assert!(models::begin(dir, "other", id).unwrap().is_none());
        models::remove(dir, name, id).unwrap();
        assert!(slot.join("vi_VN-vais1000-medium.onnx").exists());
        models::remove(dir, "other", id).unwrap();
        assert!(!slot.exists());
    }
}
