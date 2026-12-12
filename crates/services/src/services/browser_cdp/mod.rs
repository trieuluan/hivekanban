pub mod automation;
pub mod discovery;
pub mod session;

pub use discovery::{EngineStatus, ensure_chromium_binary, locate_system_chromium};
pub use session::{
    BrowserCdpManager, BrowserStateSnapshot, BrowserUiEvent, ConsoleLogEntry, ElementBox,
    NetworkErrorEntry, ScreencastFrameData, SnapshotResult, global_manager,
};
