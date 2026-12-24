use serde::Deserialize;
use std::collections::{HashSet, VecDeque};
use std::env;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const MAX_LOG_LINES: usize = 40;
const START_TIMEOUT_MS: u64 = 15_000;

#[derive(Debug, Clone)]
pub struct RuntimePaths {
    pub server_entry: PathBuf,
    pub worker_entry: PathBuf,
    pub web_dist: PathBuf,
}

#[derive(Debug, Deserialize)]
struct HealthResponse {
    ok: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct PartialCenterConfig {
    #[serde(rename = "uiPort")]
    ui_port: Option<u16>,
}

pub fn resolve_runtime_paths(resource_dir: Option<&Path>, is_dev: bool) -> RuntimePaths {
    if !is_dev {
        if let Some(res) = resource_dir {
            let bundled = res.join("resources");
            let base = if bundled.join("server").join("index.mjs").exists() {
                bundled
            } else {
                res.to_path_buf()
            };
            return RuntimePaths {
                server_entry: base.join("server").join("index.mjs"),
                worker_entry: base.join("worker").join("index.mjs"),
                web_dist: base.join("web"),
            };
        }
    }

    // 开发态指向 monorepo 内的构建目录（apps/tauri/src-tauri -> apps）
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_apps = manifest_dir
        .parent()
        .and_then(|p| p.parent())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from(".."));

    RuntimePaths {
        server_entry: repo_apps.join("server").join("dist").join("cli.js"),
        worker_entry: repo_apps.join("worker").join("dist").join("index.js"),
        web_dist: repo_apps.join("web").join("dist"),
    }
}

fn valid_port(port: u16) -> Option<u16> {
    if port >= 1024 {
        Some(port)
    } else {
        None
    }
}

pub fn resolve_config_file_path() -> PathBuf {
    if let Ok(direct) = env::var("MCP_CENTER_CONFIG") {
        let trimmed = direct.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let center_home = env::var("MCP_CENTER_HOME")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            dirs::home_dir()
                .unwrap_or_else(|| PathBuf::from("."))
                .join(".mcp-center")
        });
    center_home.join("config.json")
}

pub fn resolve_configured_ui_port() -> (u16, bool) {
    if let Ok(raw) = env::var("MCP_CENTER_UI_PORT") {
        if let Ok(parsed) = raw.trim().parse::<u16>() {
            if let Some(port) = valid_port(parsed) {
                return (port, true);
            }
        }
    }

    let config_file = resolve_config_file_path();
    if let Ok(raw) = fs::read_to_string(config_file) {
        if let Ok(parsed) = serde_json::from_str::<PartialCenterConfig>(&raw) {
            if let Some(port) = parsed.ui_port.and_then(valid_port) {
                return (port, false);
            }
        }
    }

    (8899, false)
}

/// 补齐 macOS / Linux 图形化启动时的常见可执行目录，避免外部 stdio MCP 报 ENOENT。
pub fn build_desktop_path() -> Option<String> {
    let current = env::var("PATH").ok();
    if cfg!(target_os = "windows") {
        return current;
    }

    let home = dirs::home_dir().unwrap_or_default();
    let mut extras: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        extras.push(PathBuf::from("/opt/homebrew/bin"));
        extras.push(PathBuf::from("/opt/homebrew/sbin"));
    }
    extras.extend([
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/local/sbin"),
        home.join(".local/bin"),
        home.join(".cargo/bin"),
        home.join(".volta/bin"),
        home.join(".fnm/current/bin"),
        home.join(".asdf/shims"),
        home.join(".bun/bin"),
        PathBuf::from("/usr/bin"),
        PathBuf::from("/bin"),
        PathBuf::from("/usr/sbin"),
        PathBuf::from("/sbin"),
    ]);

    let mut seen = HashSet::new();
    let mut merged: Vec<String> = Vec::new();

    if let Some(existing) = current {
        for part in existing.split(':').map(str::trim).filter(|s| !s.is_empty()) {
            if seen.insert(part.to_string()) {
                merged.push(part.to_string());
            }
        }
    }
    for extra in extras {
        let s = extra.to_string_lossy().to_string();
        if !s.is_empty() && seen.insert(s.clone()) {
            merged.push(s);
        }
    }

    Some(merged.join(":"))
}

