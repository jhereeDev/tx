//! Paired-device projection. Only machines::Coordinator decides remote authority.
use super::*;
use serde_json::json;
const ANSWER: usize = 700 * 1024;
const DETAIL: usize = 64 * 1024;
const PART: usize = 360 * 1024;
/// Mask using the same detector as prompt undo, before changing paths or truncating.
/// This is detection of known forms, not a promise to discover every possible secret.
fn scrub(text: &str, root: &Path) -> String {
    let mut matched = false;
    let masked = text
        .split_inclusive('\n')
        .map(|line| {
            if crate::prompt_undo::secret_content(line.as_bytes()) {
                matched = true;
                format!(
                    "[Hidden: this line may contain a key or password.]{}",
                    if line.ends_with('\n') { "\n" } else { "" }
                )
            } else {
                line.to_owned()
            }
        })
        .collect::<String>();
    if !matched && crate::prompt_undo::secret_content(text.as_bytes()) {
        return "[Hidden: this text may contain a key or password.]".into();
    }
    let text = plain(&masked, 64 * 1024);
    let root = root.to_string_lossy();
    text.replace(root.as_ref(), ".")
        .replace(&root.replace('\\', "/"), ".")
}

fn step_key(r: &Reader, m: &Message, n: usize) -> String {
    hash(format!("{}:{}", r.identity, m.steps[n].remote_key).as_bytes())
}
fn step_value(r: &Reader, m: &Message, n: usize, s: &Step) -> Value {
    let mut value = json!({"key":step_key(r,m,n),"kind":s.kind,"label":scrub(&s.label,&r.root),"state":s.state});
    if let Some(file) = &s.file {
        let safe = relative(&r.root, file)
            .map(|f| scrub(&f, &r.root))
            .unwrap_or_default();
        if !safe.is_empty() && !safe.starts_with('[') {
            value["file"] = safe.into();
        }
    }
    if let Some(n) = s.added {
        value["added"] = n.into();
    }
    if let Some(n) = s.removed {
        value["removed"] = n.into();
    }
    value
}
fn conversation(r: &Reader, seen: &str, control: bool) -> Value {
    let rev = hash(format!("rich-v1:{}:{}:{}:{control}", r.identity, r.epoch, r.stamp).as_bytes());
    let mut result = json!({"rev":rev,"more":r.more,"unchanged":seen==rev,"detail_hidden":!control,"messages":[]});
    if seen == rev {
        return result;
    }
    if let Some(about) = r.about.known() {
        let mut v = serde_json::to_value(about).unwrap_or(Value::Null);
        if let Some(map) = v.as_object_mut() {
            for val in map.values_mut() {
                if let Some(s) = val.as_str() {
                    *val = scrub(s, &r.root).into();
                }
            }
        }
        result["about"] = v;
    }
    let mut messages = vec![];
    for m in &r.messages {
        let steps: Vec<_> = m
            .steps
            .iter()
            .enumerate()
            .map(|(n, s)| step_value(r, m, n, s))
            .collect();
        let pictures: Vec<_> = if control {
            m.pictures
                .iter()
                .rev()
                .take(64)
                .map(|p| {
                    let mut picture = json!({"key":p.key,"mime":p.mime});
                    if let Some(name) = &p.name {
                        picture["name"] = scrub(name, &r.root).into();
                    }
                    picture
                })
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .collect()
        } else {
            vec![]
        };
        if control && m.pictures.len() > 64 {
            result["more"] = true.into();
        }
        let mut value = json!({"key":m.key,"who":m.who,"text":scrub(&m.text,&r.root),"steps":steps,"pictures":pictures});
        if let Some(at) = &m.at {
            value["at"] = scrub(at, &r.root).into();
        }
        messages.push(value);
    }
    result["messages"] = messages.into();
    while serde_json::to_vec(&result).map_or(usize::MAX, |s| s.len()) >= ANSWER - 1024 {
        let list = result["messages"].as_array_mut().unwrap();
        if list.is_empty() {
            break;
        }
        list.remove(0);
        result["more"] = true.into();
    }
    result
}
fn detail(r: &Reader, key: &str, control: bool) -> Option<Value> {
    if !control {
        return None;
    }
    for m in &r.messages {
        for (n, s) in m.steps.iter().enumerate() {
            if step_key(r, m, n) != key {
                continue;
            }
            let mut value = step_value(r, m, n, s);
            value["detail"] = scrub(
                s.remote_detail
                    .as_deref()
                    .or(s.detail.as_deref())
                    .unwrap_or("No command output or changed lines were recorded."),
                &r.root,
            )
            .into();
            while serde_json::to_vec(&value).ok()?.len() >= DETAIL {
                let text = value["detail"].as_str()?;
                let keep = text.len() / 3;
                value["detail"] =
                    format!("{}\n[trimmed]\n{}", short(text, keep), plain(text, keep)).into();
            }
            return Some(value);
        }
    }
    None
}
fn image(r: &Reader, key: &str, part: usize, control: bool) -> Option<Value> {
    if !control {
        return None;
    }
    let data = r.picture(key)?;
    if data.len() > IMAGE {
        return None;
    }
    let mime = mime(&data)?;
    let parts = data.len().div_ceil(PART);
    if part >= parts {
        return None;
    }
    let start = part.checked_mul(PART)?;
    let end = (start + PART).min(data.len());
    Some(
        json!({"mime":mime,"size":data.len(),"parts":parts,"data":STANDARD.encode(&data[start..end])}),
    )
}
/// The native local reader remains separate. This entry is only a bounded remote projection.
pub fn read(
    base: &Path,
    workspace: &Path,
    id: u64,
    request: &Value,
    control: bool,
) -> Option<Value> {
    let (identity, _, _, _, _) = location(base, workspace, id)?;
    let snapshot_rev = super::read(base, workspace, id, "")?.rev;
    let cache = CACHE.lock().ok()?;
    let result = if let Some(r) = cache.iter().find(|r| r.identity == identity) {
        match request["action"].as_str()? {
            "conversation" => Some(conversation(r, request["seen"].as_str()?, control)),
            "step" => detail(r, request["key"].as_str()?, control),
            "picture" => image(
                r,
                request["key"].as_str()?,
                usize::try_from(request["part"].as_u64()?).ok()?,
                control,
            ),
            _ => None,
        }
    } else if request["action"] == "conversation" {
        let rev = hash(format!("rich-v1:{}:{control}", snapshot_rev).as_bytes());
        Some(
            json!({"rev":rev,"more":false,"unchanged":request["seen"]==rev,"detail_hidden":!control,"messages":[]}),
        )
    } else {
        None
    }?;
    (location(base, workspace, id)?.0 == identity).then_some(result)
}
#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture {
        root: PathBuf,
        r: Reader,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "tx-rich-{}",
                std::time::SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir(&root).unwrap();
            let path = root.join("records.jsonl");
            fs::write(&path, "").unwrap();
            Self {
                r: Reader::new(root.display().to_string(), path, root.clone(), false),
                root,
            }
        }
        fn push(&mut self, v: Value) {
            use std::io::Write;
            writeln!(
                fs::OpenOptions::new()
                    .append(true)
                    .open(&self.r.path)
                    .unwrap(),
                "{v}"
            )
            .unwrap();
            self.r.update().unwrap();
        }
        fn text(&mut self, text: &str) {
            self.push(json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":text}]}}));
        }
        fn command(&mut self) {
            self.push(json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"c","name":"Bash","input":{"command":"printf safe"}}]}}));
            self.push(json!({"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"c","content":"safe result"}]}}));
        }
        fn picture(&mut self, size: usize) -> String {
            let mut data = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
            data.resize(size.max(33), 0);
            self.push(json!({"type":"user","message":{"role":"user","content":[{"type":"image","source":{"data":STANDARD.encode(data)}}]}}));
            self.r
                .messages
                .iter()
                .flat_map(|m| &m.pictures)
                .last()
                .unwrap()
                .key
                .clone()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }
    #[test]
    fn review_remote_retention_keeps_desktop_messages() {
        let mut f = Fixture::new();
        for i in 0..40 {
            f.text(&format!("Message {i}"));
            f.push(json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":format!("call-{i}"),"name":"Bash","input":{"command":"printf safe"}}]}}));
        }
        assert_eq!(f.r.messages.iter().flat_map(|m| &m.steps).count(), 40);
        let before = serde_json::to_value(&f.r.messages).unwrap();
        for step in f.r.messages.iter_mut().flat_map(|m| &mut m.steps) {
            step.remote_detail = Some("x".repeat(64 * 1024));
        }
        let key = {
            let m = f.r.messages.iter().find(|m| !m.steps.is_empty()).unwrap();
            step_key(&f.r, m, 0)
        };
        f.r.trim();
        assert_eq!(serde_json::to_value(&f.r.messages).unwrap(), before);
        assert_eq!(
            detail(&f.r, &key, true).unwrap()["detail"],
            "The output is too old to show here."
        );
        assert!(
            f.r.messages
                .iter()
                .flat_map(|m| &m.steps)
                .map(|s| s.remote_detail.as_ref().map_or(0, String::len))
                .sum::<usize>()
                <= 2 * 1024 * 1024
        );
    }
    #[test]
    fn review_slashes_are_text_not_paths() {
        let text = "GET /api/users\n/clear\n</div>\na / b\nimport '/lib/module'\n/work/project/src/main.rs";
        assert_eq!(
            scrub(text, Path::new("/work/project")),
            text.replace("/work/project", ".")
        );
    }
    #[test]
    fn review_secret_masks_only_matching_lines() {
        let text = "Keep this introduction.\npassword=example-secret\nKeep the result too.";
        assert!(crate::prompt_undo::secret_content(text.as_bytes()));
        assert_eq!(scrub(text,Path::new("/work/project")), "Keep this introduction.\n[Hidden: this line may contain a key or password.]\nKeep the result too.");
    }
    #[test]
    fn rights_hide_details_and_pictures_and_revision_tracks_rights() {
        let mut f = Fixture::new();
        f.text("Hello **phone**");
        f.command();
        f.picture(33);
        let full = conversation(&f.r, "", true);
        assert_eq!(full["unchanged"], false);
        let step = full["messages"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|m| m["steps"].as_array().unwrap())
            .next()
            .unwrap();
        let key = step["key"].as_str().unwrap();
        assert!(detail(&f.r, key, true).unwrap()["detail"]
            .as_str()
            .unwrap()
            .contains("safe result"));
        let view = conversation(&f.r, full["rev"].as_str().unwrap(), false);
        assert_eq!(view["detail_hidden"], true);
        assert_eq!(view["unchanged"], false);
        for m in view["messages"].as_array().unwrap() {
            assert_eq!(m["pictures"], json!([]));
            for s in m["steps"].as_array().unwrap() {
                assert!(s.get("detail").is_none());
            }
        }
        assert!(detail(&f.r, key, false).is_none());
        assert!(detail(&f.r, "foreign", true).is_none());
        assert_eq!(
            conversation(&f.r, full["rev"].as_str().unwrap(), true)["unchanged"],
            true
        );
    }
    #[test]
    fn large_encoded_conversation_keeps_latest_and_masks_secrets() {
        let mut f = Fixture::new();
        for _ in 0..30 {
            f.text(&"\\\"\t".repeat(9000));
        }
        f.text("LAST MESSAGE");
        f.text("password=NEVER_SEND_THIS");
        let got = conversation(&f.r, "", true);
        let data = serde_json::to_vec(&got).unwrap();
        assert!(data.len() < ANSWER);
        assert!(got["more"] == true);
        let text = String::from_utf8(data).unwrap();
        assert!(text.contains("LAST MESSAGE"));
        assert!(!text.contains("NEVER_SEND_THIS"));
    }
    #[test]
    fn picture_parts_are_bounded_checked_and_conversation_scoped() {
        let mut f = Fixture::new();
        let key = f.picture(PART + 41);
        let a = image(&f.r, &key, 0, true).unwrap();
        let b = image(&f.r, &key, 1, true).unwrap();
        assert_eq!(a["parts"], 2);
        assert_eq!(a["mime"], "image/png");
        assert_eq!(a["size"], PART + 41);
        assert!(a["data"].as_str().unwrap().len() <= 480 * 1024);
        assert_eq!(
            STANDARD.decode(b["data"].as_str().unwrap()).unwrap().len(),
            41
        );
        assert!(image(&f.r, &key, 2, true).is_none());
        assert!(image(&f.r, &key, 0, false).is_none());
        assert!(image(&Fixture::new().r, &key, 0, true).is_none());
        fs::write(&f.r.path, "changed").unwrap();
        assert!(image(&f.r, &key, 0, true).is_none());
    }
    #[test]
    fn detail_preserves_kept_command_and_output_tail_with_an_encoded_limit() {
        let mut f = Fixture::new();
        let command = format!("echo {} END_COMMAND", "c".repeat(12000));
        f.push(json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"long","name":"Bash","input":{"command":command}}]}}));
        f.push(json!({"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"long","content":format!("{}LAST_OUTPUT","\\\"\t".repeat(30000))}]}}));
        let value = conversation(&f.r, "", true);
        let key = value["messages"][0]["steps"][0]["key"].as_str().unwrap();
        let step = detail(&f.r, key, true).unwrap();
        assert!(serde_json::to_vec(&step).unwrap().len() < DETAIL);
        let text = step["detail"].as_str().unwrap();
        assert!(text.contains("END_COMMAND"));
        assert!(text.ends_with("LAST_OUTPUT"));
    }
    #[test]
    fn supplied_edit_lines_are_available_without_reading_file_contents() {
        let mut f = Fixture::new();
        let path = f.root.join("file.txt");
        fs::write(&path, "CURRENT_FILE_MUST_NOT_BE_READ").unwrap();
        f.push(json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"edit","name":"Edit","input":{"file_path":path,"old_string":"before","new_string":"after"}}]}}));
        let value = conversation(&f.r, "", true);
        let key = value["messages"][0]["steps"][0]["key"].as_str().unwrap();
        let step = detail(&f.r, key, true).unwrap();
        let text = step["detail"].as_str().unwrap();
        assert!(text.contains("-before"));
        assert!(text.contains("+after"));
        assert!(!text.contains("CURRENT_FILE"));
        assert_eq!(step["file"], "file.txt");
    }
    #[test]
    fn keys_paths_hidden_records_and_invalid_image_bytes_stay_out() {
        let mut f = Fixture::new();
        f.text("sk-live-example-is-not-a-real-key-1234567");
        f.text(&format!(
            "Read {} and /outside/private.txt",
            f.root.join("ok.txt").display()
        ));
        f.push(json!({"type":"assistant","isSidechain":true,"message":{"role":"assistant","content":[{"type":"text","text":"HELPER_PRIVATE"}]}}));
        f.push(json!({"type":"assistant","message":{"role":"assistant","content":[{"type":"thinking","thinking":"THOUGHT_PRIVATE"}]}}));
        f.push(json!({"type":"user","message":{"role":"user","content":[{"type":"image","source":{"data":STANDARD.encode(b"not an image")}}]}}));
        let value = conversation(&f.r, "", true).to_string();
        for hidden in [
            "sk-live-example",
            f.root.to_str().unwrap(),
            "HELPER_PRIVATE",
            "THOUGHT_PRIVATE",
        ] {
            assert!(!value.contains(hidden), "{hidden}");
        }
        assert!(value.contains("/outside/private.txt"));
        assert!(f.r.pictures.is_empty());
        assert!(decode(&STANDARD.encode(vec![0u8; IMAGE + 1])).is_none());
    }

    #[test]
    fn codex_patch_keeps_the_recorded_changed_lines_for_the_requested_file() {
        let mut f = Fixture::new();
        f.r.codex = true;
        fs::write(f.root.join("a.txt"), "after").unwrap();
        f.push(json!({"type":"response_item","payload":{"type":"custom_tool_call","call_id":"p","name":"apply_patch","input":"*** Begin Patch\n*** Update File: a.txt\n@@\n-before\n+after\n*** Update File: other.txt\n@@\n-OTHER_OLD\n+OTHER_NEW\n*** End Patch"}}));
        let value = conversation(&f.r, "", true);
        let key = value["messages"][0]["steps"][0]["key"].as_str().unwrap();
        let got = detail(&f.r, key, true).unwrap();
        let text = got["detail"].as_str().unwrap();
        assert!(text.contains("-before"));
        assert!(text.contains("+after"));
        assert!(!text.contains("OTHER_NEW"));
    }
}
