//! Runtime credentials stay in the native client. Webview requests carry only
//! an opaque connection id and a relative API path.
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, Method, Url};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, State};
use tokio::sync::oneshot;

struct Active {
    client: Client,
    base: String,
    token: String,
    _tunnel: Option<super::remote_ssh::Tunnel>,
    pending: HashMap<String, oneshot::Sender<()>>,
}

struct CloudLogin {
    id: String,
    client: Client,
    origin: String,
    device_code: String,
    expires_at: Instant,
}

#[derive(Default)]
struct ConnectionsInner {
    active: HashMap<String, Active>,
    cloud: Option<CloudLogin>,
}

#[derive(Default)]
pub struct Connections(Mutex<ConnectionsInner>);

#[derive(Serialize)]
pub struct Connected {
    id: String,
    workspace: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudChallenge {
    login_id: String,
    user_code: String,
    verification_url: String,
    expires_in: u64,
    interval: u64,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum CloudPoll {
    Pending,
    SlowDown,
    Connected { id: String, workspace: String },
}

fn origin(address: &str) -> Result<String, String> {
    let url = Url::parse(address).map_err(|_| "Enter https://host or user@server.")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || address.contains('@')
        || address.chars().any(char::is_control)
    {
        return Err("Enter an HTTPS origin without a password, path or query.".into());
    }
    Ok(url.origin().ascii_serialization())
}

fn build_http_client() -> Result<Client, String> {
    Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .no_proxy()
        .build()
        .map_err(|_| "Cannot start runtime client.".into())
}

fn valid_user_code(code: &str) -> bool {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let bytes = code.as_bytes();
    bytes.len() == 9
        && bytes[4] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| i == 4 || ALPHABET.contains(b))
}

fn valid_workspace_id(workspace: &str) -> bool {
    !workspace.is_empty()
        && workspace
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn cloud_origin() -> Result<String, String> {
    let configured = std::env::var("NUBOLS_CLOUD_URL")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "https://nubols.com".into());
    origin(&configured).map_err(|_| "Cloud requires HTTPS.".into())
}

fn cloud_runtime_base(origin: &str, workspace: &str) -> Result<String, String> {
    if !valid_workspace_id(workspace) {
        return Err("Invalid Cloud workspace.".into());
    }
    Ok(format!("{origin}/api/workspaces/{workspace}/runtime"))
}

async fn verify_and_activate(
    state: &State<'_, Connections>,
    client: Client,
    base: String,
    token: String,
    tunnel: Option<super::remote_ssh::Tunnel>,
    workspace: String,
) -> Result<Connected, String> {
    let response = client
        .get(format!("{base}/runtime/capabilities"))
        .bearer_auth(&token)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "Cannot reach runtime. Check the address and certificate.")?;
    if !response.status().is_success() {
        return Err(format!(
            "Runtime refused the connection (HTTP {}).",
            response.status().as_u16()
        ));
    }
    let info: serde_json::Value = response
        .json()
        .await
        .map_err(|_| "Invalid runtime response.")?;
    if info["name"] != "nubols" || info["api_version"] != "1" {
        return Err("Incompatible Runtime API. Update Nubols.".into());
    }
    let id = super::random_token();
    let next = Active {
        client,
        base,
        token,
        _tunnel: tunnel,
        pending: HashMap::new(),
    };
    let previous = state
        .0
        .lock()
        .map_err(|_| "Connection unavailable.")?
        .active
        .insert(id.clone(), next);
    drop(previous);
    Ok(Connected { id, workspace })
}

