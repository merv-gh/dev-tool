#[tokio::main]
async fn main() -> anyhow::Result<()> {
    #[cfg(windows)]
    own_process_tree()?;
    match std::env::args().nth(1).as_deref() {
        Some("deploy-worker") => dt_executor::personal::deploy(std::env::args().skip(2)).await,
        Some("--config") if std::env::args().len() == 3 => {
            dt_executor::personal::start(std::env::args_os().nth(2).unwrap().into()).await
        }
        Some("up") | None => dt_executor::coordinator::up().await,
        Some("connect") => dt_executor::coordinator::connect().await,
        Some("init") if std::env::args().len() == 3 => {
            dt_executor::pairing::init(&std::env::args().nth(2).unwrap())
        }
        Some("token") => {
            println!("{}", dt_executor::nonce());
            Ok(())
        }
        _ => anyhow::bail!(
            "usage: dt --config FILE_OR_FOLDER | deploy-worker USER@HOST [--config FOLDER] [--name pc] | up | token | init SSH_ALIAS"
        ),
    }
}

// Put the coordinator and every inherited worker or SSH process in the same
// kill-on-close Job. The handle is private and intentionally lives until exit.
#[cfg(windows)]
fn own_process_tree() -> std::io::Result<()> {
    use windows_sys::Win32::System::{JobObjects::*, Threading::GetCurrentProcess};
    // SAFETY: null name and attributes request a private, non-inheritable Job.
    // The information record is a plain C struct with all unused fields zero.
    unsafe {
        let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
        if job.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) == 0
            || AssignProcessToJobObject(job, GetCurrentProcess()) == 0
        {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(())
}
