//! Where the AIs of every account keep their conversations. Search and AI usage both read them from here.
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};

const PROVIDERS: [&str; 3] = ["claude", "codex", "grok"];

#[derive(Clone, Debug)]
pub struct Home {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub path: PathBuf,
}

/// Where this program runs. It decides how the folder of an account is reached.
#[derive(Clone, Debug, PartialEq)]
pub enum Here {
    Windows,
    Wsl(String),
    Linux,
}

pub fn here() -> Here {
    if cfg!(windows) {
        return Here::Windows;
    }
    match std::env::var("WSL_DISTRO_NAME") {
        Ok(name) if !name.is_empty() => Here::Wsl(name),
        _ => Here::Linux,
    }
}

/// The accounts TX knows, as saved. None are known when the list is missing or cannot be read.
/// The list is on the Windows side, so TX sends it along to its helper inside WSL.
pub fn accounts_of(data: &Path) -> Vec<Value> {
    fs::read(data.join("orchestration").join("accounts").join("accounts.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|list| list.get("accounts").and_then(Value::as_array).cloned())
        .unwrap_or_default()
}

/// Every account in its own folder. This only works out the paths; it touches no file.
pub fn account_homes(accounts: &[Value], here: &Here) -> Vec<Home> {
    let mut homes = Vec::new();
    for account in accounts {
        let text = |key: &str| account.get(key).and_then(Value::as_str).unwrap_or("").to_string();
        let (id, provider, runtime, dir) = (text("id"), text("provider"), text("runtime"), text("configDir"));
        if id.is_empty() || !PROVIDERS.contains(&provider.as_str()) {
            continue;
        }
        let distro = runtime.strip_prefix("wsl:");
        let path = if dir.is_empty() { usual(&provider, distro, here) } else { reach(&dir, distro, here) };
        if let Some(path) = path {
            let name = Some(text("name")).filter(|name| !name.is_empty()).unwrap_or_else(|| id.clone());
            homes.push(Home { id, name, provider, path });
        }
    }
    homes
}

/// The accounts, then the usual folders of this computer. The same folder can be in it twice; see `once`.
pub fn computer_homes(accounts: &[Value], here: &Here) -> Vec<Home> {
    let mut homes = account_homes(accounts, here);
    for provider in PROVIDERS {
        if let Some(path) = home_path(provider) {
            homes.push(Home { id: format!("{provider}-default"), name: format!("{provider} on this computer"), provider: provider.into(), path });
        }
    }
    homes
}

/// Each folder once, under its first name. This looks at the disk and can wait for WSL to start.
pub fn once(homes: Vec<Home>) -> Vec<Home> {
    let mut kept = Vec::new();
    for home in homes {
        push_home(&mut kept, home);
    }
    kept
}

/// Adds a folder once, also when it is written in two ways.
pub fn push_home(homes: &mut Vec<Home>, home: Home) {
    // Both are names of the same place in Windows.
    let real = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()).to_string_lossy().replace("wsl.localhost", "wsl$");
    let path = real(&home.path);
    if !homes.iter().any(|known| known.provider == home.provider && real(&known.path) == path) {
        homes.push(home);
    }
}

/// An account without a folder of its own uses the usual one of the place where it runs.
fn usual(provider: &str, distro: Option<&str>, here: &Here) -> Option<PathBuf> {
    match (here, distro) {
        (Here::Wsl(name), Some(distro)) if name == distro => home_path(provider),
        (Here::Windows | Here::Linux, None) => home_path(provider),
        // On the other side TX can only guess the user: most have the same name in both.
        (Here::Windows, Some(_)) => reach(&format!("/home/{}/.{provider}", user()?), distro, here),
        (Here::Wsl(_), None) => reach(&format!("C:/Users/{}/.{provider}", user()?), distro, here),
        _ => None,
    }
}

fn user() -> Option<String> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })?;
    Some(Path::new(&home).file_name()?.to_string_lossy().into_owned())
}

