//! Runtime credentials stay in the native client. Webview requests carry only
//! an opaque connection id and a relative API path.
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{Client, Method, Url};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, State};
use tokio::sync::oneshot;

struct Active {
    id: String,
    client: Client,
    base: String,
    token: String,
    _tunnel: Option<super::remote_ssh::Tunnel>,
    pending: HashMap<String, oneshot::Sender<()>>,
}
#[derive(Default)]
pub struct Connections(Mutex<Option<Active>>);

#[derive(Serialize)]
pub struct Connected {
    id: String,
    workspace: String,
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
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .no_proxy()
        .build()
        .map_err(|_| "Cannot start runtime client.")?;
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
        id: id.clone(),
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
        .replace(next);
    drop(previous);
    Ok(Connected { id, workspace })
}

impl Connections {
    pub fn close(&self) {
        let old = self.0.lock().ok().and_then(|mut slot| slot.take());
        drop(old);
    }
}

#[tauri::command]
pub fn disconnect_remote(state: State<'_, Connections>) {
    state.close();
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
    if let Ok(mut slot) = state.0.lock() {
        if let Some(active) = slot.as_mut().filter(|a| a.id == id) {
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
        let mut slot = state.0.lock().map_err(|_| "Connection unavailable.")?;
        let active = slot
            .as_mut()
            .filter(|a| a.id == input.id)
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
}
