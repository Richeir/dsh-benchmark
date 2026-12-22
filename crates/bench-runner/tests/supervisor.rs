//! Supervisor tests against fake runner scripts: the event tail, tree
//! cancellation with cleanup, and the artifact-deletion safety check.

#![cfg(windows)]

use bench_runner::{ExitInfo, RunSpec, Supervisor};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::mpsc::Receiver;
use std::time::{Duration, Instant};

const WAIT: Duration = Duration::from_secs(30);
const POLL_AFTER_EXIT: Duration = Duration::from_secs(10);

fn node() -> PathBuf {
    std::env::var_os("DSH_BENCH_NODE")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("node"))
}

fn manifest() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn fake_script(name: &str) -> PathBuf {
    manifest().join("tests").join("fake_runner").join(name)
}

fn scratch(name: &str) -> PathBuf {
    let dir = manifest().join("target").join("test-scratch").join(name);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("scratch directory");
    dir
}

fn seed_home(home: &Path) {
    std::fs::create_dir_all(home).expect("seed home");
    for name in bench_runner::SECRET_FILES {
        std::fs::write(home.join(name), "test secret").expect("seed credential");
    }
}

fn seed_spike_meta(artifact: &Path) {
    let dir = artifact.join("spike").join("desktop");
    std::fs::create_dir_all(&dir).expect("spike dir");
    std::fs::write(dir.join("meta.json"), "{}").expect("spike meta");
}

fn recv<T>(rx: &Receiver<T>) -> T {
    rx.recv_timeout(WAIT)
        .expect("timed out waiting for a supervisor callback")
}

fn poll_until(mut probe: impl FnMut() -> bool) {
    let deadline = Instant::now() + POLL_AFTER_EXIT;
    loop {
        if probe() {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "the expected condition never happened"
        );
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn kind_of(value: &serde_json::Value) -> String {
    value
        .get("kind")
        .and_then(|kind| kind.as_str())
        .unwrap_or_default()
        .to_string()
}

#[test]
fn events_arrive_in_order_and_a_clean_exit_reports_code_zero() {
    let root = scratch("events-order");
    let artifact = root.join("artifact");
    let home = root.join("home");
    seed_home(&home);
    seed_spike_meta(&artifact);

    let (event_tx, event_rx) = std::sync::mpsc::channel::<String>();
    let (exit_tx, exit_rx) = std::sync::mpsc::channel::<ExitInfo>();
    let supervisor = Supervisor::with_paths(
        node(),
        fake_script("fake_stop.mjs"),
        fake_script("emit_exit.mjs"),
        manifest(),
    );
    let spec = RunSpec {
        run_id: "events-order".to_string(),
        runner_script: fake_script("emit_exit.mjs"),
        working_dir: manifest(),
        args: vec![artifact.to_string_lossy().into_owned()],
        artifact_dir: artifact.clone(),
        home: home.clone(),
    };
    supervisor
        .start(
            &spec,
            Arc::new(move |_run_id, value| {
                let _ = event_tx.send(kind_of(value));
            }),
            Arc::new(move |info| {
                let _ = exit_tx.send(info.clone());
            }),
        )
        .expect("start fake runner");

    // The half-written line must arrive as its own event only after its newline.
    let delivered = [
        recv(&event_rx),
        recv(&event_rx),
        recv(&event_rx),
        recv(&event_rx),
    ];
    assert_eq!(delivered, ["run_start", "task_start", "partial", "run_end"]);

    let info = recv(&exit_rx);
    assert_eq!(info.run_id, "events-order");
    assert_eq!(info.code, Some(0));
    assert!(!info.cancelled);

    // Cleanup belongs to the supervisor and runs for ordinary exits too.
    poll_until(|| {
        std::fs::read_to_string(artifact.join("spike/desktop/stop.json")).is_ok()
            && bench_runner::SECRET_FILES
                .iter()
                .all(|name| !home.join(name).exists())
    });
    assert_eq!(supervisor.running_count(), 0);
    assert!(
        std::fs::read_to_string(artifact.join("runner.log"))
            .is_ok_and(|text| text.contains("fake runner finished"))
    );
}

#[test]
fn cancel_terminates_the_tree_then_cleans_credentials_and_runs_the_stop_fallback() {
    let root = scratch("cancel-tree");
    let artifact = root.join("artifact");
    let home = root.join("home");
    seed_home(&home);
    seed_spike_meta(&artifact);

    let (event_tx, event_rx) = std::sync::mpsc::channel::<String>();
    let (exit_tx, exit_rx) = std::sync::mpsc::channel::<ExitInfo>();
    let supervisor = Supervisor::with_paths(
        node(),
        fake_script("fake_stop.mjs"),
        fake_script("hang_after_event.mjs"),
        manifest(),
    );
    let spec = RunSpec {
        run_id: "cancel-tree".to_string(),
        runner_script: fake_script("hang_after_event.mjs"),
        working_dir: manifest(),
        args: vec![artifact.to_string_lossy().into_owned()],
        artifact_dir: artifact.clone(),
        home: home.clone(),
    };
    supervisor
        .start(
            &spec,
            Arc::new(move |_run_id, value| {
                let _ = event_tx.send(kind_of(value));
            }),
            Arc::new(move |info| {
                let _ = exit_tx.send(info.clone());
            }),
        )
        .expect("start fake runner");

    assert_eq!(recv(&event_rx), "run_start");
    // The fake runner sleeps for two minutes; only the Job Object kills it.
    supervisor.cancel("cancel-tree").expect("cancel");

    let info = recv(&exit_rx);
    assert!(info.cancelled, "a cancelled run must report cancelled");

    poll_until(|| std::fs::read_to_string(artifact.join("spike/desktop/stop.json")).is_ok());
    for name in bench_runner::SECRET_FILES {
        poll_until(|| !home.join(name).exists());
    }
    assert_eq!(supervisor.running_count(), 0);
}

#[test]
fn delete_artifacts_refuses_paths_outside_the_run_root() {
    let root = scratch("delete-root");
    let inside = root.join("run-inside");
    std::fs::create_dir_all(&inside).expect("inside dir");
    let outside = scratch("delete-outside");
    std::fs::write(outside.join("keep.txt"), "must survive").expect("marker");

    Supervisor::delete_artifacts(&root, &inside).expect("delete inside");
    assert!(!inside.exists());

    let error = Supervisor::delete_artifacts(&root, &outside).expect_err("outside must be refused");
    assert!(
        matches!(error, bench_runner::Error::OutsideRoot(_)),
        "{error}"
    );
    assert!(
        outside.join("keep.txt").is_file(),
        "a refused path must not be deleted"
    );

    // A row whose directory is already gone is not an error.
    Supervisor::delete_artifacts(&root, &root.join("gone")).expect("idempotent delete");
}
