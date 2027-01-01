//! Local transcript projection with a separate permission-limited paired-device projection.
//! Remote callers must use remote_read through Machines, never the unrestricted local API.
use crate::{
    terminal_bridge as bridge,
    terminal_chat::{self, Who},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Mutex,
    time::UNIX_EPOCH,
};

const TAIL: u64 = 24 * 1024 * 1024;
const LINE: usize = 15 * 1024 * 1024;
const IMAGE: usize = 10 * 1024 * 1024;
const TEXT: usize = 32 * 1024;
const TOTAL: usize = 512 * 1024;
const MAX_MESSAGES: usize = 100;
const MAX_STEPS: usize = 100;

#[derive(Clone, Debug, Serialize)]
pub struct Conversation {
    pub rev: String,
    pub more: bool,
    pub messages: Vec<Message>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub about: Option<About>,
}
#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
pub struct About {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<String>,
}
impl About {
    fn known(&self) -> Option<Self> {
        (self != &Self::default()).then(|| self.clone())
    }
}
fn about_text(value: &Value) -> Option<String> {
    let text: String = value
        .as_str()?
        .chars()
        .filter(|c| !c.is_control())
        .take(80)
        .collect();
    (!text.trim().is_empty()).then_some(text)
}
#[derive(Clone, Debug, Serialize)]
pub struct Message {
    pub key: String,
    pub who: Who,
    pub text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub steps: Vec<Step>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub pictures: Vec<Picture>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Step {
    pub kind: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Bounded command/output or supplied diff, fetched lazily by paired devices.
    #[serde(skip)]
    remote_detail: Option<String>,
    #[serde(skip)]
    remote_key: String,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub added: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removed: Option<usize>,
    /// Codex says itself whether a patch was applied.
    #[serde(skip)]
    patch: bool,
}
#[derive(Clone, Debug, Serialize)]
pub struct Picture {
    pub key: String,
    pub name: Option<String>,
    pub mime: String,
}
#[derive(Clone)]
enum Source {
    Inline {
        start: u64,
        size: usize,
        pointer: String,
    },
    Path(PathBuf),
}
#[derive(Clone)]
struct StoredPicture {
    source: Source,
    digest: String,
}
struct Record {
    value: Value,
    start: u64,
    size: usize,
}
struct Reader {
    identity: String,
    epoch: u64,
    owner: Option<u64>,
    touched: std::time::Instant,
    path: PathBuf,
    root: PathBuf,
    codex: bool,
    grok: bool,
    cards: bool,
    structured: bool,
    item_keys: HashMap<String, String>,
    file_id: String,
    offset: u64,
    line_len:usize,
    #[cfg(test)] pending: Vec<u8>,
    #[cfg(test)] read_batch:usize,
    skipping: bool,
    stamp: String,
    prefix: Vec<u8>,
    more: bool,
    messages: Vec<Message>,
    about: About,
    calls: HashMap<String, Vec<(String, usize)>>,
    edits: HashMap<String, (String, Option<(usize, usize)>)>,
    generation: u64,
    /// Where the record of the newest prompt begins.
    last_prompt: Option<u64>,
    pictures: HashMap<String, StoredPicture>,
}
static CACHE: Mutex<Vec<Reader>> = Mutex::new(Vec::new());
static EPOCH:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(1);
fn prune_readers(cache:&mut Vec<Reader>,now:std::time::Instant){cache.retain(|r|now.saturating_duration_since(r.touched)<std::time::Duration::from_secs(300)&&r.owner.is_none_or(bridge::owns));}
pub(crate) fn release(id:u64){if let Ok(mut cache)=CACHE.lock(){cache.retain(|r|r.owner!=Some(id));}}
fn start_reaper(){static START:std::sync::Once=std::sync::Once::new();START.call_once(||{let _=std::thread::Builder::new().name("conversation-cache".into()).stack_size(128*1024).spawn(||loop{std::thread::sleep(std::time::Duration::from_secs(15));if let Ok(mut cache)=CACHE.lock(){prune_readers(&mut cache,std::time::Instant::now());}});});}
#[path = "terminal_conversation_remote.rs"]
mod remote;
pub use remote::read as remote_read;
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn short(s: &str, max: usize) -> String {
    let mut end = s.len().min(max);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_owned()
}
/// No terminal escapes or control characters in a tool card. Tail is byte bounded.
fn plain(s: &str, max: usize) -> String {
    let mut text = String::new();
    let mut escape = false;
    let mut bracket = false;
    for c in s.chars() {
        if escape {
            if !bracket && c == '[' {
                bracket = true;
                continue;
            }
            if !bracket || ('@'..='~').contains(&c) {
                escape = false;
                bracket = false;
            }
            continue;
        }
        if c == '\u{1b}' {
            escape = true;
            continue;
        }
        if !c.is_control() || c == '\n' || c == '\t' {
            text.push(c);
        }
    }
    if text.len() <= max {
        return text;
    }
    let mut start = text.len() - max;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    text[start..].to_owned()
}
#[cfg(unix)]
fn file_identity(meta: &fs::Metadata) -> String {
    use std::os::unix::fs::MetadataExt;
    format!("{}:{}", meta.dev(), meta.ino())
}
#[cfg(windows)]
fn file_identity(meta: &fs::Metadata) -> String {
    use std::os::windows::fs::MetadataExt;
    format!("{}", meta.creation_time())
}
#[cfg(not(any(unix, windows)))]
fn file_identity(meta: &fs::Metadata) -> String {
    format!("{:?}", meta.created().ok())
}
fn within(root: &Path, path: &Path) -> Option<PathBuf> {
    let root = fs::canonicalize(root).ok()?;
    let candidate = fs::canonicalize(if path.is_absolute() {
        path.to_path_buf()
    } else {
        root.join(path)
    })
    .ok()?;
    (candidate.starts_with(&root) && candidate != root).then_some(candidate)
}
fn relative(root: &Path, value: &str) -> Option<String> {
    let file = within(root, Path::new(value))?;
    Some(
        file.strip_prefix(fs::canonicalize(root).ok()?)
            .ok()?
            .to_string_lossy()
            .replace('\\', "/"),
    )
}
fn mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        && bytes.get(12..16) == Some(b"IHDR")
        && bytes.len() >= 33
    {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") && bytes.len() >= 4 && bytes.ends_with(b"\xff\xd9")
    {
        Some("image/jpeg")
    } else if (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) && bytes.len() >= 14 {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") && bytes.len() >= 20 {
        Some("image/webp")
    } else {
        None
    }
}
fn decode(s: &str) -> Option<Vec<u8>> {
    let s = if s.starts_with("data:") {
        s.split_once(";base64,")?.1
    } else {
        s
    };
    if s.len() > IMAGE.div_ceil(3) * 4 {
        return None;
    }
    let bytes = STANDARD.decode(s).ok()?;
    (bytes.len() <= IMAGE && mime(&bytes).is_some()).then_some(bytes)
}
/// Validate the opened handle, not merely the path used before open.
#[cfg(windows)]
fn opened_path(file: &File) -> Option<PathBuf> {
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
    let mut path = vec![0u16; 32768];
    let n = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            path.as_mut_ptr(),
            path.len() as u32,
            0,
        )
    } as usize;
    if n == 0 || n >= path.len() {
        return None;
    }
    fs::canonicalize(PathBuf::from(std::ffi::OsString::from_wide(&path[..n]))).ok()
}
#[cfg(target_os = "linux")]
fn opened_path(file: &File) -> Option<PathBuf> {
    use std::os::fd::AsRawFd;
    fs::canonicalize(format!("/proc/self/fd/{}", file.as_raw_fd())).ok()
}
#[cfg(not(any(windows, target_os = "linux")))]
fn opened_path(_file: &File) -> Option<PathBuf> {
    None
}
fn load_image(root: &Path, path: &Path) -> Option<Vec<u8>> {
    let canonical = within(root, path)?;
    let mut file = File::open(&canonical).ok()?;
    if !file.metadata().ok()?.is_file() || file.metadata().ok()?.len() > IMAGE as u64 {
        return None;
    }
    // Resolve again after opening; ordinary renamed links must not change the admitted target.
    if within(root, path)? != canonical || opened_path(&file)? != canonical {
        return None;
    }
    let mut data = vec![];
    (&mut file)
        .take(IMAGE as u64 + 1)
        .read_to_end(&mut data)
        .ok()?;
    (data.len() <= IMAGE && mime(&data).is_some()).then_some(data)
}
/// What a step did, in the words of the call: the command, the file or the search. Otherwise the name of the tool.
fn label(name: &str, kind: &str, input: &Value, file: Option<&str>) -> String {
    let word = |k: &str| input[k].as_str().map(str::trim).filter(|s| !s.is_empty());
    let last = |p: &str| p.rsplit(['/', '\\']).next().unwrap_or(p).to_owned();
    let text = match kind {
        "command" => word("description")
            .or_else(|| {
                word("command")
                    .or_else(|| word("cmd"))
                    .and_then(|c| c.lines().next())
            })
            .map(str::to_owned),
        "edit" | "read" => file
            .map(str::to_owned)
            .or_else(|| word("file_path").or_else(|| word("path")).map(last)),
        "search" => word("pattern").map(str::to_owned),
        "web" => word("query").or_else(|| word("url")).map(str::to_owned),
        "agent" => word("description").map(str::to_owned),
        _ => None,
    };
    text.unwrap_or_else(|| name.rsplit("__").next().unwrap_or(name).replace('_', " "))
        .chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect()
}
impl Reader {
    fn new(identity: String, path: PathBuf, root: PathBuf, codex: bool) -> Self {
        Self {
            identity,
            epoch: EPOCH.fetch_add(1,std::sync::atomic::Ordering::Relaxed),
            owner: None,
            touched: std::time::Instant::now(),
            path,
            root,
            codex,
            grok: false,
            cards: true,
            structured: false,
            item_keys: HashMap::new(),
            file_id: String::new(),
            offset: 0,
            line_len:0,
            #[cfg(test)] pending: vec![],
            #[cfg(test)] read_batch:0,
            skipping: false,
            stamp: String::new(),
            prefix: vec![],
            more: false,
            messages: vec![],
            about: About::default(),
            calls: HashMap::new(),
            edits: HashMap::new(),
            generation: 0,
            last_prompt: None,
            pictures: HashMap::new(),
        }
    }
    fn desktop_messages(&self)->Vec<Message>{self.messages.iter().map(|m|Message{key:m.key.clone(),who:m.who,text:m.text.clone(),at:m.at.clone(),pictures:m.pictures.clone(),steps:m.steps.iter().map(|s|Step{kind:s.kind.clone(),label:s.label.clone(),detail:s.detail.clone(),state:s.state.clone(),file:s.file.clone(),added:s.added,removed:s.removed,remote_detail:None,remote_key:String::new(),patch:false}).collect()}).collect()}
    fn key(&self, start: u64, part: usize) -> String {
        hash(format!("{}:{}:{}:{start}:{part}", self.identity, self.epoch, self.generation).as_bytes())
    }
    fn update(&mut self) -> Option<()> {
        let mut file = File::open(&self.path).ok()?;
        let meta = file.metadata().ok()?;
        let file_id = file_identity(&meta);
        let stamp = format!(
            "{file_id}-{}-{}",
            meta.len(),
            meta.modified()
                .ok()?
                .duration_since(UNIX_EPOCH)
                .ok()?
                .as_nanos()
        );
        if self.stamp == stamp {
            return Some(());
        }
        let mut prefix = vec![];
        (&mut file).take(256).read_to_end(&mut prefix).ok()?;
        let rewrite = (!self.file_id.is_empty() && self.file_id != file_id)
            || meta.len() < self.offset
            || (!self.prefix.is_empty() && !prefix.starts_with(&self.prefix))
            || (meta.len() == self.offset && !self.stamp.is_empty());
        if rewrite {
            self.generation += 1;
            self.about = About::default();
            self.structured = false;
            self.item_keys.clear();
            self.last_prompt = None;
            self.offset = 0;
            self.line_len=0;
            self.messages.clear();
            self.calls.clear();
            self.edits.clear();
            self.pictures.clear();
            self.more = false;
            self.skipping = false;
        }
        self.file_id = file_id;
        self.prefix = prefix;
        if self.offset == 0 && meta.len() > TAIL {
            self.offset = meta.len() - TAIL;
            self.skipping = true;
            self.more = true;
        }
        // A stalled reader catches up with a bounded tail, instead of growing an unbounded backlog.
        if meta.len().saturating_sub(self.offset) > TAIL {
            self.offset = meta.len() - TAIL;
            self.line_len=0;
            self.skipping = true;
            self.more = true;
            self.messages.clear();
            self.calls.clear();
            self.edits.clear();
            self.pictures.clear();
        }
        file.seek(SeekFrom::Start(self.offset)).ok()?;
        let mut left=TAIL;let mut buffer=[0u8;64*1024];
        while left>0 {
            let count=file.read(&mut buffer[..(left as usize).min(64*1024)]).ok()?;if count==0{break;}left-=count as u64;
            #[cfg(test)] {self.read_batch=self.read_batch.max(count);}
            let batch_end=self.offset+count as u64;
            for chunk in buffer[..count].split_inclusive(|b| *b==b'\n') {
            let start = self.offset.saturating_sub(self.line_len as u64);
            self.offset += chunk.len() as u64;
            let complete = chunk.last() == Some(&b'\n');
            if self.skipping {
                if complete {
                    self.skipping = false;
                }
                continue;
            }
            if self.line_len + chunk.len() > LINE {
                self.line_len=0;
                self.skipping = !complete;
                self.more = true;
                continue;
            }
            self.line_len+=chunk.len();
            if complete {
                // The incomplete payload stays in the file, not in each cached reader.
                // Most lines stand whole in this batch and need no second read.
                let size=self.line_len;let long;
                let line:&[u8]=if size==chunk.len(){chunk}else{
                    let mut whole=vec![0u8;size];
                    file.seek(SeekFrom::Start(start)).ok()?;file.read_exact(&mut whole).ok()?;file.seek(SeekFrom::Start(batch_end)).ok()?;
                    long=whole;&long
                };
                self.line_len=0;
                if let Ok(value) = serde_json::from_slice(line) {
                    self.record(&Record {
                        value,
                        start,
                        size,
                    });
                }
                self.trim();
            }
            }
        }
        self.stamp = stamp;
        Some(())
    }
    #[cfg(test)]
    fn update_legacy(&mut self) -> Option<()> {
        let mut file = File::open(&self.path).ok()?;
        let meta = file.metadata().ok()?;
        let file_id = file_identity(&meta);
        let stamp = format!(
            "{file_id}-{}-{}",
            meta.len(),
            meta.modified()
                .ok()?
                .duration_since(UNIX_EPOCH)
                .ok()?
                .as_nanos()
        );
        if self.stamp == stamp {
            return Some(());
        }
        let mut prefix = vec![];
        (&mut file).take(256).read_to_end(&mut prefix).ok()?;
        let rewrite = (!self.file_id.is_empty() && self.file_id != file_id)
            || meta.len() < self.offset
            || (!self.prefix.is_empty() && !prefix.starts_with(&self.prefix))
            || (meta.len() == self.offset && !self.stamp.is_empty());
        if rewrite {
            self.generation += 1;
            self.about = About::default();
            self.structured = false;
            self.item_keys.clear();
            self.last_prompt = None;
            self.offset = 0;
            self.pending.clear();
            self.messages.clear();
            self.calls.clear();
            self.edits.clear();
            self.pictures.clear();
            self.more = false;
            self.skipping = false;
        }
        self.file_id = file_id;
        self.prefix = prefix;
        if self.offset == 0 && meta.len() > TAIL {
            self.offset = meta.len() - TAIL;
            self.skipping = true;
            self.more = true;
        }
        // A stalled reader catches up with a bounded tail, instead of growing an unbounded backlog.
        if meta.len().saturating_sub(self.offset) > TAIL {
            self.offset = meta.len() - TAIL;
            self.pending.clear();
            self.skipping = true;
            self.more = true;
            self.messages.clear();
            self.calls.clear();
            self.edits.clear();
            self.pictures.clear();
        }
        file.seek(SeekFrom::Start(self.offset)).ok()?;
        let mut bytes = vec![];
        (&mut file).take(TAIL).read_to_end(&mut bytes).ok()?;
        #[cfg(test)] {self.read_batch=self.read_batch.max(bytes.len());}
        for chunk in bytes.split_inclusive(|b| *b == b'\n') {
            let start = self.offset.saturating_sub(self.pending.len() as u64);
            self.offset += chunk.len() as u64;
            let complete = chunk.last() == Some(&b'\n');
            if self.skipping {
                if complete {
                    self.skipping = false;
                }
                continue;
            }
            if self.pending.len() + chunk.len() > LINE {
                self.pending.clear();
                self.skipping = !complete;
                self.more = true;
                continue;
            }
            self.pending.extend_from_slice(chunk);
            if complete {
                let line = std::mem::take(&mut self.pending);
                if let Ok(value) = serde_json::from_slice(&line) {
                    self.record(&Record {
                        value,
                        start,
                        size: line.len(),
                    });
                }
                self.trim();
            }
        }
        self.stamp = stamp;
        Some(())
    }
    fn trim(&mut self) {
        while self.messages.len() > MAX_MESSAGES
            || self
                .messages
                .iter()
                .map(|m| {
                    m.text.len()
                        + m.steps
                            .iter()
                            .map(|s| s.detail.as_ref().map_or(0, String::len) + s.label.len())
                            .sum::<usize>()
                })
                .sum::<usize>()
                > TOTAL
        {
            self.messages.remove(0);
            self.more = true;
        }
        // Extra remote output must never evict desktop conversation messages.
        let mut bytes = self.messages.iter().flat_map(|m| &m.steps)
            .map(|s| s.remote_detail.as_ref().map_or(0, String::len)).sum::<usize>();
        for step in self.messages.iter_mut().flat_map(|m| &mut m.steps) {
            if bytes <= 2 * 1024 * 1024 { break; }
            if let Some(detail) = &mut step.remote_detail {
                bytes -= detail.len();
                *detail = "The output is too old to show here.".into();
                bytes += detail.len();
            }
        }
        self.item_keys
            .retain(|_, key| self.messages.iter().any(|m| &m.key == key));
        self.calls.retain(|_, places| {
            places.retain(|(key, _)| self.messages.iter().any(|m| &m.key == key));
            !places.is_empty()
        });
        self.edits.retain(|id, _| {
            self.calls.contains_key(id)
                || id
                    .rsplit_once("/file/")
                    .is_some_and(|(call, _)| self.calls.contains_key(call))
        });
        self.pictures.retain(|key, _| {
            self.messages
                .iter()
                .any(|m| m.pictures.iter().any(|p| &p.key == key))
        });
    }
    fn add(&mut self, r: &Record, part: usize, who: Who, text: &str, pictures: Vec<Picture>) {
        if text.trim().is_empty() && pictures.is_empty() {
            return;
        }
        // The words and pictures of one prompt stand together.
        if who == Who::You && part > 0 {
            if let Some(m) = self.messages.last_mut() {
                if m.who == Who::You && self.last_prompt == Some(r.start) {
                    let text = short(text.trim(), TEXT);
                    if !text.is_empty() {
                        if !m.text.is_empty() {
                            m.text.push('\n');
                        }
                        m.text.push_str(&text);
                        m.text = short(&m.text, TEXT);
                    }
                    m.pictures.extend(pictures);
                    return;
                }
            }
        }
        if who == Who::You {
            self.last_prompt = Some(r.start);
        }
        let at = r.value["timestamp"]
            .as_str()
            .filter(|s| s.len() <= 40 && s.contains('T'))
            .map(str::to_owned);
        self.messages.push(Message {
            key: self.key(r.start, part),
            who,
            text: short(text.trim(), TEXT),
            at,
            steps: vec![],
            pictures,
        });
    }
    fn image(&mut self, r: &Record, pointer: &str, path: Option<&Path>) -> Option<Picture> {
        if self.pictures.len() >= 100 {
            self.more = true;
            return None;
        }
        let (data, source, name) = if let Some(path) = path {
            (
                load_image(&self.root, path)?,
                Source::Path(path.to_path_buf()),
                path.file_name().map(|n| short(&n.to_string_lossy(), 200)),
            )
        } else {
            (
                decode(r.value.pointer(pointer)?.as_str()?)?,
                Source::Inline {
                    start: r.start,
                    size: r.size,
                    pointer: pointer.into(),
                },
                None,
            )
        };
        let mime = mime(&data)?.to_owned();
        let digest = hash(&data);
        let key = hash(format!("{}:{}:{pointer}:{digest}", self.identity, r.start).as_bytes());
        self.pictures
            .insert(key.clone(), StoredPicture { source, digest });
        Some(Picture { key, name, mime })
    }
    fn call(&mut self, r: &Record, part: usize, id: &str, name: &str, input: &Value) {
        if id.is_empty() || self.calls.contains_key(id) {
            return;
        }
        let name = name.rsplit("::").next().unwrap_or(name);
        let kind = match name {
            "Bash" | "exec_command" | "shell_command" | "shell" => "command",
            "Edit" | "Write" | "MultiEdit" | "apply_patch" => "edit",
            "Read" | "view_image" => "read",
            "Grep" | "Glob" => "search",
            "WebFetch" | "WebSearch" => "web",
            "Agent" | "Task" => "agent",
            _ => "tool",
        };
        let file = input["file_path"]
            .as_str()
            .or_else(|| input["path"].as_str())
            .and_then(|p| relative(&self.root, p))
            .filter(|_| self.cards);
        if kind == "edit" {
            if let Some(path) = input["file_path"].as_str() {
                let counts = if name == "Edit" && input["replace_all"] != true {
                    input["old_string"]
                        .as_str()
                        .zip(input["new_string"].as_str())
                        .map(|(old, new)| (new.lines().count(), old.lines().count()))
                } else {
                    None
                };
                self.edits.insert(id.into(), (path.into(), counts));
            }
        }
        let command = input["command"].as_str().or_else(|| input["cmd"].as_str());
        let detail = if kind == "command" {
            command.map(|s| plain(s, 4096))
        } else {
            None
        };
        let step = Step {
            remote_key:hash(format!("{}:{id}",self.key(r.start,part)).as_bytes()),
            kind: kind.into(),
            label: label(name, kind, input, file.as_deref()),
            remote_detail: if kind == "command" {command.map(|c|short(c,32*1024))} else if kind == "edit" {
                input["old_string"].as_str().zip(input["new_string"].as_str()).map(|(old,new)|{
                    let old=short(old,24*1024);let new=short(new,24*1024);
                    format!("--- before snippet\n+++ after snippet\n@@ -1,{} +1,{} @@\n{}{}",old.lines().count(),new.lines().count(),old.lines().map(|l|format!("-{l}\n")).collect::<String>(),new.lines().map(|l|format!("+{l}\n")).collect::<String>())
                })
            } else {None},
            detail,
            state: "running".into(),
            file,
            added: None,
            removed: None,
            patch: name == "apply_patch",
        };
        if !self
            .messages
            .last()
            .is_some_and(|m| m.who == Who::Steps && m.steps.len() < MAX_STEPS)
        {
            self.messages.push(Message {
                key: self.key(r.start, part),
                who: Who::Steps,
                text: String::new(),
                at: None,
                steps: vec![],
                pictures: vec![],
            });
        }
        let m = self.messages.last_mut().unwrap();
        self.calls
            .insert(id.into(), vec![(m.key.clone(), m.steps.len())]);
        m.steps.push(step);
    }
    fn patch(&mut self, r: &Record, id: &str, patch: &str) {
        if id.is_empty() || self.calls.contains_key(id) || !patch.starts_with("*** Begin Patch") {
            return;
        }
        let mut files: Vec<(String, usize, usize)> = vec![];
        for line in patch.lines().take(100_000) {
            if let Some(path) = line
                .strip_prefix("*** Update File: ")
                .or_else(|| line.strip_prefix("*** Add File: "))
                .or_else(|| line.strip_prefix("*** Delete File: "))
            {
                if files.len() >= 100 {
                    self.more = true;
                    break;
                }
                files.push((path.into(), 0, 0));
            } else if let Some(path) = line.strip_prefix("*** Move to: ") {
                if let Some(last) = files.last_mut() {
                    last.0 = path.into();
                }
            } else if let Some(last) = files.last_mut() {
                if line.starts_with('+') {
                    last.1 += 1;
                } else if line.starts_with('-') {
                    last.2 += 1;
                }
            }
        }
        if files.is_empty() {
            return;
        }
        let mut places = vec![];
        for (n, (path, added, removed)) in files.into_iter().enumerate() {
            let child = format!("{id}/file/{n}");
            self.call(r, n, &child, "apply_patch", &Value::Null);
            // Keep only this file's recorded patch, never read the working file for a diff.
            let mut index=0usize;let mut started=false;let mut lines=String::new();
            for line in patch.lines(){
                if line.starts_with("*** Update File: ")||line.starts_with("*** Add File: ")||line.starts_with("*** Delete File: "){
                    if started{index+=1;}started=true;
                }
                if started&&index==n&&line!="*** End Patch"{lines.push_str(line);lines.push('\n');}
                if index>n{break;}
            }
            if let Some((key,at))=self.calls.get(&child).and_then(|p|p.first()){
                if let Some(step)=self.messages.iter_mut().find(|m|&m.key==key).and_then(|m|m.steps.get_mut(*at)){step.remote_detail=Some(short(&lines,60*1024));}
            }
            self.edits
                .insert(child.clone(), (path, Some((added, removed))));
            if let Some(mut p) = self.calls.remove(&child) {
                places.append(&mut p);
            }
        }
        self.calls.insert(id.into(), places);
    }
    fn result(&mut self, id: &str, text: &str, failed: bool) {
        let Some(places) = self.calls.get(id) else {
            return;
        };
        for (i, (key, n)) in places.iter().enumerate() {
            let Some(step) = self
                .messages
                .iter_mut()
                .find(|m| &m.key == key)
                .and_then(|m| m.steps.get_mut(*n))
            else {
                continue;
            };
            step.state = if failed { "failed" } else { "done" }.into();
            let edit = self
                .edits
                .get(id)
                .or_else(|| self.edits.get(&format!("{id}/file/{i}")));
            if !failed && (!step.patch || text.contains("Success. Updated the following files:")) {
                if let Some((path, counts)) = edit {
                    step.file = relative(&self.root, path).filter(|_| self.cards);
                    if let Some(file) = &step.file {
                        step.label = short(file, 200);
                    }
                    if step.file.is_some() {
                        if let Some((added, removed)) = counts {
                            step.added = Some(*added);
                            step.removed = Some(*removed);
                        }
                    }
                }
            }
            if step.kind == "command" {
                let command=step.remote_detail.take().unwrap_or_default();
                step.remote_detail=Some(format!("{}\n{}",short(&command,32*1024),plain(text,30*1024)));
                let command = step.detail.take().unwrap_or_default();
                step.detail = Some(plain(
                    &format!("{}\n{}", short(&command, 1024), plain(text, 3000)),
                    4096,
                ));
            }
        }
    }
    // Metadata belongs only to this local projection, never terminal_chat's remote schema.
    fn record_about(&mut self, e: &Value) {
        if self.codex {
            if e["type"] != "turn_context" {
                return;
            }
            let p = &e["payload"];
            let mode = about_text(&p["approval_policy"])
                .zip(about_text(&p["sandbox_policy"]["type"]))
                .and_then(|(approval, sandbox)| {
                    about_text(&Value::String(format!("{approval}/{sandbox}")))
                });
            self.about = About {
                model: about_text(&p["model"]),
                effort: about_text(&p["effort"]),
                mode,
            };
            return;
        }
        if [
            "isSidechain",
            "isMeta",
            "isCompactSummary",
            "isVisibleInTranscriptOnly",
        ]
        .iter()
        .any(|k| e[k] == true)
            || [
                "agentId",
                "subagentId",
                "parentToolUseID",
                "parentToolUseId",
            ]
            .iter()
            .any(|k| !e[k].is_null())
        {
            return;
        }
        match e["type"].as_str() {
            Some("assistant") if e["message"]["model"] != "<synthetic>" => {
                if let Some(value) = about_text(&e["message"]["model"]) {
                    self.about.model = Some(value);
                }
                if let Some(value) = about_text(&e["effort"]) {
                    self.about.effort = Some(value);
                }
            }
            Some("permission-mode" | "user") => {
                if let Some(value) = about_text(&e["permissionMode"]) {
                    self.about.mode = Some(value);
                }
            }
            _ => {}
        }
    }
    fn record(&mut self, r: &Record) {
        self.record_about(&r.value);
        if self.grok {
            self.grok_record(r);
        } else if self.codex {
            self.codex_record(r);
        } else {
            self.claude_record(r);
        }
    }
    fn grok_record(&mut self, r: &Record) {
        // Grok's exported transcript has requests, not tool results or proof of completion.
        let role=r.value["role"].as_str().unwrap_or("");
        if !matches!(role,"user"|"assistant") { return; }
        for (n,part) in r.value["message"]["content"].as_array().into_iter().flatten().enumerate() {
            match part["type"].as_str() {
                Some("text") => { if let Some(text)=part["text"].as_str() {
                    if role=="assistant" { self.add(r,n,Who::Ai,text,vec![]); }
                    else if let Some((who,text))=terminal_chat::given(text) { self.add(r,n,who,&text,vec![]); }
                } },
                Some("tool_use") if role=="assistant" => {
                    let id=part["id"].as_str().unwrap_or("");
                    let name=match part["name"].as_str().unwrap_or("tool") {"Shell"=>"Bash","StrReplace"=>"Edit",name=>name};
                    self.call(r,n,id,name,&part["input"]);
                    if let Some(places)=self.calls.get(id).cloned() { for (key,index) in places {
                        if let Some(step)=self.messages.iter_mut().find(|m|m.key==key).and_then(|m|m.steps.get_mut(index)) {
                            step.state="recorded".into();step.added=None;step.removed=None;
                            let retained=step.remote_detail.clone().or_else(||step.detail.clone()).or_else(||part["input"]["contents"].as_str().map(|text|format!("+++ recorded new contents\n{}",short(text,48*1024).lines().map(|l|format!("+{l}\n")).collect::<String>()))).unwrap_or_default();
                            let detail=format!("{}{}Grok does not keep the output. Look at the terminal.",retained,if retained.is_empty(){""}else{"\n\n"});
                            step.detail=Some(format!("{}\n\nGrok does not keep the output. Look at the terminal.",short(&retained,3500)));step.remote_detail=Some(detail);
                        }
                    }}
                },
                _ => {},
            }
        }
    }
    fn claude_record(&mut self, r: &Record) {
        let e = &r.value;
        if [
            "isSidechain",
            "isMeta",
            "isCompactSummary",
            "isVisibleInTranscriptOnly",
        ]
        .iter()
        .any(|k| e[k] == true)
        {
            return;
        }
        let kind = e["type"].as_str().unwrap_or("");
        if kind != "assistant" && kind != "user" {
            return;
        }
        if kind == "user" && e["origin"]["kind"].as_str().is_some_and(|s| s != "human") {
            return;
        }
        let content = &e["message"]["content"];
        if let Some(text) = content.as_str() {
            if kind == "user" {
                if let Some((who, text)) = terminal_chat::given(text) {
                    self.add(r, 0, who, &text, vec![]);
                }
            }
            return;
        }
        for (n, p) in content.as_array().into_iter().flatten().enumerate() {
            match p["type"].as_str() {
                Some("text") => {
                    let text = p["text"].as_str().unwrap_or("");
                    if kind == "assistant" {
                        self.add(r, n, Who::Ai, text, vec![]);
                    } else if let Some((who, text)) = terminal_chat::given(text) {
                        self.add(r, n, who, &text, vec![]);
                    }
                }
                Some("tool_use") if kind == "assistant" => self.call(
                    r,
                    n,
                    p["id"].as_str().unwrap_or(""),
                    p["name"].as_str().unwrap_or("tool"),
                    &p["input"],
                ),
                Some("tool_result") if kind == "user" => {
                    let text = content_text(&p["content"]);
                    self.result(
                        p["tool_use_id"].as_str().unwrap_or(""),
                        &text,
                        p["is_error"] == true,
                    );
                    let mut pictures = vec![];
                    for (j, q) in p["content"].as_array().into_iter().flatten().enumerate() {
                        if q["type"] == "image" {
                            if let Some(pic) = self.image(
                                r,
                                &format!("/message/content/{n}/content/{j}/source/data"),
                                None,
                            ) {
                                pictures.push(pic);
                            }
                        }
                    }
                    self.add(r, n, Who::Steps, "", pictures);
                }
                Some("image") => {
                    if let Some(pic) =
                        self.image(r, &format!("/message/content/{n}/source/data"), None)
                    {
                        self.add(
                            r,
                            n,
                            if kind == "user" { Who::You } else { Who::Ai },
                            "",
                            vec![pic],
                        );
                    }
                }
                _ => {}
            }
        }
    }
    /// Rich Codex UI items are the authority for work once this format appears.
    fn completed_item(&mut self, r: &Record) {
        if !self.structured {
            self.structured = true;
            // Previously read response calls were provisional. Do not show them twice.
            self.messages.retain(|m| m.who != Who::Steps);
            self.calls.clear();
            self.edits.clear();
            self.trim();
        }
        let item = &r.value["payload"]["item"];
        let Some(kind) = item["type"].as_str() else {
            return;
        };
        if ![
            "CommandExecution",
            "FileChange",
            "McpToolCall",
            "ImageView",
            "Extension",
            "SubAgentActivity",
        ]
        .contains(&kind)
        {
            return;
        }
        let Some(id) = item["id"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 256)
        else {
            return;
        };
        if self.item_keys.contains_key(id) {
            return;
        }
        let status = item["status"].as_str().unwrap_or("").to_ascii_lowercase();
        let state = match status.as_str() {
            "completed" | "success" | "succeeded" => "done",
            "failed" | "error" | "declined" | "cancelled" | "canceled" => "failed",
            _ => "running",
        };
        let step = |kind: &str, label: String, state: &str| Step {
            remote_key:hash(format!("{}:{id}:{kind}:{label}",self.key(r.start,0)).as_bytes()),
            kind: kind.into(),
            label: label
                .chars()
                .filter(|c| !c.is_control())
                .take(200)
                .collect(),
            detail: None,
            remote_detail: None,
            state: state.into(),
            file: None,
            added: None,
            removed: None,
            patch: false,
        };
        let mut steps = vec![];
        let mut pictures = vec![];
        match kind {
            "CommandExecution" => {
                let parsed = item["parsed_cmd"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(8)
                    .filter_map(|p| p["cmd"].as_str())
                    .map(|s| short(s, 32*1024))
                    .collect::<Vec<_>>()
                    .join("\n");
                let command = if !parsed.is_empty() {
                    short(&parsed, 32*1024)
                } else {
                    let args = item["command"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .take(32)
                        .collect::<Vec<_>>();
                    if let Some(n) = args
                        .iter()
                        .position(|a| ["-Command", "-command", "-c", "-lc", "/C", "/c"].contains(a))
                    {
                        args.get(n + 1).map(|s| short(s, 32*1024)).unwrap_or_default()
                    } else {
                        short(
                            &args
                                .iter()
                                .map(|s| short(s, 256))
                                .collect::<Vec<_>>()
                                .join(" "),
                            32*1024,
                        )
                    }
                };
                let status = if item["exit_code"].as_i64().is_some_and(|c| c != 0) {
                    "failed"
                } else {
                    state
                };
                let mut s = step(
                    "command",
                    command
                        .lines()
                        .next()
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Command")
                        .into(),
                    status,
                );
                s.remote_detail=Some(format!("{}\n{}",short(&command,32*1024),plain(item["aggregated_output"].as_str().unwrap_or(""),30*1024)));
                s.detail = Some(plain(
                    &format!(
                        "{}\n{}",
                        command,
                        plain(item["aggregated_output"].as_str().unwrap_or(""), 3000)
                    ),
                    4096,
                ));
                steps.push(s);
            }
            "FileChange" => {
                for (path, change) in item["changes"]
                    .as_object()
                    .into_iter()
                    .flatten()
                    .take(MAX_STEPS)
                {
                    let path = change["move_path"].as_str().unwrap_or(path);
                    let file = relative(&self.root, path).filter(|_| self.cards);
                    let mut s = step(
                        "edit",
                        file.clone().unwrap_or_else(|| {
                            path.rsplit(['/', '\\']).next().unwrap_or("File").into()
                        }),
                        state,
                    );
                    s.file = file;
                    s.remote_detail=change["unified_diff"].as_str().or_else(||change["diff"].as_str()).map(|d|short(d,60*1024));
                    if state == "done" && s.file.is_some() {
                        match change["type"].as_str() {
                            Some("add") => {
                                if let Some(content) = change["content"].as_str() {
                                    s.added = Some(content.lines().count());
                                    s.removed = Some(0);
                                }
                            }
                            Some("update") => {
                                if let Some(diff) = change["unified_diff"]
                                    .as_str()
                                    .or_else(|| change["diff"].as_str())
                                {
                                    // Count only hunk lines, not file headers or arbitrary '+' in text.
                                    let (mut hunk, mut add, mut remove) = (false, 0, 0);
                                    for line in diff.lines() {
                                        if line.starts_with("@@") {
                                            hunk = true;
                                            continue;
                                        }
                                        if line.starts_with("--- ") || line.starts_with("+++ ") {
                                            continue;
                                        }
                                        if hunk {
                                            if line.starts_with('+') {
                                                add += 1;
                                            } else if line.starts_with('-') {
                                                remove += 1;
                                            }
                                        }
                                    }
                                    if hunk {
                                        s.added = Some(add);
                                        s.removed = Some(remove);
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                    steps.push(s);
                }
            }
            "McpToolCall" => {
                let server = short(item["server"].as_str().unwrap_or("MCP"), 80);
                let tool = short(item["tool"].as_str().unwrap_or("Tool"), 100);
                steps.push(step("tool", format!("{server}: {tool}"), state));
            }
            "ImageView" => {
                if let Some(path) = item["path"].as_str() {
                    let file = relative(&self.root, path).filter(|_| self.cards);
                    let mut s = step(
                        "read",
                        file.clone().unwrap_or_else(|| "Picture".into()),
                        "done",
                    );
                    s.file = file;
                    steps.push(s);
                    if let Some(p) = self.image(r, "/payload/item/path", Some(Path::new(path))) {
                        pictures.push(p);
                    }
                }
            }
            "Extension" => {
                let name = item["kind"].as_str().unwrap_or("Tool");
                let query = item["query"].as_str().unwrap_or(name);
                steps.push(step("tool", short(query, 200), "done"));
            }
            "SubAgentActivity" => steps.push(step("agent", "Another AI".into(), state)),
            _ => {}
        }
        if steps.is_empty() && pictures.is_empty() {
            return;
        }
        if !self
            .messages
            .last()
            .is_some_and(|m| m.who == Who::Steps && m.steps.len() + steps.len() <= MAX_STEPS)
        {
            self.messages.push(Message {
                key: self.key(r.start, 0),
                who: Who::Steps,
                text: String::new(),
                at: None,
                steps: vec![],
                pictures: vec![],
            });
        }
        let m = self.messages.last_mut().unwrap();
        m.steps.extend(steps);
        m.pictures.extend(pictures);
        self.item_keys.insert(id.into(), m.key.clone());
    }
    fn codex_record(&mut self, r: &Record) {
        if r.value["type"] == "event_msg" && r.value["payload"]["type"] == "item_completed" {
            self.completed_item(r);
            return;
        }
        if r.value["type"] != "response_item" {
            return;
        }
        let p = &r.value["payload"];
        match p["type"].as_str() {
            Some("message") => {
                let role = p["role"].as_str().unwrap_or("");
                if role != "user"
                    && !(role == "assistant"
                        && (p["phase"].is_null()
                            || p["phase"] == "commentary"
                            || p["phase"] == "final_answer"))
                {
                    return;
                }
                for (n, part) in p["content"].as_array().into_iter().flatten().enumerate() {
                    match part["type"].as_str() {
                        Some("input_text" | "output_text" | "text") => {
                            let text = part["text"].as_str().unwrap_or("");
                            if role == "assistant" {
                                self.add(r, n, Who::Ai, text, vec![]);
                            } else if let Some((who, text)) = terminal_chat::given(text) {
                                self.add(r, n, who, &text, vec![]);
                            }
                        }
                        Some("input_image") if role == "user" => {
                            if let Some(pic) =
                                self.image(r, &format!("/payload/content/{n}/image_url"), None)
                            {
                                self.add(r, n, Who::You, "", vec![pic]);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Some("function_call" | "custom_tool_call") if !self.structured => {
                let input = p["arguments"]
                    .as_str()
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .unwrap_or(Value::Null);
                let id = p["call_id"].as_str().unwrap_or("");
                if p["name"] == "apply_patch" {
                    self.patch(
                        r,
                        id,
                        p["input"]
                            .as_str()
                            .or_else(|| input["patch"].as_str())
                            .unwrap_or(""),
                    );
                } else {
                    self.call(r, 0, id, p["name"].as_str().unwrap_or("tool"), &input);
                }
                // A view_image call names an image explicitly; arbitrary Markdown paths never do.
                if p["name"] == "view_image" {
                    if let Some(path) = input["path"].as_str() {
                        if let Some(pic) =
                            self.image(r, "/payload/arguments", Some(Path::new(path)))
                        {
                            if let Some(m) = self.messages.last_mut() {
                                m.pictures.push(pic);
                            }
                        }
                    }
                }
            }
            Some("function_call_output" | "custom_tool_call_output") if !self.structured => {
                let output = content_text(&p["output"]);
                self.result(
                    p["call_id"].as_str().unwrap_or(""),
                    &output,
                    p["is_error"] == true
                        || output.lines().any(|l| {
                            l.strip_prefix("Process exited with code ")
                                .and_then(|s| s.parse::<i32>().ok())
                                .is_some_and(|n| n != 0)
                        }),
                );
                let mut pictures = vec![];
                for (n, part) in p["output"].as_array().into_iter().flatten().enumerate() {
                    if part["type"] == "input_image" {
                        if let Some(pic) =
                            self.image(r, &format!("/payload/output/{n}/image_url"), None)
                        {
                            pictures.push(pic);
                        }
                    }
                }
                self.add(r, 0, Who::Steps, "", pictures);
            }
            _ => {}
        }
    }
    fn picture(&self, key: &str) -> Option<Vec<u8>> {
        let stored = self.pictures.get(key)?;
        let data = match &stored.source {
            Source::Path(path) => load_image(&self.root, path)?,
            Source::Inline {
                start,
                size,
                pointer,
            } => {
                let mut file = File::open(&self.path).ok()?;
                file.seek(SeekFrom::Start(*start)).ok()?;
                let mut data = vec![];
                file.take(*size as u64).read_to_end(&mut data).ok()?;
                let value: Value = serde_json::from_slice(&data).ok()?;
                decode(value.pointer(pointer)?.as_str()?)?
            }
        };
        (hash(&data) == stored.digest).then_some(data)
    }
}
fn content_text(value: &Value) -> String {
    if let Some(text) = value.as_str() {
        return plain(text,32*1024);
    }
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["type"] == "text")
        .filter_map(|p| p["text"].as_str())
        .map(|s| plain(s,4096))
        .take(8)
        .collect::<Vec<_>>()
        .join("\n")
}
/// Bind Grok's exported transcript to its exact account, session and canonical workspace.
fn grok_transcript(home:&Path, root:&Path, session:&str)->Option<PathBuf> {
    if !bridge::conversation_ok(session) { return None; }
    let home=fs::canonicalize(home).ok()?;let root=fs::canonicalize(root).ok()?;
    let meta=home.join("agent-host/sessions").join(session).join("meta.json");
    let meta=fs::canonicalize(meta).ok()?;if !meta.starts_with(&home) {return None;}
    let mut bytes=vec![];File::open(meta).ok()?.take(16*1024+1).read_to_end(&mut bytes).ok()?;if bytes.len()>16*1024{return None;}
    let value:Value=serde_json::from_slice(&bytes).ok()?;
    if value["sessionId"].as_str()!=Some(session)||!value["workspacePaths"].as_array()?.iter().any(|p|p.as_str().and_then(|p|fs::canonicalize(p).ok()).as_ref()==Some(&root)) { return None; }
    let projects=fs::canonicalize(home.join("agent-host/projects")).ok()?;if !projects.starts_with(&home){return None;}
    let mut found=None;
    for (n,entry) in fs::read_dir(&projects).ok()?.enumerate() {
        if n>=512 {return None;}
        let entry=entry.ok()?;let candidate=entry.path().join("agent-transcripts").join(session).join(format!("{session}.jsonl"));
        if !candidate.is_file(){continue;}
        let candidate=fs::canonicalize(candidate).ok()?;
        if !candidate.starts_with(&projects)||found.is_some(){return None;}found=Some(candidate);
    }
    found
}
fn location(
    base: &Path,
    workspace: &Path,
    id: u64,
) -> Option<(String, Option<PathBuf>, PathBuf, bool, bool)> {
    if !bridge::owns(id) {
        return None;
    }
    let config = bridge::config(base, id).filter(|c| {
        c.workspace == workspace && matches!(c.provider.as_str(), "claude" | "codex" | "grok")
    })?;
    let conversation = bridge::conversation(base, id)?;
    let codex = config.provider == "codex";
    let grok = config.provider == "grok";
    let candidate = if grok {
        Some(grok_transcript(config.home.as_deref()?,config.at(),&conversation)?)
    } else if codex {
        crate::terminal_usage::log(config.home.as_deref()?, &conversation)
    } else {
        bridge::transcript(base, id)
    };
    let path = match candidate {
        Some(path) => {
            if path.extension().is_none_or(|e| e != "jsonl") {
                return None;
            }
            match fs::metadata(&path) {
                Ok(meta) if meta.is_file() => Some(fs::canonicalize(path).ok()?),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                _ => return None,
            }
        }
        None => None,
    };
    let root = fs::canonicalize(config.at()).ok()?;
    let identity = hash(
        format!(
            "{}:{id}:{conversation}:{}:{}",
            base.display(),
            path.as_deref()
                .map_or_else(|| "pending".into(), |p| p.to_string_lossy()),
            root.display()
        )
        .as_bytes(),
    );
    Some((identity, path, root, codex, grok))
}
/// Local API. Remote requests use remote_read, which adds rights, masking and encoded-size limits.
pub fn read(base: &Path, workspace: &Path, id: u64, seen: &str) -> Option<Conversation> {
    let (identity, path, root, codex, grok) = location(base, workspace, id)?;
    let Some(path) = path else {
        let answer = Conversation {
            about: None,
            rev: hash(format!("{identity}:empty").as_bytes()),
            more: false,
            messages: vec![],
        };
        return (location(base, workspace, id)?.0 == identity).then_some(answer);
    };
    start_reaper();
    let mut cache = CACHE.lock().ok()?;
    prune_readers(&mut cache,std::time::Instant::now());
    let n = if let Some(n) = cache.iter().position(|r| r.identity == identity) {
        n
    } else {
        if cache.len() >= 6 {
            cache.remove(0);
        }
        cache.push(Reader::new(identity.clone(), path, root, codex));
        cache.len() - 1
    };
    let r = &mut cache[n];
    // The current card contract has no worktree root: never point a copied file at the original.
    r.owner=Some(id);r.touched=std::time::Instant::now();
    r.grok = grok;
    r.cards = fs::canonicalize(workspace).ok().as_ref() == Some(&r.root);
    r.update()?;
    let rev = hash(format!("{}:{}:{}", r.identity, r.epoch, r.stamp).as_bytes());
    let answer = Conversation {
        about: if seen == rev { None } else { r.about.known() },
        messages: if seen == rev {
            vec![]
        } else {
            r.desktop_messages()
        },
        rev,
        more: r.more,
    };
    (location(base, workspace, id)?.0 == identity).then_some(answer)
}
pub fn picture(base: &Path, workspace: &Path, id: u64, key: &str) -> Option<Vec<u8>> {
    let (identity, _, _, _, _) = location(base, workspace, id)?;
    let mut cache = CACHE.lock().ok()?;
    let r = cache.iter_mut().find(|r| r.identity == identity)?;
    r.touched=std::time::Instant::now();
    let data = r.picture(key)?;
    (location(base, workspace, id)?.0 == identity).then_some(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    /// By hand, with a conversation of one's own: TX_REAL=<file> TX_REAL_ROOT=<project> cargo test real_conversation -- --ignored --nocapture
    #[test]
    fn streaming_and_legacy_match_neutral_provider_fixtures() {
        let claude_rows=[claude("user",json!("Fixture request")),claude("assistant",json!([{"type":"text","text":"Fixture answer"},{"type":"tool_use","id":"c","name":"Bash","input":{"command":"printf ok"}}])),claude("user",json!([{"type":"tool_result","tool_use_id":"c","content":"ok"}]))].iter().map(|v|format!("{v}\n")).collect::<String>();
        let codex_rows=[json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"Fixture request"}]}}),json!({"type":"response_item","payload":{"type":"message","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"Fixture answer"}]}})].iter().map(|v|format!("{v}\n")).collect::<String>();
        for (codex,grok,text) in [(false,false,claude_rows.as_str()),(true,false,codex_rows.as_str()),(false,true,include_str!("../../tests/fixtures/grok-rich.jsonl"))] {
            let temp=Temp::new();let mut current=temp.reader(codex);current.grok=grok;let mut legacy=Reader::new(current.identity.clone(),current.path.clone(),current.root.clone(),codex);legacy.grok=grok;legacy.epoch=current.epoch;fs::write(&current.path,text).unwrap();current.update().unwrap();legacy.update_legacy().unwrap();assert!(!current.messages.is_empty());assert_eq!(serde_json::to_value(&current.messages).unwrap(),serde_json::to_value(&legacy.messages).unwrap());assert_eq!(current.more,legacy.more);
        }
    }
    #[test]
    fn unfinished_long_record_keeps_offsets_and_reloads_when_complete() {
        use std::io::Write;
        let temp=Temp::new();let mut r=temp.reader(false);let prefix="{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"";
        fs::write(&r.path,format!("{prefix}{}","z".repeat(2*1024*1024))).unwrap();r.update().unwrap();assert!(r.messages.is_empty());assert_eq!(r.pending.capacity(),0,"incomplete bytes must stay on disk");
        fs::OpenOptions::new().append(true).open(&r.path).unwrap().write_all(b"\"}]}}\n").unwrap();r.update().unwrap();let mut legacy=Reader::new(r.identity.clone(),r.path.clone(),r.root.clone(),false);legacy.epoch=r.epoch;legacy.update_legacy().unwrap();assert_eq!(serde_json::to_value(&r.messages).unwrap(),serde_json::to_value(&legacy.messages).unwrap());
    }
    #[test]
    fn streaming_matches_legacy_at_chunk_and_fifteen_mib_record_borders() {
        let temp=Temp::new();let prefix="{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"";let suffix="\"}]}}\n";
        for size in [65535,65553,LINE,LINE+1] {
            let text=format!("{prefix}{}{suffix}{}", "x".repeat(size-prefix.len()-suffix.len()),claude("user",json!("After boundary")).to_string()+"\n");
            let mut current=temp.reader(false);let mut legacy=Reader::new(current.identity.clone(),current.path.clone(),current.root.clone(),false);fs::write(&current.path,text).unwrap();legacy.epoch=current.epoch;current.update().unwrap();legacy.update_legacy().unwrap();
            assert_eq!(serde_json::to_value(&current.messages).unwrap(),serde_json::to_value(&legacy.messages).unwrap(),"record size {size}");assert_eq!(current.more,legacy.more);assert!(current.read_batch<=64*1024,"read batch {} exceeds chunk size",current.read_batch);
        }
    }
    #[test]
    fn desktop_projection_keeps_local_detail_without_remote_allocations() {
        let temp=Temp::new();let mut r=temp.reader(false);
        r.record(&Record{value:claude("assistant",json!([{"type":"tool_use","id":"c","name":"Bash","input":{"command":"printf hello"}}])),start:0,size:100});
        r.messages[0].steps[0].remote_detail=Some("output".repeat(10000));
        let messages=r.desktop_messages();assert!(messages[0].steps[0].remote_detail.is_none());assert!(messages[0].steps[0].remote_key.is_empty());assert!(messages[0].steps[0].detail.as_ref().unwrap().contains("printf hello"));assert!(r.messages[0].steps[0].remote_detail.is_some());
    }
    #[test]
    fn readers_expire_after_five_quiet_minutes_but_recent_reader_stays() {
        let temp=Temp::new();let now=std::time::Instant::now();let mut old=temp.reader(false);old.touched=now-std::time::Duration::from_secs(300);let mut recent=temp.reader(false);recent.touched=now-std::time::Duration::from_secs(299);let mut cache=vec![old,recent];prune_readers(&mut cache,now);assert_eq!(cache.len(),1);assert_eq!(cache[0].touched,now-std::time::Duration::from_secs(299));
    }
    #[test]
    fn grok_bound_partial_transcript_has_recorded_steps_not_success() {
        let temp = Temp::new(); let base=temp.0.join("tx"); let home=temp.0.join("grok");
        let root=temp.0.join("project"); fs::create_dir_all(&root).unwrap();fs::write(root.join("greeting.txt"),"Hello").unwrap();
        let id=84599;let conversation="7c51e1bb-fcdc-4f7a-baa8-a572e2053ca5";
        bridge::own_for_test(id);let dir=bridge::session_dir(&base,id);fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("session.json"),json!({"workspace":root,"session":id,"peers":[],"provider":"grok","home":home}).to_string()).unwrap();bridge::remember(&dir,conversation);
        let meta=home.join("agent-host/sessions").join(conversation).join("meta.json");fs::create_dir_all(meta.parent().unwrap()).unwrap();
        let metadata=json!({"sessionId":conversation,"workspacePaths":[root]});fs::write(&meta,metadata.to_string()).unwrap();
        let path=home.join("agent-host/projects/encoded-project/agent-transcripts").join(conversation).join(format!("{conversation}.jsonl"));fs::create_dir_all(path.parent().unwrap()).unwrap();fs::write(&path,include_str!("../../tests/fixtures/grok-rich.jsonl")).unwrap();
        let value=read(&base,&root,id,"").expect("bound Grok transcript");
        assert!(value.messages.iter().any(|m|m.text.contains("**the greeting**")));
        let steps=value.messages.iter().flat_map(|m|&m.steps).collect::<Vec<_>>();assert_eq!(steps.len(),2);
        assert!(steps.iter().all(|s|s.state=="recorded"));assert_eq!(steps[0].kind,"command");assert!(steps[0].detail.as_ref().unwrap().contains("printf hello"));assert!(steps[0].detail.as_ref().unwrap().contains("Grok does not keep the output."));
        assert_eq!(steps[1].file.as_deref(),Some("greeting.txt"));assert!(steps[1].detail.as_ref().unwrap().contains("-Hello"));assert!(steps[1].detail.as_ref().unwrap().contains("+Welcome"));
        assert!(!serde_json::to_string(&value).unwrap().contains("PRIVATE_FIXTURE"));
        let remote=remote_read(&base,&root,id,&json!({"action":"conversation","seen":""}),true).unwrap();assert_eq!(remote["messages"][2]["steps"][0]["state"],"recorded");
        {let mut cache=CACHE.lock().unwrap();cache.iter_mut().find(|r|r.owner==Some(id)).unwrap().touched-=std::time::Duration::from_secs(301);}
        let reloaded=read(&base,&root,id,&value.rev).unwrap();assert_ne!(value.rev,reloaded.rev);assert!(!reloaded.messages.is_empty());
        let refreshed=remote_read(&base,&root,id,&json!({"action":"conversation","seen":remote["rev"]}),true).unwrap();assert_eq!(refreshed["unchanged"],false);assert_ne!(refreshed["rev"],remote["rev"]);
        fs::write(&meta,json!({"sessionId":"different","workspacePaths":[root]}).to_string()).unwrap();assert!(read(&base,&root,id,"").is_none());
        fs::write(&meta,json!({"sessionId":conversation,"workspacePaths":[temp.0]}).to_string()).unwrap();assert!(read(&base,&root,id,"").is_none());
        fs::write(&meta,metadata.to_string()).unwrap();
        let duplicate=home.join("agent-host/projects/another/agent-transcripts").join(conversation).join(format!("{conversation}.jsonl"));fs::create_dir_all(duplicate.parent().unwrap()).unwrap();fs::write(&duplicate,"{}").unwrap();assert!(read(&base,&root,id,"").is_none());fs::remove_file(duplicate).unwrap();
        bridge::remember(&dir,"7c51e1bb-fcdc-4f7a-baa8-a572e2053ca6");assert!(read(&base,&root,id,"").is_none());bridge::remember(&dir,conversation);
        bridge::release(id);assert!(read(&base,&root,id,"").is_none());assert!(!CACHE.lock().unwrap().iter().any(|r|r.owner==Some(id)));
    }
    #[test]
    #[ignore]
    fn real_conversation() {
        let path = PathBuf::from(std::env::var("TX_REAL").unwrap());
        let root = PathBuf::from(std::env::var("TX_REAL_ROOT").unwrap());
        let mut r = Reader::new(
            "real".into(),
            path,
            root,
            std::env::var("TX_REAL_CODEX").is_ok(),
        );
        let at = std::time::Instant::now();
        r.update().unwrap();
        let first = at.elapsed();
        let at = std::time::Instant::now();
        r.stamp.clear();
        r.offset = r.offset.max(1);
        println!(
            "first read {first:?}, more {}, messages {}",
            r.more,
            r.messages.len()
        );
        for m in &r.messages {
            println!(
                "{:?} letters {} pictures {} steps {:?}",
                m.who,
                m.text.len(),
                m.pictures.len(),
                m.steps
                    .iter()
                    .map(|s| (
                        &s.kind,
                        &s.state,
                        s.file.is_some(),
                        s.added,
                        s.removed,
                        s.label.len()
                    ))
                    .collect::<Vec<_>>()
            );
        }
        println!(
            "json {:?} in {:?}",
            serde_json::to_string(&r.messages).unwrap().len(),
            at.elapsed()
        );
    }
    use serde_json::json;
    use std::{
        io::Write,
        sync::atomic::{AtomicU64, Ordering},
    };
    static NEXT: AtomicU64 = AtomicU64::new(0);
    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!(
                "tx-conversation-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn reader(&self, codex: bool) -> Reader {
            let path = self.0.join("synthetic.jsonl");
            fs::write(&path, "").unwrap();
            Reader::new("fixture".into(), path, self.0.clone(), codex)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn claude(kind: &str, parts: Value) -> Value {
        json!({"type":kind,"message":{"content":parts}})
    }
    fn codex(p: Value) -> Value {
        json!({"type":"response_item","payload":p})
    }
    fn append(r: &Reader, value: Value) {
        let mut f = fs::OpenOptions::new().append(true).open(&r.path).unwrap();
        writeln!(f, "{value}").unwrap();
    }
    fn png() -> Vec<u8> {
        STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aB9sAAAAASUVORK5CYII=").unwrap()
    }
    #[test]
    fn claude_about_newest_fields_ignore_synthetic_and_helpers() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        append(
            &r,
            json!({"type":"assistant","message":{"model":"first"},"effort":"low"}),
        );
        append(
            &r,
            json!({"type":"permission-mode","permissionMode":"default"}),
        );
        append(
            &r,
            json!({"type":"assistant","message":{"model":"latest"},"effort":"high"}),
        );
        append(&r, json!({"type":"user","permissionMode":"plan"}));
        append(
            &r,
            json!({"type":"assistant","message":{"model":"<synthetic>"},"effort":"ignore"}),
        );
        append(
            &r,
            json!({"type":"assistant","message":{"model":"helper"},"effort":"ignore","isSidechain":true}),
        );
        append(
            &r,
            json!({"type":"user","permissionMode":"ignore","isSidechain":true}),
        );
        append(
            &r,
            json!({"type":"assistant","message":{"model":"helper"},"agentId":"child"}),
        );
        r.update().unwrap();
        assert_eq!(
            serde_json::to_value(r.about.known()).unwrap(),
            json!({"model":"latest","effort":"high","mode":"plan"})
        );
        assert!(r.messages.is_empty());
        append(
            &r,
            json!({"type":"permission-mode","permissionMode":"acceptEdits"}),
        );
        r.update().unwrap();
        assert_eq!(r.about.mode.as_deref(), Some("acceptEdits"));
    }
    #[test]
    fn codex_about_uses_last_context_and_omits_unknown_fields() {
        let temp = Temp::new();
        let mut r = temp.reader(true);
        append(
            &r,
            json!({"type":"turn_context","payload":{"model":"one","effort":"low","approval_policy":"on-request","sandbox_policy":{"type":"workspace-write"}}}),
        );
        append(
            &r,
            json!({"type":"turn_context","payload":{"model":"two","effort":"high","approval_policy":"never","sandbox_policy":{"type":"danger-full-access"}}}),
        );
        r.update().unwrap();
        assert_eq!(
            serde_json::to_value(r.about.known()).unwrap(),
            json!({"model":"two","effort":"high","mode":"never/danger-full-access"})
        );
        append(
            &r,
            json!({"type":"turn_context","payload":{"model":"three","approval_policy":"never"}}),
        );
        r.update().unwrap();
        assert_eq!(
            serde_json::to_value(r.about.known()).unwrap(),
            json!({"model":"three"})
        );
        append(&r, json!({"type":"turn_context","payload":{}}));
        r.update().unwrap();
        assert!(r.about.known().is_none());
    }
    #[test]
    fn about_is_bounded_plain_and_cleared_on_rewrite() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        assert!(r.about.known().is_none());
        append(
            &r,
            json!({"type":"assistant","message":{"model":"é".repeat(100)},"effort":"hi\n\tgh\u{001b}"}),
        );
        r.update().unwrap();
        assert_eq!(r.about.model.as_ref().unwrap().chars().count(), 80);
        assert_eq!(r.about.effort.as_deref(), Some("high"));
        fs::write(&r.path, "{}\n").unwrap();
        r.update().unwrap();
        assert!(r.about.known().is_none());
        assert!(about_text(&json!(false)).is_none());
        assert!(about_text(&json!("\n\t")).is_none());
    }
    #[test]
    fn claude_steps_are_local_bounded_and_completed_only_by_a_result() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        append(&r, claude("user", json!("Hello")));
        append(
            &r,
            claude(
                "assistant",
                json!([{"type":"thinking","thinking":"not for display"},{"type":"tool_use","id":"call1","name":"Bash","input":{"command":"printf hello"}}]),
            ),
        );
        r.update().unwrap();
        assert_eq!(r.messages[1].steps[0].state, "running");
        append(
            &r,
            claude("assistant", json!([{"type":"text","text":"Checking."}])),
        );
        r.update().unwrap();
        assert_eq!(r.messages[1].steps[0].state, "running");
        append(
            &r,
            claude(
                "user",
                json!([{"type":"tool_result","tool_use_id":"call1","content":"hello\u{1b}[31m red\u{1b}[0m","is_error":false}]),
            ),
        );
        r.update().unwrap();
        let step = &r.messages[1].steps[0];
        assert_eq!(step.state, "done");
        assert_eq!(step.detail.as_deref(), Some("printf hello\nhello red"));
        assert!(!serde_json::to_string(&r.messages)
            .unwrap()
            .contains("not for display"));
        assert!(plain(&"é".repeat(5000), 4096).len() <= 4096);
    }
    #[test]
    fn complete_lines_only_and_stable_keys_across_append() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        append(&r, claude("user", json!("First")));
        r.update().unwrap();
        let key = r.messages[0].key.clone();
        let offset = r.offset;
        let value = claude("assistant", json!([{"type":"text","text":"Second"}])).to_string();
        let mut file = fs::OpenOptions::new().append(true).open(&r.path).unwrap();
        write!(file, "{}", &value[..20]).unwrap();
        r.update().unwrap();
        assert_eq!(r.messages.len(), 1);
        assert_eq!(r.offset, offset + 20);
        writeln!(file, "{}", &value[20..]).unwrap();
        r.update().unwrap();
        assert_eq!(r.messages.len(), 2);
        assert_eq!(r.messages[0].key, key);
        assert_eq!(r.messages[1].text, "Second");
        let stamp = r.stamp.clone();
        r.update().unwrap();
        assert_eq!(r.stamp, stamp);
        assert_eq!(r.messages.len(), 2);
    }
    #[test]
    fn codex_notes_are_skipped_and_outputs_match_their_calls() {
        let temp = Temp::new();
        let mut r = temp.reader(true);
        for role in ["developer", "system"] {
            append(
                &r,
                codex(
                    json!({"type":"message","role":role,"content":[{"type":"input_text","text":"internal"}]}),
                ),
            );
        }
        append(
            &r,
            codex(
                json!({"type":"message","role":"assistant","phase":"analysis","content":[{"type":"output_text","text":"private"}]}),
            ),
        );
        append(
            &r,
            codex(
                json!({"type":"function_call","call_id":"one","name":"exec_command","arguments":"{\"cmd\":\"echo hello\"}"}),
            ),
        );
        append(
            &r,
            codex(json!({"type":"function_call_output","call_id":"one","output":"hello"})),
        );
        append(
            &r,
            codex(
                json!({"type":"message","role":"assistant","phase":"final_answer","content":[{"type":"output_text","text":"Done"}]}),
            ),
        );
        r.update().unwrap();
        assert_eq!(r.messages.len(), 2);
        assert_eq!(r.messages[0].steps[0].state, "done");
        assert_eq!(r.messages[1].text, "Done");
    }
    #[test]
    fn inline_picture_is_content_checked_and_reread_from_its_record() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        let bytes = png();
        append(
            &r,
            claude(
                "user",
                json!([{"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":STANDARD.encode(&bytes)}}]),
            ),
        );
        r.update().unwrap();
        let pic = &r.messages[0].pictures[0];
        assert_eq!(pic.mime, "image/png");
        let key = pic.key.clone();
        assert_eq!(r.picture(&key).unwrap(), bytes);
        fs::write(&r.path, "{}\n").unwrap();
        assert!(r.picture(&key).is_none());
        assert!(decode(&STANDARD.encode(b"ordinary text")).is_none());
        assert!(decode("https://example.test/image.png").is_none());
    }
    #[test]
    fn path_images_are_bound_to_the_project_and_exact_content() {
        let temp = Temp::new();
        let outside = Temp::new();
        let mut r = temp.reader(true);
        let bytes = png();
        let path = temp.0.join("picture.png");
        fs::write(&path, &bytes).unwrap();
        append(
            &r,
            codex(
                json!({"type":"function_call","call_id":"v","name":"view_image","arguments":json!({"path":path}).to_string()}),
            ),
        );
        r.update().unwrap();
        let key = r.messages[0].pictures[0].key.clone();
        assert_eq!(r.picture(&key).unwrap(), bytes);
        let foreign = outside.0.join("outside.png");
        fs::write(&foreign, &bytes).unwrap();
        assert!(load_image(&temp.0, &foreign).is_none());
        fs::write(&path, "changed").unwrap();
        assert!(r.picture(&key).is_none());
        #[cfg(unix)]
        {
            let link = temp.0.join("link.png");
            std::os::unix::fs::symlink(&foreign, &link).unwrap();
            assert!(load_image(&temp.0, &link).is_none());
        }
    }
    #[test]
    fn hundred_megabytes_still_reads_a_bounded_tail_and_then_only_appends() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        let mut file = fs::OpenOptions::new().write(true).open(&r.path).unwrap();
        file.set_len(100 * 1024 * 1024).unwrap();
        file.seek(SeekFrom::End(0)).unwrap();
        writeln!(file).unwrap();
        append(
            &r,
            claude("assistant", json!([{"type":"text","text":"Recent"}])),
        );
        append(
            &r,
            json!({"type":"assistant","message":{"model":"tail-model"},"effort":"high"}),
        );
        r.update().unwrap();
        assert!(r.more);
        assert_eq!(r.about.model.as_deref(), Some("tail-model"));
        assert!(r.pending.len() <= LINE);
        assert_eq!(r.messages.len(), 1);
        assert_eq!(r.messages[0].text, "Recent");
        let key = r.messages[0].key.clone();
        append(&r, claude("user", json!("Next")));
        r.update().unwrap();
        assert_eq!(r.messages.len(), 2);
        assert_eq!(r.messages[0].key, key);
    }
    #[test]
    fn edit_counts_wait_for_success_and_created_files_are_resolved_after_result() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        let path = temp.0.join("example.txt");
        fs::write(&path, "old\n").unwrap();
        append(
            &r,
            claude(
                "assistant",
                json!([{"type":"tool_use","id":"edit","name":"Edit","input":{"file_path":path,"old_string":"old\n","new_string":"new\nmore\n"}}]),
            ),
        );
        r.update().unwrap();
        assert_eq!(r.messages[0].steps[0].added, None);
        append(
            &r,
            claude(
                "user",
                json!([{"type":"tool_result","tool_use_id":"edit","content":"done"}]),
            ),
        );
        r.update().unwrap();
        let step = &r.messages[0].steps[0];
        assert_eq!(step.file.as_deref(), Some("example.txt"));
        assert_eq!((step.added, step.removed), (Some(2), Some(1)));
        append(
            &r,
            claude(
                "assistant",
                json!([{"type":"tool_use","id":"failed","name":"Edit","input":{"file_path":path,"old_string":"old","new_string":"new"}}]),
            ),
        );
        append(
            &r,
            claude(
                "user",
                json!([{"type":"tool_result","tool_use_id":"failed","is_error":true,"content":"not found"}]),
            ),
        );
        r.update().unwrap();
        let step = &r.messages[0].steps[1];
        assert_eq!(step.state, "failed");
        assert!(step.added.is_none());
    }
    #[test]
    fn replacement_and_truncation_do_not_keep_old_cards() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        append(&r, claude("user", json!("before")));
        r.update().unwrap();
        let key = r.messages[0].key.clone();
        fs::write(&r.path, format!("{}\n", claude("user", json!("after")))).unwrap();
        r.update().unwrap();
        assert_eq!(r.messages.len(), 1);
        assert_eq!(r.messages[0].text, "after");
        assert_ne!(r.messages[0].key, key);
    }
    #[test]
    fn codex_patch_cards_follow_one_result_and_count_only_confirmed_edits() {
        let temp = Temp::new();
        let mut r = temp.reader(true);
        fs::write(temp.0.join("a.txt"), "before").unwrap();
        fs::write(temp.0.join("b.txt"), "more").unwrap();
        append(
            &r,
            codex(
                json!({"type":"custom_tool_call","call_id":"patch","name":"apply_patch","input":"*** Begin Patch\n*** Update File: a.txt\n@@\n-before\n+after\n*** Add File: b.txt\n+more\n*** End Patch"}),
            ),
        );
        r.update().unwrap();
        assert_eq!(r.messages[0].steps.len(), 2);
        assert!(r.messages[0]
            .steps
            .iter()
            .all(|s| s.state == "running" && s.added.is_none()));
        append(
            &r,
            codex(
                json!({"type":"custom_tool_call_output","call_id":"patch","output":"Success. Updated the following files:\nM a.txt\nA b.txt"}),
            ),
        );
        r.update().unwrap();
        let steps = &r.messages[0].steps;
        assert_eq!(steps[0].file.as_deref(), Some("a.txt"));
        assert_eq!(steps[1].file.as_deref(), Some("b.txt"));
        assert_eq!((steps[0].added, steps[0].removed), (Some(1), Some(1)));
        assert!(steps.iter().all(|s| s.state == "done"));
    }
    #[test]
    fn separate_copy_does_not_link_a_card_to_the_original_project() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        r.cards = false;
        let path = temp.0.join("copy.txt");
        fs::write(&path, "old").unwrap();
        append(
            &r,
            claude(
                "assistant",
                json!([{"type":"tool_use","id":"edit","name":"Edit","input":{"file_path":path,"old_string":"old","new_string":"new"}}]),
            ),
        );
        append(
            &r,
            claude(
                "user",
                json!([{"type":"tool_result","tool_use_id":"edit","content":"done"}]),
            ),
        );
        r.update().unwrap();
        assert_eq!(r.messages[0].steps[0].state, "done");
        assert!(r.messages[0].steps[0].file.is_none());
    }
    fn item(value: Value) -> Value {
        json!({"type":"event_msg","payload":{"type":"item_completed","item":value}})
    }
    #[test]
    fn structured_codex_replaces_provisional_exec_and_survives_incremental_polls() {
        let temp = Temp::new();
        let mut r = temp.reader(true);
        append(
            &r,
            codex(
                json!({"type":"custom_tool_call","call_id":"outer","name":"exec","input":"arbitrary javascript"}),
            ),
        );
        r.update().unwrap();
        assert_eq!(r.messages[0].steps.len(), 1);
        append(
            &r,
            item(
                json!({"type":"CommandExecution","id":"command-1","command":["powershell","-Command","echo sample"],"cwd":"ignored","parsed_cmd":[],"status":"completed","aggregated_output":"sample","exit_code":0}),
            ),
        );
        r.update().unwrap();
        assert_eq!(r.messages.len(), 1);
        assert_eq!(r.messages[0].steps.len(), 1);
        assert_eq!(r.messages[0].steps[0].label, "echo sample");
        let key = r.messages[0].key.clone();
        append(
            &r,
            codex(
                json!({"type":"custom_tool_call","call_id":"wait","name":"wait","input":"anything"}),
            ),
        );
        append(
            &r,
            item(json!({"type":"CommandExecution","id":"command-1","status":"completed"})),
        );
        append(
            &r,
            item(json!({"type":"Reasoning","id":"private","content":"NEVER_DISPLAY"})),
        );
        append(
            &r,
            item(json!({"type":"AgentMessage","id":"duplicate","text":"NEVER_DISPLAY"})),
        );
        r.update().unwrap();
        assert_eq!(r.messages[0].steps.len(), 1);
        assert_eq!(r.messages[0].key, key);
        assert!(!serde_json::to_string(&r.messages)
            .unwrap()
            .contains("NEVER_DISPLAY"));
    }
    #[test]
    fn structured_files_mcp_and_images_use_only_the_public_fields() {
        let temp = Temp::new();
        let mut r = temp.reader(true);
        let path = temp.0.join("sample.txt");
        fs::write(&path, "new\n").unwrap();
        let picture = temp.0.join("sample.png");
        fs::write(&picture, png()).unwrap();
        append(
            &r,
            item(
                json!({"type":"FileChange","id":"file-1","status":"completed","changes":{path.to_str().unwrap():{"type":"update","move_path":null,"unified_diff":"--- a/sample.txt\n+++ b/sample.txt\n@@ -1 +1 @@\n-old\n+new\n"}}}),
            ),
        );
        append(
            &r,
            item(
                json!({"type":"McpToolCall","id":"mcp-1","server":"demo","tool":"list","status":"completed","arguments":{"secret":"NEVER_DISPLAY"},"result":{"content":"NEVER_DISPLAY"}}),
            ),
        );
        append(
            &r,
            item(json!({"type":"ImageView","id":"image-1","path":picture})),
        );
        r.update().unwrap();
        let steps = &r.messages[0].steps;
        assert_eq!(steps[0].file.as_deref(), Some("sample.txt"));
        assert_eq!((steps[0].added, steps[0].removed), (Some(1), Some(1)));
        assert_eq!(steps[1].label, "demo: list");
        assert!(steps[1].detail.is_none());
        assert_eq!(r.messages[0].pictures.len(), 1);
        assert!(!serde_json::to_string(&r.messages)
            .unwrap()
            .contains("NEVER_DISPLAY"));
    }
    #[test]
    fn prompt_merging_keeps_the_combined_text_bound() {
        let temp = Temp::new();
        let mut r = temp.reader(false);
        append(
            &r,
            claude(
                "user",
                json!([{"type":"text","text":"x".repeat(TEXT)},{"type":"text","text":"y".repeat(TEXT)}]),
            ),
        );
        r.update().unwrap();
        assert_eq!(r.messages.len(), 1);
        assert_eq!(r.messages[0].text.len(), TEXT);
    }
    #[test]
    fn structured_command_details_are_bounded_and_failed_exit_is_visible() {
        let temp = Temp::new();
        let mut r = temp.reader(true);
        append(
            &r,
            item(
                json!({"type":"CommandExecution","id":"command","command":["sh","-c","echo fallback"],"parsed_cmd":[{"cmd":"echo example","type":"unknown"}],"status":"completed","exit_code":1,"aggregated_output":"é".repeat(20000)}),
            ),
        );
        r.update().unwrap();
        let s = &r.messages[0].steps[0];
        assert_eq!(s.label, "echo example");
        assert_eq!(s.state, "failed");
        assert!(s.detail.as_ref().unwrap().len() <= 4096);
    }
    #[test]
    fn empty_readable_file_is_a_snapshot_but_unreadable_target_is_not() {
        let temp = Temp::new();
        let sessions = temp.0.join("sessions");
        let id = 84_501;
        bridge::attach(
            &sessions,
            id,
            &temp.0,
            None,
            "claude",
            None,
            vec![],
            None,
            &mut vec![],
        )
        .unwrap();
        let root = bridge::config(&sessions, id).unwrap().workspace;
        let file = temp.0.join("empty.jsonl");
        fs::write(&file, "").unwrap();
        bridge::remember_file(
            &bridge::session_dir(&sessions, id),
            "7c51e1bb-fcdc-4f7a-baa8-a572e2053ca5",
            &file,
        );
        let empty = read(&sessions, &root, id, "").unwrap();
        assert!(empty.messages.is_empty());
        assert!(!empty.rev.is_empty());
        assert_eq!(
            read(&sessions, &root, id, &empty.rev).unwrap().rev,
            empty.rev
        );
        let directory = temp.0.join("directory.jsonl");
        fs::create_dir(&directory).unwrap();
        bridge::remember_file(
            &bridge::session_dir(&sessions, id),
            "7c51e1bb-fcdc-4f7a-baa8-a572e2053ca5",
            &directory,
        );
        assert!(read(&sessions, &root, id, "").is_none());
        bridge::release(id);
    }
    #[test]
    fn changed_conversation_clears_old_words_before_its_file_exists() {
        let temp = Temp::new();
        let sessions = temp.0.join("sessions");
        let id = 84_502;
        bridge::attach(
            &sessions,
            id,
            &temp.0,
            None,
            "claude",
            None,
            vec![],
            None,
            &mut vec![],
        )
        .unwrap();
        let root = bridge::config(&sessions, id).unwrap().workspace;
        let old = temp.0.join("old.jsonl");
        fs::write(
            &old,
            format!("{}\n", claude("user", json!("Old fixture words"))),
        )
        .unwrap();
        bridge::remember_file(
            &bridge::session_dir(&sessions, id),
            "7c51e1bb-fcdc-4f7a-baa8-a572e2053ca5",
            &old,
        );
        let prior = read(&sessions, &root, id, "").unwrap();
        assert_eq!(prior.messages.len(), 1);
        let next = temp.0.join("new.jsonl");
        bridge::remember_file(
            &bridge::session_dir(&sessions, id),
            "7c51e1bb-fcdc-4f7a-baa8-a572e2053ca6",
            &next,
        );
        let pending = read(&sessions, &root, id, &prior.rev).unwrap();
        assert!(pending.messages.is_empty());
        assert_ne!(pending.rev, prior.rev);
        assert_eq!(
            read(&sessions, &root, id, &pending.rev).unwrap().rev,
            pending.rev
        );
        fs::write(&next, "").unwrap();
        let ready = read(&sessions, &root, id, &pending.rev).unwrap();
        assert!(ready.messages.is_empty());
        assert_ne!(ready.rev, pending.rev);
        bridge::release(id);
    }
    #[test]
    fn codex_known_id_without_a_transcript_yet_has_an_empty_revision() {
        let temp = Temp::new();
        let sessions = temp.0.join("sessions");
        let id = 84_503;
        bridge::attach(
            &sessions,
            id,
            &temp.0,
            None,
            "codex",
            None,
            vec![],
            None,
            &mut vec![],
        )
        .unwrap();
        let mut config = bridge::config(&sessions, id).unwrap();
        let root = config.workspace.clone();
        config.home = Some(temp.0.join("fixture-home"));
        fs::write(
            bridge::session_dir(&sessions, id).join("session.json"),
            serde_json::to_vec(&config).unwrap(),
        )
        .unwrap();
        bridge::remember(
            &bridge::session_dir(&sessions, id),
            "01a2bafd-aee3-7cd0-a05f-520a299e55dc",
        );
        let one = read(&sessions, &root, id, "").unwrap();
        assert!(one.messages.is_empty());
        bridge::remember(
            &bridge::session_dir(&sessions, id),
            "01a2bb0c-425b-7ef2-91ad-1889f85deec8",
        );
        let two = read(&sessions, &root, id, &one.rev).unwrap();
        assert!(two.messages.is_empty());
        assert_ne!(one.rev, two.rev);
        bridge::release(id);
    }
    #[test]
    fn remote_schema_stays_reduced_for_the_same_synthetic_transcript() {
        let temp = Temp::new();
        let root = temp.0.join("project");
        fs::create_dir(&root).unwrap();
        let sessions = temp.0.join("sessions");
        let id = 84_321;
        bridge::attach(
            &sessions,
            id,
            &root,
            None,
            "claude",
            None,
            vec![],
            None,
            &mut vec![],
        )
        .unwrap();
        let root = bridge::config(&sessions, id).unwrap().workspace;
        let mut r = temp.reader(false);
        append(
            &r,
            claude(
                "user",
                json!([{"type":"text","text":"Hi"},{"type":"image","source":{"data":STANDARD.encode(png())}}]),
            ),
        );
        append(
            &r,
            claude(
                "assistant",
                json!([{"type":"tool_use","id":"cmd","name":"Bash","input":{"command":"printf LOCAL_COMMAND"}}]),
            ),
        );
        append(
            &r,
            claude(
                "user",
                json!([{"type":"tool_result","tool_use_id":"cmd","content":"LOCAL_OUTPUT"}]),
            ),
        );
        bridge::remember_file(
            &bridge::session_dir(&sessions, id),
            "7c51e1bb-fcdc-4f7a-baa8-a572e2053ca5",
            &r.path,
        );
        r.update().unwrap();
        append(
            &r,
            json!({"type":"assistant","message":{"model":"LOCAL_MODEL"},"effort":"LOCAL_EFFORT"}),
        );
        append(
            &r,
            json!({"type":"permission-mode","permissionMode":"LOCAL_MODE"}),
        );
        let local = read(&sessions, &root, id, "").unwrap();
        assert!(serde_json::to_string(&local)
            .unwrap()
            .contains("LOCAL_OUTPUT"));
        assert!(read(&sessions, &root, id, &local.rev)
            .unwrap()
            .messages
            .is_empty());
        assert_eq!(
            local.about.as_ref().unwrap().model.as_deref(),
            Some("LOCAL_MODEL")
        );
        assert!(read(&sessions, &root, id, &local.rev)
            .unwrap()
            .about
            .is_none());
        append(
            &r,
            json!({"type":"permission-mode","permissionMode":"LOCAL_MODE_CHANGED"}),
        );
        let changed = read(&sessions, &root, id, &local.rev).unwrap();
        assert_ne!(changed.rev, local.rev);
        assert_eq!(
            serde_json::to_value(&changed.messages).unwrap(),
            serde_json::to_value(&local.messages).unwrap()
        );
        assert_eq!(
            changed.about.unwrap().mode.as_deref(),
            Some("LOCAL_MODE_CHANGED")
        );
        let picture_key = local
            .messages
            .iter()
            .flat_map(|m| &m.pictures)
            .next()
            .unwrap()
            .key
            .clone();
        assert!(picture(&sessions, &root, id, &picture_key).is_some());
        let rich=remote_read(&sessions,&root,id,&json!({"action":"conversation","seen":""}),true).unwrap();
        assert!(!rich["messages"].as_array().unwrap().is_empty());
        let step_key=rich["messages"].as_array().unwrap().iter().flat_map(|m|m["steps"].as_array().unwrap()).next().unwrap()["key"].as_str().unwrap();
        let step=remote_read(&sessions,&root,id,&json!({"action":"step","key":step_key}),true).unwrap();
        assert!(step["detail"].as_str().unwrap().contains("LOCAL_COMMAND"));
        assert!(step["detail"].as_str().unwrap().contains("LOCAL_OUTPUT"));
        assert!(remote_read(&sessions,&root,id,&json!({"action":"step","key":step_key}),false).is_none());
        let image=remote_read(&sessions,&root,id,&json!({"action":"picture","key":picture_key,"part":0}),true).unwrap();
        assert_eq!(STANDARD.decode(image["data"].as_str().unwrap()).unwrap(),png());
        assert!(remote_read(&sessions,&temp.0,id,&json!({"action":"conversation","seen":""}),true).is_none());
        let remote =
            serde_json::to_value(terminal_chat::read(&sessions, &root, id, "").unwrap()).unwrap();
        let encoded = remote.to_string();
        for forbidden in [
            "about",
            "LOCAL_MODEL",
            "LOCAL_EFFORT",
            "LOCAL_MODE",
            "LOCAL_COMMAND",
            "LOCAL_OUTPUT",
            "pictures",
            "detail",
            "data:image",
        ] {
            assert!(!encoded.contains(forbidden));
        }
        for m in remote["messages"].as_array().unwrap() {
            assert!(m
                .as_object()
                .unwrap()
                .keys()
                .all(|k| ["who", "text", "count"].contains(&k.as_str())));
        }
        assert!(read(&sessions, &temp.0, id, "").is_none());
        assert!(picture(&sessions, &temp.0, id, &picture_key).is_none());
        bridge::release(id);
        assert!(read(&sessions, &root, id, "").is_none());
        assert!(remote_read(&sessions,&root,id,&json!({"action":"conversation","seen":""}),true).is_none());
    }
}
