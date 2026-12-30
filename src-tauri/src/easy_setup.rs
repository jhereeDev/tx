//! Native Windows onboarding. Only fixed installer commands are ever sent to a shell.
//! Public replies contain enums/version numbers, never authentication output or identity.
use crate::{
    agent_accounts::Account,
    agent_cli,
    agent_process::{self, ProcessResult, Request},
};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex,
    },
};

pub const CLAUDE_INSTALL: &str = "irm https://claude.ai/install.ps1 | iex";
pub const CODEX_INSTALL: &str = "irm https://chatgpt.com/codex/install.ps1 | iex";
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    pub state: &'static str,
    pub version: Option<String>,
}
fn reply(state: &'static str) -> Reply {
    Reply {
        state,
        version: None,
    }
}
fn provider(a: &Account) -> Result<(), String> {
    if !matches!(a.provider.as_str(), "claude" | "codex")
        || a.runtime != "native"
        || !matches!(a.auth_mode.as_str(), "cli-current" | "cli-isolated")
        || a.endpoint.is_some()
        || a.env_key.is_some()
    {
        return Err("Choose a Windows Claude or Codex sign-in.".into());
    }
    Ok(())
}
struct Session {
    id: String,
    cancel: Arc<AtomicBool>,
    busy: Mutex<bool>,
    done: Condvar,
}
#[derive(Default)]
pub struct Sessions {
    replacing: Mutex<()>,
    current: Mutex<Option<Arc<Session>>>,
}
impl Sessions {
    pub fn begin(&self, id: String) -> Result<(), String> {
        if id.len() > 80
            || id.len() < 8
            || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("Invalid setup session.".into());
        }
        // A reloaded main page replaces its abandoned session, after stopping its work.
        let _replacement = self.replacing.lock().unwrap();
        self.cancel_current(None);
        let mut slot = self.current.lock().unwrap();
        *slot = Some(Arc::new(Session {
            id,
            cancel: Arc::new(AtomicBool::new(false)),
            busy: Mutex::new(false),
            done: Condvar::new(),
        }));
        Ok(())
    }
    pub fn cancel(&self, id: Option<&str>) {
        let _replacement = self.replacing.lock().unwrap();
        self.cancel_current(id);
    }
    fn cancel_current(&self, id: Option<&str>) {
        let session = self.current.lock().unwrap().clone();
        if let Some(s) = session.filter(|s| id.is_none_or(|id| s.id == id)) {
            s.cancel.store(true, Ordering::Release);
            let mut busy = s.busy.lock().unwrap();
            while *busy {
                busy = s.done.wait(busy).unwrap();
            }
            drop(busy);
            let mut slot = self.current.lock().unwrap();
            if slot.as_ref().is_some_and(|v| Arc::ptr_eq(v, &s)) {
                *slot = None;
            }
        }
    }
    pub fn run(
        &self,
        id: &str,
        f: impl FnOnce(Arc<AtomicBool>) -> Result<Reply, String>,
    ) -> Result<Reply, String> {
        let s = self
            .current
            .lock()
            .unwrap()
            .as_ref()
            .filter(|s| s.id == id)
            .cloned()
            .ok_or("Setup has closed.")?;
        {
            let mut busy = s.busy.lock().unwrap();
            if s.cancel.load(Ordering::Acquire) {
                return Ok(reply("cancelled"));
            }
            if *busy {
                return Err("Wait for the current setup step.".into());
            }
            *busy = true;
        }
        struct Done(Arc<Session>);
        impl Drop for Done {
            fn drop(&mut self) {
                *self.0.busy.lock().unwrap() = false;
                self.0.done.notify_all();
            }
        }
        let _done = Done(s.clone());
        let result = f(s.cancel.clone());
        if s.cancel.load(Ordering::Acquire) {
            Ok(reply("cancelled"))
        } else {
            result
        }
    }
}
trait Host {
    fn resolve(&self, provider: &str, cwd: &Path) -> Result<Option<PathBuf>, String>;
    fn run(&self, r: Request, cancel: Arc<AtomicBool>) -> Result<ProcessResult, String>;
}
struct Native;
impl Host for Native {
    fn resolve(&self, provider: &str, cwd: &Path) -> Result<Option<PathBuf>, String> {
        if let Ok(p) = agent_process::resolve_builtin(provider, cwd) {
            return Ok(Some(p));
        }
        let home = std::env::var_os("USERPROFILE").ok_or("Could not check")?;
        let candidate = if provider == "claude" {
            PathBuf::from(home).join(".local/bin/claude.exe")
        } else {
            PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Could not check")?)
                .join("Programs/OpenAI/Codex/bin/codex.exe")
        };
        let mut candidates = vec![candidate];
        if let Some(appdata) = std::env::var_os("APPDATA") {
            candidates.push(
                PathBuf::from(appdata)
                    .join("npm")
                    .join(format!("{provider}.cmd")),
            );
        }
        for candidate in candidates {
            match std::fs::canonicalize(&candidate) {
                Ok(real) if real.is_file() && !real.starts_with(cwd) => return Ok(Some(candidate)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                _ => return Err("Could not check".into()),
            }
        }
        Ok(None)
    }
    fn run(&self, r: Request, c: Arc<AtomicBool>) -> Result<ProcessResult, String> {
        agent_process::run(r, c)
    }
}
fn request(
    a: &Account,
    cwd: &Path,
    program: PathBuf,
    args: Vec<String>,
    seconds: u64,
) -> Result<Request, String> {
    let mut env = agent_cli::runtime_environment();
    if a.auth_mode == "cli-isolated" {
        let config = PathBuf::from(
            a.config_dir
                .as_ref()
                .ok_or("Account configuration is missing.")?,
        );
        if !config.is_absolute() || config.starts_with(cwd) {
            return Err("Account configuration must be outside setup.".into());
        }
        env.insert(
            agent_cli::home_variable(&a.provider).into(),
            config.to_string_lossy().into_owned(),
        );
    }
    Ok(Request {
        program,
        args,
        cwd: cwd.into(),
        env,
        remove_env: vec![],
        stdin: String::new(),
        timeout_seconds: seconds,
    })
}
fn status(provider: &str, r: &ProcessResult) -> Reply {
    if r.cancelled {
        return reply("cancelled");
    }
    if provider == "claude" {
        if !r.stderr.trim().is_empty() {
            return reply("unknown");
        }
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&r.stdout) {
            if r.exit_code == 0
                && v["loggedIn"] == true
                && v["authMethod"] == "claude.ai"
                && v["apiProvider"] == "firstParty"
                && (v["apiKeySource"].is_null() || v["apiKeySource"] == "none")
            {
                return reply("signedIn");
            }
            if r.exit_code == 1 && v["loggedIn"] == false && v["authMethod"] == "none" {
                return reply("signedOut");
            }
        }
    } else {
        let text = match (r.stdout.trim(), r.stderr.trim()) {
            ("", s) | (s, "") => s,
            _ => return reply("unknown"),
        };
        if r.exit_code == 0 && text == "Logged in using ChatGPT" {
            return reply("signedIn");
        }
        if r.exit_code == 1 && text == "Not logged in" {
            return reply("signedOut");
        }
    }
    reply("unknown")
}
fn version(provider: &str, r: ProcessResult) -> Reply {
    if r.cancelled {
        return reply("cancelled");
    }
    if r.exit_code != 0 || !r.stderr.trim().is_empty() {
        return reply("unknown");
    }
    let text = r.stdout.trim();
    let raw = if provider == "claude" {
        text.strip_suffix(" (Claude Code)")
    } else {
        text.strip_prefix("codex-cli ")
    };
    let Some(raw) = raw.filter(|v| v.len() < 60) else {
        return reply("unknown");
    };
    if semver::Version::parse(raw).is_err() {
        return reply("unknown");
    }
    Reply {
        state: "installed",
        version: Some(raw.into()),
    }
}
fn checked(
    host: &impl Host,
    a: &Account,
    cwd: &Path,
    cancel: Arc<AtomicBool>,
) -> Result<Reply, String> {
    let Some(p) = host.resolve(&a.provider, cwd)? else {
        return Ok(reply("missing"));
    };
    let r = host.run(request(a, cwd, p, vec!["--version".into()], 15)?, cancel)?;
    Ok(version(&a.provider, r))
}
fn auth(host: &impl Host, a: &Account, cwd: &Path, c: Arc<AtomicBool>) -> Result<Reply, String> {
    if a.auth_mode == "cli-isolated"
        && !Path::new(a.config_dir.as_ref().ok_or("Could not check")?)
            .try_exists()
            .map_err(|_| "Could not check")?
    {
        return Ok(reply("signedOut"));
    }
    let p = host.resolve(&a.provider, cwd)?.ok_or("Could not check")?;
    let args = if a.provider == "claude" {
        vec![
            "--setting-sources",
            "user",
            "--strict-mcp-config",
            "auth",
            "status",
            "--json",
        ]
    } else {
        vec!["login", "status"]
    };
    Ok(status(
        &a.provider,
        &host.run(
            request(a, cwd, p, args.into_iter().map(str::to_owned).collect(), 15)?,
            c,
        )?,
    ))
}
fn execute(
    host: &impl Host,
    a: &Account,
    cwd: &Path,
    action: &str,
    confirmed: bool,
    cancel: Arc<AtomicBool>,
    shell: PathBuf,
) -> Result<Reply, String> {
    provider(a)?;
    if cancel.load(Ordering::Acquire) {
        return Ok(reply("cancelled"));
    }
    match action {
        "detect" => checked(host, a, cwd, cancel),
        "status" => auth(host, a, cwd, cancel),
        "install" => {
            if !confirmed {
                return Err("Choose Install to allow this download.".into());
            }
            // Existence, not successful --version, is the no-reinstall gate.
            if host.resolve(&a.provider, cwd)?.is_some() {
                return checked(host, a, cwd, cancel);
            }
            let script = if a.provider == "claude" {
                CLAUDE_INSTALL
            } else {
                CODEX_INSTALL
            };
            let mut r = request(
                a,
                cwd,
                shell,
                [
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    script,
                ]
                .into_iter()
                .map(str::to_owned)
                .collect(),
                600,
            )?;
            r.env.remove(agent_cli::home_variable(&a.provider)); // installer is per Windows user, not per sign-in
            let done = host.run(r, cancel.clone())?;
            if done.cancelled {
                return Ok(reply("cancelled"));
            }
            if done.exit_code != 0 {
                return Ok(reply("installFailed"));
            }
            checked(host, a, cwd, cancel)
        }
        "login" => {
            if !confirmed {
                return Err("Choose Sign in to open your browser.".into());
            }
            let before = auth(host, a, cwd, cancel.clone())?;
            if before.state != "signedOut" {
                return Ok(before);
            }
            if a.auth_mode == "cli-isolated" {
                std::fs::create_dir_all(
                    a.config_dir
                        .as_ref()
                        .ok_or("Account configuration is missing.")?,
                )
                .map_err(|_| "Could not prepare this sign-in.")?;
            }
            let p = host.resolve(&a.provider, cwd)?.ok_or("Could not check")?;
            let done = host.run(
                request(a, cwd, p, agent_cli::login_args(&a.provider), 300)?,
                cancel.clone(),
            )?;
            if done.cancelled {
                return Ok(reply("cancelled"));
            }
            let after = auth(host, a, cwd, cancel)?;
            if after.state == "signedOut" {
                Ok(reply("needsTerminal"))
            } else {
                Ok(after)
            }
        }
        _ => Err("Unknown setup step.".into()),
    }
}
/// Fresh empty working directory; project configuration is never loaded during onboarding.
pub fn run(
    a: &Account,
    action: &str,
    confirmed: bool,
    cancel: Arc<AtomicBool>,
) -> Result<Reply, String> {
    if !cfg!(windows) {
        return Err("Easy setup is available on Windows.".into());
    }
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "Could not start setup.")?;
    let cwd = std::env::temp_dir().join(format!(
        "tx-setup-{}",
        bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
    ));
    std::fs::create_dir(&cwd).map_err(|_| "Could not prepare setup.")?;
    struct Folder(PathBuf);
    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _folder = Folder(cwd.clone());
    let shell = PathBuf::from(
        std::env::var_os("SystemRoot").ok_or("Could not locate Windows PowerShell.")?,
    )
    .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let result = execute(&Native, a, &cwd, action, confirmed, cancel, shell)
        .unwrap_or_else(|_| reply("unknown"));
    // Existing terminals resolve PATH in this process. No persistent PATH/settings change.
    if result.state == "installed" {
        if let Ok(Some(p)) = Native.resolve(&a.provider, &cwd) {
            if let Some(parent) = p.parent() {
                let old = std::env::var_os("PATH").unwrap_or_default();
                let mut paths: Vec<PathBuf> = std::env::split_paths(&old).collect();
                if !paths.iter().any(|v| v == parent) {
                    paths.push(parent.into());
                    if let Ok(path) = std::env::join_paths(paths) {
                        std::env::set_var("PATH", path);
                    }
                }
            }
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::VecDeque, sync::atomic::AtomicUsize};
    fn a(provider: &str) -> Account {
        Account {
            id: "test".into(),
            name: "Test".into(),
            provider: provider.into(),
            model: String::new(),
            endpoint: None,
            auth_mode: "cli-current".into(),
            env_key: None,
            config_dir: None,
            runtime: "native".into(),
            permissions: "normal".into(),
        }
    }
    fn output(code: i32, text: &str) -> ProcessResult {
        ProcessResult {
            exit_code: code,
            stdout: text.into(),
            stderr: String::new(),
            cancelled: false,
        }
    }
    struct Fake {
        present: AtomicBool,
        results: Mutex<VecDeque<ProcessResult>>,
        calls: Mutex<Vec<Request>>,
    }
    impl Fake {
        fn new(present: bool, results: Vec<ProcessResult>) -> Self {
            Self {
                present: AtomicBool::new(present),
                results: Mutex::new(results.into()),
                calls: Mutex::new(vec![]),
            }
        }
    }
    impl Host for Fake {
        fn resolve(&self, _: &str, _: &Path) -> Result<Option<PathBuf>, String> {
            Ok(self
                .present
                .load(Ordering::SeqCst)
                .then(|| PathBuf::from("/fake/cli")))
        }
        fn run(&self, r: Request, _: Arc<AtomicBool>) -> Result<ProcessResult, String> {
            if r.args.contains(&"-Command".to_owned()) {
                self.present.store(true, Ordering::SeqCst);
            }
            self.calls.lock().unwrap().push(r);
            self.results
                .lock()
                .unwrap()
                .pop_front()
                .ok_or("fake error with private output".into())
        }
    }
    fn exec(f: &Fake, p: &str, action: &str, yes: bool) -> Result<Reply, String> {
        execute(
            f,
            &a(p),
            Path::new("/empty"),
            action,
            yes,
            Arc::new(AtomicBool::new(false)),
            PathBuf::from("/windows/powershell.exe"),
        )
    }
    #[test]
    fn missing_detection_runs_nothing() {
        let f = Fake::new(false, vec![]);
        assert_eq!(
            exec(&f, "claude", "detect", false).unwrap().state,
            "missing"
        );
        assert!(f.calls.lock().unwrap().is_empty());
    }
    #[test]
    fn versions_are_bounded_and_recognized() {
        for (p, s, v) in [
            ("claude", "2.1.358 (Claude Code)", "2.1.358"),
            ("codex", "codex-cli 0.180.0", "0.180.0"),
        ] {
            let f = Fake::new(true, vec![output(0, s)]);
            assert_eq!(
                exec(&f, p, "detect", false).unwrap().version.as_deref(),
                Some(v)
            );
        }
        assert_eq!(
            version("codex", output(0, "progress only")).state,
            "unknown"
        );
    }
    #[test]
    fn installation_requires_yes() {
        let f = Fake::new(false, vec![]);
        assert!(exec(&f, "claude", "install", false).is_err());
        assert!(f.calls.lock().unwrap().is_empty());
    }
    #[test]
    fn installed_even_broken_is_never_reinstalled() {
        let f = Fake::new(true, vec![output(1, "failure")]);
        assert_eq!(exec(&f, "codex", "install", true).unwrap().state, "unknown");
        assert_eq!(f.calls.lock().unwrap()[0].args, ["--version"]);
    }
    #[test]
    fn installer_uses_only_maker_constant_and_checks_again() {
        for (p, script, v) in [
            ("claude", CLAUDE_INSTALL, "2.1.358 (Claude Code)"),
            ("codex", CODEX_INSTALL, "codex-cli 0.180.0"),
        ] {
            let f = Fake::new(
                false,
                vec![output(0, "private installer output"), output(0, v)],
            );
            assert_eq!(exec(&f, p, "install", true).unwrap().state, "installed");
            let calls = f.calls.lock().unwrap();
            assert_eq!(calls.len(), 2);
            assert_eq!(
                calls[0].args,
                [
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    script
                ]
            );
            assert_eq!(calls[0].cwd, Path::new("/empty"));
            assert_eq!(calls[0].timeout_seconds, 600);
            assert_eq!(calls[1].args, ["--version"]);
        }
    }
    #[test]
    fn install_failure_is_not_raw_output() {
        let f = Fake::new(false, vec![output(1, "private output")]);
        let r = exec(&f, "claude", "install", true).unwrap();
        assert_eq!(r.state, "installFailed");
        assert!(!serde_json::to_string(&r).unwrap().contains("private"));
    }
    #[test]
    fn status_requires_consumer_auth_and_exact_envelope() {
        assert_eq!(status("claude",&output(0,r#"{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"private"}"#)).state,"signedIn");
        assert_eq!(
            status(
                "claude",
                &output(1, r#"{"loggedIn":false,"authMethod":"none"}"#)
            )
            .state,
            "signedOut"
        );
        for text in [
            "{}",
            r#"{"loggedIn":true,"authMethod":"api_key"}"#,
            "Login successful",
        ] {
            assert_eq!(status("claude", &output(0, text)).state, "unknown");
        }
        assert_eq!(
            status("codex", &output(0, "Logged in using ChatGPT")).state,
            "signedIn"
        );
        assert_eq!(
            status("codex", &output(1, "Not logged in")).state,
            "signedOut"
        );
        assert_eq!(
            status("codex", &output(0, "Logged in using API key: private")).state,
            "unknown"
        );
    }
    #[test]
    fn browser_login_is_followed_by_status() {
        let f = Fake::new(
            true,
            vec![
                output(1, "Not logged in"),
                output(0, "private login URL"),
                output(0, "Logged in using ChatGPT"),
            ],
        );
        assert_eq!(exec(&f, "codex", "login", true).unwrap().state, "signedIn");
        let calls = f.calls.lock().unwrap();
        assert_eq!(
            calls.iter().map(|r| r.args.clone()).collect::<Vec<_>>(),
            vec![
                vec!["login", "status"],
                vec!["login"],
                vec!["login", "status"]
            ]
        );
    }
    #[test]
    fn existing_sign_in_does_not_login_again() {
        let f = Fake::new(true, vec![output(0, "Logged in using ChatGPT")]);
        assert_eq!(exec(&f, "codex", "login", true).unwrap().state, "signedIn");
        assert_eq!(f.calls.lock().unwrap().len(), 1);
    }
    #[test]
    fn failed_browser_login_offers_provider_screen() {
        let f = Fake::new(
            true,
            vec![
                output(1, "Not logged in"),
                output(1, "needs code"),
                output(1, "Not logged in"),
            ],
        );
        assert_eq!(
            exec(&f, "codex", "login", true).unwrap().state,
            "needsTerminal"
        );
    }
    #[test]
    fn close_cancels_active_step_and_waits_for_it() {
        let s = Arc::new(Sessions::default());
        s.begin("fixture-session".into()).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let done = Arc::new(AtomicUsize::new(0));
        let work = s.clone();
        let finished = done.clone();
        let t = std::thread::spawn(move || {
            work.run("fixture-session", |cancel| {
                tx.send(()).unwrap();
                while !cancel.load(Ordering::Acquire) {
                    std::thread::yield_now();
                }
                finished.store(1, Ordering::Release);
                Ok(reply("installed"))
            })
        });
        rx.recv().unwrap();
        s.cancel(Some("fixture-session"));
        assert_eq!(done.load(Ordering::Acquire), 1);
        assert_eq!(t.join().unwrap().unwrap().state, "cancelled");
        assert!(s
            .run("fixture-session", |_| panic!("closed session ran"))
            .is_err());
        s.begin("next-session".into()).unwrap();
        s.cancel(None);
    }
    #[test]
    fn plain_folder_needs_no_git_and_preserves_existing() {
        let base = std::env::temp_dir().join(format!("tx-setup-folder-{}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let folder =
            crate::project::create_plain(base.to_str().unwrap(), "First conversation").unwrap();
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
        assert!(
            crate::project::create_plain(base.to_str().unwrap(), "First conversation").is_err()
        );
        std::fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn new_page_replaces_idle_or_running_setup() {
        let sessions = Arc::new(Sessions::default());
        sessions.begin("idle-page".into()).unwrap();
        sessions.begin("running-page".into()).unwrap();
        assert!(sessions
            .run("idle-page", |_| panic!("old page resumed"))
            .is_err());
        let (tx, rx) = std::sync::mpsc::channel();
        let old = sessions.clone();
        let worker = std::thread::spawn(move || {
            old.run("running-page", |cancel| {
                tx.send(()).unwrap();
                while !cancel.load(Ordering::Acquire) {
                    std::thread::yield_now();
                }
                Ok(reply("installed"))
            })
        });
        rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap();
        sessions.begin("replacement-page".into()).unwrap();
        assert_eq!(worker.join().unwrap().unwrap().state, "cancelled");
        // A delayed close from the old document must not close its replacement.
        sessions.cancel(Some("running-page"));
        assert_eq!(
            sessions
                .run("replacement-page", |_| Ok(reply("missing")))
                .unwrap()
                .state,
            "missing"
        );
        sessions.cancel(None);
    }

    #[test]
    #[ignore]
    fn ignores_stop_fixture() {
        // Disposable child of agent_process's normal worker; never a real installer.
        #[cfg(unix)]
        unsafe {
            libc::signal(libc::SIGTERM, libc::SIG_IGN);
        }
        use std::io::Write;
        println!("READY");
        std::io::stdout().flush().unwrap();
        std::thread::sleep(std::time::Duration::from_secs(60));
    }

    #[cfg(any(target_os = "linux", windows))]
    #[test]
    fn closing_tx_reaps_process_that_ignores_stop_in_seconds() {
        use std::time::{Duration, Instant};
        let sessions = Arc::new(Sessions::default());
        sessions.begin("closing-window".into()).unwrap();
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let work = sessions.clone();
        let worker = std::thread::spawn(move || {
            work.run("closing-window", |cancel| {
                let r = Request {
                    program: std::env::current_exe().unwrap(),
                    args: vec![
                        "--exact".into(),
                        "easy_setup::tests::ignores_stop_fixture".into(),
                        "--ignored".into(),
                        "--nocapture".into(),
                    ],
                    cwd: std::env::temp_dir(),
                    env: agent_cli::runtime_environment(),
                    remove_env: vec![],
                    stdin: String::new(),
                    timeout_seconds: 20,
                };
                let result = agent_process::run_with_lines(
                    r,
                    cancel,
                    Arc::new(move |_, line| {
                        if line == "READY" {
                            let _ = ready_tx.send(());
                        }
                    }),
                )?;
                assert!(result.cancelled);
                Ok(reply("cancelled"))
            })
        });
        let ready = ready_rx.recv_timeout(Duration::from_secs(8));
        let began = Instant::now();
        sessions.cancel(None);
        let result = worker.join().unwrap();
        assert!(ready.is_ok(), "fixture did not start");
        assert!(
            began.elapsed() < Duration::from_secs(6),
            "shutdown took {:?}",
            began.elapsed()
        );
        assert_eq!(result.unwrap().state, "cancelled");
    }
}
