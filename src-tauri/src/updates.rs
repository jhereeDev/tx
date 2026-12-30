//! Signed, explicit updates. No endpoint, key or installer arguments come from a web view.
use base64::{engine::general_purpose::STANDARD, Engine};
use semver::Version;
pub const ENDPOINT: &str = "https://raw.githubusercontent.com/jhereeDev/tx/main/update.json";
pub const IDENTITY: &str = "dev.scalelabs.leanide";
pub const PLACEHOLDER: &str = "TX_UPDATER_PUBLIC_KEY_NOT_CONFIGURED";

pub fn newer(current: &str, offered: &str) -> bool {
    match (Version::parse(current), Version::parse(offered)) {
        (Ok(a), Ok(b)) => b.cmp_precedence(&a).is_gt(),
        _ => false,
    }
}
pub fn configured(identity: &str, key: &str) -> bool {
    identity == IDENTITY
        && key != PLACEHOLDER
        && decode(key)
            .ok()
            .is_some_and(|text| minisign_verify::PublicKey::decode(&text).is_ok())
}
fn decode(text: &str) -> Result<String, String> {
    String::from_utf8(
        STANDARD
            .decode(text.trim())
            .map_err(|_| "Invalid signature encoding.")?,
    )
    .map_err(|_| "Invalid signature text.".into())
}
/// Same minisign verifier as the updater. Require a signed version as well as signed
/// bytes: unsigned manifest metadata must never relabel an old installer as newer.
pub fn verify(bytes: &[u8], key: &str, signature: &str, version: &str) -> Result<(), String> {
    let key = minisign_verify::PublicKey::decode(&decode(key)?)
        .map_err(|_| "Invalid update public key.")?;
    let sig = minisign_verify::Signature::decode(&decode(signature)?)
        .map_err(|_| "Invalid update signature.")?;
    key.verify(bytes, &sig, true)
        .map_err(|_| "Update signature did not match. Nothing was installed.")?;
    let signed = sig
        .trusted_comment()
        .split('\t')
        .find_map(|s| s.strip_prefix("version:"));
    let expected = Version::parse(version).map_err(|_| "Invalid update version.")?;
    if signed.and_then(|v| Version::parse(v.trim_start_matches('v')).ok()) != Some(expected) {
        return Err(
            "The signed version does not match the offered update. Nothing was installed.".into(),
        );
    }
    Ok(())
}
pub fn release_url(url: &url::Url, version: &str) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url
            .path()
            .starts_with(&format!("/jhereeDev/tx/releases/download/v{version}/"))
        && url.path().ends_with("-setup.exe")
}

