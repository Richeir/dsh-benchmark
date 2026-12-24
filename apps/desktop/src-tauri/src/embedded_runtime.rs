//! Extracts the compile-time embedded `bench-runtime/` corpus and TypeScript
//! runner scripts into the application data directory so a standalone
//! `dsh-benchmark.exe` carries everything it needs.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

include!(concat!(env!("OUT_DIR"), "/embedded_bench_runtime.rs"));

/// Ensure the embedded runtime files are materialized on disk under
/// `<app_dir>/bench-runtime/<fingerprint>/`.
pub fn ensure_extracted(app_dir: &Path) -> io::Result<PathBuf> {
    let container = app_dir.join("bench-runtime");
    let target = container.join(BENCH_RUNTIME_FINGERPRINT);
    let marker = target.join(".ready");

    if marker.is_file() && target.join("tools").join("bench").join("run.ts").is_file() {
        return Ok(target);
    }

    fs::create_dir_all(&target)?;
    for (rel_path, bytes) in BENCH_RUNTIME_FILES {
        let dest = target.join(rel_path);
        if let Some(parent) = dest.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&dest, bytes)?;
    }
    fs::write(&marker, BENCH_RUNTIME_FINGERPRINT.as_bytes())?;

    // Best-effort cleanup of older extracted versions.
    if let Ok(entries) = fs::read_dir(&container) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir()
                && entry.file_name().to_string_lossy() != BENCH_RUNTIME_FINGERPRINT
            {
                let _ = fs::remove_dir_all(&path);
            }
        }
    }

    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "dsh-embedded-runtime-test-{name}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn embedded_files_include_runner_and_tasks() {
        assert!(BENCH_RUNTIME_FILES.iter().any(|(p, _)| *p == "package.json"));
        assert!(BENCH_RUNTIME_FILES
            .iter()
            .any(|(p, _)| *p == "tools/bench/run.ts"));
        assert!(BENCH_RUNTIME_FILES
            .iter()
            .any(|(p, _)| *p == "tools/spikes/stop.ts"));
        assert!(BENCH_RUNTIME_FILES
            .iter()
            .any(|(p, _)| p.starts_with("bench/tasks/") && p.ends_with(".task.json")));
    }

    #[test]
    fn ensure_extracted_writes_tree_and_is_idempotent() {
        let app_dir = temp_dir("extract");
        let first = ensure_extracted(&app_dir).expect("first extract");
        assert!(first.join(".ready").is_file());
        assert!(first.join("package.json").is_file());
        assert!(first.join("tools/bench/run.ts").is_file());
        assert!(first.join("bench/tasks").is_dir());

        let second = ensure_extracted(&app_dir).expect("second extract");
        assert_eq!(first, second);

        let _ = fs::remove_dir_all(&app_dir);
    }
}
