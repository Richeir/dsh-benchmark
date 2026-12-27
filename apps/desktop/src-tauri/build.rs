use std::fmt::Write as _;
use std::fs;
use std::path::{Path, PathBuf};

const PACKAGE_JSON: &[u8] =
    b"{\"name\":\"dsh-benchmark-runtime\",\"private\":true,\"type\":\"module\"}\n";

const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;

fn fnv1a_update(mut hash: u64, bytes: &[u8]) -> u64 {
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

fn collect_matching_files(
    dir: &Path,
    repo_root: &Path,
    recursive: bool,
    predicate: &dyn Fn(&str) -> bool,
    out: &mut Vec<(String, PathBuf)>,
) {
    println!("cargo:rerun-if-changed={}", dir.display());
    let entries = fs::read_dir(dir)
        .unwrap_or_else(|error| panic!("failed to read {}: {error}", dir.display()));
    for entry in entries {
        let entry = entry.unwrap_or_else(|error| panic!("failed to read dir entry: {error}"));
        let path = entry.path();
        if path.is_dir() {
            if recursive {
                collect_matching_files(&path, repo_root, true, predicate, out);
            }
            continue;
        }
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !predicate(name) {
            continue;
        }
        let rel = path
            .strip_prefix(repo_root)
            .unwrap_or_else(|error| panic!("strip_prefix failed for {}: {error}", path.display()));
        let rel_str = rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/");
        println!("cargo:rerun-if-changed={}", path.display());
        out.push((rel_str, path));
    }
}

fn generate_embedded_bench_runtime() {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir
        .join("../../..")
        .canonicalize()
        .unwrap_or_else(|error| panic!("failed to locate repo root: {error}"));

    let mut files: Vec<(String, PathBuf)> = Vec::new();
    collect_matching_files(
        &repo_root.join("bench").join("tasks"),
        &repo_root,
        false,
        &|name| name.ends_with(".task.json"),
        &mut files,
    );
    let datasets_dir = repo_root.join("bench").join("datasets");
    if datasets_dir.is_dir() {
        collect_matching_files(
            &datasets_dir,
            &repo_root,
            false,
            &|name| name.ends_with(".jsonl"),
            &mut files,
        );
    }
    collect_matching_files(
        &repo_root.join("bench").join("src"),
        &repo_root,
        true,
        &|name| name.ends_with(".ts"),
        &mut files,
    );
    collect_matching_files(
        &repo_root.join("tools").join("bench"),
        &repo_root,
        false,
        &|name| name.ends_with(".ts"),
        &mut files,
    );
    collect_matching_files(
        &repo_root.join("tools").join("spikes"),
        &repo_root,
        false,
        &|name| name.ends_with(".ts") || name.ends_with(".ps1"),
        &mut files,
    );

    files.sort_by(|a, b| a.0.cmp(&b.0));

    let has_runner = files.iter().any(|(rel, _)| rel == "tools/bench/run.ts");
    assert!(
        has_runner,
        "embedded bench-runtime is missing tools/bench/run.ts"
    );
    let has_tasks = files
        .iter()
        .any(|(rel, _)| rel.starts_with("bench/tasks/") && rel.ends_with(".task.json"));
    assert!(
        has_tasks,
        "embedded bench-runtime is missing bench/tasks/*.task.json"
    );

    let mut hash = FNV_OFFSET;
    hash = fnv1a_update(hash, b"package.json\0");
    hash = fnv1a_update(hash, PACKAGE_JSON);
    for (rel, abs) in &files {
        let bytes = fs::read(abs)
            .unwrap_or_else(|error| panic!("failed to read {}: {error}", abs.display()));
        hash = fnv1a_update(hash, rel.as_bytes());
        hash = fnv1a_update(hash, b"\0");
        hash = fnv1a_update(hash, &bytes);
    }
    let fingerprint = format!("{hash:016x}");

    let mut generated = String::new();
    writeln!(
        generated,
        "pub const BENCH_RUNTIME_FINGERPRINT: &str = {fingerprint:?};"
    )
    .expect("write fingerprint");
    writeln!(
        generated,
        "pub const BENCH_RUNTIME_FILES: &[(&str, &[u8])] = &["
    )
    .expect("write array start");
    writeln!(
        generated,
        "    (\"package.json\", &{PACKAGE_JSON:?}),"
    )
    .expect("write package.json");
    for (rel, abs) in &files {
        let abs_str = abs.to_string_lossy();
        writeln!(
            generated,
            "    ({rel:?}, include_bytes!({abs_str:?})),"
        )
        .expect("write file entry");
    }
    writeln!(generated, "];").expect("write array end");

    let out_dir = PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR not set"));
    let out_path = out_dir.join("embedded_bench_runtime.rs");
    fs::write(&out_path, generated)
        .unwrap_or_else(|error| panic!("failed to write {}: {error}", out_path.display()));
}

fn main() {
    generate_embedded_bench_runtime();
    tauri_build::build();
}
