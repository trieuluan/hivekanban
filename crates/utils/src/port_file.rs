use std::{
    env,
    fs::File,
    hash::{DefaultHasher, Hash, Hasher},
    io,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use tokio::fs;

#[derive(Debug, Serialize, Deserialize)]
pub struct PortInfo {
    pub main_port: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_proxy_port: Option<u16>,
}

// The server and standalone clients launched in a linked HiveDeck checkout
// must agree on a private namespace, even when they share the owner's TMPDIR.
// Stop at the first repository so an unrelated nested repo cannot redirect us.
fn discovery_root(tmp: PathBuf, cwd: &Path) -> PathBuf {
    let Some(root) = cwd.ancestors().find(|dir| dir.join(".git").exists()) else {
        return tmp;
    };
    if !root.join(".git").is_file()
        || !root.join("scripts/worktree.mjs").is_file()
        || !root.join("crates/server/Cargo.toml").is_file()
    {
        return tmp;
    }
    let mut hash = DefaultHasher::new();
    root.hash(&mut hash);
    tmp.join("hivekanban-worktrees")
        .join(format!("{:016x}", hash.finish()))
}

/// Keep the returned lock alive until the server exits. A second instance
/// in the same namespace can still serve on its own port without publishing.
#[must_use = "dropping the lock releases port discovery ownership"]
pub async fn write_port_file_with_proxy(
    main_port: u16,
    preview_proxy_port: Option<u16>,
) -> io::Result<File> {
    publish(
        &discovery_root(env::temp_dir(), &env::current_dir()?),
        main_port,
        preview_proxy_port,
    )
    .await
}

async fn publish(root: &Path, main_port: u16, preview_proxy_port: Option<u16>) -> io::Result<File> {
    let dir = root.join("hivekanban");
    let path = dir.join("hivekanban.port");
    fs::create_dir_all(&dir).await?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("discovery.lock"))?;
    lock.try_lock()?;
    let port_info = PortInfo {
        main_port,
        preview_proxy_port,
    };
    let content = serde_json::to_string(&port_info)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    tracing::debug!("Writing ports {:?} to {:?}", port_info, path);
    fs::write(&path, content).await?;
    Ok(lock)
}

pub async fn read_port_file(app_name: &str) -> std::io::Result<u16> {
    read_port_info(app_name).await.map(|info| info.main_port)
}

pub async fn read_port_info(app_name: &str) -> std::io::Result<PortInfo> {
    let content = match read_port_file_raw(app_name).await {
        Ok(c) => c,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound && app_name == "hivekanban" => {
            read_port_file_raw("hivedeck").await?
        }
        Err(e) => return Err(e),
    };

    if let Ok(port_info) = serde_json::from_str::<PortInfo>(&content) {
        return Ok(port_info);
    }

    let port: u16 = content
        .trim()
        .parse()
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;

    Ok(PortInfo {
        main_port: port,
        preview_proxy_port: None,
    })
}

async fn read_port_file_raw(app_name: &str) -> std::io::Result<String> {
    let dir = discovery_root(env::temp_dir(), &env::current_dir()?).join(app_name);
    let path = dir.join(format!("{app_name}.port"));
    tracing::debug!("Reading port from {:?}", path);
    fs::read_to_string(&path).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn linked_checkout_and_primary_can_publish_in_either_order() -> io::Result<()> {
        let tmp = env::temp_dir().join(format!("port-test-{}", uuid::Uuid::new_v4()));
        let checkout = tmp.join("linked");
        fs::create_dir_all(checkout.join("scripts")).await?;
        fs::create_dir_all(checkout.join("crates/server")).await?;
        for marker in [".git", "scripts/worktree.mjs", "crates/server/Cargo.toml"] {
            fs::write(checkout.join(marker), "").await?;
        }
        let private = discovery_root(tmp.clone(), &checkout);
        assert_ne!(private, tmp);
        assert_eq!(
            private,
            discovery_root(tmp.clone(), &checkout.join("crates/server"))
        );
        let linked = publish(&private, 3102, Some(3103)).await?;
        let main = publish(&tmp, 3002, Some(3003)).await?;
        assert!(publish(&tmp, 3202, None).await.is_err());
        for (root, port) in [(&tmp, 3002), (&private, 3102)] {
            let bytes = fs::read(root.join("hivekanban/hivekanban.port")).await?;
            let info: PortInfo = serde_json::from_slice(&bytes)?;
            assert_eq!(info.main_port, port);
            assert_eq!(info.preview_proxy_port, Some(port + 1));
        }
        drop(linked);
        drop(publish(&private, 3202, None).await?);
        drop(main);
        fs::remove_dir_all(tmp).await
    }
}
