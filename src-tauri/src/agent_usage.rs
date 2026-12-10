// Usage limits of the coding agents' subscriptions, for the status bar: how much of the 5-hour and weekly windows
// Claude Code and Codex have used, and the same for the subscriptions OpenCode is signed in to (Claude, ChatGPT,
// GitHub Copilot). Each agent's own sign-in is reused, read where the agent keeps it:
//
// - Claude Code: the macOS keychain item "Claude Code-credentials", elsewhere ~/.claude/.credentials.json
// - Codex: $CODEX_HOME/auth.json (~/.codex); when the live check fails, the limits its last session recorded
// - OpenCode: $XDG_DATA_HOME/opencode/auth.json (~/.local/share)
//
// Tokens are only sent to the provider that issued them, through curl (integrations/http.rs), and never reach the
// renderer. Expired tokens are reported, never refreshed here: refreshing rotates the token the agent itself holds.
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::Value;

use crate::integrations::http::{self, Request};
use crate::shell_env;

const TIMEOUT_SECS: u32 = 15;
const CLAUDE_USAGE_URL: &str = "https://api.anthropic.com/api/oauth/usage";
const CHATGPT_USAGE_URL: &str = "https://chatgpt.com/backend-api/wham/usage";
const COPILOT_USER_URL: &str = "https://api.github.com/copilot_internal/user";
const USER_AGENT: &str = "Karen";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    pub label: String,
    /// 0–100
    pub used_percent: f64,
    /// Unix ms
    pub resets_at: Option<i64>,
}

/// One subscription's limits.
#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageSource {
    pub provider: String,
    pub plan: Option<String>,
    pub windows: Vec<UsageWindow>,
    pub note: Option<String>,
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentUsage {
    /// "claude" | "codex" | "opencode"
    pub id: &'static str,
    pub name: &'static str,
    /// False when the agent has no sign-in on this machine
    pub signed_in: bool,
    pub sources: Vec<UsageSource>,
    /// Unix ms
    pub checked_at: i64,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

struct Ctx {
    home: PathBuf,
    /// Variables the app process lacks, taken from the login shell (CODEX_HOME, proxies…)
    shell: Vec<(String, String)>,
}

impl Ctx {
    fn var(&self, name: &str) -> Option<String> {
        std::env::var(name)
            .ok()
            .or_else(|| self.shell.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone()))
            .filter(|v| !v.trim().is_empty())
    }

    /// Proxy variables for curl (the process's own are inherited anyway)
    fn proxy_env(&self) -> Vec<(String, String)> {
        self.shell.iter().filter(|(k, _)| k.to_ascii_lowercase().ends_with("_proxy")).cloned().collect()
    }

    fn expand(&self, p: &str) -> PathBuf {
        match p.strip_prefix("~/") {
            Some(rest) => self.home.join(rest),
            None => PathBuf::from(p),
        }
    }
}

/// Usage of every supported agent, checked in parallel.
pub async fn all(home: PathBuf) -> Vec<AgentUsage> {
    let shell = shell_env::shell_vars(&[
        "CODEX_HOME",
        "CLAUDE_CONFIG_DIR",
        "XDG_DATA_HOME",
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "NO_PROXY",
        "no_proxy",
    ])
    .await;
    let ctx = Ctx { home, shell };
    let (claude, codex, opencode) = tokio::join!(claude_code(&ctx), codex(&ctx), opencode(&ctx));
    vec![claude, codex, opencode]
}

// ---------------------------------------------------------------------------------------------------------------
// Claude Code

struct ClaudeCreds {
    token: String,
    /// Unix ms
    expires_at: Option<i64>,
    plan: Option<String>,
}

fn parse_claude_creds(raw: &str) -> Option<ClaudeCreds> {
    let v: Value = serde_json::from_str(raw.trim()).ok()?;
    let o = v.get("claudeAiOauth")?;
    Some(ClaudeCreds {
        token: o.get("accessToken")?.as_str()?.to_string(),
        expires_at: o.get("expiresAt").and_then(Value::as_i64),
        plan: o.get("subscriptionType").and_then(Value::as_str).map(capitalize),
    })
}

