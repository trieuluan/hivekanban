//! A single launch policy for coding agents, terminal, login and completion.
use crate::executors::BaseCodingAgent as Agent;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
};
use uuid::Uuid;

#[derive(Debug, Clone, Copy)]
pub struct Package {
    pub agent: Agent,
    pub bin: &'static str,
    pub npm: &'static str,
    pub baseline: &'static str,
}
pub const CLAUDE_BASELINE: &str = "2.1.351";
pub const PACKAGES: &[Package] = &[
    Package {
        agent: Agent::ClaudeCode,
        bin: "claude",
        npm: "@anthropic-ai/claude-code",
        baseline: CLAUDE_BASELINE,
    },
    Package {
        agent: Agent::Codex,
        bin: "codex",
        npm: "@openai/codex",
        baseline: "0.152.1",
    },
    Package {
        agent: Agent::Gemini,
        bin: "gemini",
        npm: "@google/gemini-cli",
        baseline: "0.29.3",
    },
    Package {
        agent: Agent::Copilot,
        bin: "copilot",
        npm: "@github/copilot",
        baseline: "0.0.403",
    },
    Package {
        agent: Agent::QwenCode,
        bin: "qwen",
        npm: "@qwen-code/qwen-code",
        baseline: "0.9.1",
    },
    Package {
        agent: Agent::Amp,
        bin: "amp",
        npm: "@sourcegraph/amp",
        baseline: "0.0.1797465653-g86823f",
    },
    Package {
        agent: Agent::ClaudeCode,
        bin: "ccr",
        npm: "@musistudio/claude-code-router",
        baseline: "1.0.66",
    },
];
pub fn package(bin: &str) -> Option<Package> {
    PACKAGES.iter().find(|p| p.bin == bin).copied()
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Policy {
    #[default]
    AutoStable,
    Latest,
    Local,
    Pinned,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub enum Release {
    #[default]
    Baseline,
    Npx(String),
    Local,
    Managed(String),
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub policy: Policy,
    pub active: Release,
    pub previous: Option<Release>,
    pub latest: Option<String>,
    pub checked: i64,
    pub error: Option<String>,
    pub rejected: Option<String>,
}
pub fn root() -> PathBuf {
    workspace_utils::assets::asset_dir().join("runtime/executors")
}
pub fn valid(v: &str) -> bool {
    v.len() <= 80 && Version::parse(v).is_ok()
}
pub fn stable(bin: &str, v: &str) -> bool {
    Version::parse(v).is_ok_and(|v| {
        v.pre.is_empty()
            || (bin == "amp"
                && v.pre
                    .as_str()
                    .strip_prefix('g')
                    .is_some_and(|s| s.len() >= 6 && s.bytes().all(|b| b.is_ascii_hexdigit())))
    })
}
pub fn binary(dir: &Path, bin: &str) -> PathBuf {
    dir.join("node_modules/.bin").join(if cfg!(windows) {
        format!("{bin}.cmd")
    } else {
        bin.to_string()
    })
}
fn save(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let parent = path.parent().unwrap();
    fs::create_dir_all(parent)?;
    let tmp = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(tmp.as_file(), value)?;
    tmp.persist(path)?;
    Ok(())
}
pub fn read(dir: &Path) -> io::Result<State> {
    match fs::read(dir.join("state.json")) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(State::default()),
        Err(e) => Err(e),
    }
}
/// Wake the updater on first use without waiting for network I/O on the spawn path.
pub static FIRST_USE: tokio::sync::Notify = tokio::sync::Notify::const_new();
tokio::task_local! {pub static SESSION:(Uuid,bool);}
impl Package {
    pub fn dir(&self) -> PathBuf {
        root().join(self.bin)
    }
    pub fn version<'a>(&self, r: &'a Release) -> Option<&'a str> {
        match r {
            Release::Baseline => Some(self.baseline),
            Release::Local => None,
            Release::Npx(v) | Release::Managed(v) => Some(v),
        }
    }
    fn select(&self, dir: &Path, session: Option<(Uuid, bool)>) -> io::Result<Release> {
        let Some((id, resume)) = session else {
            return Ok(read(dir)?.active);
        };
        let path = dir.join("sessions").join(id.to_string());
        match fs::read(&path) {
            Ok(bytes) => return Ok(serde_json::from_slice(&bytes)?),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
        }
        // Sessions created before version tracking used the bundled command.
        let active = if resume {
            Release::Baseline
        } else {
            read(dir)?.active
        };
        // Preserve the exact bootstrap version even across HiveDeck upgrades.
        let active = if active == Release::Baseline {
            Release::Npx(self.baseline.into())
        } else {
            active
        };
        let first_use = !dir.join("sessions").exists();
        fs::create_dir_all(path.parent().unwrap())?;
        let tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        serde_json::to_writer(tmp.as_file(), &active)?;
        if let Err(e) = tmp.persist_noclobber(&path) {
            if e.error.kind() != io::ErrorKind::AlreadyExists {
                return Err(e.error);
            }
            return Ok(serde_json::from_slice(&fs::read(path)?)?);
        }
        if first_use {
            FIRST_USE.notify_one();
        }
        Ok(active)
    }
    pub fn launch(&self) -> (String, Vec<String>) {
        let dir = self.dir();
        let session = SESSION.try_with(|s| *s).ok();
        match self.select(&dir, session) {
            Ok(Release::Local) => (self.bin.to_owned(), vec![]),
            Ok(Release::Baseline) => (
                "npx".into(),
                vec!["-y".into(), format!("{}@{}", self.npm, self.baseline)],
            ),
            Ok(Release::Npx(v)) if valid(&v) => {
                ("npx".into(), vec!["-y".into(), format!("{}@{v}", self.npm)])
            }
            Ok(Release::Managed(v)) if valid(&v) => (
                binary(&dir.join(v), self.bin)
                    .to_string_lossy()
                    .into_owned(),
                vec![],
            ),
            _ => {
                tracing::error!(cli = self.bin, "invalid executor version state");
                ("hivedeck-invalid-version".into(), vec![])
            }
        }
    }
    pub fn command(&self) -> String {
        let (program, args) = self.launch();
        #[cfg(unix)]
        let mut cmd = shlex::try_quote(&program)
            .expect("valid executable path")
            .into_owned();
        #[cfg(windows)]
        let mut cmd = format!("\"{program}\"");
        for arg in args {
            cmd.push(' ');
            cmd.push_str(&arg);
        }
        cmd
    }
}
pub fn profile_command(bin: &str, cmd: &crate::command::CmdOverrides) -> String {
    cmd.base_command_override
        .clone()
        .unwrap_or_else(|| command(bin))
}
pub fn command(bin: &str) -> String {
    package(bin).expect("registered npm executor").command()
}
pub mod probe;
pub mod update;
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn registry_and_versions() {
        let mut names = std::collections::HashSet::new();
        for p in PACKAGES {
            assert!(names.insert(p.bin));
            assert!(stable(p.bin, p.baseline));
        }
        for bad in [
            "latest",
            "../../dir",
            "1.0.0;echo",
            "1.0.1\n",
            "-g",
            "v2.0.0",
        ] {
            assert!(!valid(bad));
        }
        assert!(!stable("codex", "0.178.0-alpha.5"));
        assert!(!stable("amp", "1.2.3-beta.2"));
        assert_eq!(State::default().policy, Policy::AutoStable);
    }
    #[test]
    fn update_does_not_rebind_sessions() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let p = package("codex").unwrap();
        let id = Uuid::new_v4();
        assert_eq!(
            p.select(dir, Some((id, false))).unwrap(),
            Release::Npx(p.baseline.into())
        );
        let upgraded = Package {
            baseline: "0.199.0",
            ..p
        };
        assert_eq!(
            upgraded.select(dir, Some((id, true))).unwrap(),
            Release::Npx(p.baseline.into())
        );
        let r = Release::Managed("0.178.0".into());
        save(
            &dir.join("state.json"),
            &State {
                active: r.clone(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            p.select(dir, Some((id, true))).unwrap(),
            Release::Npx(p.baseline.into())
        );
        assert_eq!(
            p.select(dir, Some((Uuid::new_v4(), true))).unwrap(),
            Release::Npx(p.baseline.into())
        );
        let new = Uuid::new_v4();
        assert_eq!(p.select(dir, Some((new, false))).unwrap(), r);
        save(&dir.join("state.json"), &State::default()).unwrap();
        assert_eq!(p.select(dir, Some((new, true))).unwrap(), r);
        fs::write(dir.join("state.json"), "{").unwrap();
        assert!(p.select(dir, None).is_err());
        assert_eq!(p.select(dir, Some((new, true))).unwrap(), r);
    }
    #[tokio::test]
    #[ignore = "Requires isolated directory and real CLI binaries"]
    async fn real_probe() {
        for bin in ["codex", "claude"] {
            let Ok(path) = std::env::var(format!("HD_TEST_{bin}")) else {
                continue;
            };
            let exe = Path::new(&path);
            let v = probe::version(exe).await.unwrap();
            println!("probing {bin} {v}");
            probe::check(package(bin).unwrap(), exe, &v).await.unwrap();
        }
    }
}
