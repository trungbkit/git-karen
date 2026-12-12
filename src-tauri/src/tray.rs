// Menu bar icon (macOS): the coding agents running in the built-in terminals of every window, whether they work or
// wait for the user, and a way back to each of them. The renderer works out each agent's state (src/renderer/src/
// agents/); every window reports its own agents with `app_call("setAgentStatus")`, and this module only shows them.
// Recent repositories, "Open Karen", Preferences and Quit sit below the agents.
//
// The tray's menu events reach the app-wide menu handler (Tauri sends every menu event to every handler), so lib.rs
// routes the `tray:` ids here before the application menu sees them.
//
// Only macOS has the icon for now: elsewhere the windows do not report their agents.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::Deserialize;
use tauri::{AppHandle, Manager};

use crate::app_state::RecentRepo;
use crate::Backend;

pub const EVT_SHOW_AGENT: &str = "evt:showAgent";
const ID_PREFIX: &str = "tray:";
/// Recent repositories in the menu, favourites first
const MAX_RECENT: usize = 10;

/// Declared in the order the menu lists them.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
pub enum Activity {
    Attention,
    Working,
    Idle,
}

/// One agent as a window reports it (`AgentStatus` in src/shared/types.ts).
#[derive(Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentStatus {
    pub key: String,
    pub repo: String,
    pub repo_name: String,
    /// The agent's name, e.g. "Claude Code"
    pub agent: String,
    #[serde(default)]
    pub label: Option<String>,
    pub activity: Activity,
}

/// The agents of every window, by window label.
#[derive(Default)]
pub struct Agents(Mutex<BTreeMap<String, Vec<AgentStatus>>>);

impl Agents {
    /// Replace a window's agents; false when nothing changed.
    pub fn set(&self, window: &str, list: Vec<AgentStatus>) -> bool {
        let mut map = self.0.lock().unwrap();
        if list.is_empty() {
            return map.remove(window).is_some();
        }
        if map.get(window) == Some(&list) {
            return false;
        }
        map.insert(window.to_string(), list);
        true
    }

    /// Every agent with its window, those waiting for the user first, then working, then idle.
    pub fn all(&self) -> Vec<(String, AgentStatus)> {
        let mut all: Vec<(String, AgentStatus)> =
            self.0.lock().unwrap().iter().flat_map(|(w, list)| list.iter().map(move |a| (w.clone(), a.clone()))).collect();
        all.sort_by_key(|(_, a)| a.activity);
        all
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Counts {
    pub working: usize,
    pub waiting: usize,
}

pub fn counts<'a>(agents: impl IntoIterator<Item = &'a AgentStatus>) -> Counts {
    agents.into_iter().fold(Counts::default(), |mut c, a| {
        match a.activity {
            Activity::Working => c.working += 1,
            Activity::Attention => c.waiting += 1,
            Activity::Idle => {}
        }
        c
    })
}

fn plural(n: usize, one: &str, many: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { many })
}

impl Counts {
    /// The icon variant: one waiting for the user wins over one working.
    pub fn variant(self) -> Activity {
        if self.waiting > 0 {
            Activity::Attention
        } else if self.working > 0 {
            Activity::Working
        } else {
            Activity::Idle
        }
    }

    /// Text next to the icon: how many agents wait for the user, nothing when none does.
    pub fn title(self) -> Option<String> {
        (self.waiting > 0).then(|| self.waiting.to_string())
    }

    pub fn tooltip(self) -> String {
        match (self.working, self.waiting) {
            (0, 0) => "Karen".into(),
            (0, waiting) => format!("{} waiting for you", plural(waiting, "agent", "agents")),
            (working, 0) => format!("{} working", plural(working, "agent", "agents")),
            (working, waiting) => format!("{} working, {waiting} waiting for you", plural(working, "agent", "agents")),
        }
    }
}

/// Menu text shows `&` alone as a mnemonic marker and drops it; `&&` is a literal one.
fn menu_text(s: &str) -> String {
    s.replace('&', "&&")
}

/// "Claude Code — karen (fix-login) — Waiting for you"
pub fn agent_text(a: &AgentStatus) -> String {
    let label = a.label.as_deref().filter(|l| !l.is_empty()).map(|l| format!(" ({l})")).unwrap_or_default();
    let state = match a.activity {
        Activity::Attention => "Waiting for you",
        Activity::Working => "Working",
        Activity::Idle => "Idle",
    };
    menu_text(&format!("{} — {}{label} — {state}", a.agent, a.repo_name))
}

