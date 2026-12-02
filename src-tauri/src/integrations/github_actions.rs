// GitHub Actions workflow runs of a repository: the recent runs (all branches, or one), the jobs of a run, and
// re-running or cancelling a run. Same client as github.rs, so a keychain token and the GitHub CLI's token both work.
use serde::Serialize;
use serde_json::Value;

use super::github::s;
use super::remote::RepoRef;
use super::{enc, Api};

/// Runs listed at most
pub const MAX_RUNS: u32 = 50;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRun {
    pub id: u64,
    /// The workflow's name
    pub workflow: String,
    /// What GitHub shows as the run's title: the commit message's first line, the PR title, …
    pub title: String,
    pub number: u64,
    pub attempt: u64,
    /// push, pull_request, schedule, workflow_dispatch, …
    pub event: String,
    /// queued, in_progress, completed, waiting, requested, pending
    pub status: String,
    pub conclusion: Option<String>,
    pub branch: Option<String>,
    pub sha: String,
    pub actor: Option<String>,
    pub url: String,
    /// ISO 8601
    pub created_at: String,
    pub updated_at: String,
    pub started_at: Option<String>,
    pub pull_requests: Vec<u64>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowJob {
    pub id: u64,
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub started_at: Option<String>,
    pub completed_at: Option<String>,
    pub url: String,
}

fn opt(v: &Value) -> Option<String> {
    v.as_str().filter(|x| !x.is_empty()).map(String::from)
}

fn actions_url(api: &Api<'_>, r: &RepoRef) -> String {
    api.url(&format!("/repos/{}/{}/actions", enc(&r.owner), enc(&r.name)))
}

pub fn parse_run(v: &Value) -> WorkflowRun {
    WorkflowRun {
        id: v["id"].as_u64().unwrap_or(0),
        workflow: s(&v["name"]),
        title: opt(&v["display_title"]).unwrap_or_else(|| s(&v["head_commit"]["message"]).lines().next().unwrap_or_default().to_string()),
        number: v["run_number"].as_u64().unwrap_or(0),
        attempt: v["run_attempt"].as_u64().unwrap_or(1),
        event: s(&v["event"]),
        status: s(&v["status"]),
        conclusion: opt(&v["conclusion"]),
        branch: opt(&v["head_branch"]),
        sha: s(&v["head_sha"]).to_ascii_lowercase(),
        actor: opt(&v["triggering_actor"]["login"]).or_else(|| opt(&v["actor"]["login"])),
        url: s(&v["html_url"]),
        created_at: s(&v["created_at"]),
        updated_at: s(&v["updated_at"]),
        started_at: opt(&v["run_started_at"]),
        pull_requests: v["pull_requests"].as_array().into_iter().flatten().filter_map(|p| p["number"].as_u64()).collect(),
    }
}

pub fn parse_job(v: &Value) -> WorkflowJob {
    WorkflowJob {
        id: v["id"].as_u64().unwrap_or(0),
        name: s(&v["name"]),
        status: s(&v["status"]),
        conclusion: opt(&v["conclusion"]),
        started_at: opt(&v["started_at"]),
        completed_at: opt(&v["completed_at"]),
        url: s(&v["html_url"]),
    }
}

/// The most recent runs, newest first; only those of `branch` when given.
pub async fn runs(api: &Api<'_>, r: &RepoRef, branch: Option<&str>, limit: u32) -> Result<Vec<WorkflowRun>, String> {
    let mut url = format!("{}/runs?per_page={}", actions_url(api, r), limit.clamp(1, MAX_RUNS));
    if let Some(b) = branch.filter(|b| !b.is_empty()) {
        url.push_str(&format!("&branch={}", enc(b)));
    }
    let data = api.json("GET", &url, None).await?;
    Ok(data["workflow_runs"].as_array().into_iter().flatten().filter(|v| v.is_object()).map(parse_run).collect())
}

/// The jobs of a run's latest attempt.
pub async fn jobs(api: &Api<'_>, r: &RepoRef, run_id: u64) -> Result<Vec<WorkflowJob>, String> {
    let url = format!("{}/runs/{run_id}/jobs?per_page=100&filter=latest", actions_url(api, r));
    let data = api.json("GET", &url, None).await?;
    Ok(data["jobs"].as_array().into_iter().flatten().filter(|v| v.is_object()).map(parse_job).collect())
}

/// Run a finished run again: all its jobs, or only those that failed.
pub async fn rerun(api: &Api<'_>, r: &RepoRef, run_id: u64, failed_only: bool) -> Result<(), String> {
    let what = if failed_only { "rerun-failed-jobs" } else { "rerun" };
    api.json("POST", &format!("{}/runs/{run_id}/{what}", actions_url(api, r)), None).await.map(|_| ())
}

pub async fn cancel(api: &Api<'_>, r: &RepoRef, run_id: u64) -> Result<(), String> {
    api.json("POST", &format!("{}/runs/{run_id}/cancel", actions_url(api, r)), None).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::super::http::tests::{no_proxy, serve};
    use super::super::remote::{self, Provider};
    use super::*;
    use serde_json::json;
    use std::collections::HashMap;
    use std::sync::Mutex;

    fn provider(url: &str) -> Provider {
        Provider { kind: remote::Kind::Github, host: "github.com".into(), api_url: url.into(), web_url: "https://github.com".into(), configured: false }
    }

    #[test]
    fn parses_runs() {
        let run = parse_run(&json!({
            "id": 99, "name": "CI", "display_title": "Fix login", "run_number": 12, "run_attempt": 2, "event": "push",
            "status": "completed", "conclusion": "failure", "head_branch": "main", "head_sha": "ABC", "html_url": "https://github.com/o/r/actions/runs/99",
            "created_at": "2026-12-01T10:00:00Z", "updated_at": "2026-12-01T10:05:00Z", "run_started_at": "2026-12-01T10:00:05Z",
            "actor": { "login": "a" }, "triggering_actor": { "login": "b" }, "pull_requests": [{ "number": 7 }]
        }));
        assert_eq!((run.id, run.workflow.as_str(), run.title.as_str(), run.number, run.attempt), (99, "CI", "Fix login", 12, 2));
        assert_eq!((run.sha.as_str(), run.actor.as_deref(), run.conclusion.as_deref(), run.pull_requests), ("abc", Some("b"), Some("failure"), vec![7]));
        // older GitHub Enterprise servers have no display_title
        let run = parse_run(&json!({ "id": 1, "status": "queued", "conclusion": null, "head_commit": { "message": "First line\n\nbody" } }));
        assert_eq!((run.title.as_str(), run.conclusion, run.branch, run.actor), ("First line", None, None, None));
    }

    #[tokio::test]
    async fn lists_runs_and_jobs_and_acts_on_runs() {
        let runs_body = json!({ "total_count": 1, "workflow_runs": [{ "id": 5, "name": "CI", "status": "in_progress", "head_sha": "a" }] }).to_string();
        let jobs_body = json!({ "jobs": [{ "id": 8, "name": "test", "status": "completed", "conclusion": "success", "html_url": "u" }] }).to_string();
        let (url, seen) = serve(vec![
            ("200 OK", "", runs_body),
            ("200 OK", "", jobs_body),
            ("201 Created", "", String::new()),
            ("202 Accepted", "", "{}".into()),
            ("409 Conflict", "", r#"{"message":"Cannot cancel a workflow run that is completed."}"#.into()),
        ]);
        let p = provider(&url);
        let (limits, env) = (Mutex::new(HashMap::new()), no_proxy());
        let api = Api { provider: &p, token: "tok".into(), env: &env, limits: &limits };
        let r = remote::resolve("git@github.com:o/r.git", &[]).unwrap();
        let list = runs(&api, &r, Some("feat/x"), 500).await.unwrap();
        assert_eq!((list.len(), list[0].id, list[0].status.as_str()), (1, 5, "in_progress"));
        let js = jobs(&api, &r, 5).await.unwrap();
        assert_eq!((js[0].id, js[0].conclusion.as_deref()), (8, Some("success")));
        rerun(&api, &r, 5, true).await.unwrap();
        cancel(&api, &r, 5).await.unwrap();
        assert!(cancel(&api, &r, 5).await.unwrap_err().contains("Cannot cancel"));
        let reqs = seen.lock().unwrap().clone();
        assert!(reqs[0].starts_with("GET /repos/o/r/actions/runs?per_page=50&branch=feat%2Fx "), "{}", reqs[0]);
        assert!(reqs[1].starts_with("GET /repos/o/r/actions/runs/5/jobs?per_page=100&filter=latest "));
        assert!(reqs[2].starts_with("POST /repos/o/r/actions/runs/5/rerun-failed-jobs "));
        assert!(reqs[3].starts_with("POST /repos/o/r/actions/runs/5/cancel "));
    }
}
