//! Process tree cancellation helpers. Windows owns the runner process tree
//! with Job Objects; other platforms put the child in its own process group
//! (`process_group(0)` at spawn) and signal the whole group. The non-Windows
//! path compiles on macOS/Linux; the Windows path is what local runs and CI
//! exercise here.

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

    /// Job termination is already forceful; escalation has nothing to do.
    pub fn escalate(_handle: Handle) -> Result<(), String> {
        Ok(())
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
    /// The child's pid doubles as its process group id (`process_group(0)`).
    pub type Handle = isize;

    pub fn attach(pid: u32) -> Result<Handle, String> {
        Ok(pid as isize)
    }

    fn signal(handle: Handle, sig: i32) -> Result<(), String> {
        // A negative pid addresses the whole process group.
        unsafe {
            if libc::kill(-(handle as i32), sig) == 0 {
                Ok(())
            } else {
                Err(format!(
                    "kill -{sig} {handle}: {}",
                    std::io::Error::last_os_error()
                ))
            }
        }
    }

    /// Ask the tree to stop; the runner's SIGTERM handler runs its cleanup.
    pub fn terminate(handle: Handle) -> Result<(), String> {
        signal(handle, libc::SIGTERM)
    }

    /// Force the tree down when it ignored the graceful signal.
    pub fn escalate(handle: Handle) -> Result<(), String> {
        signal(handle, libc::SIGKILL)
    }

    pub fn close(_handle: Handle) {}
}

pub use imp::Handle;
pub use imp::{attach, close, escalate, terminate};