async fn claude_creds(ctx: &Ctx) -> Option<ClaudeCreds> {
    #[cfg(target_os = "macos")]
    {
        // `security` created the item for Claude Code, so it reads it without a keychain prompt
        let out = tokio::process::Command::new("/usr/bin/security")
            .args(["find-generic-password", "-s", "Claude Code-credentials", "-w"])
            .kill_on_drop(true)
            .output();
        if let Ok(Ok(out)) = tokio::time::timeout(std::time::Duration::from_secs(10), out).await {
            if out.status.success() {
                if let Some(c) = parse_claude_creds(&String::from_utf8_lossy(&out.stdout)) {
                    return Some(c);
                }
            }
        }
    }
    let dir = ctx.var("CLAUDE_CONFIG_DIR").map(|d| ctx.expand(&d)).unwrap_or_else(|| ctx.home.join(".claude"));
    let raw = tokio::fs::read_to_string(dir.join(".credentials.json")).await.ok()?;
    parse_claude_creds(&raw)
}

async fn claude_code(ctx: &Ctx) -> AgentUsage {
    let mut usage = AgentUsage { id: "claude", name: "Claude Code", signed_in: false, sources: vec![], checked_at: now_ms() };
    if let Some(creds) = claude_creds(ctx).await {
        usage.signed_in = true;
        usage.sources.push(claude_source(ctx, "Claude", &creds.token, creds.expires_at, creds.plan, "Claude Code").await);
    }
    usage
}

/// Limits of a Claude subscription, from an OAuth access token. `agent` names the program that renews the token.
async fn claude_source(ctx: &Ctx, provider: &str, token: &str, expires_at: Option<i64>, plan: Option<String>, agent: &str) -> UsageSource {
    let mut src = UsageSource { provider: provider.into(), plan, ..Default::default() };
    if expires_at.is_some_and(|t| t <= now_ms()) {
        src.error = Some(format!("The sign-in has expired. Start {agent} to renew it."));
        return src;
    }
    let headers = vec![
        ("Authorization".into(), format!("Bearer {token}")),
        ("anthropic-beta".into(), "oauth-2025-04-20".into()),
        ("Accept".into(), "application/json".into()),
        ("User-Agent".into(), USER_AGENT.into()),
    ];
    match get(ctx, CLAUDE_USAGE_URL, headers).await {
        Ok(v) => src.windows = parse_claude_usage(&v),
        Err(e) => src.error = Some(http_error(e, agent)),
    }
    src
}

pub(crate) fn parse_claude_usage(v: &Value) -> Vec<UsageWindow> {
    let mut out = vec![];
    for (key, label) in [("five_hour", "5-hour"), ("seven_day", "Weekly"), ("seven_day_opus", "Weekly · Opus"), ("seven_day_sonnet", "Weekly · Sonnet")] {
        let Some(w) = v.get(key) else { continue };
        let Some(used) = w.get("utilization").and_then(Value::as_f64) else { continue };
        out.push(UsageWindow { label: label.into(), used_percent: clamp_pct(used), resets_at: w.get("resets_at").and_then(Value::as_str).and_then(parse_rfc3339) });
    }
    if let Some(extra) = v.get("extra_usage").filter(|e| e.get("is_enabled").and_then(Value::as_bool) == Some(true)) {
        if let Some(used) = extra.get("utilization").and_then(Value::as_f64) {
            out.push(UsageWindow { label: "Extra usage".into(), used_percent: clamp_pct(used), resets_at: None });
        }
    }
    out
}

// ---------------------------------------------------------------------------------------------------------------
// Codex