#[tauri::command]
pub async fn connect_remote(
    state: State<'_, Connections>,
    address: String,
    workspace: String,
    token: String,
) -> Result<Connected, String> {
    let (tunnel, base, token, workspace) = if address.starts_with("https://") {
        let base = origin(&address)?;
        if token.is_empty() || !token.bytes().all(|c| c.is_ascii_graphic()) {
            return Err("Enter a runtime token.".into());
        }
        (None, base, token, String::new())
    } else {
        let (tunnel, base, token, workspace) = tauri::async_runtime::spawn_blocking(move || {
            super::remote_ssh::start(&address, &workspace)
        })
        .await
        .map_err(|_| "Could not open SSH.")??;
        (Some(tunnel), base, token, workspace)
    };
    let client = build_http_client()?;
    verify_and_activate(&state, client, base, token, tunnel, workspace).await
}

#[tauri::command]
pub async fn start_cloud_login(state: State<'_, Connections>) -> Result<CloudChallenge, String> {
    let origin = cloud_origin()?;
    let client = build_http_client()?;
    let response = client
        .post(format!("{origin}/api/workspaces/device/start"))
        .json(&serde_json::json!({ "client": "desktop" }))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "Cannot reach Nubols Cloud. Try again later.")?;
    if !response.status().is_success() {
        return Err("Cloud sign-in unavailable. Try again later.".into());
    }
    let challenge: serde_json::Value = response
        .json()
        .await
        .map_err(|_| "Cloud sign-in unavailable. Try again later.")?;
    let device_code = challenge["device_code"]
        .as_str()
        .filter(|value| !value.is_empty())
        .ok_or("Cloud sign-in unavailable. Try again later.")?
        .to_string();
    let user_code = challenge["user_code"]
        .as_str()
        .filter(|value| valid_user_code(value))
        .ok_or("Invalid device code.")?
        .to_string();
    let expires_in = challenge["expires_in"]
        .as_u64()
        .unwrap_or(300)
        .clamp(30, 600);
    let interval = challenge["interval"].as_u64().unwrap_or(3).clamp(2, 30);
    let login_id = super::random_token();
    state
        .0
        .lock()
        .map_err(|_| "Connection unavailable.")?
        .cloud
        .replace(CloudLogin {
            id: login_id.clone(),
            client,
            origin: origin.clone(),
            device_code,
            expires_at: Instant::now() + Duration::from_secs(expires_in),
        });
    Ok(CloudChallenge {
        login_id,
        user_code,
        verification_url: format!("{origin}/app#connect"),
        expires_in,
        interval,
    })
}

fn clear_cloud_login(state: &Connections, login_id: &str) {
    if let Ok(mut inner) = state.0.lock() {
        if inner.cloud.as_ref().is_some_and(|item| item.id == login_id) {
            inner.cloud = None;
        }
    }
}

#[tauri::command]
pub async fn poll_cloud_login(
    state: State<'_, Connections>,
    login_id: String,
) -> Result<CloudPoll, String> {
    let (client, origin, device_code) = {
        let mut inner = state.0.lock().map_err(|_| "Connection unavailable.")?;
        let Some(pending) = inner.cloud.as_ref().filter(|item| item.id == login_id) else {
            return Err("Cloud sign-in expired or was cancelled. Try again.".into());
        };
        if Instant::now() >= pending.expires_at {
            inner.cloud = None;
            return Err("Cloud sign-in expired. Try again.".into());
        }
        (
            pending.client.clone(),
            pending.origin.clone(),
            pending.device_code.clone(),
        )
    };
    let response = client
        .post(format!("{origin}/api/workspaces/device/token"))
        .json(&serde_json::json!({ "device_code": device_code }))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "Cannot reach Nubols Cloud. Try again later.")?;
    let status = response.status().as_u16();
    let data: serde_json::Value = response
        .json()
        .await
        .unwrap_or_else(|_| serde_json::Value::Null);
    if status == 429 {
        return Ok(CloudPoll::SlowDown);
    }
    if status == 400 && data["error"].as_str() == Some("authorization_pending") {
        return Ok(CloudPoll::Pending);
    }
    clear_cloud_login(&state, &login_id);
    if status != 200 {
        return Err("Cloud sign-in expired or was refused. Try again.".into());
    }
    let workspace = data["workspace_id"]
        .as_str()
        .filter(|value| valid_workspace_id(value))
        .ok_or("Cloud sign-in returned an invalid workspace.")?
        .to_string();
    let token = data["access_token"]
        .as_str()
        .filter(|value| {
            value.starts_with("nubols_device_") && value.bytes().all(|c| c.is_ascii_graphic())
        })
        .ok_or("Cloud sign-in returned an invalid token.")?
        .to_string();
    let base = cloud_runtime_base(&origin, &workspace)?;
    let connected = verify_and_activate(&state, client, base, token, None, workspace).await?;
    Ok(CloudPoll::Connected {
        id: connected.id,
        workspace: connected.workspace,
    })
}