/// The recent repositories the menu lists: favourites first, then the most recently opened.
pub fn recent_items(recent: &[RecentRepo]) -> Vec<&RecentRepo> {
    let mut items: Vec<&RecentRepo> = recent.iter().collect();
    items.sort_by_key(|r| (r.favorite != Some(true), std::cmp::Reverse(r.last_opened)));
    items.truncate(MAX_RECENT);
    items
}

/// What a tray menu item does.
#[derive(Debug, PartialEq)]
pub enum Action<'a> {
    ShowAgent { window: &'a str, key: &'a str },
    OpenRecent(&'a str),
    Open,
    Preferences,
    Quit,
}

pub fn agent_id(window: &str, key: &str) -> String {
    // window labels are `main` or `main-<n>`: the first colon ends it
    format!("{ID_PREFIX}agent:{window}:{key}")
}

pub fn recent_id(path: &str) -> String {
    format!("{ID_PREFIX}recent:{path}")
}

pub fn parse_id(id: &str) -> Option<Action<'_>> {
    let rest = id.strip_prefix(ID_PREFIX)?;
    if let Some(agent) = rest.strip_prefix("agent:") {
        let (window, key) = agent.split_once(':')?;
        return Some(Action::ShowAgent { window, key });
    }
    if let Some(path) = rest.strip_prefix("recent:") {
        return Some(Action::OpenRecent(path));
    }
    match rest {
        "open" => Some(Action::Open),
        "preferences" => Some(Action::Preferences),
        "quit" => Some(Action::Quit),
        _ => None,
    }
}

fn store_bool(app: &AppHandle, key: &str) -> bool {
    app.state::<Backend>().store.lock().unwrap().preference_bool(key).unwrap_or(true)
}

/// A window reported its agents (an empty list when it has none, or when it closes or reloads).
pub fn set_agents(app: &AppHandle, window: &str, list: Vec<AgentStatus>) {
    if app.state::<Agents>().set(window, list) {
        refresh(app);
    }
}

#[cfg(target_os = "macos")]
pub use native::{apply_preferences, handle_menu_event, refresh};

#[cfg(not(target_os = "macos"))]
pub fn apply_preferences(_app: &AppHandle) {}
#[cfg(not(target_os = "macos"))]
pub fn refresh(_app: &AppHandle) {}
#[cfg(not(target_os = "macos"))]
pub fn handle_menu_event(_app: &AppHandle, _id: &str) -> bool {
    false
}

#[cfg(target_os = "macos")]
mod native {
    use tauri::image::Image;
    use tauri::menu::{Menu, MenuBuilder, MenuItem, PredefinedMenuItem, SubmenuBuilder};
    use tauri::tray::{TrayIcon, TrayIconBuilder};
    use tauri::{Emitter, WebviewWindow, Wry};

    use super::*;
    use crate::{launch, menu};

    const TRAY_ID: &str = "karen";
    const ICON_IDLE: &[u8] = include_bytes!("../icons/tray/idle.png");
    const ICON_WORKING: &[u8] = include_bytes!("../icons/tray/working.png");
    const ICON_ATTENTION: &[u8] = include_bytes!("../icons/tray/attention.png");

