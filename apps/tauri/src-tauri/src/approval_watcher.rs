use futures_util::StreamExt;
use serde::Deserialize;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::watch;
use tokio_tungstenite::connect_async;
use url::Url;

#[derive(Debug, Clone)]
pub struct ApprovalChangeEvent {
    pub count: usize,
    pub is_new: bool,
}

#[derive(Debug, Deserialize)]
struct WsEventMessage {
    #[serde(rename = "type")]
    kind: Option<String>,
    data: Option<serde_json::Value>,
}

pub struct ApprovalWatcherHandle {
    stop_tx: watch::Sender<bool>,
}

impl ApprovalWatcherHandle {
    pub fn stop(&self) {
        let _ = self.stop_tx.send(true);
    }
}

fn to_ws_url(origin: &str) -> Option<String> {
    let mut parsed = Url::parse(origin).ok()?;
    let scheme = if parsed.scheme() == "https" { "wss" } else { "ws" };
    parsed.set_scheme(scheme).ok()?;
    parsed.set_path("/ws");
    parsed.set_query(None);
    parsed.set_fragment(None);
    Some(parsed.to_string())
}

/// 独立于主窗口订阅本地控制台 `/ws`，实时同步待审批数量与悬浮审批窗状态。
pub fn start_approval_watcher<F>(origin: String, on_change: F) -> ApprovalWatcherHandle
where
    F: Fn(ApprovalChangeEvent) + Send + Sync + 'static,
{
    let (stop_tx, mut stop_rx) = watch::channel(false);
    let callback = Arc::new(on_change);

    tauri::async_runtime::spawn(async move {
        let Some(ws_url) = to_ws_url(&origin) else {
            return;
        };
        let mut pending_ids: HashSet<String> = HashSet::new();

        loop {
            if *stop_rx.borrow() {
                break;
            }

            let connect_fut = connect_async(&ws_url);
            let conn = tokio::select! {
                _ = stop_rx.changed() => break,
                res = connect_fut => res,
            };

            if let Ok((ws_stream, _)) = conn {
                let (_, mut read) = ws_stream.split();
                loop {
                    let msg = tokio::select! {
                        _ = stop_rx.changed() => break,
                        item = read.next() => item,
                    };
                    let Some(Ok(message)) = msg else {
                        break;
                    };
                    let Ok(text) = message.into_text() else {
                        continue;
                    };
                    let Ok(parsed) = serde_json::from_str::<WsEventMessage>(&text) else {
                        continue;
                    };

                    match parsed.kind.as_deref() {
                        Some("snapshot") => {
                            if let Some(approvals) = parsed
                                .data
                                .as_ref()
                                .and_then(|d| d.get("approvals"))
                                .and_then(|v| v.as_array())
                            {
                                let prev = pending_ids.clone();
                                pending_ids.clear();
                                let mut has_new = false;
                                for item in approvals {
                                    if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                                        if !id.is_empty() {
                                            if !prev.contains(id) {
                                                has_new = true;
                                            }
                                            pending_ids.insert(id.to_string());
                                        }
                                    }
                                }
                                callback(ApprovalChangeEvent {
                                    count: pending_ids.len(),
                                    is_new: has_new,
                                });
                            }
                        }
                        Some("approval") => {
                            if let Some(id) = parsed
                                .data
                                .as_ref()
                                .and_then(|d| d.get("id"))
                                .and_then(|v| v.as_str())
                            {
                                if !id.is_empty() {
                                    let is_new = pending_ids.insert(id.to_string());
                                    callback(ApprovalChangeEvent {
                                        count: pending_ids.len(),
                                        is_new,
                                    });
                                }
                            }
                        }
                        Some("approval-resolved") => {
                            if let Some(id) = parsed
                                .data
                                .as_ref()
                                .and_then(|d| d.get("id"))
                                .and_then(|v| v.as_str())
                            {
                                if pending_ids.remove(id) {
                                    callback(ApprovalChangeEvent {
                                        count: pending_ids.len(),
                                        is_new: false,
                                    });
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }

            tokio::select! {
                _ = stop_rx.changed() => break,
                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
            }
        }
    });

    ApprovalWatcherHandle { stop_tx }
}
