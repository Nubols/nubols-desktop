//! Runtime credentials stay in the native client. Webview requests carry only
//! an opaque connection id and a relative API path.
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, Method, Response, Url};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, Manager, State};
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
    /// The active connection opened from the saved Cloud session, if any.
    cloud_id: Option<String>,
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
        // A connection that goes silent (dropped by a network change or sleep)
        // fails instead of hanging the request forever. Streams send a
        // heartbeat every 2 s, so only a dead connection is silent this long.
        .read_timeout(Duration::from_secs(60))
        // Retire idle connections before the server's keep-alive (75 s) does.
        .pool_idle_timeout(Duration::from_secs(30))
        // With HTTP/2 every request and stream shares one connection, so
        // opening a chat waits for no new handshakes. A dead one is noticed
        // by its missing ping replies instead of holding everything up.
        .http2_keep_alive_interval(Duration::from_secs(10))
        .http2_keep_alive_timeout(Duration::from_secs(10))
        .http2_keep_alive_while_idle(true)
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
    verify(state, client, base, token, tunnel, workspace)
        .await
        .map_err(|refused| refused.message)
}

/// Why a runtime was not activated; `status` is set when it answered with one.
struct Refused {
    message: String,
    status: Option<u16>,
}

impl From<&str> for Refused {
    fn from(message: &str) -> Self {
        Refused { message: message.into(), status: None }
    }
}

async fn verify(
    state: &State<'_, Connections>,
    client: Client,
    base: String,
    token: String,
    tunnel: Option<super::remote_ssh::Tunnel>,
    workspace: String,
) -> Result<Connected, Refused> {
    let response = client
        .get(format!("{base}/runtime/capabilities"))
        .bearer_auth(&token)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "Cannot reach runtime. Check the address and certificate.")?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        return Err(Refused {
            message: format!("Runtime refused the connection (HTTP {status})."),
            status: Some(status),
        });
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

/// The Cloud session kept across restarts: the approved device token, in the
/// list of connections the terminal and this app share (the local runtime
/// keeps it in a file only this user can read). Cloud refusing it (401, 403)
/// or the user disconnecting forgets it, for both.
#[derive(Serialize, Deserialize)]
struct SavedCloud {
    origin: String,
    workspace_id: String,
    token: String,
}

/// Where the app kept it before it shared the terminal's list.
fn old_cloud_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join("cloud.json"))
}

async fn shared_cloud(app: &tauri::AppHandle, method: Method, body: Option<serde_json::Value>) -> Result<Response, String> {
    let (origin, token) = super::local_runtime(app).await?;
    let client = build_http_client()?;
    let mut request = client
        .request(method, format!("{origin}/connections/cloud"))
        .bearer_auth(token)
        .timeout(Duration::from_secs(10));
    if let Some(body) = body {
        request = request.json(&body);
    }
    request.send().await.map_err(|_| "The local runtime did not answer.".to_string())
}

async fn load_cloud(app: &tauri::AppHandle) -> Option<SavedCloud> {
    let response = shared_cloud(app, Method::GET, None).await.ok()?;
    let data: serde_json::Value = response.json().await.ok()?;
    if let Ok(saved) = serde_json::from_value::<SavedCloud>(data["cloud"].clone()) {
        // Disconnected in the terminal: it keeps the sign-in but does not reconnect.
        return (data["cloud"]["auto_connect"] != false).then_some(saved);
    }
    // Kept by an earlier version of the app: share it, once.
    let old = old_cloud_file(app)?;
    let saved: SavedCloud = serde_json::from_slice(&fs::read(&old).ok()?).ok()?;
    if save_cloud(app, &saved).await.is_ok() {
        let _ = fs::remove_file(old);
    }
    Some(saved)
}

async fn save_cloud(app: &tauri::AppHandle, saved: &SavedCloud) -> Result<(), String> {
    let url = cloud_runtime_base(&saved.origin, &saved.workspace_id)?;
    let body = serde_json::json!({
        "origin": saved.origin,
        "workspace_id": saved.workspace_id,
        "token": saved.token,
        "url": url,
    });
    let response = shared_cloud(app, Method::PUT, Some(body)).await?;
    if response.status().is_success() {
        Ok(())
    } else {
        Err("Cannot save the Cloud session.".into())
    }
}

async fn clear_cloud(app: &tauri::AppHandle) {
    let _ = shared_cloud(app, Method::DELETE, None).await;
    if let Some(old) = old_cloud_file(app) {
        let _ = fs::remove_file(old);
    }
}

/// Ends the sign-in at Cloud too, which takes this computer off the account.
/// Without an answer this app still forgets it; the user can remove it there.
async fn leave_cloud(app: &tauri::AppHandle) {
    let (Some(saved), Ok(origin)) = (load_cloud(app).await, cloud_origin()) else {
        return;
    };
    if saved.origin != origin {
        return;
    }
    let Ok(client) = build_http_client() else {
        return;
    };
    let _ = client
        .post(format!("{origin}/api/workspaces/device/leave"))
        .bearer_auth(saved.token)
        .json(&serde_json::json!({}))
        .timeout(Duration::from_secs(5))
        .send()
        .await;
}

fn note_cloud(state: &Connections, id: &str) {
    if let Ok(mut inner) = state.0.lock() {
        inner.cloud_id = Some(id.to_string());
    }
}

