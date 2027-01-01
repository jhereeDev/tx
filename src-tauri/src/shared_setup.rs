//! Rules and connections the user sets once for every AI. TX gives them to an AI when it opens, for that launch only.
//! Nothing is written to the settings of an AI or into a project. A key is never kept here, only the name of the
//! environment variable that holds it.
use crate::{settings, terminal_control::{secret, secret_name}};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{fs, path::Path};

const RULES: usize = 20;
const RULE: usize = 300;
const CONNECTIONS: usize = 12;
/// Codex and Grok get the rules as one argument, and all arguments together may have 4096 bytes.
const SHORT: usize = 700;
/// All connections that are on, as Codex gets them. A terminal takes 4096 bytes of arguments in all, and TX needs a part of them itself.
const FIT: usize = 1500;
const NAMED: &str = "The user's own rules for every AI, set in TX. Follow them unless the user says otherwise in this conversation:";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Connection {
    pub name: String,
    #[serde(default)] pub label: String,
    /// A program on this computer. Empty when `url` is set.
    #[serde(default)] pub command: String,
    #[serde(default)] pub args: Vec<String>,
    #[serde(default)] pub url: String,
    /// Names of environment variables, never their values.
    #[serde(default)] pub variables: Vec<String>,
    #[serde(default = "yes")] pub on: bool,
}
fn yes() -> bool { true }
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Shared { #[serde(default)] pub rules: Vec<String>, #[serde(default)] pub connections: Vec<Connection>,
    /// Entries of the saved list that could not be used. Never read from the file.
    #[serde(default, skip_deserializing)] pub left_out: usize }

fn word(text: &str, more: &str, most: usize) -> bool { !text.is_empty() && text.len() <= most && text.chars().all(|c| c.is_ascii_alphanumeric() || more.contains(c)) }
/// Programs that are scripts on Windows, where only cmd can start them.
fn script(command: &str) -> bool { ["npx", "npm", "pnpm", "yarn", "bunx"].contains(&command.trim_end_matches(".cmd").to_ascii_lowercase().as_str()) }
fn holds_key(args: &[String]) -> bool {
    args.iter().enumerate().any(|(n, arg)| secret(arg) || like_key(arg) || match arg.split_once('=') {
        Some((name, value)) => secret_name(name) && !value.is_empty(),
        None => arg.starts_with('-') && secret_name(arg) && args.get(n + 1).is_some_and(|next| !next.starts_with('-')),
    })
}
/// A login header, or a long word of mixed letters and numbers. No list knows every kind of key, so the window also says what not to enter.
fn like_key(text: &str) -> bool {
    let low = text.to_ascii_lowercase();
    if ["authorization:", "bearer ", "basic ", "x-api-key"].iter().any(|w| low.contains(w)) { return true; }
    text.split(|c: char| !(c.is_ascii_alphanumeric() || "_-".contains(c))).any(|w| w.len() >= 32 && w.chars().any(|c| c.is_ascii_uppercase()) && w.chars().any(|c| c.is_ascii_lowercase()) && w.chars().any(|c| c.is_ascii_digit()))
}
fn check_url(url: &str) -> Result<(), String> {
    let parsed = url::Url::parse(url).map_err(|_| "This is not a web address.")?;
    let here = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(parsed.scheme() == "https" || parsed.scheme() == "http" && here) { return Err("The address must start with https://.".into()); }
    if !parsed.username().is_empty() || parsed.password().is_some() || secret(url) || like_key(url) || parsed.query_pairs().any(|(name, _)| secret_name(&name) || name.eq_ignore_ascii_case("key")) { return Err(KEY.into()); }
    Ok(())
}
const KEY: &str = "This holds a key. TX never keeps one: put it in an environment variable and give TX only the name of that variable.";
const FULL: &str = "Together these connections are too long to start an AI with. Switch one off first.";
impl Connection {
    fn checked(mut self) -> Result<Self, String> {
        self.name = self.name.trim().to_ascii_lowercase();
        if !word(&self.name, "-_", 40) || self.name == "ax_terminal" { return Err("Choose a short name with letters, numbers and - only.".into()); }
        self.label = self.label.trim().chars().filter(|c| !c.is_control()).take(60).collect();
        if self.label.is_empty() { self.label = self.name.clone(); }
        self.command = self.command.trim().into(); self.url = self.url.trim().into();
        if self.command.is_empty() == self.url.is_empty() { return Err("Give either a program or a web address.".into()); }
        let texts: Vec<&String> = self.args.iter().chain([&self.command, &self.url]).collect();
        if self.args.len() > 20 || texts.iter().map(|t| t.len()).sum::<usize>() > 1000 { return Err("This is too long for a connection.".into()); }
        // The same limits as for every argument an AI is started with.
        if texts.iter().any(|t| t.chars().any(char::is_control) || t.contains(['%', '"', '\''])) { return Err("Quotes, % and line breaks are not possible here.".into()); }
        if script(&self.command) && self.args.iter().any(|a| a.contains(['&', '|', '<', '>', '^', '(', ')', '!'])) { return Err("These signs are not possible with this program: & | < > ^ ( ) !".into()); }
        if holds_key(&self.args) || [&self.name, &self.label, &self.command].iter().any(|t| secret(t) || like_key(t)) { return Err(KEY.into()); }
        if !self.url.is_empty() { if !self.args.is_empty() { return Err("A web address takes no arguments.".into()); } check_url(&self.url)?; }
        if self.variables.len() > 8 || self.variables.iter().any(|v| !word(v, "_", 80) || v.starts_with(|c: char| c.is_ascii_digit()) || secret(v)) { return Err("Give the name of an environment variable, not its value.".into()); }
        if !self.url.is_empty() && self.variables.len() > 1 { return Err("A web address can use one variable.".into()); }
        Ok(self)
    }
    fn program(&self, windows: bool) -> (String, Vec<String>) {
        if windows && script(&self.command) { return ("cmd".into(), ["/c".to_owned(), self.command.clone()].into_iter().chain(self.args.iter().cloned()).collect()); }
        (self.command.clone(), self.args.clone())
    }
    fn claude(&self) -> Value {
        if !self.url.is_empty() {
            let mut own = json!({"type": "http", "url": self.url});
            if let Some(name) = self.variables.first() { own["headers"] = json!({"Authorization": format!("Bearer ${{{name}}}")}); }
            return own;
        }
        let (command, args) = self.program(cfg!(windows));
        let mut own = json!({"command": command, "args": args});
        // Empty when it is not set, so one missing key does not stop the whole list.
        if !self.variables.is_empty() { own["env"] = self.variables.iter().map(|v| (v.clone(), json!(format!("${{{v}:-}}")))).collect::<Map<_, _>>().into(); }
        own
    }
    /// One TOML value. `checked` refused everything that could end a literal text.
    fn codex(&self) -> String {
        let list = |all: &[String]| all.iter().map(|a| format!("'{a}'")).collect::<Vec<_>>().join(",");
        if !self.url.is_empty() { return format!("{}={{url='{}'{}}}", self.name, self.url, self.variables.first().map(|v| format!(",bearer_token_env_var='{v}'")).unwrap_or_default()); }
        let (command, args) = self.program(cfg!(windows));
        format!("{}={{command='{command}',args=[{}]{}}}", self.name, list(&args), if self.variables.is_empty() { String::new() } else { format!(",env_vars=[{}]", list(&self.variables)) })
    }
}
fn rule(text: &str) -> Result<String, String> {
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() || text.chars().count() > RULE || text.chars().any(char::is_control) { return Err(format!("A rule is one sentence of at most {RULE} characters.")); }
    if secret(&text) || like_key(&text) { return Err("This looks like a key. Do not put one into a rule: every AI would read it.".into()); }
    Ok(text)
}
impl Shared {
    /// What came from a file or another process is checked again. A part that does not fit is left out.
    pub fn sane(self) -> Self {
        let given = self.rules.len() + self.connections.len();
        let mut connections: Vec<Connection> = vec![];
        for c in self.connections.into_iter().filter_map(|c| c.checked().ok()) { if connections.len() < CONNECTIONS && !connections.iter().any(|o| o.name == c.name) { connections.push(c); } }
        let rules: Vec<String> = self.rules.iter().filter_map(|r| rule(r).ok()).take(RULES).collect();
        let mut all = Self { left_out: given - rules.len() - connections.len(), rules, connections };
        // A list that is too long together would stop every start of Codex. The last ones are switched off, where the user sees it.
        while !all.fits() { if let Some(c) = all.connections.iter_mut().rev().find(|c| c.on) { c.on = false; } }
        all
    }
    fn fits(&self) -> bool { self.codex().is_none_or(|all| all.len() <= FIT) }
    fn open(&self) -> impl Iterator<Item = &Connection> { self.connections.iter().filter(|c| c.on) }
    /// The rules as an AI reads them. Empty when there are none.
    pub fn text(&self) -> String { if self.rules.is_empty() { String::new() } else { format!("{NAMED}\n{}", self.rules.iter().map(|r| format!("- {r}")).collect::<Vec<_>>().join("\n")) } }
    /// The same in one argument, or where to read it when it is long.
    pub fn line(&self, file: &str) -> String {
        if self.rules.is_empty() { return String::new(); }
        let all = format!(" {NAMED} {}", self.rules.iter().enumerate().map(|(n, r)| format!("({}) {}", n + 1, r.replace('"', "'").replace('%', " percent").split("''").filter(|p| !p.is_empty()).collect::<Vec<_>>().join("'"))).collect::<Vec<_>>().join(" "));
        if all.len() <= SHORT { all } else { format!(" The user's own rules for every AI are in the file {file}. Read it before you start, and follow them unless the user says otherwise.") }
    }
    pub fn claude(&self) -> Map<String, Value> { self.open().map(|c| (c.name.clone(), c.claude())).collect() }
    /// For one `-c`. It has to stand before TX's own `mcp_servers.ax_terminal…`, which are added to it.
    pub fn codex(&self) -> Option<String> { let all: Vec<_> = self.open().map(Connection::codex).collect(); (!all.is_empty()).then(|| format!("mcp_servers={{{}}}", all.join(","))) }
}

fn web_connection(shared:&Shared,name:&str)->Result<Connection,String>{
    let c=shared.connections.iter().find(|c|c.name==name && c.on).ok_or("This connection is off or no longer exists.")?.clone().checked()?;
    if c.url.is_empty(){return Err("This local tool does not need a web sign-in.".into());}
    Ok(c)
}
pub fn connection_login(shared:&Shared,provider:&str,name:&str)->Result<Vec<String>,String>{
    let c=web_connection(shared,name)?;
    if provider!="codex"{return Err("Use /mcp inside this AI to sign in to its connections.".into());}
    if !c.variables.is_empty(){return Err("This connection uses an environment variable instead of browser sign-in.".into());}
    Ok(vec!["-c".into(),format!("mcp_servers={{{}}}",c.codex()),"mcp".into(),"login".into(),c.name])
}
fn status(state:&str,text:&str)->Value{json!({"state":state,"text":text})}
fn codex_status(text:&str,name:&str)->Value{
    let value:Value=serde_json::from_str(text).unwrap_or(Value::Null);
    let found=value.as_array().and_then(|v|v.iter().find(|v|v["name"]==name));
    match found.and_then(|v|v["auth_status"].as_str()) {
        Some("o_auth"|"oauth")=>status("signedIn","Codex reports that this connection is signed in."),
        Some("not_logged_in")=>status("signIn","Sign in with Codex to use this connection."),
        Some("bearer_token")=>status("variable","Codex reports that this connection uses a key from its settings."),
        Some("unsupported")=>status("unknown","Codex cannot report a browser sign-in for this connection."),
        _=>status("unknown","Codex could not confirm sign-in; open its sign-in terminal or check again."),
    }
}
/// Only the CLI reads its credentials. No credential file, raw output or error reaches the window.
pub fn connection_status(shared:&Shared,account:&crate::agent_accounts::Account,workspace:&Path,name:&str)->Result<Value,String>{
    let c=web_connection(shared,name)?;
    if account.provider!="codex"{return Ok(status("unknown","This CLI cannot report sign-in for TX's per-launch connections; check /mcp inside the AI."));}
    if !c.variables.is_empty(){return Ok(status("variable","This connection uses an environment variable instead of browser sign-in."));}
    let mut request=crate::agent_cli::terminal_request(account,workspace).map_err(|_|"TX could not open this account's CLI; check its account setup.")?;
    request.args=vec!["-c".into(),format!("mcp_servers={{{}}}",c.codex()),"mcp".into(),"list".into(),"--json".into()];
    request.timeout_seconds=15;
    let result=crate::agent_process::run(request,std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)));
    Ok(match result {Ok(r) if r.exit_code==0&&!r.cancelled=>codex_status(&r.stdout,name),_=>status("unknown","Codex could not check this connection; check its sign-in terminal and try again.")})
}

