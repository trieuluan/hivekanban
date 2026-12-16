use crate::services::config::SoundFile;
use std::sync::OnceLock;
use utils::command_ext::NoWindowExt;
use uuid::Uuid;

// Only final executions reach here. The server resolves current ownership and
// suppresses intermediate Crew and automatic Captain activity.
static FINISHED: std::sync::LazyLock<tokio::sync::broadcast::Sender<Uuid>> =
    std::sync::LazyLock::new(|| tokio::sync::broadcast::channel(256).0);
pub fn finalized(execution: Uuid) {
    let _ = FINISHED.send(execution);
}
pub fn completions() -> tokio::sync::broadcast::Receiver<Uuid> {
    FINISHED.subscribe()
}

static WSL_ROOT_PATH_CACHE: OnceLock<Option<String>> = OnceLock::new();

pub async fn fallback(title: &str, message: &str) {
    if cfg!(target_os = "macos") {
        send_macos_notification(title, message).await;
    } else if cfg!(target_os = "linux") && !utils::is_wsl2() {
        send_linux_notification(title, message).await;
    } else if cfg!(target_os = "windows") || (cfg!(target_os = "linux") && utils::is_wsl2()) {
        send_windows_notification(title, message).await;
    }
}
pub async fn play_sound_notification(sound_file: &SoundFile) {
    let file_path = match sound_file.get_path().await {
        Ok(path) => path,
        Err(e) => {
            tracing::error!("Failed to create cached sound file: {}", e);
            return;
        }
    };

    // Use platform-specific sound notification
    // Note: spawn() calls are intentionally not awaited - sound notifications should be fire-and-forget
    if cfg!(target_os = "macos") {
        let _ = tokio::process::Command::new("afplay")
            .arg(&file_path)
            .spawn();
    } else if cfg!(target_os = "linux") && !utils::is_wsl2() {
        // Try different Linux audio players
        if tokio::process::Command::new("paplay")
            .arg(&file_path)
            .spawn()
            .is_ok()
        {
            // Success with paplay
        } else if tokio::process::Command::new("aplay")
            .arg(&file_path)
            .spawn()
            .is_ok()
        {
            // Success with aplay
        } else {
            // Try system bell as fallback
            let _ = tokio::process::Command::new("echo")
                .arg("-e")
                .arg("\\a")
                .spawn();
        }
    } else if cfg!(target_os = "windows") || (cfg!(target_os = "linux") && utils::is_wsl2()) {
        // Convert WSL path to Windows path if in WSL2
        let file_path = if utils::is_wsl2() {
            if let Some(windows_path) = wsl_to_windows_path(&file_path).await {
                windows_path
            } else {
                file_path.to_string_lossy().to_string()
            }
        } else {
            file_path.to_string_lossy().to_string()
        };

        let _ = tokio::process::Command::new("powershell.exe")
            .arg("-c")
            .arg(format!(
                r#"(New-Object Media.SoundPlayer "{file_path}").PlaySync()"#
            ))
            .no_window()
            .spawn();
    }
}

// Use argv for untrusted card titles rather than interpolating AppleScript.
async fn send_macos_notification(title: &str, message: &str) {
    let _ = tokio::process::Command::new("osascript")
        .args([
            "-e",
            "on run argv",
            "-e",
            "display notification (item 2 of argv) with title (item 1 of argv)",
            "-e",
            "end run",
            "--",
            title,
            message,
        ])
        .spawn();
}

/// Send Linux notification using notify-rust
async fn send_linux_notification(title: &str, message: &str) {
    use notify_rust::Notification;

    let title = title.to_string();
    let message = message.to_string();

    let _handle = tokio::task::spawn_blocking(move || {
        match Notification::new()
            .summary(&title)
            .body(&message)
            .timeout(10000)
            .show()
        {
            Ok(_) => {}
            Err(e) => {
                let err_str = e.to_string();
                if err_str.contains("ServiceUnknown")
                    || err_str.contains("org.freedesktop.Notifications")
                {
                    tracing::warn!("Linux notification daemon not available: {}", e);
                } else {
                    tracing::warn!("Failed to send Linux notification: {}", e);
                }
            }
        }
    });
    drop(_handle); // Don't await, fire-and-forget
}

/// Send Windows/WSL notification using PowerShell toast script
async fn send_windows_notification(title: &str, message: &str) {
    let script_path = match utils::get_powershell_script().await {
        Ok(path) => path,
        Err(e) => {
            tracing::error!("Failed to get PowerShell script: {}", e);
            return;
        }
    };

    // Convert WSL path to Windows path if in WSL2
    let script_path_str = if utils::is_wsl2() {
        if let Some(windows_path) = wsl_to_windows_path(&script_path).await {
            windows_path
        } else {
            script_path.to_string_lossy().to_string()
        }
    } else {
        script_path.to_string_lossy().to_string()
    };

    let _ = tokio::process::Command::new("powershell.exe")
        .arg("-NoProfile")
        .arg("-ExecutionPolicy")
        .arg("Bypass")
        .arg("-File")
        .arg(script_path_str)
        .arg("-Title")
        .arg(title)
        .arg("-Message")
        .arg(message)
        .no_window()
        .spawn();
}

/// Get WSL root path via PowerShell (cached)
async fn get_wsl_root_path() -> Option<String> {
    if let Some(cached) = WSL_ROOT_PATH_CACHE.get() {
        return cached.clone();
    }

    match tokio::process::Command::new("powershell.exe")
        .arg("-c")
        .arg("(Get-Location).Path -replace '^.*::', ''")
        .current_dir("/")
        .no_window()
        .output()
        .await
    {
        Ok(output) => {
            match String::from_utf8(output.stdout) {
                Ok(pwd_str) => {
                    let pwd = pwd_str.trim();
                    tracing::info!("WSL root path detected: {}", pwd);

                    // Cache the result
                    let _ = WSL_ROOT_PATH_CACHE.set(Some(pwd.to_string()));
                    return Some(pwd.to_string());
                }
                Err(e) => {
                    tracing::error!("Failed to parse PowerShell pwd output as UTF-8: {}", e);
                }
            }
        }
        Err(e) => {
            tracing::error!("Failed to execute PowerShell pwd command: {}", e);
        }
    }

    // Cache the failure result
    let _ = WSL_ROOT_PATH_CACHE.set(None);
    None
}

/// Convert WSL path to Windows UNC path for PowerShell
async fn wsl_to_windows_path(wsl_path: &std::path::Path) -> Option<String> {
    let path_str = wsl_path.to_string_lossy();

    // Relative paths work fine as-is in PowerShell
    if !path_str.starts_with('/') {
        tracing::debug!("Using relative path as-is: {}", path_str);
        return Some(path_str.to_string());
    }

    // Get cached WSL root path from PowerShell
    if let Some(wsl_root) = get_wsl_root_path().await {
        // Simply concatenate WSL root with the absolute path - PowerShell doesn't mind /
        let windows_path = format!("{wsl_root}{path_str}");
        tracing::debug!("WSL path converted: {} -> {}", path_str, windows_path);
        Some(windows_path)
    } else {
        tracing::error!(
            "Failed to determine WSL root path for conversion: {}",
            path_str
        );
        None
    }
}