/// Reconnects the saved Cloud session, if any. None when there is none, it
/// belongs to another Cloud, or Cloud refused it (then it is forgotten).
#[tauri::command]
pub async fn resume_cloud(
    app: tauri::AppHandle,
    state: State<'_, Connections>,
) -> Result<Option<Connected>, String> {
    let Some(saved) = load_cloud(&app).await else {
        return Ok(None);
    };
    let origin = cloud_origin()?;
    if saved.origin != origin {
        return Ok(None);
    }
    let base = cloud_runtime_base(&origin, &saved.workspace_id)?;
    let client = build_http_client()?;
    match verify(&state, client, base, saved.token, None, saved.workspace_id).await {
        Ok(connected) => {
            note_cloud(&state, &connected.id);
            Ok(Some(connected))
        }
        Err(Refused { status: Some(401 | 403), .. }) => {
            clear_cloud(&app).await;
            Ok(None)
        }
        Err(refused) => Err(refused.message),
    }
}

/// Shows this computer in the user's Cloud account, by its address in their own
/// Tailscale network, or takes it off (None). False without a Cloud sign-in.
#[tauri::command]
pub async fn share_computer(app: tauri::AppHandle, host: Option<String>, name: String) -> Result<bool, String> {
    let Some(saved) = load_cloud(&app).await else {
        return Ok(false);
    };
    let origin = cloud_origin()?;
    if saved.origin != origin {
        return Ok(false);
    }
    let response = build_http_client()?
        .post(format!("{origin}/api/workspaces/device/computer"))
        .bearer_auth(saved.token)
        .json(&serde_json::json!({ "host": host, "name": name }))
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| "Nubols Cloud did not answer.".to_string())?;
    if response.status().is_success() {
        Ok(true)
    } else {
        Err(format!("Nubols Cloud answered {}.", response.status().as_u16()))
    }
}

/// The Cloud account and workspace this app is logged into, as their owner knows them.
#[derive(Serialize, Deserialize)]
pub struct CloudAccount {
    name: String,
    email: String,
    workspace: String,
}

/// None without a Cloud sign-in, or from a Cloud that does not tell yet.
#[tauri::command]
pub async fn cloud_account(app: tauri::AppHandle) -> Result<Option<CloudAccount>, String> {
    let Some(saved) = load_cloud(&app).await else {
        return Ok(None);
    };
    let origin = cloud_origin()?;
    if saved.origin != origin {
        return Ok(None);
    }
    let response = build_http_client()?
        .get(format!("{origin}/api/workspaces/device/account"))
        .bearer_auth(saved.token)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|_| "Nubols Cloud did not answer.".to_string())?;
    if !response.status().is_success() {
        return Ok(None);
    }
    Ok(response.json().await.ok())
}

/// Whether Cloud has ended this app's sign-in, such as by its owner removing
/// this computer from their account. The app then forgets it. No answer, or any
/// other one, says nothing about the sign-in.
#[tauri::command]
pub async fn cloud_ended(app: tauri::AppHandle, state: State<'_, Connections>, id: String) -> Result<bool, String> {
    let Some(saved) = load_cloud(&app).await else {
        return Ok(false);
    };
    let origin = cloud_origin()?;
    if saved.origin != origin {
        return Ok(false);
    }
    let response = build_http_client()?
        .get(format!("{origin}/api/workspaces/device/account"))
        .bearer_auth(&saved.token)
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|_| "Nubols Cloud did not answer.".to_string())?;
    if response.status().as_u16() != 401 {
        return Ok(false);
    }
    // A new sign-in made meanwhile, here or in the terminal, is not this one.
    if load_cloud(&app).await.is_some_and(|now| now.token != saved.token) {
        return Ok(false);
    }
    clear_cloud(&app).await;
    if let Ok(mut inner) = state.0.lock() {
        if inner.cloud_id.as_deref() == Some(id.as_str()) {
            inner.cloud_id = None;
        }
    }
    let _ = state.disconnect(&id);
    Ok(true)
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
    app: tauri::AppHandle,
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
    let saved = SavedCloud {
        origin: origin.clone(),
        workspace_id: workspace.clone(),
        token: token.clone(),
    };
    let connected = verify_and_activate(&state, client, base, token, None, workspace).await?;
    note_cloud(&state, &connected.id);
    // Connected even if it cannot be kept; it then lasts until the app closes.
    if let Err(error) = save_cloud(&app, &saved).await {
        eprintln!("{error}");
    }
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
pub async fn disconnect_remote(
    app: tauri::AppHandle,
    state: State<'_, Connections>,
    id: String,
) -> Result<(), String> {
    // Disconnecting Cloud signs this app out of it, as in the TUI.
    let was_cloud = state
        .0
        .lock()
        .map(|mut inner| {
            let cloud = inner.cloud_id.as_deref() == Some(id.as_str());
            if cloud {
                inner.cloud_id = None;
            }
            cloud
        })
        .unwrap_or(false);
    if was_cloud {
        leave_cloud(&app).await;
        clear_cloud(&app).await;
    }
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
    Failed {
        error: String,
    },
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

async fn forward(builder: reqwest::RequestBuilder, channel: &Channel<Frame>) -> Result<(), String> {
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

/// Registers the request and returns; the answer, or its failure, arrives on
/// `channel`. The window cancels only after this has returned, so a cancel
/// always finds its request: one that came first was lost, and the stream then
/// stayed open and held one of the runtime's stream places for good.
#[tauri::command]
pub async fn remote_request(
    app: tauri::AppHandle,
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
    tauri::async_runtime::spawn(async move {
        let result = tokio::select! {
            _ = rx => Err("Cancelled".to_string()),
            result = forward(builder, &channel) => result,
        };
        if let Err(error) = result {
            let _ = channel.send(Frame::Failed { error });
        }
        cancel(&app.state::<Connections>(), &input.id, &input.request);
    });
    Ok(())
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
