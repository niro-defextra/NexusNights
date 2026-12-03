use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use serde::Deserialize;
use std::sync::Mutex;

const DISCORD_CLIENT_ID: &str = "1365445429700853853";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordPresencePayload {
    pub details: String,
    pub state: Option<String>,
    pub large_image_url: Option<String>,
    pub large_image_text: Option<String>,
    pub start_timestamp: Option<i64>,
    pub end_timestamp: Option<i64>,
    pub privacy_mode: Option<bool>,
}

pub struct DiscordRpcState {
    inner: Mutex<RpcInner>,
}

struct RpcInner {
    client: Option<DiscordIpcClient>,
    enabled: bool,
    privacy_mode: bool,
    connected: bool,
}

impl Default for DiscordRpcState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(RpcInner {
                client: None,
                enabled: true,
                privacy_mode: false,
                connected: false,
            }),
        }
    }
}

impl DiscordRpcState {
    fn ensure_connected(guard: &mut RpcInner) -> bool {
        if !guard.enabled {
            return false;
        }
        if guard.connected && guard.client.is_some() {
            return true;
        }
        if let Ok(mut client) = DiscordIpcClient::new(DISCORD_CLIENT_ID) {
            if client.connect().is_ok() {
                guard.client = Some(client);
                guard.connected = true;
                return true;
            }
        }
        guard.client = None;
        guard.connected = false;
        false
    }

    pub fn set_preferences(&self, enabled: bool, privacy_mode: bool) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.enabled = enabled;
            guard.privacy_mode = privacy_mode;
            if !enabled {
                if let Some(mut client) = guard.client.take() {
                    let _ = client.clear_activity();
                    let _ = client.close();
                }
                guard.connected = false;
            }
        }
    }

    pub fn set_enabled(&self, enabled: bool) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.enabled = enabled;
            if !enabled {
                if let Some(mut client) = guard.client.take() {
                    let _ = client.clear_activity();
                    let _ = client.close();
                }
                guard.connected = false;
            }
        }
    }

    pub fn update(&self, payload: DiscordPresencePayload) {
        if let Ok(mut guard) = self.inner.lock() {
            if !Self::ensure_connected(&mut guard) {
                return;
            }
            let privacy = payload.privacy_mode.unwrap_or(guard.privacy_mode);
            let details_text = if privacy {
                "Watching on NexusNights".to_string()
            } else {
                payload.details
            };
            let state_text = if privacy {
                "Solo Cinema".to_string()
            } else {
                payload.state.unwrap_or_else(|| "Solo Cinema".to_string())
            };

            let mut act = activity::Activity::new()
                .details(&details_text)
                .state(&state_text);

            let large_img = payload
                .large_image_url
                .unwrap_or_else(|| "nexusnights_logo".to_string());
            let large_txt = if privacy {
                "NexusNights Desktop".to_string()
            } else {
                payload
                    .large_image_text
                    .unwrap_or_else(|| details_text.clone())
            };
            act = act.assets(
                activity::Assets::new()
                    .large_image(&large_img)
                    .large_text(&large_txt),
            );

            if let Some(start) = payload.start_timestamp {
                let mut ts = activity::Timestamps::new().start(start);
                if let Some(end) = payload.end_timestamp {
                    ts = ts.end(end);
                }
                act = act.timestamps(ts);
            }

            if let Some(client) = guard.client.as_mut() {
                if client.set_activity(act).is_err() {
                    // Discord may have restarted; drop client so next call reconnects cleanly
                    guard.connected = false;
                    guard.client = None;
                }
            }
        }
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(client) = guard.client.as_mut() {
                let _ = client.clear_activity();
            }
        }
    }
}
