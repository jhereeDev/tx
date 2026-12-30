//! Private machine metadata. No provider accounts or keys are copied.
use super::machines::{fail, Result};
use fs2::FileExt;
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

pub struct Store {
    root: PathBuf,
}
impl Store {
    pub fn open(base: &Path) -> Result<Self> {
        let root = base.join("machines-v1");
        if root.exists()
            && fs::symlink_metadata(&root)
                .map_err(|_| fail("storage"))?
                .file_type()
                .is_symlink()
        {
            return Err(fail("storage"));
        }
        fs::create_dir_all(&root).map_err(|_| fail("storage"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))
                .map_err(|_| fail("storage"))?;
        }
        Ok(Self { root })
    }
    /// Short metadata transaction shared by every TX window.
    pub fn lock(&self) -> Result<File> {
        let file = self.lock_file("store.lock")?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(4);
        loop {
            match file.try_lock_exclusive() {
                Ok(()) => return Ok(file),
                Err(_) if std::time::Instant::now() < deadline => {
                    std::thread::sleep(std::time::Duration::from_millis(5))
                }
                Err(_) => return Err(fail("storage")),
            }
        }
    }
    fn lock_file(&self, name: &str) -> Result<File> {
        let path = self.root.join(name);
        regular(&path)?;
        OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(path)
            .map_err(|_| fail("storage"))
    }
    /// Long lease only while this window shares. The label is a folder name, never its path.
    pub fn host(&self, folder: &str) -> Result<File> {
        use std::io::{Read, Seek, SeekFrom};
        let mut file = self.lock_file("sharing.lock")?;
        if file.try_lock_exclusive().is_err() {
            let mut label = String::new();
            let _ = file.take(512).read_to_string(&mut label);
            let label: String = label
                .chars()
                .filter(|c| !c.is_control())
                .take(120)
                .collect();
            let mut error = fail("host_busy");
            error.message = format!(
                "Machines is shared by the {} window. Stop sharing there first.",
                if label.is_empty() { "other TX" } else { &label }
            );
            return Err(error);
        }
        let label: String = folder
            .chars()
            .filter(|c| !c.is_control())
            .take(120)
            .collect();
        file.set_len(0)
            .and_then(|()| file.seek(SeekFrom::Start(0)))
            .and_then(|_| file.write_all(label.as_bytes()))
            .and_then(|()| file.sync_all())
            .map_err(|_| fail("storage"))?;
        Ok(file)
    }
    pub fn load(&self) -> Result<Option<Value>> {
        let path = self.root.join("state.json");
        regular(&path)?;
        match fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| fail("storage")),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(fail("storage")),
        }
    }
    pub fn save(&self, value: &Value) -> Result<()> {
        let path = self.root.join("state.json");
        regular(&path)?;
        let temp = self
            .root
            .join(format!("{}.tmp", super::machines::random()?));
        let mut opts = OpenOptions::new();
        opts.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&temp).map_err(|_| fail("storage"))?;
        let bytes = serde_json::to_vec(value).map_err(|_| fail("storage"))?;
        f.write_all(&bytes)
            .and_then(|()| f.sync_all())
            .map_err(|_| fail("storage"))?;
        drop(f);
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Storage::FileSystem::{
                MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
            };
            let a: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
            let b: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            if unsafe {
                MoveFileExW(
                    a.as_ptr(),
                    b.as_ptr(),
                    MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
                )
            } == 0
            {
                return Err(fail("storage"));
            }
        }
        #[cfg(not(windows))]
        {
            fs::rename(temp, path).map_err(|_| fail("storage"))?;
            File::open(&self.root)
                .and_then(|f| f.sync_all())
                .map_err(|_| fail("storage"))?;
        }
        Ok(())
    }
}
fn regular(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(m) if !m.is_file() || m.file_type().is_symlink() => Err(fail("storage")),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(fail("storage")),
    }
}

#[cfg(windows)]
pub fn protect(bytes: &[u8], encrypt: bool) -> Result<Vec<u8>> {
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: std::ptr::null_mut(),
    };
    let ok = unsafe {
        if encrypt {
            CryptProtectData(
                &input,
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &input,
                std::ptr::null_mut(),
                std::ptr::null(),
                std::ptr::null(),
                std::ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if ok == 0 {
        return Err(fail("storage"));
    }
    let data =
        unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
    unsafe {
        std::ptr::write_bytes(output.pbData, 0, output.cbData as usize);
        LocalFree(output.pbData as _);
    }
    Ok(data)
}

/// Dependency seams for ordinary storage and recovery tests.
pub trait Lease: Send + Sync {}
impl Lease for File {}
pub trait Transaction {
    fn load(&self) -> Result<Option<Value>>;
    fn save(&self, value: &Value) -> Result<()>;
}
pub trait Storage: Send + Sync {
    fn transaction(&self) -> Result<Box<dyn Transaction + '_>>;
    fn share(&self, label: &str) -> Result<Box<dyn Lease>>;
}
struct FileTransaction<'a> {
    store: &'a Store,
    _lock: File,
}
impl Transaction for FileTransaction<'_> {
    fn load(&self) -> Result<Option<Value>> {
        self.store.load()
    }
    fn save(&self, value: &Value) -> Result<()> {
        self.store.save(value)
    }
}
impl Storage for Store {
    fn transaction(&self) -> Result<Box<dyn Transaction + '_>> {
        Ok(Box::new(FileTransaction {
            store: self,
            _lock: self.lock()?,
        }))
    }
    fn share(&self, label: &str) -> Result<Box<dyn Lease>> {
        Ok(Box::new(self.host(label)?))
    }
}
#[derive(Default)]
pub struct MemoryStore {
    value: std::sync::Mutex<Option<Value>>,
    owner: std::sync::Arc<std::sync::Mutex<Option<String>>>,
}
struct MemoryTransaction<'a> {
    value: std::cell::RefCell<std::sync::MutexGuard<'a, Option<Value>>>,
}
impl Transaction for MemoryTransaction<'_> {
    fn load(&self) -> Result<Option<Value>> {
        Ok((**self.value.borrow()).clone())
    }
    fn save(&self, value: &Value) -> Result<()> {
        **self.value.borrow_mut() = Some(value.clone());
        Ok(())
    }
}
struct MemoryLease(std::sync::Arc<std::sync::Mutex<Option<String>>>);
impl Lease for MemoryLease {}
impl Drop for MemoryLease {
    fn drop(&mut self) {
        if let Ok(mut owner) = self.0.lock() {
            *owner = None;
        }
    }
}
impl Storage for MemoryStore {
    fn transaction(&self) -> Result<Box<dyn Transaction + '_>> {
        Ok(Box::new(MemoryTransaction {
            value: std::cell::RefCell::new(self.value.lock().map_err(|_| fail("storage"))?),
        }))
    }
    fn share(&self, label: &str) -> Result<Box<dyn Lease>> {
        let mut owner = self.owner.lock().map_err(|_| fail("storage"))?;
        if let Some(name) = owner.as_ref() {
            let mut e = fail("host_busy");
            e.message =
                format!("Machines is shared by the {name} window. Stop sharing there first.");
            return Err(e);
        }
        *owner = Some(label.into());
        Ok(Box::new(MemoryLease(self.owner.clone())))
    }
}