#[cfg(feature = "desktop")]
pub mod desktop {
    use super::*;
    use serde_json::{json, Value};
    use std::{
        sync::{
            atomic::{AtomicBool, Ordering},
            Mutex,
        },
        time::Duration,
    };
    use tauri::{Manager, State};
    use tauri_plugin_updater::{Update, UpdaterExt};
    #[derive(Default)]
    pub struct Updates {
        busy: AtomicBool,
        staged: Mutex<Option<(Update, Option<Vec<u8>>)>>,
        windows: Mutex<Vec<std::fs::File>>,
    }
    struct Busy<'a>(&'a AtomicBool);
    impl Drop for Busy<'_> {
        fn drop(&mut self) {
            self.0.store(false, Ordering::Release);
        }
    }
    pub async fn action(
        app: tauri::AppHandle,
        state: State<'_, Updates>,
        action: String,
        cleanup: fn(&tauri::AppHandle),
    ) -> Result<Value, String> {
        let key = app
            .config()
            .plugins
            .0
            .get("updater")
            .and_then(|v| v.get("pubkey"))
            .and_then(Value::as_str)
            .unwrap_or(PLACEHOLDER)
            .to_string();
        let enabled = cfg!(windows) && configured(&app.config().identifier, &key);
        if action == "status" {
            return Ok(json!({"enabled":enabled,"version":app.package_info().version.to_string()}));
        }
        if !enabled {
            return Err(
                "Updating is not configured for this build. Install a signed TX release manually."
                    .into(),
            );
        }
        if state.busy.swap(true, Ordering::AcqRel) {
            return Err("An update operation is already running.".into());
        }
        let _busy = Busy(&state.busy);
        match action.as_str() {
            "discard" => {
                state
                    .windows
                    .lock()
                    .map_err(|_| "Update state unavailable.")?
                    .clear();
                Ok(Value::Null)
            }
            "check" => {
                if !state
                    .windows
                    .lock()
                    .map_err(|_| "Update state unavailable.")?
                    .is_empty()
                {
                    return Err("Finish or cancel this update first.".into());
                }
                let own = app.clone();
                let updater = app
                    .updater_builder()
                    .endpoints(vec![ENDPOINT.parse().unwrap()])
                    .map_err(|_| "Invalid update address.")?
                    .pubkey(key)
                    .timeout(Duration::from_secs(120))
                    .version_comparator(|current, offered| {
                        newer(&current.to_string(), &offered.version.to_string())
                    })
                    .on_before_exit(move || {
                        cleanup(&own);
                        own.cleanup_before_exit();
                    })
                    .build()
                    .map_err(|_| "Cannot prepare the update checker.")?;
                let update = updater.check().await.map_err(|_| {
                    "Could not look for updates. Check your connection and try again."
                })?;
                if let Some(ref update) = update {
                    if !newer(&app.package_info().version.to_string(), &update.version)
                        || !release_url(&update.download_url, &update.version)
                    {
                        return Err(
                            "The update has an unexpected version or download address.".into()
                        );
                    }
                }
                let result = update.as_ref().map(|u|json!({"version":u.version,"notes":u.body.as_deref().unwrap_or("").chars().take(20000).collect::<String>()}));
                *state
                    .staged
                    .lock()
                    .map_err(|_| "Update state unavailable.")? = update.map(|u| (u, None));
                Ok(result.unwrap_or(Value::Null))
            }
            "download" => {
                let (update, _) = state
                    .staged
                    .lock()
                    .map_err(|_| "Update state unavailable.")?
                    .take()
                    .ok_or("Look for updates again first.")?;
                let downloaded = update.download(|_,_|{}, ||{}).await
                    .map_err(|_|"The update could not be downloaded and verified. Nothing was installed; your work is still open.".to_string())
                    .and_then(|bytes| { verify(&bytes, &key, &update.signature, &update.version)?; Ok(bytes) });
                match downloaded {
                    Ok(bytes) => {
                        *state
                            .staged
                            .lock()
                            .map_err(|_| "Update state unavailable.")? =
                            Some((update, Some(bytes)));
                        Ok(Value::Null)
                    }
                    Err(error) => {
                        *state
                            .staged
                            .lock()
                            .map_err(|_| "Update state unavailable.")? = Some((update, None));
                        Err(error)
                    }
                }
            }
            "prepare" => {
                if !state
                    .staged
                    .lock()
                    .map_err(|_| "Update state unavailable.")?
                    .as_ref()
                    .is_some_and(|(_, b)| b.is_some())
                {
                    return Err("Download and verify the update first.".into());
                }
                let base = app
                    .path()
                    .app_data_dir()
                    .map_err(|_| "Cannot find window storage.")?;
                let locks =
                    crate::windows::for_update(&base, app.state::<crate::windows::Slot>().index())?;
                *state
                    .windows
                    .lock()
                    .map_err(|_| "Update state unavailable.")? = locks;
                Ok(Value::Null)
            }
            "install" => {
                if state
                    .windows
                    .lock()
                    .map_err(|_| "Update state unavailable.")?
                    .is_empty()
                {
                    return Err("Confirm closing TX before installing.".into());
                }
                let (update, bytes) = state
                    .staged
                    .lock()
                    .map_err(|_| "Update state unavailable.")?
                    .take()
                    .ok_or("No verified update is ready.")?;
                let bytes = bytes.ok_or("Download the update first.")?;
                if !newer(&app.package_info().version.to_string(), &update.version) {
                    return Err("TX will not install an older or equal version.".into());
                }
                verify(&bytes, &key, &update.signature, &update.version)?;
                tauri::async_runtime::spawn_blocking(move || update.install(bytes))
                    .await
                    .map_err(|_| "Update installer stopped unexpectedly.")?
                    .map_err(|_| "Could not start the installer. TX was not updated.")?;
                Ok(Value::Null)
            }
            _ => Err("Unknown update action.".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn versions_only_go_forward() {
        assert!(newer("1.10.0", "1.12.0"));
        assert!(newer("1.12.0-beta.1", "1.12.0-beta.2"));
        for v in ["1.9.0", "1.10.0", "1.10.0+other", "bad", "1.10.0-rc.1"] {
            assert!(!newer("1.10.0", v));
        }
    }
    #[test]
    fn the_key_in_the_config_is_a_real_one() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert!(configured(config["identifier"].as_str().unwrap(), config["plugins"]["updater"]["pubkey"].as_str().unwrap()));
    }
    #[test]
    fn placeholder_and_test_identity_disable_updates() {
        assert!(!configured(IDENTITY, PLACEHOLDER));
        assert!(!configured("dev.test.tx", PLACEHOLDER));
        assert!(!configured(IDENTITY, "garbage"));
    }
    #[test]
    fn signed_bytes_and_version_are_required() {
        let pair = minisign::KeyPair::generate_unencrypted_keypair().unwrap();
        let bytes = b"disposable installer fixture, never executable";
        let signature = minisign::sign(
            Some(&pair.pk),
            &pair.sk,
            std::io::Cursor::new(bytes),
            Some("timestamp:0\tversion:1.12.0"),
            None,
        )
        .unwrap();
        let key = STANDARD.encode(pair.pk.to_box().unwrap().to_string());
        let signature = STANDARD.encode(signature.to_string());
        assert!(configured(IDENTITY, &key));
        assert!(!configured("dev.test.tx", &key));
        assert!(verify(bytes, &key, &signature, "1.12.0").is_ok());
        assert!(verify(b"changed", &key, &signature, "1.12.0").is_err());
        assert!(verify(bytes, &key, &signature, "1.13.0").is_err());
        let other = minisign::KeyPair::generate_unencrypted_keypair().unwrap();
        assert!(verify(
            bytes,
            &STANDARD.encode(other.pk.to_box().unwrap().to_string()),
            &signature,
            "1.12.0"
        )
        .is_err());
        let unsigned_version = minisign::sign(
            Some(&pair.pk),
            &pair.sk,
            std::io::Cursor::new(bytes),
            Some("timestamp:0"),
            None,
        )
        .unwrap();
        assert!(verify(
            bytes,
            &key,
            &STANDARD.encode(unsigned_version.to_string()),
            "1.12.0"
        )
        .is_err());
    }
    #[test]
    fn exact_release_address() {
        assert!(release_url(
            &"https://github.com/jhereeDev/tx/releases/download/v1.12.0/TX_1.12.0_x64-setup.exe"
                .parse()
                .unwrap(),
            "1.12.0"
        ));
        for address in [
            "http://github.com/jhereeDev/tx/releases/download/v1.12.0/TX-setup.exe",
            "https://example.com/TX-setup.exe",
            "https://github.com/jhereeDev/tx/releases/download/v1.11.0/TX-setup.exe",
        ] {
            assert!(!release_url(&address.parse().unwrap(), "1.12.0"));
        }
    }
}