    fn icon(variant: Activity) -> tauri::Result<Image<'static>> {
        Image::from_bytes(match variant {
            Activity::Idle => ICON_IDLE,
            Activity::Working => ICON_WORKING,
            Activity::Attention => ICON_ATTENTION,
        })
    }

    fn build_menu(app: &AppHandle, agents: &[(String, AgentStatus)]) -> tauri::Result<Menu<Wry>> {
        let mut menu = MenuBuilder::new(app);
        if agents.is_empty() {
            menu = menu.item(&MenuItem::with_id(app, "tray:none", "No coding agents running", false, None::<&str>)?);
        }
        for (window, a) in agents {
            menu = menu.item(&MenuItem::with_id(app, agent_id(window, &a.key), agent_text(a), true, None::<&str>)?);
        }
        let recent = app.state::<Backend>().store.lock().unwrap().get().recent;
        let items = recent_items(&recent);
        let mut submenu = SubmenuBuilder::new(app, "Recent Repositories");
        if items.is_empty() {
            submenu = submenu.item(&MenuItem::with_id(app, "tray:noRecent", "No recent repositories", false, None::<&str>)?);
        }
        for r in items {
            submenu = submenu.item(&MenuItem::with_id(app, recent_id(&r.path), menu_text(&r.name), true, None::<&str>)?);
        }
        menu.item(&PredefinedMenuItem::separator(app)?)
            .item(&MenuItem::with_id(app, "tray:open", "Open Karen", true, None::<&str>)?)
            .item(&submenu.build()?)
            .item(&PredefinedMenuItem::separator(app)?)
            .item(&MenuItem::with_id(app, "tray:preferences", "Preferences…", true, None::<&str>)?)
            .item(&MenuItem::with_id(app, "tray:quit", "Quit Karen", true, None::<&str>)?)
            .build()
    }

    fn tray(app: &AppHandle) -> Option<TrayIcon<Wry>> {
        app.tray_by_id(TRAY_ID)
    }

    /// Show or remove the icon as the preferences say, then bring what it shows up to date.
    pub fn apply_preferences(app: &AppHandle) {
        let wanted = store_bool(app, "showMenuBarIcon");
        match (wanted, tray(app).is_some()) {
            (true, false) => {
                let built = icon(Activity::Idle).and_then(|i| TrayIconBuilder::with_id(TRAY_ID).icon(i).icon_as_template(true).tooltip("Karen").build(app));
                if let Err(e) = built {
                    eprintln!("menu bar icon: {e}");
                }
            }
            (false, true) => drop(app.remove_tray_by_id(TRAY_ID)),
            _ => {}
        }
        refresh(app);
    }

    /// Redraw the icon, its count, tooltip and menu, and the Dock badge. Runs on the main thread, one redraw after
    /// the other, so a late one never shows an older state.
    pub fn refresh(app: &AppHandle) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || redraw(&handle));
    }

    /// The number of agents waiting for the user on the Dock icon (it goes with the other "an agent needs you"
    /// signals); set on the application, so it clears even once the last window has closed.
    fn set_dock_badge(count: usize) {
        use objc2_app_kit::NSApplication;
        use objc2_foundation::{MainThreadMarker, NSString};
        let Some(mtm) = MainThreadMarker::new() else { return };
        let label = (count > 0).then(|| NSString::from_str(&count.to_string()));
        NSApplication::sharedApplication(mtm).dockTile().setBadgeLabel(label.as_deref());
    }

    fn redraw(app: &AppHandle) {
        let agents = app.state::<Agents>().all();
        let c = counts(agents.iter().map(|(_, a)| a));
        set_dock_badge(if store_bool(app, "agentNotifications") { c.waiting } else { 0 });
        let Some(tray) = tray(app) else { return };
        if let Ok(image) = icon(c.variant()) {
            let _ = tray.set_icon_with_as_template(Some(image), true);
        }
        let _ = tray.set_title(c.title());
        let _ = tray.set_tooltip(Some(c.tooltip()));
        match build_menu(app, &agents) {
            Ok(menu) => drop(tray.set_menu(Some(menu))),
            Err(e) => eprintln!("menu bar menu: {e}"),
        }
    }

    fn bring_forward(w: &WebviewWindow) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }

    /// The window to show: the focused one, else the main one, else any; None when the app has no window.
    fn any_window(app: &AppHandle) -> Option<WebviewWindow> {
        let windows = app.webview_windows();
        windows.values().find(|w| w.is_focused().unwrap_or(false)).or_else(|| windows.get("main")).or_else(|| windows.values().next()).cloned()
    }

    /// Handle a `tray:` menu id; false for any other id.
    pub fn handle_menu_event(app: &AppHandle, id: &str) -> bool {
        let Some(action) = parse_id(id) else { return id.starts_with(ID_PREFIX) };
        match action {
            Action::ShowAgent { window, key } => {
                if let Some(w) = app.get_webview_window(window) {
                    bring_forward(&w);
                    let _ = app.emit_to(window, EVT_SHOW_AGENT, key);
                }
            }
            Action::OpenRecent(path) => launch::deliver(app, vec![launch::OpenRequest { path: path.to_string(), source: "tray" }], crate::create_window),
            Action::Open => match any_window(app) {
                Some(w) => bring_forward(&w),
                None => drop(crate::create_window(app)),
            },
            Action::Preferences => {
                if let Some(w) = any_window(app) {
                    bring_forward(&w);
                }
                menu::send_command(app, "app:preferences");
            }
            Action::Quit => app.exit(0),
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(key: &str, activity: Activity) -> AgentStatus {
        AgentStatus { key: key.into(), repo: "/r".into(), repo_name: "r".into(), agent: "Claude Code".into(), label: None, activity }
    }

    #[test]
    fn set_reports_changes_only() {
        let agents = Agents::default();
        assert!(!agents.set("main", vec![]));
        assert!(agents.set("main", vec![agent("a", Activity::Working)]));
        assert!(!agents.set("main", vec![agent("a", Activity::Working)]));
        assert!(agents.set("main", vec![agent("a", Activity::Attention)]));
        assert!(agents.set("main", vec![]));
        assert!(agents.all().is_empty());
    }

    #[test]
    fn all_lists_waiting_agents_first_across_windows() {
        let agents = Agents::default();
        agents.set("main", vec![agent("a", Activity::Idle), agent("b", Activity::Working)]);
        agents.set("main-1", vec![agent("c", Activity::Attention), agent("d", Activity::Working)]);
        let order: Vec<(String, String)> = agents.all().into_iter().map(|(w, a)| (w, a.key)).collect();
        let expected = [("main-1", "c"), ("main", "b"), ("main-1", "d"), ("main", "a")];
        assert_eq!(order, expected.map(|(w, k)| (w.to_string(), k.to_string())));
    }

    #[test]
    fn counts_pick_the_icon_title_and_tooltip() {
        let none = counts(&[agent("a", Activity::Idle)]);
        assert_eq!((none.variant(), none.title(), none.tooltip()), (Activity::Idle, None, "Karen".to_string()));
        let working = counts(&[agent("a", Activity::Working), agent("b", Activity::Working)]);
        assert_eq!((working.variant(), working.title(), working.tooltip()), (Activity::Working, None, "2 agents working".to_string()));
        let both = counts(&[agent("a", Activity::Working), agent("b", Activity::Attention)]);
        assert_eq!(
            (both.variant(), both.title(), both.tooltip()),
            (Activity::Attention, Some("1".to_string()), "1 agent working, 1 waiting for you".to_string())
        );
        let waiting = counts(&[agent("a", Activity::Attention)]);
        assert_eq!(waiting.tooltip(), "1 agent waiting for you");
    }

    #[test]
    fn agent_text_names_the_agent_repo_label_and_state() {
        let mut a = agent("a", Activity::Attention);
        assert_eq!(agent_text(&a), "Claude Code — r — Waiting for you");
        a.label = Some("fix & test".into());
        a.activity = Activity::Working;
        assert_eq!(agent_text(&a), "Claude Code — r (fix && test) — Working");
        a.label = Some(String::new());
        assert_eq!(agent_text(&a), "Claude Code — r — Working");
    }

    #[test]
    fn recent_items_put_favorites_first_and_keep_ten() {
        let repo =
            |n: usize, favorite: bool| RecentRepo { path: format!("/{n}"), name: n.to_string(), last_opened: n as i64, favorite: favorite.then_some(true) };
        let recent: Vec<RecentRepo> = (0..15).map(|n| repo(n, n == 2 || n == 7)).collect();
        let names: Vec<&str> = recent_items(&recent).iter().map(|r| r.name.as_str()).collect();
        assert_eq!(names, ["7", "2", "14", "13", "12", "11", "10", "9", "8", "6"]);
    }

    #[test]
    fn menu_ids_round_trip() {
        let id = agent_id("main-2", "term:7:x");
        assert_eq!(parse_id(&id), Some(Action::ShowAgent { window: "main-2", key: "term:7:x" }));
        assert_eq!(parse_id(&recent_id("/a:b/c")), Some(Action::OpenRecent("/a:b/c")));
        assert_eq!(parse_id("tray:open"), Some(Action::Open));
        assert_eq!(parse_id("tray:preferences"), Some(Action::Preferences));
        assert_eq!(parse_id("tray:quit"), Some(Action::Quit));
        assert_eq!(parse_id("tray:none"), None);
        assert_eq!(parse_id("app:preferences"), None);
    }
}
