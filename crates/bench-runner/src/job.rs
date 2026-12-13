//! Job Object helpers. Windows owns the runner process tree here (plan §7);
//! the non-Windows stubs only exist so the crate compiles and
//! `Supervisor::available()` can answer no.

#[cfg(windows)]
mod imp {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, TerminateJobObject,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};
    use windows::core::PCWSTR;

    /// Raw `HANDLE` value; 0 means "no job".
    pub type Handle = isize;

    fn raw(handle: Handle) -> HANDLE {
        HANDLE(handle as *mut core::ffi::c_void)
    }

    /// Create a job and attach the already-running child to it. Everything the
    /// child spawns afterwards joins the job automatically, which is what makes
    /// tree cancellation work.
    pub fn attach(pid: u32) -> Result<Handle, String> {
        unsafe {
            let job = CreateJobObjectW(None, PCWSTR::null())
                .map_err(|error| format!("CreateJobObjectW: {error}"))?;
            let process = match OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid) {
                Ok(handle) => handle,
                Err(error) => {
                    let _ = CloseHandle(job);
                    return Err(format!("OpenProcess {pid}: {error}"));
                }
            };
            let assigned = AssignProcessToJobObject(job, process)
                .map_err(|error| format!("AssignProcessToJobObject: {error}"));
            let _ = CloseHandle(process);
            assigned?;
            Ok(job.0 as isize)
        }
    }

    /// Kill every process in the job.
    pub fn terminate(handle: Handle) -> Result<(), String> {
        unsafe {
            TerminateJobObject(raw(handle), 0)
                .map_err(|error| format!("TerminateJobObject: {error}"))
        }
    }

    pub fn close(handle: Handle) {
        if handle == 0 {
            return;
        }
        unsafe {
            let _ = CloseHandle(raw(handle));
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub type Handle = isize;

    pub fn attach(_pid: u32) -> Result<Handle, String> {
        Err("job objects are Windows-only".to_string())
    }

    pub fn terminate(_handle: Handle) -> Result<(), String> {
        Ok(())
    }

    pub fn close(_handle: Handle) {}
}

pub use imp::Handle;
pub use imp::{attach, close, terminate};
