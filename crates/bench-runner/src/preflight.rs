//! Launch preflight: fail before a run row exists when the surrounding install
//! cannot actually run the benchmark. The runner itself also validates these
//! paths, but the app should not create history that never started.

use crate::Error;
use std::fmt;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone)]
pub struct Preflight {
    pub node_version: String,
    pub runner_script: PathBuf,
    pub stop_script: PathBuf,
    pub source_home: PathBuf,
    pub dsh_exe: Option<PathBuf>,
}

impl fmt::Display for Preflight {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "node {} · runner {} · source home {}",
            self.node_version,
            self.runner_script.display(),
            self.source_home.display()
        )
    }
}

/// Verify node (native TypeScript support), the runner script, the stop fallback,
/// the source home's credentials, and an optional explicit DSH executable.
pub fn check(
    node: &Path,
    runner_script: &Path,
    stop_script: &Path,
    source_home: &Path,
    dsh_exe: Option<&Path>,
) -> Result<Preflight, Error> {
    if !runner_script.is_file() {
        return Err(Error::Bad(format!(
            "benchmark runner script is missing: {}",
            runner_script.display()
        )));
    }
    if !stop_script.is_file() {
        return Err(Error::Bad(format!(
            "desktop stop fallback is missing: {}",
            stop_script.display()
        )));
    }
    if !source_home.is_dir() {
        return Err(Error::Bad(format!(
            "source DSH home does not exist: {}",
            source_home.display()
        )));
    }
    if !source_home.join(".credentials.yaml").is_file() {
        return Err(Error::Bad(format!(
            "source DSH home has no .credentials.yaml: {}; log into the desktop app once or set the home in benchmark settings",
            source_home.display()
        )));
    }
    if let Some(exe) = dsh_exe {
        if !exe.is_file() {
            return Err(Error::Bad(format!(
                "configured DSH executable does not exist: {}",
                exe.display()
            )));
        }
    }
    let output = Command::new(node)
        .arg("--version")
        .output()
        .map_err(|error| Error::Bad(format!("cannot run node at {}: {error}", node.display())))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(Error::Bad(format!(
            "node --version failed at {}: {}",
            node.display(),
            stderr.trim()
        )));
    }
    let node_version = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if !supports_native_ts(&node_version) {
        return Err(Error::Bad(format!(
            "Node.js 22.6+ (24 recommended) is required for the TypeScript runner, found {node_version}"
        )));
    }
    Ok(Preflight {
        node_version,
        runner_script: runner_script.to_path_buf(),
        stop_script: stop_script.to_path_buf(),
        source_home: source_home.to_path_buf(),
        dsh_exe: dsh_exe.map(Path::to_path_buf),
    })
}

/// `node --version` prints `v24.0.0`. Native type stripping is unflagged from
/// 23.6 and available behind a flag on 22.6; the runner invokes plain node.
pub fn supports_native_ts(version: &str) -> bool {
    let Some((major, minor)) = version_pair(version) else {
        return false;
    };
    major >= 23 || (major == 22 && minor >= 6)
}

pub fn version_pair(version: &str) -> Option<(u32, u32)> {
    let mut parts = version.trim().trim_start_matches('v').split('.');
    Some((parts.next()?.parse().ok()?, parts.next()?.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_native_type_stripping_versions() {
        assert!(supports_native_ts("v24.1.0"));
        assert!(supports_native_ts("v23.6.0"));
        assert!(supports_native_ts("v22.6.0"));
        assert!(!supports_native_ts("v22.5.0"));
        assert!(!supports_native_ts("v20.11.0"));
        assert!(!supports_native_ts("not a version"));
    }

    #[test]
    fn missing_paths_are_reported_before_launch() {
        let temp = std::env::temp_dir().join(format!("bench-preflight-{}", std::process::id()));
        let empty = temp.join("empty");
        std::fs::create_dir_all(&empty).expect("temp dir");
        let error = check(
            Path::new("node"),
            &temp.join("missing-run.ts"),
            &temp.join("missing-stop.ts"),
            &empty,
            None,
        )
        .expect_err("empty tree must fail");
        assert!(error.to_string().contains("runner script is missing"));
        std::fs::remove_dir_all(temp).ok();
    }
}
