//! Tailscale forwarding lifecycle. Unit tests inject a fake runner; no tests call Tailscale.
use crate::{
    machines::{fail, Result},
    machines_net::PORT,
};
use serde_json::Value;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};
const TARGET: &str = "http://127.0.0.1:47832";
pub type Runner<'a> = dyn Fn(&[&str]) -> Result<Vec<u8>> + 'a;
fn holder(value: &Value) -> Option<String> {
    let suffix = format!(":{PORT}");
    let configs = std::iter::once(value).chain(
        value["Foreground"]
            .as_object()
            .into_iter()
            .flat_map(|all| all.values()),
    );
    let mut found = None;
    for c in configs {
        for (address, web) in c["Web"].as_object().into_iter().flatten() {
            if !address.ends_with(&suffix) {
                continue;
            }
            let handlers = web["Handlers"].as_object();
            let target = handlers
                .filter(|all| all.len() == 1)
                .and_then(|all| all.get("/"))
                .and_then(|v| v["Proxy"].as_str())
                .unwrap_or("occupied");
            if found.is_some() {
                return Some("occupied".into());
            }
            found = Some(target.into());
        }
        if !c["TCP"][PORT.to_string()].is_null() && found.is_none() {
            found = Some("occupied".into());
        }
        if c["AllowFunnel"].as_object().is_some_and(|all| {
            all.iter()
                .any(|(key, v)| key.ends_with(&suffix) && *v == true)
        }) {
            return Some("occupied".into());
        }
    }
    found
}
fn held(run: &Runner<'_>) -> Result<Option<String>> {
    let bytes = run(&["serve", "status", "--json"])?;
    let value = if bytes.iter().all(u8::is_ascii_whitespace) {
        serde_json::json!({})
    } else {
        serde_json::from_slice(&bytes).map_err(|_| fail("network_changed"))?
    };
    Ok(holder(&value))
}
pub struct Transport {
    marker: PathBuf,
}
impl Transport {
    pub fn new(base: &Path) -> Self {
        Self {
            marker: base.join("machines-v1/serve-owned"),
        }
    }
    fn marked(&self) -> Result<bool> {
        match fs::symlink_metadata(&self.marker) {
            Ok(m) if m.is_file() && !m.file_type().is_symlink() => {
                Ok(fs::read(&self.marker).map_err(|_| fail("storage"))? == b"tx-machines-v1")
            }
            Ok(_) => Err(fail("storage")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(_) => Err(fail("storage")),
        }
    }
    pub fn open(&self, run: &Runner<'_>) -> Result<()> {
        // Startup has already removed any previous entry while holding the coordinator lock.
        if held(run)?.is_some() {
            return Err(fail("host_busy"));
        }
        if !self.marked()? {
            let mut opts = OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                opts.mode(0o600);
            }
            let mut file = opts.open(&self.marker).map_err(|_| fail("storage"))?;
            file.write_all(b"tx-machines-v1")
                .and_then(|()| file.sync_all())
                .map_err(|_| fail("storage"))?;
        }
        let result = run(&["serve", "--bg", "--yes", "--http=47832", TARGET]).and_then(|_| {
            if held(run)?.as_deref() == Some(TARGET) {
                Ok(())
            } else {
                Err(fail("unreachable"))
            }
        });
        if result.is_err() {
            let _ = self.close(run);
        }
        result
    }
    pub fn close(&self, run: &Runner<'_>) -> Result<()> {
        if !self.marked()? {
            return Ok(());
        }
        match held(run)? {
            Some(target) if target == TARGET => {
                run(&["serve", "--http=47832", "off"])?;
                if held(run)?.is_some() {
                    return Err(fail("unreachable"));
                }
            }
            Some(_) => return Err(fail("host_busy")), // Never edit another application's forwarding.
            None => {}
        }
        fs::remove_file(&self.marker).map_err(|_| fail("storage"))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::RefCell;
    #[test]
    fn fake_forwarder_records_and_removes_only_its_entry() {
        let root = std::env::temp_dir().join(format!(
            "tx-machines-transport-{}",
            crate::machines::random().unwrap()
        ));
        fs::create_dir_all(root.join("machines-v1")).unwrap();
        let calls = RefCell::new(vec![]);
        let active = RefCell::new(false);
        let run = |args: &[&str]| {
            calls
                .borrow_mut()
                .push(args.iter().map(|s| s.to_string()).collect::<Vec<_>>());
            if args.contains(&"--bg") {
                *active.borrow_mut() = true;
            }
            if args.contains(&"off") {
                *active.borrow_mut() = false;
            }
            Ok(serde_json::to_vec(&if *active.borrow(){json!({"TCP":{"47832":{"HTTP":true}},"Web":{"pc.test:47832":{"Handlers":{"/":{"Proxy":TARGET}}}}})}else{json!({})}).unwrap())
        };
        let transport = Transport::new(&root);
        transport.open(&run).unwrap();
        assert!(transport.marked().unwrap());
        transport.close(&run).unwrap();
        assert!(!transport.marked().unwrap());
        assert_eq!(
            calls
                .borrow()
                .iter()
                .filter(|a| a.iter().any(|s| s == "off"))
                .count(),
            1
        );
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn empty_forwarding_has_no_owner() {
        assert_eq!(holder(&serde_json::json!({})), None);
    }
}
