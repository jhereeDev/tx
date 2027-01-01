//! Opt-in Windows startup. Only our named Run value is read or changed.
use serde::Serialize;
#[derive(Serialize)]
#[serde(rename_all="camelCase")]
pub struct Status { pub available: bool, pub enabled: bool, pub other: Option<String>, pub at_start: bool, pub value: Option<String> }
trait Store { fn read(&self)->Result<Option<String>,String>; fn write(&self,value:Option<&str>)->Result<(),String>; }
fn command(path:&str)->Result<String,String>{
    if path.is_empty() || path.chars().any(|c| c=='"'||c.is_control()) || !path.to_ascii_lowercase().ends_with(".exe") { return Err("The program path cannot be used for Windows startup.".into()); }
    Ok(format!("\"{path}\" --at-start"))
}
fn state(store:&impl Store,path:&str)->Result<Status,String>{
    let wanted=command(path)?;let found=store.read()?;
    Ok(Status{available:true,enabled:found.as_deref()==Some(&wanted),other:found.clone().filter(|v|v!=&wanted),at_start:false,value:found})
}
fn change(store:&impl Store,path:&str,on:bool,expected:Option<&str>)->Result<Status,String>{
    let wanted=command(path)?;
    if store.read()?.as_deref()!=expected{return Err("The Windows startup value changed. Open Commands again before changing it.".into());}
    store.write(if on{Some(&wanted)}else{None})?;state(store,path)
}
#[cfg(all(windows,feature="desktop"))]
fn installed(app:&tauri::AppHandle)->bool {
    !cfg!(any(debug_assertions,test)) && app.config().identifier=="dev.scalelabs.leanide"
        && matches!(tauri::utils::platform::bundle_type(),Some(tauri::utils::config::BundleType::Nsis))
        && std::env::current_exe().ok().and_then(|p|p.parent().map(|d|d.join("uninstall.exe").is_file())).unwrap_or(false)
}
#[cfg(feature="desktop")]
pub fn get(app:&tauri::AppHandle)->Result<Status,String>{
    #[cfg(windows)] if installed(app){
        let exe=std::env::current_exe().map_err(|e|e.to_string())?;
        let mut result=state(&registry::Run,exe.to_str().ok_or("The executable path is not Unicode.")?)?;
        result.at_start=std::env::args().any(|a|a=="--at-start");return Ok(result);
    }
    let _=app;Ok(Status{available:false,enabled:false,other:None,at_start:false,value:None})
}
#[cfg(feature="desktop")]
pub fn set(app:&tauri::AppHandle,on:bool,expected:Option<String>)->Result<Status,String>{
    #[cfg(windows)] if installed(app){
        let exe=std::env::current_exe().map_err(|e|e.to_string())?;
        return change(&registry::Run,exe.to_str().ok_or("The executable path is not Unicode.")?,on,expected.as_deref());
    }
    let _=(app,on,expected);Err("Start with Windows is available only in the installed TX app.".into())
}
#[cfg(windows)]
mod registry {
    use super::Store;
    use std::ffi::c_void;
    type Key=*mut c_void;
    const CURRENT_USER:Key=0x80000001u32 as i32 as isize as Key;
    const PATH:&str=r"Software\Microsoft\Windows\CurrentVersion\Run";
    const NAME:&str="TX";
    #[link(name="advapi32")]
    extern "system" {
        fn RegOpenKeyExW(key:Key,path:*const u16,options:u32,access:u32,out:*mut Key)->i32;
        fn RegCloseKey(key:Key)->i32;
        fn RegCreateKeyExW(key:Key,path:*const u16,reserved:u32,class:*mut u16,options:u32,access:u32,security:*const c_void,out:*mut Key,disposition:*mut u32)->i32;
        fn RegQueryValueExW(key:Key,name:*const u16,reserved:*mut u32,kind:*mut u32,data:*mut u8,len:*mut u32)->i32;
        fn RegSetValueExW(key:Key,name:*const u16,reserved:u32,kind:u32,data:*const u8,len:u32)->i32;
        fn RegDeleteValueW(key:Key,name:*const u16)->i32;
    }
    fn wide(s:&str)->Vec<u16>{s.encode_utf16().chain(Some(0)).collect()}
    struct Held(Key); impl Drop for Held{fn drop(&mut self){unsafe{RegCloseKey(self.0);}}}
    fn open(write:bool)->Result<Option<Held>,String>{
        let mut key=std::ptr::null_mut();let code=unsafe{RegOpenKeyExW(CURRENT_USER,wide(PATH).as_ptr(),0,if write{3}else{1},&mut key)};
        if code==2{return Ok(None);}if code!=0{return Err(format!("Cannot open Windows startup settings ({code})."));}Ok(Some(Held(key)))
    }
    pub struct Run;
    impl Store for Run{
        fn read(&self)->Result<Option<String>,String>{
            let Some(key)=open(false)? else{return Ok(None)};let name=wide(NAME);let(mut kind,mut len)=(0,0);
            let code=unsafe{RegQueryValueExW(key.0,name.as_ptr(),std::ptr::null_mut(),&mut kind,std::ptr::null_mut(),&mut len)};
            if code==2{return Ok(None);}if code!=0||kind!=1||len>32768||len%2!=0{return Err("The TX startup value cannot be read as text.".into());}
            let mut data=vec![0u16;len as usize/2];
            let code=unsafe{RegQueryValueExW(key.0,name.as_ptr(),std::ptr::null_mut(),&mut kind,data.as_mut_ptr().cast(),&mut len)};
            if code!=0||kind!=1||len%2!=0{return Err("The TX startup value changed while reading it.".into());}
            data.truncate(len as usize/2);if data.last()==Some(&0){data.pop();}
            String::from_utf16(&data).map(Some).map_err(|_|"The TX startup value is not valid text.".into())
        }
        fn write(&self,value:Option<&str>)->Result<(),String>{
            let key=match open(true)?{Some(key)=>key,None if value.is_none()=>return Ok(()),None=>{
                let mut key=std::ptr::null_mut();let code=unsafe{RegCreateKeyExW(CURRENT_USER,wide(PATH).as_ptr(),0,std::ptr::null_mut(),0,3,std::ptr::null(),&mut key,std::ptr::null_mut())};
                if code!=0{return Err(format!("Cannot create Windows startup settings ({code})."));}Held(key)
            }};
            let name=wide(NAME);let code=unsafe{if let Some(v)=value{let bytes=wide(v);RegSetValueExW(key.0,name.as_ptr(),0,1,bytes.as_ptr().cast(),(bytes.len()*2) as u32)}else{RegDeleteValueW(key.0,name.as_ptr())}};
            if code==0||(code==2&&value.is_none()){Ok(())}else{Err(format!("Cannot change the TX startup value ({code})."))}
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;use std::cell::RefCell;
    #[derive(Default)]struct Fake(RefCell<Option<String>>);
    impl Store for Fake {fn read(&self)->Result<Option<String>,String>{Ok(self.0.borrow().clone())}fn write(&self,v:Option<&str>)->Result<(),String>{*self.0.borrow_mut()=v.map(str::to_owned);Ok(())}}
    #[test]fn off_by_default_and_exact_quoted_command(){let s=Fake::default();let path=r"C:\Users\Example User\TX\lean-ide.exe";assert!(!state(&s,path).unwrap().enabled);assert!(change(&s,path,true,None).unwrap().enabled);assert_eq!(s.read().unwrap().unwrap(),format!("\"{path}\" --at-start"));let old=s.read().unwrap();assert!(!change(&s,path,false,old.as_deref()).unwrap().enabled);assert!(s.read().unwrap().is_none());}
    #[test]fn another_path_is_preserved_until_explicit_change(){let s=Fake(RefCell::new(Some("\"D:\\old\\lean-ide.exe\" --at-start".into())));let p=r"C:\TX\lean-ide.exe";assert!(state(&s,p).unwrap().other.is_some());assert!(change(&s,p,true,None).is_err());let seen=s.read().unwrap();assert!(change(&s,p,true,seen.as_deref()).unwrap().enabled);}
    #[test]fn bad_paths_are_refused(){for p in ["", "C:\\x\".exe", "a\n.exe", "C:\\folder\\"]{assert!(command(p).is_err());}assert_eq!(command(r"C:\日本\TX.exe").unwrap(),"\"C:\\日本\\TX.exe\" --at-start");}
}