async fn codex(ctx: &Ctx) -> AgentUsage {
    let mut usage = AgentUsage { id: "codex", name: "Codex", signed_in: false, sources: vec![], checked_at: now_ms() };
    let dir = ctx.var("CODEX_HOME").map(|d| ctx.expand(&d)).unwrap_or_else(|| ctx.home.join(".codex"));
    let Some(auth) = read_json(&dir.join("auth.json")).await else { return usage };
    let tokens = auth.get("tokens").filter(|t| t.is_object());
    let token = tokens.and_then(|t| t.get("access_token")).and_then(Value::as_str);
    let Some(token) = token else {
        if auth.get("OPENAI_API_KEY").and_then(Value::as_str).is_some_and(|k| !k.is_empty()) {
            usage.signed_in = true;
            usage.sources.push(api_key_source("OpenAI API key"));
        }
        return usage;
    };
    usage.signed_in = true;
    let account = tokens.and_then(|t| t.get("account_id")).and_then(Value::as_str).map(str::to_string).or_else(|| jwt_account_id(token));
    let mut src = chatgpt_source(ctx, token, account.as_deref(), "Codex").await;
    if src.error.is_some() {
        // the limits the last Codex session saw are better than nothing
        if let Some((plan, windows)) = last_session_limits(&dir.join("sessions")).await {
            src.note = Some(format!("Live check failed ({}). Showing what the last Codex session recorded.", src.error.take().unwrap_or_default()));
            src.plan = src.plan.or(plan);
            src.windows = windows;
        }
    }
    usage.sources.push(src);
    usage
}

async fn chatgpt_source(ctx: &Ctx, token: &str, account: Option<&str>, agent: &str) -> UsageSource {
    let mut src = UsageSource { provider: "ChatGPT".into(), ..Default::default() };
    let mut headers = vec![
        ("Authorization".into(), format!("Bearer {token}")),
        ("Accept".into(), "application/json".into()),
        ("User-Agent".into(), USER_AGENT.into()),
    ];
    if let Some(a) = account {
        headers.push(("ChatGPT-Account-Id".into(), a.into()));
    }
    match get(ctx, CHATGPT_USAGE_URL, headers).await {
        Ok(v) => {
            let (plan, windows, note) = parse_chatgpt_usage(&v, now_ms());
            src.plan = plan;
            src.windows = windows;
            src.note = note;
        }
        Err(e) => src.error = Some(http_error(e, agent)),
    }
    src
}

pub(crate) fn parse_chatgpt_usage(v: &Value, now: i64) -> (Option<String>, Vec<UsageWindow>, Option<String>) {
    let plan = v.get("plan_type").and_then(Value::as_str).map(capitalize);
    let mut windows = vec![];
    let rl = v.get("rate_limit");
    for key in ["primary_window", "secondary_window"] {
        let Some(w) = rl.and_then(|r| r.get(key)).filter(|w| w.is_object()) else { continue };
        let Some(used) = w.get("used_percent").and_then(Value::as_f64) else { continue };
        let secs = w.get("limit_window_seconds").and_then(Value::as_i64);
        let resets_at = w
            .get("reset_at")
            .and_then(Value::as_i64)
            .map(|s| s * 1000)
            .or_else(|| w.get("reset_after_seconds").and_then(Value::as_i64).map(|s| now + s * 1000));
        windows.push(UsageWindow { label: secs.map(window_label).unwrap_or_else(|| "Limit".into()), used_percent: clamp_pct(used), resets_at });
    }
    let credits = v.get("credits").filter(|c| c.get("has_credits").and_then(Value::as_bool) == Some(true));
    let note = credits.map(|c| {
        if c.get("unlimited").and_then(Value::as_bool) == Some(true) {
            "Unlimited credits".to_string()
        } else {
            let balance = c.get("balance").map(|b| b.as_str().map(str::to_string).unwrap_or_else(|| b.to_string())).unwrap_or_default();
            format!("Credits: {balance}")
        }
    });
    (plan, windows, note)
}

/// The `rate_limits` of the newest Codex session that recorded any (sessions/YYYY/MM/DD/rollout-*.jsonl).
async fn last_session_limits(sessions: &Path) -> Option<(Option<String>, Vec<UsageWindow>)> {
    let files = tokio::task::spawn_blocking({
        let sessions = sessions.to_path_buf();
        move || newest_rollouts(&sessions, 5)
    })
    .await
    .ok()?;
    for f in files {
        let Ok(text) = tokio::fs::read_to_string(&f).await else { continue };
        if let Some(found) = text.lines().rev().filter(|l| l.contains("\"rate_limits\"")).find_map(|l| parse_rollout_line(l, now_ms())) {
            return Some(found);
        }
    }
    None
}

fn sorted_desc(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = std::fs::read_dir(dir).map(|r| r.flatten().map(|e| e.path()).collect()).unwrap_or_default();
    v.sort();
    v.reverse();
    v
}

