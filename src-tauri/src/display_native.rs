//! Windows recovery never calls back into the failed WebView or waits on its STA.
use std::sync::atomic::{AtomicBool, Ordering};

use lean_ide::display_recovery::{self, Action, Kind};
static HANDLING: AtomicBool = AtomicBool::new(false);
pub fn active() -> bool { HANDLING.load(Ordering::Acquire) }
pub fn slot() -> Option<usize> { std::env::args().find_map(|a|a.strip_prefix("--display-slot=").and_then(|s|s.parse().ok())) }
pub fn notice(app: &tauri::AppHandle) -> bool {
    slot().is_some() && super::window_dir(app).is_ok_and(|dir|std::fs::remove_file(dir.join("display-notice")).is_ok())
}
fn explain() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_OK, MB_ICONWARNING};
    let message:Vec<u16>="TX had to close its window. Close other programs and start TX again.".encode_utf16().chain(Some(0)).collect();
    let title:Vec<u16>="TX".encode_utf16().chain(Some(0)).collect();
    unsafe { MessageBoxW(std::ptr::null_mut(),message.as_ptr(),title.as_ptr(),MB_OK|MB_ICONWARNING); }
}
/// Runs before Tauri/COM initialization. The old process must release its exact slot first.
pub fn wait_for_parent() {
    let Some(pid)=std::env::args().find_map(|a|a.strip_prefix("--display-parent=").and_then(|s|s.parse::<u32>().ok())) else{return};
    use windows_sys::Win32::{Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, WAIT_OBJECT_0}, System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE}};
    let ok=unsafe {
        let handle=OpenProcess(PROCESS_SYNCHRONIZE,0,pid);
        if handle.is_null(){GetLastError()==ERROR_INVALID_PARAMETER}else{let done=WaitForSingleObject(handle,30_000)==WAIT_OBJECT_0;CloseHandle(handle);done}
    };
    if !ok { explain();std::process::exit(1); }
}
pub fn install(page: &tauri::Webview, app: tauri::AppHandle, base: std::path::PathBuf, slot: usize) -> tauri::Result<()> {
    use webview2_com::{ProcessFailedEventHandler, Microsoft::Web::WebView2::Win32::*};
    page.with_webview(move |view| unsafe {
        let installed=view.controller().CoreWebView2().and_then(|core|{
            let mut token=0;
            core.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(move|_,args|{
                let Some(args)=args else{return Ok(())};
                let mut failed=COREWEBVIEW2_PROCESS_FAILED_KIND::default();args.ProcessFailedKind(&mut failed)?;
                let kind=match failed {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED=>Kind::Browser,
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED=>Kind::Renderer,
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE=>Kind::Unresponsive,
                    _=>Kind::Other,
                };
                if matches!(kind,Kind::Other|Kind::Unresponsive) || HANDLING.swap(true,Ordering::AcqRel){return Ok(())}
                let app=app.clone();let base=base.clone();
                std::thread::spawn(move||recover(app,base,slot,kind));
                Ok(())
            })),&mut token)
        });
        if let Err(error)=installed{eprintln!("Could not register display recovery: {error}");}
    })
}
fn recover(app:tauri::AppHandle,base:std::path::PathBuf,slot:usize,kind:Kind){
    use std::{os::windows::process::CommandExt,process::Command};
    let now=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
    let action=display_recovery::reserve(&base,kind,now).unwrap_or(Action::Explain);
    // The page is gone: existing native recovery/checkpoints remain untouched. Never ask JS to flush.
    let (done,wait)=std::sync::mpsc::sync_channel(1);let clean=app.clone();
    std::thread::spawn(move||{super::cleanup(&clean);
        use tauri::Manager;
        while clean.state::<super::AppState>().cleaning.load(Ordering::Acquire) { std::thread::sleep(std::time::Duration::from_millis(20)); }
        let _=done.send(());});
    let stopped=wait.recv_timeout(std::time::Duration::from_secs(12)).is_ok();
    if action==Action::Restart && stopped {
        if let Ok(dir)=super::window_dir(&app) { let _=std::fs::write(dir.join("display-notice"),b"1"); }
        let child=std::env::current_exe().and_then(|exe|Command::new(exe).args([format!("--display-slot={slot}"),format!("--display-parent={}",std::process::id())]).creation_flags(0x08000000).spawn());
        if child.is_ok(){std::process::exit(0);}
    }
    // Native UI works without the dead browser. No renderer teardown or UI-thread rendezvous.
    explain();std::process::exit(1);
}
