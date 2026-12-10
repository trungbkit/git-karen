// AI provider access for commit messages and pull request texts (Claude, OpenAI or Gemini, with the user's own key).
// Keys live in the OS keychain (or, when it can't be used, in ai.json with owner-only permissions) and never cross
// into the renderer: it only learns where each one comes from. Anything not set in the app falls back to the environment, including the login shell's, since a GUI
// app doesn't inherit what ~/.zshrc exports. Requests go through the system curl, which brings proxy support
// (HTTPS_PROXY, NO_PROXY) with it.
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::integrations::secrets::{Keychain, SecretStore};
use crate::shell_env;

pub const DEFAULT_ANTHROPIC_MODEL: &str = "claude-haiku-5-5";
pub const DEFAULT_OPENAI_MODEL: &str = "gpt-6-luna";
pub const DEFAULT_GEMINI_MODEL: &str = "gemini-3.1-flash-lite";
const DEFAULT_ANTHROPIC_URL: &str = "https://api.anthropic.com";
const DEFAULT_OPENAI_URL: &str = "https://api.openai.com";
const DEFAULT_GEMINI_URL: &str = "https://generativelanguage.googleapis.com";
const DEFAULT_MAX_TOKENS: u32 = 500;

/// Credentials in priority order, each with the environment variables it falls back to.
const SECRETS: [(&str, &[&str]); 4] = [
    ("anthropicOauthToken", &["CLAUDE_CODE_OAUTH_TOKEN"]),
    ("anthropicApiKey", &["ANTHROPIC_API_KEY"]),
    ("openaiApiKey", &["OPENAI_API_KEY"]),
    ("geminiApiKey", &["GEMINI_API_KEY", "GOOGLE_API_KEY"]),
];
const PROXY_VARS: [&str; 6] = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AiSettings {
    /// "auto" (first provider with a credential: Anthropic, OpenAI, Gemini) or a provider name
    pub provider: String,
    /// Empty = the default (or the OPENAI_MODEL / GEMINI_MODEL environment variable)
    pub anthropic_model: String,
    pub openai_model: String,
    pub gemini_model: String,
    /// Empty = the public endpoint (or the *_BASE_URL environment variable); set to route through a gateway
    pub anthropic_base_url: String,
    pub openai_base_url: String,
    pub gemini_base_url: String,
    pub timeout_seconds: u32,
    /// Total attempts per request, including the first
    pub attempts: u32,
}