fn parse_semver_tuple(name: &str) -> (u32, u32, u32) {
    let trimmed = name.trim_start_matches(['v', 'V']);
    let mut parts = trimmed.split('.').map(|s| {
        s.chars()
            .take_while(|c| c.is_ascii_digit())
            .collect::<String>()
            .parse::<u32>()
            .unwrap_or(0)
    });
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

fn find_latest_versioned_node(base_dir: &Path, rel_parts: &[&str]) -> Option<PathBuf> {
    let entries = fs::read_dir(base_dir).ok()?;
    let mut candidates: Vec<((u32, u32, u32), PathBuf)> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            let mut bin_path = e.path();
            for part in rel_parts {
                bin_path.push(part);
            }
            if bin_path.is_file() {
                Some((parse_semver_tuple(&name), bin_path))
            } else {
                None
            }
        })
        .collect();
    candidates.sort_by_key(|(ver, _)| *ver);
    candidates.pop().map(|(_, p)| p)
}

/// 探测本机 Node.js 可执行文件，优先环境变量与常见版本管理器路径。
pub fn find_node_binary() -> Result<PathBuf, String> {
    if let Ok(custom) = env::var("MCP_CENTER_NODE") {
        let candidate = PathBuf::from(custom.trim());
        if candidate.is_file() {
            return Ok(candidate);
        }
    }

    let bin_name = if cfg!(target_os = "windows") {
        "node.exe"
    } else {
        "node"
    };

    if let Some(enriched) = build_desktop_path() {
        let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
        for dir in enriched.split(sep).map(str::trim).filter(|s| !s.is_empty()) {
            let candidate = Path::new(dir).join(bin_name);
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }

    if let Some(home) = dirs::home_dir() {
        // 扫描 nvm 管理的版本目录，按 semver 数值降序取最新版本
        let nvm_dir = home.join(".nvm/versions/node");
        if let Some(best) = find_latest_versioned_node(&nvm_dir, &["bin", bin_name]) {
            return Ok(best);
        }

        // 扫描 fnm 管理的版本目录，按 semver 数值降序取最新版本
        let fnm_dir = home.join(".fnm/node-versions");
        if let Some(best) = find_latest_versioned_node(&fnm_dir, &["installation", "bin", bin_name])
        {
            return Ok(best);
        }
    }

    if cfg!(target_os = "windows") {
        let default_win = PathBuf::from(r"C:\Program Files\nodejs\node.exe");
        if default_win.is_file() {
            return Ok(default_win);
        }
    }

    Err(
        "未找到可用的 Node.js 运行时（>= 20）。请先安装 Node.js，或通过环境变量 MCP_CENTER_NODE 指定路径。"
            .to_string(),
    )
}

pub async fn probe_control_server(origin: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(800))
        .build()
    else {
        return false;
    };
    let url = format!("{origin}/api/health");
    let Ok(res) = client.get(&url).send().await else {
        return false;
    };
    if !res.status().is_success() {
        return false;
    }
    res.json::<HealthResponse>()
        .await
        .ok()
        .and_then(|d| d.ok)
        .unwrap_or(false)
}

/// 优雅终止子进程：Unix 先发 SIGTERM 等最多 3 秒，再兜底 SIGKILL。
pub fn stop_child_process(slot: &Arc<Mutex<Option<Child>>>) {
    let child_opt = {
        let mut guard = slot.lock().unwrap_or_else(|e| e.into_inner());
        guard.take()
    };
    let Some(mut child) = child_opt else {
        return;
    };

    #[cfg(unix)]
    {
        let pid = child.id().to_string();
        let _ = Command::new("kill").args(["-TERM", &pid]).status();
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => break,
            }
        }
    }

    let _ = child.kill();
    let _ = child.wait();
}

pub struct ServerManager {
    paths: RuntimePaths,
    ui_port: u16,
    pinned: bool,
    child: Arc<Mutex<Option<Child>>>,
    logs: Arc<Mutex<VecDeque<String>>>,
}