fn newest_rollouts(sessions: &Path, limit: usize) -> Vec<PathBuf> {
    let mut out = vec![];
    for year in sorted_desc(sessions).into_iter().filter(|p| p.is_dir()) {
        for month in sorted_desc(&year).into_iter().filter(|p| p.is_dir()) {
            for day in sorted_desc(&month).into_iter().filter(|p| p.is_dir()) {
                for f in sorted_desc(&day) {
                    let name = f.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    if name.starts_with("rollout-") && name.ends_with(".jsonl") {
                        out.push(f);
                        if out.len() >= limit {
                            return out;
                        }
                    }
                }
            }
        }
    }
    out
}

/// A session log line carrying `rate_limits` (primary/secondary with used_percent, window_minutes, resets_at in s).
/// A window whose reset has passed counts as unused.
pub(crate) fn parse_rollout_line(line: &str, now: i64) -> Option<(Option<String>, Vec<UsageWindow>)> {
    let v: Value = serde_json::from_str(line).ok()?;
    let rl = find_key(&v, "rate_limits")?.as_object()?;
    let mut windows = vec![];
    for key in ["primary", "secondary"] {
        let Some(w) = rl.get(key).filter(|w| w.is_object()) else { continue };
        let Some(used) = w.get("used_percent").and_then(Value::as_f64) else { continue };
        let label = w.get("window_minutes").and_then(Value::as_i64).map(|m| window_label(m * 60)).unwrap_or_else(|| "Limit".into());
        let resets_at = w.get("resets_at").and_then(Value::as_i64).map(|s| s * 1000);
        windows.push(match resets_at {
            Some(t) if t <= now => UsageWindow { label, used_percent: 0.0, resets_at: None },
            _ => UsageWindow { label, used_percent: clamp_pct(used), resets_at },
        });
    }
    if windows.is_empty() {
        return None;
    }
    Some((rl.get("plan_type").and_then(Value::as_str).map(capitalize), windows))
}

fn find_key<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v {
        Value::Object(m) => m.get(key).filter(|x| !x.is_null()).or_else(|| m.values().find_map(|x| find_key(x, key))),
        Value::Array(a) => a.iter().find_map(|x| find_key(x, key)),
        _ => None,
    }
}

/// The ChatGPT account id inside an OpenAI access token (claim "https://api.openai.com/auth").
fn jwt_account_id(token: &str) -> Option<String> {
    let payload = token.split('.').nth(1)?;
    let claims: Value = serde_json::from_slice(&base64url_decode(payload)?).ok()?;
    claims.get("https://api.openai.com/auth")?.get("chatgpt_account_id")?.as_str().map(str::to_string)
}

fn base64url_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes().filter(|c| *c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Some(out)
}

// ---------------------------------------------------------------------------------------------------------------
// OpenCode

async fn opencode(ctx: &Ctx) -> AgentUsage {
    let mut usage = AgentUsage { id: "opencode", name: "OpenCode", signed_in: false, sources: vec![], checked_at: now_ms() };
    let data = ctx.var("XDG_DATA_HOME").map(|d| ctx.expand(&d)).unwrap_or_else(|| ctx.home.join(".local").join("share"));
    let Some(Value::Object(auth)) = read_json(&data.join("opencode").join("auth.json")).await else { return usage };
    usage.signed_in = !auth.is_empty();
    let mut api_keys = vec![];
    for (name, entry) in &auth {
        let kind = entry.get("type").and_then(Value::as_str).unwrap_or("");
        let s = |k: &str| entry.get(k).and_then(Value::as_str).filter(|v| !v.is_empty());
        match (name.as_str(), kind) {
            ("anthropic", "oauth") => {
                if let Some(token) = s("access") {
                    let expires = entry.get("expires").and_then(Value::as_i64);
                    usage.sources.push(claude_source(ctx, "Claude", token, expires, None, "OpenCode").await);
                }
            }
            ("openai", "oauth") => {
                if let Some(token) = s("access") {
                    let account = s("accountId").map(str::to_string).or_else(|| jwt_account_id(token));
                    usage.sources.push(chatgpt_source(ctx, token, account.as_deref(), "OpenCode").await);
                }
            }
            ("github-copilot" | "github-copilot-enterprise", "oauth") => {
                // `refresh` is the GitHub OAuth token; `access` the short-lived Copilot token made from it
                if let Some(token) = s("refresh") {
                    usage.sources.push(copilot_source(ctx, token).await);
                }
            }
            (_, "api") => api_keys.push(name.clone()),
            _ => {}
        }
    }
    if !api_keys.is_empty() {
        let mut src = api_key_source("API keys");
        src.note = Some(format!("{}: billed per use, no plan limits.", api_keys.join(", ")));
        usage.sources.push(src);
    }
    usage
}