#[tauri::command]
pub fn cancel_cloud_login(state: State<'_, Connections>, login_id: String) {
    clear_cloud_login(&state, &login_id);
}

impl Connections {
    fn disconnect(&self, id: &str) -> Result<(), String> {
        // Drop the tunnel and its cancellation senders outside the registry lock.
        let old = self
            .0
            .lock()
            .map_err(|_| "Connection unavailable.")?
            .active
            .remove(id);
        drop(old);
        Ok(())
    }

    pub fn close(&self) {
        let old = self.0.lock().ok().and_then(|mut inner| {
            inner.cloud = None;
            Some(std::mem::take(&mut inner.active))
        });
        drop(old);
    }
}

#[tauri::command]
pub fn disconnect_remote(state: State<'_, Connections>, id: String) -> Result<(), String> {
    state.disconnect(&id)
}

#[derive(Deserialize)]
pub struct Request {
    id: String,
    request: String,
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Frame {
    Start {
        status: u16,
        headers: HashMap<String, String>,
    },
    Data {
        bytes: String,
    },
    End,
}

fn endpoint(base: &str, path: &str) -> Result<Url, String> {
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains('\\')
        || path.chars().any(char::is_control)
    {
        return Err("Invalid API path.".into());
    }
    let url = Url::parse(&format!("{base}{path}")).map_err(|_| "Invalid runtime URL.")?;
    if !url.as_str().starts_with(&format!("{base}/")) {
        return Err("Invalid runtime URL.".into());
    }
    Ok(url)
}

fn cancel(state: &Connections, id: &str, request: &str) {
    if let Ok(mut inner) = state.0.lock() {
        if let Some(active) = inner.active.get_mut(id) {
            active.pending.remove(request);
        }
    }
}

#[tauri::command]
pub fn cancel_remote(state: State<'_, Connections>, id: String, request: String) {
    cancel(&state, &id, &request);
}

async fn forward(builder: reqwest::RequestBuilder, channel: Channel<Frame>) -> Result<(), String> {
    let mut response = builder
        .send()
        .await
        .map_err(|_| "Runtime request failed.")?;
    let headers = response
        .headers()
        .iter()
        .filter(|(k, _)| {
            matches!(
                k.as_str(),
                "content-type"
                    | "content-disposition"
                    | "etag"
                    | "last-modified"
                    | "retry-after"
                    | "cache-control"
                    | "content-length"
                    | "content-range"
                    | "accept-ranges"
            )
        })
        .filter_map(|(k, v)| Some((k.to_string(), v.to_str().ok()?.to_string())))
        .collect();
    channel
        .send(Frame::Start {
            status: response.status().as_u16(),
            headers,
        })
        .map_err(|_| "Window closed.")?;
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(|_| "Runtime disconnected.")?
    {
        channel
            .send(Frame::Data {
                bytes: STANDARD.encode(bytes),
            })
            .map_err(|_| "Window closed.")?;
    }
    channel
        .send(Frame::End)
        .map_err(|_| "Window closed.".into())
}

#[tauri::command]
pub async fn remote_request(
    state: State<'_, Connections>,
    input: Request,
    channel: Channel<Frame>,
) -> Result<(), String> {
    let (tx, rx) = oneshot::channel::<()>();
    let builder = {
        let mut inner = state.0.lock().map_err(|_| "Connection unavailable.")?;
        let active = inner
            .active
            .get_mut(&input.id)
            .ok_or("Connection closed.")?;
        let method = Method::from_bytes(input.method.as_bytes()).map_err(|_| "Invalid request.")?;
        if !matches!(
            method,
            Method::GET
                | Method::POST
                | Method::PUT
                | Method::PATCH
                | Method::DELETE
                | Method::HEAD
        ) {
            return Err("Invalid method.".into());
        }
        let mut builder = active
            .client
            .request(method, endpoint(&active.base, &input.path)?)
            .bearer_auth(&active.token);
        for (name, value) in input.headers {
            if matches!(
                name.as_str(),
                "content-type"
                    | "accept"
                    | "range"
                    | "if-match"
                    | "if-none-match"
                    | "last-event-id"
            ) {
                builder = builder.header(name, value);
            }
        }
        if let Some(body) = input.body {
            builder = builder.body(STANDARD.decode(body).map_err(|_| "Invalid body.")?);
        }
        active.pending.insert(input.request.clone(), tx);
        builder
    };
    let result =
        tokio::select! { _=rx=>Err("Cancelled".into()), result=forward(builder,channel)=>result };
    cancel(&state, &input.id, &input.request);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn disconnect_is_scoped_to_one_runtime() {
        let state = Connections::default();
        let mut pending = Vec::new();
        for id in ["one", "two"] {
            let (tx, rx) = oneshot::channel();
            pending.push(rx);
            state.0.lock().unwrap().active.insert(
                id.into(),
                Active {
                    client: Client::new(),
                    base: String::new(),
                    token: String::new(),
                    _tunnel: None,
                    pending: HashMap::from([("same".into(), tx)]),
                },
            );
        }
        state.disconnect("one").unwrap();
        assert_eq!(
            pending[0].try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        );
        assert_eq!(
            pending[1].try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        );
        state.close();
        assert_eq!(
            pending[1].try_recv(),
            Err(oneshot::error::TryRecvError::Closed)
        );
    }

    #[test]
    fn only_https_origins_and_relative_paths() {
        for value in [
            "http://host",
            "https://host/path",
            "https://user@host",
            "https://host?key=value",
        ] {
            assert!(origin(value).is_err());
        }
        let base = origin("https://example.org:8443/").unwrap();
        assert_eq!(
            endpoint(&base, "/chat/a?limit=1").unwrap().as_str(),
            "https://example.org:8443/chat/a?limit=1"
        );
        assert!(endpoint(&base, "//another.host").is_err());
        assert!(endpoint(&base, "https://another.host").is_err());
    }

    #[test]
    fn cloud_device_validation_and_runtime_paths() {
        assert!(valid_user_code("ABCD-EFGH"));
        assert!(valid_user_code("2345-6789"));
        for bad in [
            "",
            "ABCD-EFG",
            "ABCDEFGH",
            "abcd-efgh",
            "ABCD-EFG0",
            "ABCD-EFGI",
        ] {
            assert!(!valid_user_code(bad));
        }
        assert!(valid_workspace_id("ws_123-abc"));
        for bad in ["", "../other", "a/b", "a b"] {
            assert!(!valid_workspace_id(bad));
        }
        let base = cloud_runtime_base("https://nubols.com", "ws-1").unwrap();
        assert_eq!(base, "https://nubols.com/api/workspaces/ws-1/runtime");
        assert_eq!(
            endpoint(&base, "/chats?limit=10").unwrap().as_str(),
            "https://nubols.com/api/workspaces/ws-1/runtime/chats?limit=10"
        );
        assert!(endpoint(&base, "/../../other/runtime/chats").is_err());
    }
}
