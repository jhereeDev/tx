//! Keeps Windows from going to sleep while an AI works. The screen may still turn off. Windows drops the request when
//! this process ends, and `powercfg /requests` shows it.
#[cfg(windows)]
pub fn set(on: bool) -> Result<(), String> {
    use std::sync::Mutex;
    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE},
        System::{Power::{PowerCreateRequest, PowerRequestSystemRequired, PowerSetRequest}, Threading::{POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0}},
    };
    struct Request(HANDLE);
    // A handle of this process, used only under the lock.
    unsafe impl Send for Request {}
    // Closing it ends the request.
    impl Drop for Request { fn drop(&mut self) { unsafe { CloseHandle(self.0); } } }
    static HELD: Mutex<Option<Request>> = Mutex::new(None);
    let mut held = HELD.lock().map_err(|e| e.to_string())?;
    if !on { *held = None; return Ok(()); }
    if held.is_some() { return Ok(()); }
    let mut reason: Vec<u16> = "An AI is working in TX\0".encode_utf16().collect();
    // POWER_REQUEST_CONTEXT_VERSION is 0.
    let context = REASON_CONTEXT { Version: 0, Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING, Reason: REASON_CONTEXT_0 { SimpleReasonString: reason.as_mut_ptr() } };
    let handle = unsafe { PowerCreateRequest(&context) };
    if handle.is_null() || handle == INVALID_HANDLE_VALUE { return Err(std::io::Error::last_os_error().to_string()); }
    let request = Request(handle);
    if unsafe { PowerSetRequest(request.0, PowerRequestSystemRequired) } == 0 { return Err(std::io::Error::last_os_error().to_string()); }
    *held = Some(request);
    Ok(())
}
#[cfg(not(windows))]
pub fn set(_on: bool) -> Result<(), String> { Ok(()) }

#[cfg(test)]
mod tests {
    #[test]
    fn the_request_can_be_repeated_and_given_back() {
        for on in [true, true, false, false, true, false] { super::set(on).unwrap(); }
    }
}