async fn copilot_source(ctx: &Ctx, token: &str) -> UsageSource {
    let mut src = UsageSource { provider: "GitHub Copilot".into(), ..Default::default() };
    let headers = vec![
        ("Authorization".into(), format!("token {token}")),
        ("Accept".into(), "application/json".into()),
        ("User-Agent".into(), USER_AGENT.into()),
        ("X-GitHub-Api-Version".into(), "2025-04-01".into()),
    ];
    match get(ctx, COPILOT_USER_URL, headers).await {
        Ok(v) => {
            let (plan, windows) = parse_copilot_user(&v);
            src.plan = plan;
            if windows.is_empty() {
                src.note = Some("Unlimited".into());
            }
            src.windows = windows;
        }
        Err(e) => src.error = Some(http_error(e, "OpenCode")),
    }
    src
}

pub(crate) fn parse_copilot_user(v: &Value) -> (Option<String>, Vec<UsageWindow>) {
    let plan = v.get("copilot_plan").or_else(|| v.get("access_type_sku")).and_then(Value::as_str).map(|p| capitalize(&p.replace('_', " ")));
    let mut windows = vec![];
    if let Some(snaps) = v.get("quota_snapshots").and_then(Value::as_object) {
        let resets_at = v.get("quota_reset_date_utc").or_else(|| v.get("quota_reset_date")).and_then(Value::as_str).and_then(parse_rfc3339);
        for (key, label) in [("premium_interactions", "Premium requests"), ("chat", "Chat"), ("completions", "Completions")] {
            let Some(q) = snaps.get(key) else { continue };
            if q.get("unlimited").and_then(Value::as_bool) == Some(true) {
                continue;
            }
            let Some(left) = q.get("percent_remaining").and_then(Value::as_f64) else { continue };
            windows.push(UsageWindow { label: label.into(), used_percent: clamp_pct(100.0 - left), resets_at });
        }
    } else if let (Some(left), Some(total)) = (v.get("limited_user_quotas").and_then(Value::as_object), v.get("monthly_quotas").and_then(Value::as_object)) {
        // Copilot Free: remaining and monthly counts
        let resets_at = v.get("limited_user_reset_date").and_then(Value::as_str).and_then(parse_rfc3339);
        for (key, label) in [("chat", "Chat"), ("completions", "Completions")] {
            let (Some(l), Some(t)) = (left.get(key).and_then(Value::as_f64), total.get(key).and_then(Value::as_f64)) else { continue };
            if t > 0.0 {
                windows.push(UsageWindow { label: label.into(), used_percent: clamp_pct((t - l) / t * 100.0), resets_at });
            }
        }
    }
    (plan, windows)
}

// ---------------------------------------------------------------------------------------------------------------
// helpers

fn api_key_source(provider: &str) -> UsageSource {
    UsageSource { provider: provider.into(), note: Some("Billed per use, no plan limits.".into()), ..Default::default() }
}

enum HttpError {
    Status(u16),
    Network(String),
}

fn http_error(e: HttpError, agent: &str) -> String {
    match e {
        HttpError::Status(401 | 403) => format!("The sign-in was refused. Start {agent} to sign in again."),
        HttpError::Status(429) => "Too many requests; try again in a few minutes.".into(),
        HttpError::Status(s) => format!("The usage check failed (HTTP {s})."),
        HttpError::Network(m) => m,
    }
}

async fn get(ctx: &Ctx, url: &str, headers: Vec<(String, String)>) -> Result<Value, HttpError> {
    let res = http::send(Request { method: "GET", url, headers, body: None }, TIMEOUT_SECS, &ctx.proxy_env()).await.map_err(HttpError::Network)?;
    if !res.ok() {
        return Err(HttpError::Status(res.status));
    }
    match res.json() {
        Value::Null => Err(HttpError::Network("The usage check returned no data.".into())),
        v => Ok(v),
    }
}

async fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_str(&tokio::fs::read_to_string(path).await.ok()?).ok()
}

fn clamp_pct(v: f64) -> f64 {
    if v.is_finite() {
        v.clamp(0.0, 100.0)
    } else {
        0.0
    }
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    c.next().map(|f| f.to_uppercase().chain(c).collect()).unwrap_or_default()
}

/// "5-hour", "Weekly", "Daily", "Monthly" or "N-hour"/"N-day" for a window length in seconds.
pub(crate) fn window_label(secs: i64) -> String {
    let hours = (secs as f64 / 3600.0).round() as i64;
    match hours {
        24 => "Daily".into(),
        168 => "Weekly".into(),
        672..=744 => "Monthly".into(),
        h if h > 0 && h < 24 => format!("{h}-hour"),
        h if h > 24 && h % 24 == 0 => format!("{}-day", h / 24),
        _ => format!("{} min", secs / 60),
    }
}

/// Unix ms of an RFC 3339 time ("2026-12-10T15:00:00.5+00:00", "…Z") or a bare date (midnight UTC).
pub(crate) fn parse_rfc3339(s: &str) -> Option<i64> {
    let s = s.trim();
    let num = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let (y, mo, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    if s.len() == 10 {
        return Some(days_from_civil(y, mo, d) * 86_400_000);
    }
    let (h, mi, sec) = (num(11, 13)?, num(14, 16)?, num(17, 19)?);
    let mut rest = s.get(19..)?;
    let mut ms = 0i64;
    if let Some(frac) = rest.strip_prefix('.') {
        let digits: String = frac.chars().take_while(char::is_ascii_digit).collect();
        ms = format!("{:0<3}", &digits[..digits.len().min(3)]).parse().unwrap_or(0);
        rest = &frac[digits.len()..];
    }
    let offset_min = match rest {
        "" | "Z" | "z" => 0,
        o if o.len() == 6 && (o.starts_with('+') || o.starts_with('-')) => {
            let v = o[1..3].parse::<i64>().ok()? * 60 + o[4..6].parse::<i64>().ok()?;
            if o.starts_with('-') {
                -v
            } else {
                v
            }
        }
        _ => return None,
    };
    Some(((days_from_civil(y, mo, d) * 86_400 + h * 3600 + mi * 60 + sec - offset_min * 60) * 1000) + ms)
}

/// Days since 1970-01-01 of a proleptic Gregorian date (Howard Hinnant's algorithm).
fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rfc3339() {
        assert_eq!(parse_rfc3339("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_rfc3339("2026-12-10T15:30:00.250+00:00"), Some(1_796_916_600_250));
        assert_eq!(parse_rfc3339("2026-12-10T17:30:00+02:00"), Some(1_796_916_600_000));
        assert_eq!(parse_rfc3339("2026-12-10T15:30:00.123456Z"), Some(1_796_916_600_123));
        assert_eq!(parse_rfc3339("2026-12-10"), Some(1_796_860_800_000));
        assert_eq!(parse_rfc3339("garbage"), None);
    }

    #[test]
    fn window_labels() {
        assert_eq!(window_label(18_000), "5-hour");
        assert_eq!(window_label(604_800), "Weekly");
        assert_eq!(window_label(86_400), "Daily");
        assert_eq!(window_label(2_592_000), "Monthly");
        assert_eq!(window_label(172_800), "2-day");
    }

    #[test]
    fn claude_usage() {
        let v = json!({
            "five_hour": { "utilization": 42.0, "resets_at": "2026-12-10T15:30:00+00:00" },
            "seven_day": { "utilization": 130.5, "resets_at": null },
            "seven_day_opus": null,
            "seven_day_sonnet": { "utilization": 3 },
            "extra_usage": { "is_enabled": false, "utilization": 10.0 }
        });
        let w = parse_claude_usage(&v);
        assert_eq!(w.len(), 3);
        assert_eq!(w[0], UsageWindow { label: "5-hour".into(), used_percent: 42.0, resets_at: Some(1_796_916_600_000) });
        assert_eq!(w[1].used_percent, 100.0);
        assert_eq!(w[1].resets_at, None);
        assert_eq!(w[2].label, "Weekly · Sonnet");
    }

    #[test]
    fn claude_creds() {
        let c = parse_claude_creds(r#"{"claudeAiOauth":{"accessToken":"t","expiresAt":5,"subscriptionType":"max"}}"#).unwrap();
        assert_eq!((c.token.as_str(), c.expires_at, c.plan.as_deref()), ("t", Some(5), Some("Max")));
        assert!(parse_claude_creds("{}").is_none());
    }

    #[test]
    fn chatgpt_usage() {
        let v = json!({
            "plan_type": "plus",
            "rate_limit": {
                "primary_window": { "used_percent": 12, "limit_window_seconds": 18000, "reset_at": 1_800_000_000 },
                "secondary_window": { "used_percent": 55.5, "limit_window_seconds": 604800, "reset_after_seconds": 60 }
            },
            "credits": { "has_credits": true, "unlimited": false, "balance": "4.20" }
        });
        let (plan, w, note) = parse_chatgpt_usage(&v, 1000);
        assert_eq!(plan.as_deref(), Some("Plus"));
        assert_eq!(w[0], UsageWindow { label: "5-hour".into(), used_percent: 12.0, resets_at: Some(1_800_000_000_000) });
        assert_eq!(w[1], UsageWindow { label: "Weekly".into(), used_percent: 55.5, resets_at: Some(61_000) });
        assert_eq!(note.as_deref(), Some("Credits: 4.20"));
        let (_, w, note) = parse_chatgpt_usage(&json!({ "rate_limit": { "primary_window": null } }), 0);
        assert!(w.is_empty() && note.is_none());
    }

    #[test]
    fn rollout_line() {
        let line = r#"{"type":"event_msg","payload":{"type":"token_count","rate_limits":{"primary":{"used_percent":19.0,"window_minutes":10080,"resets_at":2000},"secondary":{"used_percent":80,"window_minutes":300,"resets_at":1},"plan_type":"plus"}}}"#;
        let (plan, w) = parse_rollout_line(line, 1_500_000).unwrap();
        assert_eq!(plan.as_deref(), Some("Plus"));
        assert_eq!(w[0], UsageWindow { label: "Weekly".into(), used_percent: 19.0, resets_at: Some(2_000_000) });
        // reset already passed
        assert_eq!(w[1], UsageWindow { label: "5-hour".into(), used_percent: 0.0, resets_at: None });
        assert!(parse_rollout_line(r#"{"payload":{"rate_limits":null}}"#, 0).is_none());
    }

    #[test]
    fn copilot_user() {
        let v = json!({
            "copilot_plan": "individual_pro",
            "quota_reset_date": "2027-01-01",
            "quota_snapshots": {
                "premium_interactions": { "percent_remaining": 75.0, "unlimited": false },
                "chat": { "percent_remaining": 100.0, "unlimited": true },
                "completions": { "unlimited": true }
            }
        });
        let (plan, w) = parse_copilot_user(&v);
        assert_eq!(plan.as_deref(), Some("Individual pro"));
        assert_eq!(w, vec![UsageWindow { label: "Premium requests".into(), used_percent: 25.0, resets_at: Some(1_798_761_600_000) }]);
        let free = json!({ "limited_user_quotas": { "chat": 40, "completions": 2000 }, "monthly_quotas": { "chat": 50, "completions": 2000 } });
        let (_, w) = parse_copilot_user(&free);
        assert_eq!(w.iter().map(|x| x.used_percent).collect::<Vec<_>>(), vec![20.0, 0.0]);
    }

    #[test]
    fn jwt_account() {
        // {"https://api.openai.com/auth":{"chatgpt_account_id":"acc-1"}}
        let payload = "eyJodHRwczovL2FwaS5vcGVuYWkuY29tL2F1dGgiOnsiY2hhdGdwdF9hY2NvdW50X2lkIjoiYWNjLTEifX0";
        assert_eq!(jwt_account_id(&format!("h.{payload}.s")).as_deref(), Some("acc-1"));
        assert_eq!(jwt_account_id("nope"), None);
    }
}