/// The folder of an account as this program can open it.
fn reach(dir: &str, distro: Option<&str>, here: &Here) -> Option<PathBuf> {
    match (here, distro) {
        (Here::Windows, Some(distro)) => Some(PathBuf::from(format!(r"\\wsl$\{distro}{}", dir.replace('/', r"\")))),
        (Here::Wsl(name), Some(distro)) => (name == distro).then(|| PathBuf::from(dir)),
        (Here::Wsl(_), None) => {
            let path = dir.strip_prefix(r"\\?\").unwrap_or(dir).replace('\\', "/");
            let bytes = path.as_bytes();
            (bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && &bytes[1..3] == b":/")
                .then(|| PathBuf::from(format!("/mnt/{}{}", (bytes[0] as char).to_ascii_lowercase(), &path[2..])))
        }
        (_, None) => Some(PathBuf::from(dir)),
        (Here::Linux, Some(_)) => None,
    }
}

fn home_path(provider: &str) -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os(crate::agent_cli::home_variable(provider)) {
        if !dir.is_empty() {
            return Some(PathBuf::from(dir));
        }
    }
    crate::agent_cli::default_config(provider)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn known() -> Vec<Value> {
        vec![
            json!({"id":"work","name":"Claude One","provider":"claude","runtime":"native","configDir":r"C:\Users\me\TX\profiles\work"}),
            json!({"id":"arch","name":"Codex Arch","provider":"codex","runtime":"wsl:Arch","configDir":"/home/me/.local/share/ax/profiles/arch"}),
            json!({"id":"other","name":"Grok Debian","provider":"grok","runtime":"wsl:Debian","configDir":"/home/me/grok"}),
            json!({"id":"api","name":"By key","provider":"openai","runtime":"native"}),
            json!({"id":"bare","name":"No folder","provider":"claude","runtime":"wsl:Arch"}),
        ]
    }

    #[test]
    fn every_account_is_searched_in_its_own_folder() {
        let names = |here: &Here| account_homes(&known(), here).into_iter().map(|h| (h.id, h.name, h.provider, h.path.to_string_lossy().into_owned())).collect::<Vec<_>>();
        let of = |id: &str, name: &str, provider: &str, path: &str| (id.to_string(), name.to_string(), provider.to_string(), path.to_string());
        assert_eq!(names(&Here::Windows), vec![
            of("work", "Claude One", "claude", r"C:\Users\me\TX\profiles\work"),
            of("arch", "Codex Arch", "codex", r"\\wsl$\Arch\home\me\.local\share\ax\profiles\arch"),
            of("other", "Grok Debian", "grok", r"\\wsl$\Debian\home\me\grok"),
            of("bare", "No folder", "claude", &format!(r"\\wsl$\Arch\home\{}\.claude", user().unwrap())),
        ]);
        // Inside WSL the Windows folders are under /mnt; another Linux cannot be reached from there.
        assert_eq!(names(&Here::Wsl("Arch".into())), vec![
            of("work", "Claude One", "claude", "/mnt/c/Users/me/TX/profiles/work"),
            of("arch", "Codex Arch", "codex", "/home/me/.local/share/ax/profiles/arch"),
            // Without a folder of its own it uses the usual one of this Linux.
            of("bare", "No folder", "claude", &home_path("claude").unwrap().to_string_lossy()),
        ]);
    }

    #[test]
    fn a_folder_written_in_two_ways_is_kept_once_under_the_accounts_name() {
        let dir = std::env::temp_dir().join(format!("tx-homes-{}", std::process::id()));
        fs::create_dir_all(dir.join("own")).unwrap();
        let home = |id: &str, provider: &str, path: PathBuf| Home { id: id.into(), name: id.into(), provider: provider.into(), path };
        let kept = once(vec![home("work", "claude", dir.join("own")), home("claude-default", "claude", dir.join("own/../own")), home("codex", "codex", dir.join("own"))]);
        assert_eq!(kept.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), ["work", "codex"]);
        fs::remove_dir_all(dir).unwrap();
    }
}