impl ServerManager {
    pub fn new(paths: RuntimePaths) -> Self {
        let (ui_port, pinned) = resolve_configured_ui_port();
        Self {
            paths,
            ui_port,
            pinned,
            child: Arc::new(Mutex::new(None)),
            logs: Arc::new(Mutex::new(VecDeque::with_capacity(MAX_LOG_LINES))),
        }
    }

    pub fn child_slot(&self) -> Arc<Mutex<Option<Child>>> {
        Arc::clone(&self.child)
    }

    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.ui_port)
    }

    pub fn recent_logs(&self) -> String {
        let guard = self.logs.lock().unwrap_or_else(|e| e.into_inner());
        guard.iter().cloned().collect::<Vec<_>>().join("\n")
    }

    fn refresh_target_port(&mut self) {
        let (port, pinned) = resolve_configured_ui_port();
        self.ui_port = port;
        self.pinned = pinned;
    }

    pub async fn ensure_started(&mut self) -> Result<String, String> {
        self.refresh_target_port();
        let origin = self.origin();
        if probe_control_server(&origin).await {
            return Ok(origin);
        }

        if !self.paths.server_entry.exists() {
            return Err(format!(
                "未找到服务端入口：{}，请先执行 pnpm run build",
                self.paths.server_entry.display()
            ));
        }

        let node_bin = find_node_binary()?;
        if let Ok(mut guard) = self.logs.lock() {
            guard.clear();
        }

        let mut cmd = Command::new(&node_bin);
        cmd.arg(&self.paths.server_entry)
            .arg("--no-stdio")
            .env("MCP_CENTER_UI_DIST", &self.paths.web_dist)
            .env("MCP_CENTER_RELAY_ENTRY", &self.paths.worker_entry)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        if let Some(enriched_path) = build_desktop_path() {
            cmd.env("PATH", enriched_path);
        }
        if self.pinned {
            cmd.env("MCP_CENTER_UI_PORT", self.ui_port.to_string());
        } else {
            cmd.env_remove("MCP_CENTER_UI_PORT");
        }

        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|err| format!("启动本地 MCP Center 服务失败（{}）：{err}", node_bin.display()))?;

        if let Some(stdout) = child.stdout.take() {
            let logs = Arc::clone(&self.logs);
            std::thread::spawn(move || {
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    if let Ok(mut guard) = logs.lock() {
                        if guard.len() >= MAX_LOG_LINES {
                            guard.pop_front();
                        }
                        guard.push_back(line);
                    }
                }
            });
        }
        if let Some(stderr) = child.stderr.take() {
            let logs = Arc::clone(&self.logs);
            std::thread::spawn(move || {
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    #[cfg(debug_assertions)]
                    eprintln!("[server] {line}");
                    if let Ok(mut guard) = logs.lock() {
                        if guard.len() >= MAX_LOG_LINES {
                            guard.pop_front();
                        }
                        guard.push_back(line);
                    }
                }
            });
        }

        {
            let mut slot = self.child.lock().unwrap_or_else(|e| e.into_inner());
            *slot = Some(child);
        }

        let deadline = Instant::now() + Duration::from_millis(START_TIMEOUT_MS);
        while Instant::now() < deadline {
            let exited = {
                let mut slot = self.child.lock().unwrap_or_else(|e| e.into_inner());
                match slot.as_mut().and_then(|p| p.try_wait().ok().flatten()) {
                    Some(status) => {
                        *slot = None;
                        Some(status)
                    }
                    None => None,
                }
            };
            if let Some(status) = exited {
                let logs = self.recent_logs();
                return Err(format!(
                    "本地服务提前退出（{}）{}",
                    status,
                    if logs.is_empty() {
                        String::new()
                    } else {
                        format!("\n{logs}")
                    }
                ));
            }
            if probe_control_server(&origin).await {
                return Ok(origin);
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }

        let logs = self.recent_logs();
        self.stop();
        Err(format!(
            "等待本地控制台 {origin} 启动超时{}",
            if logs.is_empty() {
                String::new()
            } else {
                format!("\n{logs}")
            }
        ))
    }

    pub async fn restart(&mut self) -> Result<String, String> {
        self.stop();
        self.ensure_started().await
    }

    pub fn stop(&mut self) {
        stop_child_process(&self.child);
    }
}

impl Drop for ServerManager {
    fn drop(&mut self) {
        self.stop();
    }
}