impl Default for AiSettings {
    fn default() -> Self {
        AiSettings {
            provider: "auto".into(),
            anthropic_model: String::new(),
            openai_model: String::new(),
            gemini_model: String::new(),
            anthropic_base_url: String::new(),
            openai_base_url: String::new(),
            gemini_base_url: String::new(),
            timeout_seconds: 30,
            attempts: 3,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
struct AiFile {
    settings: AiSettings,
    /// Keys kept in this file: those saved by versions before the keychain, until they move, and those the keychain
    /// refused to store
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    secrets: BTreeMap<String, String>,
    /// Names of the credentials stored in the keychain (never the keys), so only those entries are read
    #[serde(skip_serializing_if = "Vec::is_empty")]
    keychain: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SecretInfo {
    /// "keychain", "file" (saved in the app, but the keychain could not be used), "env", or None when the
    /// credential isn't available
    pub source: Option<&'static str>,
    /// Masked key ("…a1b2") or the environment variable it was read from
    pub hint: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ActiveProvider {
    pub provider: &'static str,
    pub model: String,
    pub credential: &'static str,
}

/// The outcome of checking one credential with a tiny request.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Verified {
    pub provider: &'static str,
    pub model: String,
    pub reply: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AiStatus {
    pub settings: AiSettings,
    pub secrets: BTreeMap<&'static str, SecretInfo>,
    pub active: Option<ActiveProvider>,
    /// Model used when the setting is empty, per provider
    pub default_models: BTreeMap<&'static str, String>,
}

// ------------------------------------------------------------- environment

/// A non-empty environment variable from this process, or else from the login shell.
#[cfg(not(test))]
async fn env_value(name: &str) -> Option<String> {
    if let Some(v) = std::env::var(name).ok().filter(|v| !v.trim().is_empty()) {
        return Some(v.trim().to_string());
    }
    shell_env::shell_env().await.get(name).map(|v| v.trim().to_string()).filter(|v| !v.is_empty())
}

/// Tests must not depend on the developer's keys or shell.
#[cfg(test)]
async fn env_value(_name: &str) -> Option<String> {
    None
}

/// Proxy variables exported only by the login shell, for other curl-based clients (hosting integrations).
pub(crate) async fn proxy_env() -> Vec<(String, String)> {
    shell_env::shell_vars(&PROXY_VARS).await
}

// ------------------------------------------------------------------- store

pub struct AiStore {
    file: PathBuf,
    data: AiFile,
    store: Arc<dyn SecretStore>,
    /// The keys in use, read from the keychain (or the file) the first time they're needed, by credential name
    loaded: Option<BTreeMap<String, (String, &'static str)>>,
}

fn mask(secret: &str) -> String {
    let tail: String = secret.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("…{tail}")
}

fn non_empty(s: &str) -> Option<String> {
    Some(s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Everything a request needs, resolved from settings, stored secrets and the environment.
#[derive(Clone, Debug)]
pub struct Resolved {
    provider: &'static str,
    credential: &'static str,
    secret: String,
    model: String,
    base_url: String,
    timeout_seconds: u32,
    attempts: u32,
    env: Vec<(String, String)>,
    /// Reasoning effort picked for one task (Claude only); None keeps thinking to a minimum
    effort: Option<&'static str>,
}

/// Effort levels Claude accepts in `output_config.effort`, lowest first.
const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

impl Resolved {
    /// The same request settings with another model (one picked for a single task); empty keeps the configured one.
    pub fn with_model(self, model: Option<String>) -> Self {
        match model.as_deref().and_then(non_empty) {
            Some(model) => Resolved { model, ..self },
            None => self,
        }
    }

    /// The same request settings with a reasoning effort picked for a single task; empty or unknown keeps the default.
    pub fn with_effort(self, effort: Option<String>) -> Self {
        let effort = effort.as_deref().map(str::trim).and_then(|e| EFFORTS.into_iter().find(|&k| k == e));
        Resolved { effort, ..self }
    }
}

impl AiStore {
    pub fn new(file: PathBuf) -> Self {
        Self::with_store(file, Arc::new(Keychain::AI))
    }

    pub fn with_store(file: PathBuf, store: Arc<dyn SecretStore>) -> Self {
        let data = std::fs::read_to_string(&file).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        AiStore { file, data, store, loaded: None }
    }

    fn save(&self) -> Result<(), String> {
        if let Some(dir) = self.file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let tmp = self.file.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_string_pretty(&self.data).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
        }
        std::fs::rename(&tmp, &self.file).map_err(|e| e.to_string())
    }

    /// Read the stored keys once: the keychain entries listed in the file, then the keys in the file itself, each
    /// moved into the keychain when it takes them. A key leaves the file only after the keychain has it, so no error
    /// loses one.
    fn load(&mut self) -> &BTreeMap<String, (String, &'static str)> {
        if self.loaded.is_none() {
            let mut keys = BTreeMap::new();
            for name in &self.data.keychain {
                // an entry that can't be read (keychain locked, access denied) is left listed for the next start
                if let Ok(Some(v)) = self.store.get(name) {
                    keys.insert(name.clone(), (v, "keychain"));
                }
            }
            let mut moved = false;
            for (name, v) in std::mem::take(&mut self.data.secrets) {
                if self.store.set(&name, &v).is_ok() {
                    if !self.data.keychain.contains(&name) {
                        self.data.keychain.push(name.clone());
                    }
                    keys.insert(name, (v, "keychain"));
                    moved = true;
                } else {
                    self.data.secrets.insert(name.clone(), v.clone());
                    keys.insert(name, (v, "file"));
                }
            }
            // if this save fails the file keeps the moved keys until the next save; moving them again is harmless
            if moved {
                let _ = self.save();
            }
            self.loaded = Some(keys);
        }
        self.loaded.as_ref().expect("loaded above")
    }

    /// Store one key: in the keychain, or in the file when the keychain refuses it.
    fn set_secret(&mut self, name: &str, value: String) {
        self.load();
        let source = if self.store.set(name, &value).is_ok() {
            self.data.secrets.remove(name);
            if !self.data.keychain.iter().any(|n| n == name) {
                self.data.keychain.push(name.into());
            }
            "keychain"
        } else {
            // an older key in the keychain must not come back on the next start
            if self.data.keychain.iter().any(|n| n == name) && self.store.delete(name).is_ok() {
                self.data.keychain.retain(|n| n != name);
            }
            self.data.secrets.insert(name.into(), value.clone());
            "file"
        };
        self.loaded.as_mut().expect("loaded above").insert(name.into(), (value, source));
    }

    /// Remove one key from wherever it is stored.
    fn clear_secret(&mut self, name: &str) -> Result<(), String> {
        self.load();
        self.loaded.as_mut().expect("loaded above").remove(name);
        self.data.secrets.remove(name);
        if self.data.keychain.iter().any(|n| n == name) {
            self.store.delete(name)?;
            self.data.keychain.retain(|n| n != name);
        }
        Ok(())
    }

    /// Merge a partial settings object, and set (string) or clear (null / empty) secrets.
    pub fn update(&mut self, settings: Option<Map<String, Value>>, secrets: Option<Map<String, Value>>) -> Result<(), String> {
        let secrets = secrets.unwrap_or_default();
        if let Some(name) = secrets.keys().find(|name| !SECRETS.iter().any(|(n, _)| n == name)) {
            return Err(format!("Unknown credential: {name}"));
        }
        if let Some(patch) = settings {
            let mut current = serde_json::to_value(&self.data.settings).map_err(|e| e.to_string())?;
            let obj = current.as_object_mut().expect("settings serialize to an object");
            for (k, v) in patch {
                if obj.contains_key(&k) {
                    obj.insert(k, v);
                }
            }
            let next: AiSettings = serde_json::from_value(current).map_err(|e| format!("Invalid AI settings: {e}"))?;
            if !["auto", "anthropic", "openai", "gemini"].contains(&next.provider.as_str()) {
                return Err(format!("Unknown AI provider: {}", next.provider));
            }
            self.data.settings = AiSettings { timeout_seconds: next.timeout_seconds.clamp(5, 600), attempts: next.attempts.clamp(1, 10), ..next };
        }
        let mut failed = None;
        for (name, value) in secrets {
            match value.as_str().and_then(non_empty) {
                Some(v) => self.set_secret(&name, v),
                None => {
                    if let Err(e) = self.clear_secret(&name) {
                        failed.get_or_insert(e);
                    }
                }
            }
        }
        self.save()?;
        failed.map_or(Ok(()), Err)
    }

    /// A snapshot that can be used without holding the store's lock. The first one reads the keychain.
    pub fn snapshot(&mut self) -> AiSnapshot {
        let secrets = self.load().clone();
        AiSnapshot { settings: self.data.settings.clone(), secrets }
    }
}

#[derive(Clone, Debug, Default)]
pub struct AiSnapshot {
    settings: AiSettings,
    /// Stored keys and where each one is kept ("keychain" or "file")
    secrets: BTreeMap<String, (String, &'static str)>,
}

impl AiSnapshot {
    async fn secret(&self, name: &str) -> Option<(String, &'static str, String)> {
        if let Some((v, source)) = self.secrets.get(name).and_then(|(v, src)| Some((non_empty(v)?, *src))) {
            return Some((v.clone(), source, mask(&v)));
        }
        let vars = SECRETS.iter().find(|(n, _)| *n == name).map(|(_, v)| *v).unwrap_or(&[]);
        for var in vars {
            if let Some(v) = env_value(var).await {
                return Some((v, "env", (*var).to_string()));
            }
        }
        None
    }

    async fn model(&self, provider: &str) -> String {
        let s = &self.settings;
        match provider {
            "anthropic" => non_empty(&s.anthropic_model).unwrap_or_else(|| DEFAULT_ANTHROPIC_MODEL.into()),
            "openai" => match non_empty(&s.openai_model) {
                Some(m) => m,
                None => env_value("OPENAI_MODEL").await.unwrap_or_else(|| DEFAULT_OPENAI_MODEL.into()),
            },
            _ => match non_empty(&s.gemini_model) {
                Some(m) => m,
                None => env_value("GEMINI_MODEL").await.unwrap_or_else(|| DEFAULT_GEMINI_MODEL.into()),
            },
        }
    }

    async fn base_url(&self, provider: &str) -> String {
        let s = &self.settings;
        let (setting, var, default) = match provider {
            "anthropic" => (&s.anthropic_base_url, "ANTHROPIC_BASE_URL", DEFAULT_ANTHROPIC_URL),
            "openai" => (&s.openai_base_url, "OPENAI_BASE_URL", DEFAULT_OPENAI_URL),
            _ => (&s.gemini_base_url, "GEMINI_BASE_URL", DEFAULT_GEMINI_URL),
        };
        match non_empty(setting) {
            Some(u) => u,
            None => env_value(var).await.unwrap_or_else(|| default.into()),
        }
    }

    /// The provider and credential requests will use. Anthropic prefers the OAuth token over the API key.
    async fn pick(&self) -> Result<(&'static str, &'static str), String> {
        let candidates: &[(&'static str, &'static str)] = &[
            ("anthropic", "anthropicOauthToken"),
            ("anthropic", "anthropicApiKey"),
            ("openai", "openaiApiKey"),
            ("gemini", "geminiApiKey"),
        ];
        let wanted = self.settings.provider.as_str();
        for (provider, credential) in candidates {
            if (wanted == "auto" || wanted == *provider) && self.secret(credential).await.is_some() {
                return Ok((provider, credential));
            }
        }
        Err(match wanted {
            "auto" => "No AI credentials found. Add an API key in Preferences > AI, or set ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY.".into(),
            p => format!("No credential for {p}. Add one in Preferences > AI."),
        })
    }

    pub async fn status(&self) -> AiStatus {
        let mut secrets = BTreeMap::new();
        for (name, _) in SECRETS {
            let found = self.secret(name).await;
            secrets.insert(name, SecretInfo { source: found.as_ref().map(|f| f.1), hint: found.map(|f| f.2) });
        }
        let active = match self.pick().await {
            Ok((provider, credential)) => Some(ActiveProvider { provider, model: self.model(provider).await, credential }),
            Err(_) => None,
        };
        let mut default_models = BTreeMap::new();
        let unset = AiSnapshot::default();
        for p in ["anthropic", "openai", "gemini"] {
            default_models.insert(p, unset.model(p).await);
        }
        AiStatus { settings: self.settings.clone(), secrets, active, default_models }
    }

    pub async fn resolve(&self) -> Result<Resolved, String> {
        let (provider, credential) = self.pick().await?;
        let (secret, _, _) = self.secret(credential).await.ok_or("Credential disappeared")?;
        Ok(self.resolve_with(provider, credential, secret).await)
    }

    async fn resolve_with(&self, provider: &'static str, credential: &'static str, secret: String) -> Resolved {
        Resolved {
            provider,
            credential,
            secret,
            model: self.model(provider).await,
            base_url: self.base_url(provider).await,
            timeout_seconds: self.settings.timeout_seconds,
            attempts: self.settings.attempts.max(1),
            // a proxy configured only in the login shell still has to reach curl
            env: proxy_env().await,
            effort: None,
        }
    }

    /// One credential, whatever the provider setting: the typed `secret` when given (nothing is saved), else the
    /// stored or environment one.
    async fn resolve_credential(&self, credential: &str, secret: Option<String>) -> Result<Resolved, String> {
        let provider = provider_of(credential).ok_or_else(|| format!("Unknown credential: {credential}"))?;
        let credential = SECRETS.iter().map(|(n, _)| *n).find(|n| *n == credential).expect("provider_of knows it");
        let secret = match secret.as_deref().and_then(non_empty) {
            Some(s) => s,
            None => self.secret(credential).await.map(|f| f.0).ok_or_else(|| "Enter a key first.".to_string())?,
        };
        Ok(self.resolve_with(provider, credential, secret).await)
    }

    /// Send a tiny request with one credential, so a key can be checked before it is saved.
    pub async fn verify(&self, credential: &str, secret: Option<String>) -> Result<Verified, String> {
        let r = self.resolve_credential(credential, secret).await?;
        let reply = complete(&r, "Reply with the single word OK.", Some(16)).await?;
        Ok(Verified { provider: r.provider, model: r.model, reply: reply.trim().chars().take(60).collect() })
    }
}

fn provider_of(credential: &str) -> Option<&'static str> {
    match credential {
        "anthropicOauthToken" | "anthropicApiKey" => Some("anthropic"),
        "openaiApiKey" => Some("openai"),
        "geminiApiKey" => Some("gemini"),
        _ => None,
    }
}

// --------------------------------------------------------------- transport

#[derive(Debug)]
struct HttpError {
    message: String,
    retryable: bool,
    retry_after: Option<f64>,
}

fn join_url(base: &str, path: &str) -> String {
    format!("{}{path}", base.trim_end_matches('/'))
}

fn host_of(url: &str) -> &str {
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or(url);
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    host.rsplit_once('@').map(|(_, h)| h).unwrap_or(host)
}

/// Quote a value for a curl config file.
fn curl_quote(v: &str) -> String {
    let clean: String = v.chars().filter(|c| *c != '\r' && *c != '\n').collect();
    format!("\"{}\"", clean.replace('\\', "\\\\").replace('"', "\\\""))
}

fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn base_url_setting(host: &str) -> &'static str {
    if host.contains("openai") {
        "OpenAI base URL"
    } else if host.contains("googleapis") {
        "Gemini base URL"
    } else {
        "Anthropic base URL"
    }
}

/// Turn a curl failure into something actionable: a bare "Could not resolve host" says nothing about the usual
/// causes (no connectivity, a VPN that is down, a proxy-only network).
fn network_error(code: i32, stderr: &str, host: &str, timeout: u32) -> HttpError {
    let (message, retryable) = match code {
        5 => (format!("Cannot resolve the proxy for {host}. Check HTTPS_PROXY."), true),
        6 => (
            format!(
                "Cannot resolve {host}. Check your internet connection, VPN or DNS. Behind a corporate proxy? Set HTTPS_PROXY. Using a gateway? Set the {} in Preferences > AI.",
                base_url_setting(host)
            ),
            true,
        ),
        7 => (format!("Could not connect to {host}. A firewall or proxy may be blocking it."), true),
        28 => (format!("The request to {host} timed out after {timeout}s. Raise the timeout in Preferences > AI if the network is just slow."), true),
        35 | 52 | 55 | 56 => (format!("The connection to {host} was dropped ({}).", stderr.trim()), true),
        60 | 77 => (format!("TLS certificate problem talking to {host}: {}. A TLS-inspecting proxy may be in the way.", stderr.trim()), false),
        _ => (format!("curl failed (exit {code}): {}", stderr.trim()), false),
    };
    HttpError { message, retryable, retry_after: None }
}

fn retry_after(headers: &str) -> Option<f64> {
    // after redirects or a proxy CONNECT there are several header blocks; the last one is the response's
    headers
        .lines()
        .rev()
        .filter_map(|l| l.split_once(':'))
        .filter(|(k, _)| k.trim().eq_ignore_ascii_case("retry-after"))
        .find_map(|(_, v)| v.trim().parse::<f64>().ok())
}

/// Interpret curl's stdout (body, then the status code on the last line, from --write-out).
fn parse_response(stdout: &str, headers: &str) -> Result<Value, HttpError> {
    let (body, code) = stdout.rsplit_once('\n').unwrap_or(("", stdout));
    let status: u16 = code.trim().parse().unwrap_or(0);
    let parsed: Option<Value> = serde_json::from_str(body).ok();
    if (200..300).contains(&status) {
        return parsed.ok_or_else(|| HttpError { message: "Unexpected non-JSON response from the AI provider".into(), retryable: false, retry_after: None });
    }
    // some errors carry an uninformative message (just "Error"), so always include the status and error type
    let p = parsed.unwrap_or(Value::Null);
    let detail = p["error"]["message"].as_str().or(p["message"].as_str()).or(p[0]["error"]["message"].as_str());
    let kind = p["error"]["type"].as_str().or(p["error"]["status"].as_str());
    let mut message = format!("API error (HTTP {status}{})", kind.map(|k| format!(", {k}")).unwrap_or_default());
    if let Some(d) = detail {
        message.push_str(&format!(": {d}"));
    } else if status == 0 {
        message = "No response from the AI provider".into();
    }
    let retryable = status == 0 || status == 408 || status == 429 || (500..600).contains(&status);
    Err(HttpError { message, retryable, retry_after: retry_after(headers) })
}

async fn post_once(url: &str, headers: &[(&str, String)], body: &Value, r: &Resolved) -> Result<Value, HttpError> {
    let fail = |message: String| HttpError { message, retryable: false, retry_after: None };
    let dir = tempfile::Builder::new().prefix("karen-ai-").tempdir().map_err(|e| fail(e.to_string()))?;
    let body_file = dir.path().join("body.json");
    let header_file = dir.path().join("headers");
    tokio::fs::write(&body_file, body.to_string()).await.map_err(|e| fail(e.to_string()))?;

    // credentials go through stdin, never the command line where `ps` would show them
    let mut config = format!("url = {}\n", curl_quote(url));
    for (k, v) in headers {
        config.push_str(&format!("header = {}\n", curl_quote(&format!("{k}: {v}"))));
    }
    config.push_str(&format!("data-binary = {}\n", curl_quote(&format!("@{}", body_file.to_string_lossy()))));
    config.push_str(&format!("dump-header = {}\n", curl_quote(&header_file.to_string_lossy())));

    let timeout = r.timeout_seconds.max(1);
    let mut cmd = Command::new("curl");
    cmd.args(["--silent", "--show-error", "--config", "-", "--write-out", "\n%{http_code}"])
        .args(["--max-time", &timeout.to_string(), "--connect-timeout", &timeout.min(15).to_string()])
        .envs(r.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| fail(format!("AI requests need curl on PATH: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(config.as_bytes()).await;
        let _ = stdin.shutdown().await;
    }
    let out = child.wait_with_output().await.map_err(|e| fail(e.to_string()))?;
    let code = out.status.code().unwrap_or(-1);
    if code != 0 {
        return Err(network_error(code, &String::from_utf8_lossy(&out.stderr), host_of(url), timeout));
    }
    let headers_text = tokio::fs::read_to_string(&header_file).await.unwrap_or_default();
    parse_response(&String::from_utf8_lossy(&out.stdout), &headers_text)
}

/// POST with retries on transient failures (DNS and connection errors, timeouts, 408, 429 and 5xx) with
/// exponential backoff, honouring Retry-After. Auth and validation errors fail immediately.
async fn post_json(url: &str, headers: &[(&str, String)], body: &Value, r: &Resolved) -> Result<Value, String> {
    let mut attempt = 1;
    loop {
        match post_once(url, headers, body, r).await {
            Ok(v) => return Ok(v),
            Err(e) if attempt < r.attempts && e.retryable => {
                let wait = e.retry_after.map(|s| s.clamp(0.0, 60.0)).unwrap_or(0.5 * 2f64.powi(attempt as i32 - 1));
                tokio::time::sleep(Duration::from_secs_f64(wait)).await;
                attempt += 1;
            }
            Err(e) => return Err(e.message),
        }
    }
}

/// Seconds a reply of `max_tokens` may take to write, at a conservative 40 tokens per second.
fn timeout_for(timeout_seconds: u32, max_tokens: u32) -> u32 {
    timeout_seconds.max(max_tokens / 40)
}

/// Keep Claude from thinking (or thinking much), since thinking can spend the whole budget before any text is
/// written and these tasks don't need it. Newer models reject `{"type":"disabled"}`: Sonnet 5.5 turns thinking
/// off with `between_tools`, while Opus 5.5 and Fable/Mythos always think, so those get the lowest effort instead.
fn apply_thinking_off(body: &mut Value, model: &str) {
    let m = model.to_ascii_lowercase();
    if m.contains("sonnet-5-5") {
        body["thinking"] = json!({ "type": "between_tools" });
    } else if m.contains("opus-5-5") || m.contains("fable") || m.contains("mythos") {
        body["output_config"] = json!({ "effort": "low" });
    } else {
        body["thinking"] = json!({ "type": "disabled" });
    }
}

/// Claude models that take `output_config.effort` with adaptive thinking (Claude 4.6 and later).
fn supports_effort(model: &str) -> bool {
    let m = model.to_ascii_lowercase();
    ["fable", "mythos", "opus-5", "sonnet-5", "haiku-5", "opus-4-6", "opus-4-7", "opus-4-8", "sonnet-4-6"]
        .iter()
        .any(|k| m.contains(k))
}

/// The effort Claude is asked for, when the model takes one: the 4.6 models stop at `high` below `max`.
fn effort_for(model: &str, effort: Option<&'static str>) -> Option<&'static str> {
    let e = effort.filter(|_| supports_effort(model))?;
    let m = model.to_ascii_lowercase();
    Some(if e == "xhigh" && m.contains("4-6") { "high" } else { e })
}

/// Thinking counts against `max_tokens`, so a picked effort gets room to think on top of the reply.
fn thinking_room(effort: &str) -> u32 {
    match effort {
        "low" => 4_000,
        "medium" => 8_000,
        "high" => 16_000,
        "xhigh" => 24_000,
        _ => 32_000,
    }
}

/// Let Claude think adaptively at the picked effort.
fn apply_effort(body: &mut Value, effort: &str) {
    body["thinking"] = json!({ "type": "adaptive" });
    body["output_config"] = json!({ "effort": effort });
}

/// Longest reply a plain request asks for; longer ones stream (see `stream`).
const MAX_REPLY_TOKENS: u32 = 8192;
/// Longest reply a streamed request asks for: a whole conflict across many files.
const MAX_STREAM_REPLY_TOKENS: u32 = 32_000;

/// One provider request, ready to send.
struct Request {
    url: String,
    headers: Vec<(&'static str, String)>,
    body: Value,
    /// `r` with a timeout long enough for the reply
    resolved: Resolved,
}

/// The URL, headers and body for `prompt`, as a plain or a streamed (server-sent events) request.
fn build_request(r: &Resolved, prompt: &str, max_tokens: Option<u32>, stream: bool) -> Request {
    let cap = if stream { MAX_STREAM_REPLY_TOKENS } else { MAX_REPLY_TOKENS };
    let reply_tokens = max_tokens.unwrap_or(DEFAULT_MAX_TOKENS).clamp(16, cap);
    let effort = if r.provider == "anthropic" { effort_for(&r.model, r.effort) } else { None };
    let max_tokens = reply_tokens + effort.map_or(0, thinking_room);
    // long replies (reviews, conflict resolutions) outlast a timeout sized for commit messages
    let resolved = Resolved { timeout_seconds: timeout_for(r.timeout_seconds, max_tokens), ..r.clone() };
    let (url, headers, mut body) = match r.provider {
        "anthropic" => {
            let oauth = r.credential == "anthropicOauthToken";
            let mut body = json!({
                "model": r.model,
                "max_tokens": max_tokens,
                "messages": [{ "role": "user", "content": prompt }],
            });
            match effort {
                Some(e) => apply_effort(&mut body, e),
                None => apply_thinking_off(&mut body, &r.model),
            }
            let mut headers = vec![("Content-Type", "application/json".to_string()), ("anthropic-version", "2023-06-01".to_string())];
            if oauth {
                // subscription OAuth tokens are scoped to Claude Code; without this system prompt the API rejects them
                body["system"] = json!("You are Claude Code, Anthropic's official CLI for Claude.");
                headers.push(("Authorization", format!("Bearer {}", r.secret)));
                headers.push(("anthropic-beta", "oauth-2025-04-20".into()));
            } else {
                headers.push(("x-api-key", r.secret.clone()));
            }
            (join_url(&r.base_url, "/v1/messages"), headers, body)
        }
        "openai" => {
            let body = json!({
                "model": r.model,
                "max_completion_tokens": max_tokens,
                "messages": [{ "role": "user", "content": prompt }],
            });
            let headers = vec![("Content-Type", "application/json".to_string()), ("Authorization", format!("Bearer {}", r.secret))];
            (join_url(&r.base_url, "/v1/chat/completions"), headers, body)
        }
        _ => {
            let body = json!({
                "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
                "generationConfig": { "maxOutputTokens": max_tokens },
            });
            // the key goes in a header, not the query string, so it never lands in logs
            let headers = vec![("Content-Type", "application/json".to_string()), ("x-goog-api-key", r.secret.clone())];
            let method = if stream { "streamGenerateContent?alt=sse" } else { "generateContent" };
            (join_url(&r.base_url, &format!("/v1beta/models/{}:{method}", percent_encode(&r.model))), headers, body)
        }
    };
    if stream && r.provider != "gemini" {
        body["stream"] = json!(true);
    }
    Request { url, headers, body, resolved }
}

/// The reply text of a whole (not streamed) response.
fn reply_text(provider: &str, res: &Value) -> String {
    match provider {
        // newer models may lead with thinking blocks, so collect every text block
        "anthropic" => res["content"]
            .as_array()
            .map(|blocks| blocks.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect())
            .unwrap_or_default(),
        "openai" => res["choices"][0]["message"]["content"].as_str().unwrap_or_default().to_string(),
        _ => res["candidates"][0]["content"]["parts"]
            .as_array()
            .map(|parts| parts.iter().filter_map(|p| p["text"].as_str()).collect())
            .unwrap_or_default(),
    }
}

/// Send one prompt to the resolved provider and return the text of the reply.
pub async fn complete(r: &Resolved, prompt: &str, max_tokens: Option<u32>) -> Result<String, String> {
    let req = build_request(r, prompt, max_tokens, false);
    let res = post_json(&req.url, &req.headers, &req.body, &req.resolved).await?;
    Ok(reply_text(r.provider, &res))
}

// --------------------------------------------------------------- streaming

/// The error message of a stream stopped with `cancel` (the renderer checks for it).
pub const CANCELLED: &str = "Cancelled";

/// What a streamed request reports while it runs.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum StreamEvent {
    /// Connection progress, retries and warnings, for the log
    Status { text: String },
    /// Reasoning the model shares while it works (Claude's thinking, Gemini's thoughts)
    Thinking { text: String },
    /// The next piece of the reply
    Text { text: String },
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreamReply {
    pub text: String,
    /// The reply stopped at the token limit, so its end is missing
    pub truncated: bool,
}

/// What one server-sent event carries.
#[derive(Debug, PartialEq)]
enum Delta {
    Text(String),
    Thinking(String),
    /// The reply hit the token limit
    Truncated,
    /// An error event inside an accepted stream
    Error { message: String, retryable: bool },
}

/// Read one event's `data` for `provider`.
fn parse_event(provider: &str, data: &str) -> Vec<Delta> {
    let Ok(v) = serde_json::from_str::<Value>(data) else { return vec![] };
    let mut out = Vec::new();
    if let Some(e) = v.get("error").filter(|e| !e.is_null()) {
        let kind = e["type"].as_str().or(e["status"].as_str()).unwrap_or("error");
        let message = e["message"].as_str().unwrap_or("The AI provider reported an error");
        let retryable = ["overloaded_error", "api_error", "rate_limit_error", "server_error", "UNAVAILABLE", "INTERNAL", "RESOURCE_EXHAUSTED"].contains(&kind);
        out.push(Delta::Error { message: format!("API error ({kind}): {message}"), retryable });
        return out;
    }
    let push_text = |out: &mut Vec<Delta>, t: Option<&str>, thinking: bool| {
        if let Some(t) = t.filter(|t| !t.is_empty()) {
            out.push(if thinking { Delta::Thinking(t.into()) } else { Delta::Text(t.into()) });
        }
    };
    match provider {
        "anthropic" => match v["type"].as_str() {
            Some("content_block_delta") => {
                let d = &v["delta"];
                match d["type"].as_str() {
                    Some("text_delta") => push_text(&mut out, d["text"].as_str(), false),
                    Some("thinking_delta") => push_text(&mut out, d["thinking"].as_str(), true),
                    _ => {}
                }
            }
            Some("message_delta") if v["delta"]["stop_reason"] == "max_tokens" => out.push(Delta::Truncated),
            _ => {}
        },
        "openai" => {
            let c = &v["choices"][0];
            push_text(&mut out, c["delta"]["reasoning_content"].as_str().or(c["delta"]["reasoning"].as_str()), true);
            push_text(&mut out, c["delta"]["content"].as_str(), false);
            if c["finish_reason"] == "length" {
                out.push(Delta::Truncated);
            }
        }
        _ => {
            let c = &v["candidates"][0];
            for p in c["content"]["parts"].as_array().into_iter().flatten() {
                push_text(&mut out, p["text"].as_str(), p["thought"] == true);
            }
            if c["finishReason"] == "MAX_TOKENS" {
                out.push(Delta::Truncated);
            }
        }
    }
    out
}

/// Where one streamed attempt got to.
#[derive(Default)]
struct StreamState {
    text: String,
    truncated: bool,
    /// Something reached the renderer, so a retry would repeat it
    emitted: bool,
}

type Sink<'a> = &'a (dyn Fn(StreamEvent) + Send + Sync);

impl StreamState {
    fn apply(&mut self, delta: Delta, sink: Sink) -> Result<(), HttpError> {
        match delta {
            Delta::Text(t) => {
                self.text.push_str(&t);
                self.emitted = true;
                sink(StreamEvent::Text { text: t });
            }
            Delta::Thinking(t) => {
                self.emitted = true;
                sink(StreamEvent::Thinking { text: t });
            }
            Delta::Truncated => self.truncated = true,
            Delta::Error { message, retryable } => return Err(HttpError { message, retryable, retry_after: None }),
        }
        Ok(())
    }
}

/// One streamed request through curl: the response headers come first on stdout (`--include`), then the events.
async fn stream_once(req: &Request, sink: Sink<'_>, st: &mut StreamState) -> Result<(), HttpError> {
    use tokio::io::AsyncBufReadExt;
    let r = &req.resolved;
    let fail = |message: String| HttpError { message, retryable: false, retry_after: None };
    let dir = tempfile::Builder::new().prefix("karen-ai-").tempdir().map_err(|e| fail(e.to_string()))?;
    let body_file = dir.path().join("body.json");
    tokio::fs::write(&body_file, req.body.to_string()).await.map_err(|e| fail(e.to_string()))?;

    // credentials go through stdin, never the command line where `ps` would show them
    let mut config = format!("url = {}\n", curl_quote(&req.url));
    for (k, v) in &req.headers {
        config.push_str(&format!("header = {}\n", curl_quote(&format!("{k}: {v}"))));
    }
    config.push_str(&format!("data-binary = {}\n", curl_quote(&format!("@{}", body_file.to_string_lossy()))));

    let timeout = r.timeout_seconds.max(1);
    let host = host_of(&req.url).to_string();
    let mut cmd = Command::new("curl");
    cmd.args(["--silent", "--show-error", "--no-buffer", "--include", "--config", "-"])
        .args(["--max-time", &timeout.to_string(), "--connect-timeout", &timeout.min(15).to_string()])
        .envs(r.env.iter().map(|(k, v)| (k.as_str(), v.as_str())))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| fail(format!("AI requests need curl on PATH: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(config.as_bytes()).await;
        let _ = stdin.shutdown().await;
    }
    let mut stdout = tokio::io::BufReader::new(child.stdout.take().ok_or_else(|| fail("No output from curl".into()))?);

    let mut status: u16 = 0;
    let mut headers = String::new();
    let mut in_headers = false;
    let mut body_started = false;
    // the body of a refused request, or of a gateway that answered with one JSON document instead of events
    let mut raw = String::new();
    let mut data: Vec<String> = Vec::new();
    let mut events = 0usize;
    let mut buf = Vec::new();
    let mut failure: Option<HttpError> = None;
    loop {
        buf.clear();
        if stdout.read_until(b'\n', &mut buf).await.map_err(|e| fail(e.to_string()))? == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&buf);
        let line = line.trim_end_matches(['\r', '\n']);
        // a proxy's CONNECT reply and 1xx responses come before the real headers
        if !body_started && line.starts_with("HTTP/") {
            status = line.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
            headers.clear();
            in_headers = true;
            continue;
        }
        if in_headers {
            if line.is_empty() {
                in_headers = false;
                // a proxy's CONNECT reply has no headers of its own
                if (200..300).contains(&status) && !headers.is_empty() {
                    sink(StreamEvent::Status { text: format!("Connected to {host}; waiting for the model") });
                }
            } else {
                headers.push_str(line);
                headers.push_str("\r\n");
            }
            continue;
        }
        if !line.is_empty() {
            body_started = true;
        }
        if !(200..300).contains(&status) {
            raw.push_str(line);
            raw.push('\n');
            continue;
        }
        if let Some(d) = line.strip_prefix("data:") {
            data.push(d.strip_prefix(' ').unwrap_or(d).to_string());
        } else if line.is_empty() {
            if !data.is_empty() {
                events += 1;
                for delta in parse_event(r.provider, &data.join("\n")) {
                    if let Err(e) = st.apply(delta, sink) {
                        failure.get_or_insert(e);
                    }
                }
                data.clear();
            }
        } else if !line.starts_with(':') && !line.starts_with("event:") && !line.starts_with("id:") && !line.starts_with("retry:") {
            raw.push_str(line);
            raw.push('\n');
        }
        if failure.is_some() {
            break;
        }
    }
    if let Some(e) = failure {
        return Err(e);
    }
    if !data.is_empty() {
        events += 1;
        for delta in parse_event(r.provider, &data.join("\n")) {
            st.apply(delta, sink)?;
        }
    }
    let out = child.wait_with_output().await.map_err(|e| fail(e.to_string()))?;
    let code = out.status.code().unwrap_or(-1);
    if code != 0 {
        return Err(network_error(code, &String::from_utf8_lossy(&out.stderr), &host, timeout));
    }
    if !(200..300).contains(&status) {
        return Err(parse_response(&format!("{}\n{status}", raw.trim_end()), &headers).unwrap_err());
    }
    if events == 0 {
        // the endpoint ignored `stream` and sent the whole reply at once
        let whole = parse_response(&format!("{}\n{status}", raw.trim_end()), &headers)?;
        let text = reply_text(r.provider, &whole);
        st.apply(Delta::Text(text), sink)?;
    }
    Ok(())
}

/// Send one prompt and pass the reply to `sink` as it is written. Transient failures before anything arrived are
/// retried like `complete`; after that a retry would repeat the text already shown, so the error is returned.
pub async fn stream(r: &Resolved, prompt: &str, max_tokens: Option<u32>, sink: Sink<'_>) -> Result<StreamReply, String> {
    let req = build_request(r, prompt, max_tokens, true);
    let attempts = req.resolved.attempts;
    let mut attempt = 1;
    loop {
        let mut st = StreamState::default();
        match stream_once(&req, sink, &mut st).await {
            Ok(()) => return Ok(StreamReply { text: st.text, truncated: st.truncated }),
            Err(e) if attempt < attempts && e.retryable && !st.emitted => {
                let wait = e.retry_after.map(|s| s.clamp(0.0, 60.0)).unwrap_or(0.5 * 2f64.powi(attempt as i32 - 1));
                sink(StreamEvent::Status { text: format!("{} Retrying in {wait:.0}s (attempt {} of {attempts}).", e.message, attempt + 1) });
                tokio::time::sleep(Duration::from_secs_f64(wait)).await;
                attempt += 1;
            }
            Err(e) => return Err(e.message),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use crate::integrations::secrets::MemoryStore;

    fn snapshot(provider: &str, secrets: &[(&str, &str)]) -> AiSnapshot {
        AiSnapshot {
            settings: AiSettings { provider: provider.into(), ..Default::default() },
            secrets: secrets.iter().map(|(k, v)| (k.to_string(), (v.to_string(), "keychain"))).collect(),
        }
    }

    /// A keychain that refuses everything (Linux without a Secret Service, a locked keychain).
    struct BrokenStore;
    impl SecretStore for BrokenStore {
        fn get(&self, _: &str) -> Result<Option<String>, String> {
            Err("no keychain".into())
        }
        fn set(&self, _: &str, _: &str) -> Result<(), String> {
            Err("no keychain".into())
        }
        fn delete(&self, _: &str) -> Result<(), String> {
            Err("no keychain".into())
        }
    }

    fn memory() -> Arc<MemoryStore> {
        Arc::new(MemoryStore::default())
    }

    fn file_text(dir: &tempfile::TempDir) -> String {
        std::fs::read_to_string(dir.path().join("ai.json")).unwrap()
    }

    #[tokio::test]
    async fn picks_providers_in_priority_order() {
        let s = snapshot("auto", &[("geminiApiKey", "g"), ("openaiApiKey", "o"), ("anthropicApiKey", "a"), ("anthropicOauthToken", "t")]);
        assert_eq!(s.pick().await.unwrap(), ("anthropic", "anthropicOauthToken"));
        let s = snapshot("auto", &[("geminiApiKey", "g"), ("openaiApiKey", "o")]);
        assert_eq!(s.pick().await.unwrap(), ("openai", "openaiApiKey"));
        let s = snapshot("gemini", &[("geminiApiKey", "g"), ("openaiApiKey", "o")]);
        assert_eq!(s.pick().await.unwrap(), ("gemini", "geminiApiKey"));
    }

    #[tokio::test]
    async fn status_masks_stored_keys() {
        let s = snapshot("openai", &[("openaiApiKey", "sk-secret-1234")]);
        let status = s.status().await;
        let info = &status.secrets["openaiApiKey"];
        assert_eq!(info.source, Some("keychain"));
        assert_eq!(info.hint.as_deref(), Some("…1234"));
        assert!(!serde_json::to_string(&status).unwrap().contains("sk-secret"));
        assert_eq!(status.active.unwrap().provider, "openai");
    }

    #[test]
    fn update_merges_settings_and_keeps_keys_in_the_keychain() {
        let dir = tempfile::tempdir().unwrap();
        let keys = memory();
        let mut store = AiStore::with_store(dir.path().join("ai.json"), keys.clone());
        let settings = json!({ "provider": "openai", "openaiModel": "m", "timeoutSeconds": 1, "bogus": 1 });
        store.update(settings.as_object().cloned(), json!({ "openaiApiKey": " k " }).as_object().cloned()).unwrap();
        assert_eq!(store.data.settings.provider, "openai");
        assert_eq!(store.data.settings.openai_model, "m");
        assert_eq!(store.data.settings.timeout_seconds, 5);
        assert_eq!(keys.get("openaiApiKey").unwrap().as_deref(), Some("k"));
        assert!(!file_text(&dir).contains("\"k\""), "the key must not reach ai.json");

        let mut reloaded = AiStore::with_store(dir.path().join("ai.json"), keys.clone());
        assert_eq!(reloaded.snapshot().secrets["openaiApiKey"], ("k".to_string(), "keychain"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir.path().join("ai.json")).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }

        store.update(None, json!({ "openaiApiKey": null }).as_object().cloned()).unwrap();
        assert!(store.snapshot().secrets.is_empty());
        assert_eq!(keys.get("openaiApiKey").unwrap(), None);
        assert!(store.data.keychain.is_empty());
        assert!(store.update(json!({ "provider": "x" }).as_object().cloned(), None).is_err());
        assert!(store.update(None, json!({ "nope": "k" }).as_object().cloned()).is_err());
    }

    #[test]
    fn moves_keys_from_an_older_file_into_the_keychain() {
        let dir = tempfile::tempdir().unwrap();
        let old = json!({ "settings": { "provider": "gemini" }, "secrets": { "geminiApiKey": "g-old", "openaiApiKey": "o-old" } });
        std::fs::write(dir.path().join("ai.json"), old.to_string()).unwrap();
        let keys = memory();
        let mut store = AiStore::with_store(dir.path().join("ai.json"), keys.clone());
        let snap = store.snapshot();
        assert_eq!(snap.secrets["geminiApiKey"], ("g-old".to_string(), "keychain"));
        assert_eq!(snap.settings.provider, "gemini");
        assert_eq!(keys.get("openaiApiKey").unwrap().as_deref(), Some("o-old"));
        let text = file_text(&dir);
        assert!(!text.contains("g-old") && !text.contains("o-old"), "moved keys leave the file: {text}");

        // a later start reads them back from the keychain alone
        let mut again = AiStore::with_store(dir.path().join("ai.json"), keys);
        assert_eq!(again.snapshot().secrets["openaiApiKey"], ("o-old".to_string(), "keychain"));
    }

    #[tokio::test]
    async fn falls_back_to_the_file_when_the_keychain_fails() {
        let dir = tempfile::tempdir().unwrap();
        let old = json!({ "secrets": { "geminiApiKey": "g-old" } });
        std::fs::write(dir.path().join("ai.json"), old.to_string()).unwrap();
        let mut store = AiStore::with_store(dir.path().join("ai.json"), Arc::new(BrokenStore));
        // an older key stays usable and stays in the file
        assert_eq!(store.snapshot().secrets["geminiApiKey"], ("g-old".to_string(), "file"));
        assert!(file_text(&dir).contains("g-old"));

        store.update(None, json!({ "openaiApiKey": "o-new" }).as_object().cloned()).unwrap();
        assert!(file_text(&dir).contains("o-new"));
        let status = store.snapshot().status().await;
        assert_eq!(status.secrets["openaiApiKey"].source, Some("file"));
        assert_eq!(status.secrets["openaiApiKey"].hint.as_deref(), Some("…-new"));
        assert!(!serde_json::to_string(&status).unwrap().contains("o-new"));

        // clearing a key that only lives in the file needs no keychain
        store.update(None, json!({ "geminiApiKey": null }).as_object().cloned()).unwrap();
        assert!(!file_text(&dir).contains("g-old"));
        let reloaded = AiStore::with_store(dir.path().join("ai.json"), Arc::new(BrokenStore));
        assert_eq!(reloaded.data.secrets.keys().collect::<Vec<_>>(), ["openaiApiKey"]);
    }

    #[test]
    fn an_unreadable_keychain_entry_stays_listed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("ai.json"), json!({ "keychain": ["openaiApiKey"] }).to_string()).unwrap();
        let mut store = AiStore::with_store(dir.path().join("ai.json"), Arc::new(BrokenStore));
        assert!(store.snapshot().secrets.is_empty());
        store.update(json!({ "provider": "openai" }).as_object().cloned(), None).unwrap();
        // a locked keychain at one start must not forget the key for the next
        assert!(file_text(&dir).contains("openaiApiKey"));
    }

    #[test]
    fn a_new_key_the_keychain_refuses_replaces_the_older_keychain_entry() {
        let dir = tempfile::tempdir().unwrap();
        let keys = memory();
        let mut store = AiStore::with_store(dir.path().join("ai.json"), keys.clone());
        store.update(None, json!({ "openaiApiKey": "first" }).as_object().cloned()).unwrap();
        // the same file opened with a keychain that now refuses writes but still allows deletes
        struct ReadOnly(Arc<MemoryStore>);
        impl SecretStore for ReadOnly {
            fn get(&self, a: &str) -> Result<Option<String>, String> {
                self.0.get(a)
            }
            fn set(&self, _: &str, _: &str) -> Result<(), String> {
                Err("read only".into())
            }
            fn delete(&self, a: &str) -> Result<(), String> {
                self.0.delete(a)
            }
        }
        let mut store = AiStore::with_store(dir.path().join("ai.json"), Arc::new(ReadOnly(keys.clone())));
        store.update(None, json!({ "openaiApiKey": "second" }).as_object().cloned()).unwrap();
        assert_eq!(keys.get("openaiApiKey").unwrap(), None);
        // the newer key wins, and moves into the keychain once it accepts writes again
        let mut reloaded = AiStore::with_store(dir.path().join("ai.json"), keys.clone());
        assert_eq!(reloaded.snapshot().secrets["openaiApiKey"], ("second".to_string(), "keychain"));
        assert_eq!(keys.get("openaiApiKey").unwrap().as_deref(), Some("second"));
    }

    #[tokio::test]
    async fn resolves_one_credential_for_verification() {
        let s = snapshot("anthropic", &[("openaiApiKey", "saved")]);
        let r = s.resolve_credential("openaiApiKey", Some(" typed ".into())).await.unwrap();
        assert_eq!((r.provider, r.credential, r.secret.as_str()), ("openai", "openaiApiKey", "typed"));
        assert_eq!(r.model, DEFAULT_OPENAI_MODEL);
        let r = s.resolve_credential("openaiApiKey", Some("".into())).await.unwrap();
        assert_eq!(r.secret, "saved");
        assert_eq!(s.resolve_credential("geminiApiKey", None).await.unwrap_err(), "Enter a key first.");
        assert!(s.resolve_credential("nope", Some("k".into())).await.is_err());
    }

    #[tokio::test]
    async fn verifies_a_typed_key() {
        let (url, hits) = serve(vec![("200 OK", "Content-Type: application/json\r\n", r#"{"choices":[{"message":{"content":" OK\n"}}]}"#)]);
        let mut s = snapshot("auto", &[]);
        s.settings.openai_base_url = url;
        s.settings.openai_model = "m".into();
        let v = s.verify("openaiApiKey", Some("k".into())).await.unwrap();
        assert_eq!(v, Verified { provider: "openai", model: "m".into(), reply: "OK".into() });
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn parses_responses_and_errors() {
        assert_eq!(parse_response("{\"a\":1}\n200", "").unwrap()["a"], 1);
        let e = parse_response("{\"error\":{\"type\":\"overloaded_error\",\"message\":\"busy\"}}\n529", "Retry-After: 2\r\n").unwrap_err();
        assert_eq!(e.message, "API error (HTTP 529, overloaded_error): busy");
        assert!(e.retryable);
        assert_eq!(e.retry_after, Some(2.0));
        let e = parse_response("{\"error\":{\"message\":\"bad key\"}}\n401", "").unwrap_err();
        assert!(!e.retryable);
        assert!(parse_response("<html>\n200", "").is_err());
    }

    #[test]
    fn thinking_off_per_model() {
        let body = |m: &str| {
            let mut b = json!({});
            apply_thinking_off(&mut b, m);
            b
        };
        assert_eq!(body("claude-sonnet-5-5")["thinking"]["type"], "between_tools");
        for m in ["claude-opus-5-5", "claude-fable-5-1", "claude-mythos-5-1"] {
            let b = body(m);
            assert!(b.get("thinking").is_none(), "{m}");
            assert_eq!(b["output_config"]["effort"], "low");
        }
        for m in ["claude-haiku-5-5", "claude-opus-5", "claude-sonnet-5", "claude-opus-4-8"] {
            assert_eq!(body(m)["thinking"]["type"], "disabled", "{m}");
        }
    }

    #[test]
    fn effort_only_for_models_that_take_it() {
        assert_eq!(effort_for("claude-opus-5-5", Some("max")), Some("max"));
        assert_eq!(effort_for("claude-sonnet-4-6", Some("xhigh")), Some("high"));
        assert_eq!(effort_for("claude-haiku-4-5", Some("high")), None);
        assert_eq!(effort_for("claude-opus-5-5", None), None);
        let mut b = json!({});
        apply_effort(&mut b, "high");
        assert_eq!(b["thinking"]["type"], "adaptive");
        assert_eq!(b["output_config"]["effort"], "high");
    }

    #[test]
    fn with_effort_accepts_known_levels_only() {
        let r = resolved("u".into());
        assert_eq!(r.clone().with_effort(Some(" xhigh ".into())).effort, Some("xhigh"));
        assert_eq!(r.clone().with_effort(Some("turbo".into())).effort, None);
        assert_eq!(r.with_effort(None).effort, None);
    }

    #[test]
    fn long_replies_get_more_time() {
        assert_eq!(timeout_for(30, 500), 30);
        assert_eq!(timeout_for(30, 4000), 100);
        assert_eq!(timeout_for(300, 8192), 300);
    }

    #[test]
    fn quotes_and_hosts() {
        assert_eq!(curl_quote("a\"b\\c\nd"), "\"a\\\"b\\\\cd\"");
        assert_eq!(host_of("https://user:pw@api.example.com:8443/v1/x?y"), "api.example.com:8443");
        assert_eq!(percent_encode("models/x y"), "models%2Fx%20y");
        assert_eq!(join_url("https://h/", "/v1/messages"), "https://h/v1/messages");
    }

    /// An HTTP server answering one connection per (status line, extra headers, body), in order.
    fn serve(responses: Vec<(&'static str, &'static str, &'static str)>) -> (String, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let hits = Arc::new(AtomicUsize::new(0));
        let counter = hits.clone();
        std::thread::spawn(move || {
            for (stream, (status, headers, body)) in listener.incoming().zip(responses) {
                let mut stream = stream.unwrap();
                let mut buf = vec![0u8; 65536];
                let mut seen = Vec::new();
                // the request body is JSON, so it ends with a closing brace
                while !String::from_utf8_lossy(&seen).ends_with('}') {
                    let n = stream.read(&mut buf).unwrap();
                    if n == 0 {
                        break;
                    }
                    seen.extend_from_slice(&buf[..n]);
                }
                counter.fetch_add(1, Ordering::SeqCst);
                let response = format!("HTTP/1.1 {status}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        (url, hits)
    }

    fn resolved(base_url: String) -> Resolved {
        Resolved {
            provider: "openai",
            credential: "openaiApiKey",
            secret: "k".into(),
            model: "m".into(),
            base_url,
            timeout_seconds: 10,
            attempts: 3,
            env: vec![("NO_PROXY".into(), "*".into()), ("no_proxy".into(), "*".into())],
            effort: None,
        }
    }

    #[test]
    fn with_model_overrides_only_when_given() {
        let r = resolved("u".into());
        assert_eq!(r.clone().with_model(Some(" claude-opus-5-5 ".into())).model, "claude-opus-5-5");
        assert_eq!(r.clone().with_model(Some("  ".into())).model, "m");
        assert_eq!(r.with_model(None).model, "m");
    }

    #[tokio::test]
    async fn retries_transient_errors_through_curl() {
        let (url, hits) = serve(vec![
            ("503 Service Unavailable", "Retry-After: 0\r\n", "{}"),
            ("200 OK", "Content-Type: application/json\r\n", r#"{"choices":[{"message":{"content":"fix: it"}}]}"#),
        ]);
        let text = complete(&resolved(url), "hi", None).await.unwrap();
        assert_eq!(text, "fix: it");
        assert_eq!(hits.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn does_not_retry_auth_errors() {
        let (url, hits) = serve(vec![("401 Unauthorized", "", r#"{"error":{"message":"bad key 1"}}"#)]);
        let err = complete(&resolved(url), "hi", None).await.unwrap_err();
        assert_eq!(err, "API error (HTTP 401): bad key 1");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn reads_stream_events_per_provider() {
        let a = |d: &str| parse_event("anthropic", d);
        assert_eq!(a(r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}"#), [Delta::Text("hi".into())]);
        assert_eq!(a(r#"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hm"}}"#), [Delta::Thinking("hm".into())]);
        assert_eq!(a(r#"{"type":"message_delta","delta":{"stop_reason":"max_tokens"}}"#), [Delta::Truncated]);
        assert!(a(r#"{"type":"ping"}"#).is_empty());
        assert!(a("not json").is_empty());
        let e = a(r#"{"type":"error","error":{"type":"overloaded_error","message":"busy"}}"#);
        assert_eq!(e, [Delta::Error { message: "API error (overloaded_error): busy".into(), retryable: true }]);
        let o = parse_event("openai", r#"{"choices":[{"delta":{"content":"x"},"finish_reason":"length"}]}"#);
        assert_eq!(o, [Delta::Text("x".into()), Delta::Truncated]);
        let g = parse_event("gemini", r#"{"candidates":[{"content":{"parts":[{"text":"t","thought":true},{"text":"y"}]}}]}"#);
        assert_eq!(g, [Delta::Thinking("t".into()), Delta::Text("y".into())]);
    }

    #[test]
    fn streamed_requests_ask_for_events() {
        let mut r = resolved("https://h".into());
        let req = build_request(&r, "p", Some(20_000), true);
        assert_eq!(req.body["stream"], true);
        assert_eq!(req.body["max_completion_tokens"], 20_000);
        assert_eq!(build_request(&r, "p", Some(20_000), false).body["max_completion_tokens"], 8192);
        r.provider = "gemini";
        let req = build_request(&r, "p", None, true);
        assert!(req.url.ends_with("/v1beta/models/m:streamGenerateContent?alt=sse"), "{}", req.url);
        assert!(req.body.get("stream").is_none());
    }

    fn collect() -> (Arc<std::sync::Mutex<Vec<StreamEvent>>>, impl Fn(StreamEvent) + Send + Sync) {
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let s = seen.clone();
        (seen, move |e| s.lock().unwrap().push(e))
    }

    #[tokio::test]
    async fn streams_the_reply_as_it_arrives() {
        let (url, hits) = serve(vec![
            ("503 Service Unavailable", "Retry-After: 0\r\n", "{}"),
            (
                "200 OK",
                "Content-Type: text/event-stream\r\n",
                "data: {\"choices\":[{\"delta\":{\"content\":\"fix\"}}]}\n\n: keep-alive\n\ndata: {\"choices\":[{\"delta\":{\"content\":\": it\"}}]}\n\ndata: [DONE]\n\n",
            ),
        ]);
        let (seen, sink) = collect();
        let reply = stream(&resolved(url), "hi", None, &sink).await.unwrap();
        assert_eq!(reply, StreamReply { text: "fix: it".into(), truncated: false });
        assert_eq!(hits.load(Ordering::SeqCst), 2);
        let seen = seen.lock().unwrap();
        let texts: Vec<_> = seen.iter().filter_map(|e| if let StreamEvent::Text { text } = e { Some(text.as_str()) } else { None }).collect();
        assert_eq!(texts, ["fix", ": it"]);
        assert!(matches!(&seen[0], StreamEvent::Status { text } if text.contains("Retrying")), "{seen:?}");
    }

    #[tokio::test]
    async fn a_stream_falls_back_to_a_whole_reply_and_reports_errors() {
        let (url, _) = serve(vec![
            ("200 OK", "Content-Type: application/json\r\n", r#"{"choices":[{"message":{"content":"whole"}}]}"#),
            ("401 Unauthorized", "", r#"{"error":{"message":"bad key 2"}}"#),
        ]);
        let (_, sink) = collect();
        assert_eq!(stream(&resolved(url.clone()), "hi", None, &sink).await.unwrap().text, "whole");
        assert_eq!(stream(&resolved(url), "hi", None, &sink).await.unwrap_err(), "API error (HTTP 401): bad key 2");
    }
}