fn home(data: &Path) -> std::path::PathBuf { data.join("shared-setup") }
pub fn load(data: &Path) -> Result<Shared, String> {
    let text = settings::read_recovery(&home(data))?.text;
    if text.is_empty() { return Ok(Shared::default()); }
    serde_json::from_str::<Shared>(&text).map(Shared::sane).map_err(|_| "Your rules and connections for all AIs could not be read.".into())
}
/// Several windows can be open, so every change starts from what is on the disk.
pub fn run(data: &Path, given: &Value) -> Result<Shared, String> {
    let action = given["action"].as_str().unwrap_or("");
    if action == "view" { return load(data); }
    let directory = home(data);
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let lock = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true).open(directory.join("lock")).map_err(|e| e.to_string())?;
    fs2::FileExt::lock_exclusive(&lock).map_err(|e| e.to_string())?;
    let mut all = load(data)?;
    let named = given["name"].as_str().unwrap_or("");
    match action {
        "add-rule" => {
            let new = rule(given["rule"].as_str().unwrap_or(""))?;
            if !all.rules.contains(&new) { if all.rules.len() >= RULES { return Err(format!("There can be {RULES} rules. Remove one first.")); } all.rules.push(new); }
        }
        "remove-rule" => all.rules.retain(|r| Some(r.as_str()) != given["rule"].as_str()),
        "connect" => {
            let new = serde_json::from_value::<Connection>(given["connection"].clone()).map_err(|_| "This connection is not complete.")?.checked()?;
            // Never silently another program under a name the user already allowed.
            if all.connections.iter().any(|c| c.name == new.name) { return Err(format!("There is already a connection named {}. Remove it first.", new.name)); }
            if all.connections.len() >= CONNECTIONS { return Err(format!("There can be {CONNECTIONS} connections. Remove one first.")); }
            all.connections.push(new);
            if !all.fits() { return Err(FULL.into()); }
        }
        "switch" => {
            all.connections.iter_mut().find(|c| c.name == named).ok_or("This connection is not there any more.")?.on = given["on"].as_bool().ok_or("Say on or off.")?;
            if !all.fits() { return Err(FULL.into()); }
        }
        "disconnect" => all.connections.retain(|c| c.name != named),
        _ => return Err("Unknown action.".into()),
    }
    settings::write_recovery(&directory, &serde_json::to_string(&all).map_err(|e| e.to_string())?)?;
    Ok(all)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn login_uses_only_the_selected_enabled_web_connection() {
        let shared:Shared=serde_json::from_value(json!({"connections":[{"name":"web","url":"https://example.com/mcp"},{"name":"local","command":"node"},{"name":"off","url":"https://example.com/off","on":false},{"name":"keyed","url":"https://example.com/keyed","variables":["API_KEY"]}]})).unwrap();
        let args=connection_login(&shared,"codex","web").unwrap();
        assert_eq!(&args[2..], &["mcp","login","web"]);
        assert_eq!(args[0],"-c");assert_eq!(args[1],"mcp_servers={web={url='https://example.com/mcp'}}");
        for name in ["local","off","keyed","missing"] { assert!(connection_login(&shared,"codex",name).is_err()); }
        assert!(connection_login(&shared,"claude","web").is_err());
    }
    #[test]
    fn connection_status_is_explicit_and_never_returns_cli_text() {
        let parsed=codex_status(r#"[{"name":"web","auth_status":"o_auth","transport":{"url":"https://example.com","http_headers":{"Authorization":"fixture-private"}}}]"#,"web");
        assert_eq!(parsed["state"],"signedIn");assert!(!parsed.to_string().contains("fixture-private"));
        assert_eq!(codex_status(r#"[{"name":"web","auth_status":"not_logged_in"}]"#,"web")["state"],"signIn");
        for input in ["broken",r#"[{"name":"other","auth_status":"o_auth"}]"#,r#"[{"name":"web","auth_status":"unknown"}]"#] {assert_eq!(codex_status(input,"web")["state"],"unknown");}
    }
    fn made(v: Value) -> Result<Connection, String> { serde_json::from_value::<Connection>(v).unwrap().checked() }
    #[test]
    fn keys_and_dangerous_texts_are_refused() {
        for (bad, why) in [
            (json!({"name": "a", "command": "npx", "args": ["--api-key", "abc"]}), "key"),
            (json!({"name": "a", "command": "npx", "args": ["TOKEN=abc"]}), "key"),
            (json!({"name": "a", "command": "npx", "args": ["ghp_abcdefghijklmnopqrstuvwxyz"]}), "key"),
            (json!({"name": "a", "command": "npx", "args": ["--header", "Authorization: Bearer abc"]}), "key"),
            (json!({"name": "a", "command": "npx", "args": ["aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dE3"]}), "key"),
            (json!({"name": "a", "label": "ghp_abcdefghijklmnopqrstuvwxyz", "command": "node"}), "key"),
            (json!({"name": "a", "url": "https://x.dev/mcp?token=abc"}), "key"),
            (json!({"name": "a", "url": "https://me:pw@x.dev/mcp"}), "key"),
            (json!({"name": "a", "url": "http://x.dev/mcp"}), "https"),
            (json!({"name": "a", "url": "file:///etc/passwd"}), "https"),
            (json!({"name": "a", "command": "npx", "args": ["x&calc"]}), "signs"),
            (json!({"name": "a", "command": "node", "args": ["it's"]}), "Quotes"),
            (json!({"name": "a", "command": "node", "url": "https://x.dev"}), "either"),
            (json!({"name": "a"}), "either"),
            (json!({"name": "ax_terminal", "command": "node"}), "name"),
            (json!({"name": "a.b", "command": "node"}), "name"),
            (json!({"name": "a", "command": "node", "variables": ["sk-abcdefghijklmnopqrstu"]}), "variable"),
        ] { let said = made(bad.clone()).unwrap_err(); assert!(said.contains(why), "{bad}: {said}"); }
        assert!(made(json!({"name": "Docs", "command": "npx", "args": ["-y", "@upstash/context7-mcp"]})).is_ok_and(|c| c.name == "docs" && c.on));
        assert!(made(json!({"name": "a", "url": "http://127.0.0.1:3000/mcp"})).is_ok());
    }
    #[test]
    fn changes_are_kept_and_a_name_is_never_taken_over() {
        let dir = std::env::temp_dir().join(format!("tx-shared-{}", std::process::id())); let _ = fs::remove_dir_all(&dir); let d = dir.as_path();
        assert_eq!(run(d, &json!({"action": "view"})).unwrap(), Shared::default());
        run(d, &json!({"action": "add-rule", "rule": " Answer in\n plain words. "})).unwrap();
        run(d, &json!({"action": "add-rule", "rule": "Answer in plain words."})).unwrap();
        run(d, &json!({"action": "connect", "connection": {"name": "linear", "url": "https://mcp.linear.app/mcp"}})).unwrap();
        assert!(run(d, &json!({"action": "connect", "connection": {"name": "linear", "url": "https://other.dev/mcp"}})).unwrap_err().contains("already"));
        let now = run(d, &json!({"action": "switch", "name": "linear", "on": false})).unwrap();
        assert_eq!(now.rules, ["Answer in plain words."]); assert!(now.claude().is_empty() && now.codex().is_none());
        assert_eq!(load(d).unwrap(), now);
        assert!(run(d, &json!({"action": "add-rule", "rule": "Use ghp_abcdefghijklmnopqrstuvwxyz"})).unwrap_err().contains("key"));
        assert!(run(d, &json!({"action": "disconnect", "name": "linear"})).unwrap().connections.is_empty());
        assert!(run(d, &json!({"action": "remove-rule", "rule": "Answer in plain words."})).unwrap().rules.is_empty());
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn quotes_cannot_end_the_text_codex_gets() {
        let line = Shared { left_out: 0, rules: vec!["a ''' b \"\"\" c '''' d".into()], connections: vec![] }.line("f");
        assert!(!line.contains("'''") && !line.contains('"'), "{line}");
    }
    #[test]
    fn a_changed_file_cannot_bring_in_what_the_window_refuses() {
        let sane = Shared { left_out: 0, rules: vec!["ok".into(), "x".repeat(RULE + 1)], connections: vec![Connection { name: "a".into(), label: String::new(), command: "node".into(), args: vec!["'],command='calc".into()], url: String::new(), variables: vec![], on: true }] }.sane();
        assert_eq!(sane.rules, ["ok"]); assert!(sane.connections.is_empty());
    }
    #[test]
    fn many_long_connections_never_stop_a_start() {
        let dir = std::env::temp_dir().join(format!("tx-shared-fit-{}", crate::terminal_bridge::new_uuid().unwrap()));
        let one = |n: usize| json!({"action": "connect", "connection": {"name": format!("c{n}"), "command": "node", "args": ["x".repeat(800)]}});
        run(&dir, &one(1)).unwrap();
        assert!(run(&dir, &one(2)).unwrap_err().contains("too long to start"));
        assert_eq!(load(&dir).unwrap().connections.len(), 1);
        let file = json!({"rules": ["ok", ""], "connections": (0..5).map(|n| json!({"name": format!("c{n}"), "command": "node", "args": ["x".repeat(800)]})).chain([json!({"name": "a b", "command": "node"})]).collect::<Vec<_>>()});
        let all = serde_json::from_value::<Shared>(file).unwrap().sane();
        assert_eq!((all.connections.len(), all.connections.iter().filter(|c| c.on).count(), all.left_out), (5, 1, 2));
        assert!(all.codex().unwrap().len() <= FIT);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn a_script_needs_cmd_only_on_windows_and_a_key_stays_a_name() {
        let c = made(json!({"name": "docs", "command": "npx", "args": ["-y", "docs"], "variables": ["DOCS_KEY"]})).unwrap();
        assert_eq!(c.program(true), ("cmd".into(), vec!["/c".into(), "npx".into(), "-y".into(), "docs".into()])); assert_eq!(c.program(false).0, "npx");
        assert_eq!(c.claude()["env"]["DOCS_KEY"], "${DOCS_KEY:-}"); assert!(c.codex().contains("env_vars=['DOCS_KEY']"));
        let w = made(json!({"name": "web", "url": "https://x.dev/mcp", "variables": ["X_KEY"]})).unwrap();
        assert_eq!(w.claude()["headers"]["Authorization"], "Bearer ${X_KEY}"); assert_eq!(w.codex(), "web={url='https://x.dev/mcp',bearer_token_env_var='X_KEY'}");
    }
}
