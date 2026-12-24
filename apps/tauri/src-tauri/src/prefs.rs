use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPrefs {
    pub minimize_to_tray: bool,
    pub launch_at_login: bool,
    pub approval_popup: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window_bounds: Option<WindowBounds>,
}

impl Default for DesktopPrefs {
    fn default() -> Self {
        Self {
            minimize_to_tray: true,
            launch_at_login: false,
            approval_popup: true,
            window_bounds: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettingsState {
    pub minimize_to_tray: bool,
    pub launch_at_login: bool,
    pub approval_popup: bool,
    pub supports_launch_at_login: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettingsPatch {
    pub minimize_to_tray: Option<bool>,
    pub launch_at_login: Option<bool>,
    pub approval_popup: Option<bool>,
}

pub fn supports_launch_at_login() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows", target_os = "linux"))
}

impl DesktopPrefs {
    pub fn to_settings_state(&self) -> DesktopSettingsState {
        DesktopSettingsState {
            minimize_to_tray: self.minimize_to_tray,
            launch_at_login: self.launch_at_login,
            approval_popup: self.approval_popup,
            supports_launch_at_login: supports_launch_at_login(),
        }
    }
}

pub fn load_prefs(path: &Path) -> DesktopPrefs {
    let Ok(raw) = fs::read_to_string(path) else {
        return DesktopPrefs::default();
    };
    serde_json::from_str::<DesktopPrefs>(&raw).unwrap_or_default()
}

pub fn save_prefs(path: &Path, prefs: &DesktopPrefs) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(content) = serde_json::to_string_pretty(prefs) {
        let _ = fs::write(path, format!("{content}\n"));
    }
}
