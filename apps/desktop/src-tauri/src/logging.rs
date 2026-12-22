//! File-backed logging for the desktop shell.
//!
//! The shell logs to stderr by default; this module adds a rotating file sink
//! under `<app data>/logs/app.log`, masks `token=`/`key=` values in every line
//! (the same scrubbing `tools/spikes/stop.ts` applies), and records panics
//! through the same logger so a crash leaves a file trail.

use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Rotate once the active log grows past this size; keep this many backups.
const MAX_BYTES: u64 = 5 * 1024 * 1024;
const MAX_BACKUPS: usize = 3;

/// Install the logger: masked lines go to `<app_data_dir>/logs/app.log`
/// (rotating) and to stderr. Falls back to stderr-only when the directory is
/// unusable. Call once, after the app data directory is known.
pub fn init(app_data_dir: &Path) {
    let mut builder =
        env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"));
    match rolling_writer(app_data_dir) {
        Ok(writer) => {
            builder.target(env_logger::Target::Pipe(Box::new(writer)));
        }
        Err(error) => {
            eprintln!("file logging unavailable: {error}");
        }
    }
    builder.init();
    install_panic_hook();
}

fn rolling_writer(app_data_dir: &Path) -> io::Result<MaskingWriter> {
    let log_dir = app_data_dir.join("logs");
    std::fs::create_dir_all(&log_dir)?;
    let file = RollingFile::open(log_dir.join("app.log"))?;
    Ok(MaskingWriter::new(file, io::stderr()))
}

/// Append-only log file that rotates to `app.log.<n>` when it grows past
/// `MAX_BYTES`, keeping `MAX_BACKUPS` generations.
struct RollingFile {
    path: PathBuf,
    file: Option<File>,
    size: u64,
}

impl RollingFile {
    fn open(path: PathBuf) -> io::Result<Self> {
        let mut instance = Self {
            path,
            file: None,
            size: 0,
        };
        instance.reopen()?;
        Ok(instance)
    }

    fn reopen(&mut self) -> io::Result<()> {
        let file = OpenOptions::new().create(true).append(true).open(&self.path)?;
        self.size = file.metadata()?.len();
        self.file = Some(file);
        Ok(())
    }

    fn backup_path(&self, generation: usize) -> PathBuf {
        let mut name = self
            .path
            .file_name()
            .map(|value| value.to_os_string())
            .unwrap_or_default();
        name.push(format!(".{generation}"));
        self.path.with_file_name(name)
    }

    fn rotate(&mut self) -> io::Result<()> {
        // Close first: the rename below moves the open file's inode.
        self.file = None;
        let oldest = self.backup_path(MAX_BACKUPS);
        if oldest.exists() {
            std::fs::remove_file(&oldest)?;
        }
        for generation in (1..MAX_BACKUPS).rev() {
            let from = self.backup_path(generation);
            let to = self.backup_path(generation + 1);
            if from.exists() {
                std::fs::rename(&from, &to)?;
            }
        }
        if self.path.exists() {
            std::fs::rename(&self.path, self.backup_path(1))?;
        }
        self.reopen()
    }
}

impl Write for RollingFile {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.size.saturating_add(buf.len() as u64) > MAX_BYTES {
            self.rotate()?;
        }
        let written = self.file.as_mut().expect("open log file").write(buf)?;
        self.size += written as u64;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.file.as_mut().expect("open log file").flush()
    }
}

/// Masks token-like values per line, then writes the masked line to both
/// sinks. Lines are buffered until their newline so a log line split across
/// write calls is still masked safely.
struct MaskingWriter {
    file: RollingFile,
    fallback: io::Stderr,
    pending: Vec<u8>,
}

impl MaskingWriter {
    fn new(file: RollingFile, fallback: io::Stderr) -> Self {
        Self {
            file,
            fallback,
            pending: Vec::new(),
        }
    }

    fn write_line(&mut self, line: &[u8]) -> io::Result<()> {
        let masked = mask_line(line);
        self.file.write_all(&masked)?;
        self.fallback.write_all(&masked)?;
        Ok(())
    }
}

impl Write for MaskingWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.pending.extend_from_slice(buf);
        while let Some(position) = self.pending.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = self.pending.drain(..=position).collect();
            self.write_line(&line)?;
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        if !self.pending.is_empty() {
            let line = std::mem::take(&mut self.pending);
            self.write_line(&line)?;
        }
        self.file.flush()
    }
}

/// Replace the value of `token=`/`key=` occurrences with `***`, up to the next
/// delimiter. Byte-wise so non-ASCII log content survives untouched.
fn mask_line(line: &[u8]) -> Vec<u8> {
    let mut output = Vec::with_capacity(line.len());
    let mut index = 0;
    while index < line.len() {
        let rest = &line[index..];
        let key_len = if rest.starts_with(b"token=") {
            6
        } else if rest.starts_with(b"key=") {
            4
        } else {
            0
        };
        if key_len > 0 {
            output.extend_from_slice(&rest[..key_len]);
            let mut value_end = index + key_len;
            while value_end < line.len()
                && !matches!(
                    line[value_end],
                    b'&' | b' ' | b'\n' | b'\r' | b'"' | b'\''
                )
            {
                value_end += 1;
            }
            output.extend_from_slice(b"***");
            index = value_end;
        } else {
            output.push(line[index]);
            index += 1;
        }
    }
    output
}

/// Route panics through the logger so they land in the rotated file too.
fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let location = info
            .location()
            .map(|value| format!("{}:{}:{}", value.file(), value.line(), value.column()))
            .unwrap_or_else(|| "<unknown>".to_string());
        let payload = if let Some(text) = info.payload().downcast_ref::<&str>() {
            (*text).to_string()
        } else if let Some(text) = info.payload().downcast_ref::<String>() {
            text.clone()
        } else {
            "<no message>".to_string()
        };
        log::error!("panic at {location}: {payload}");
        previous(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotation_keeps_bounded_backups() {
        let dir = std::env::temp_dir().join(format!("dsh-log-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("dir");
        let mut file = RollingFile::open(dir.join("app.log")).expect("open");
        let chunk = vec![b'x'; 1024 * 1024];
        // 18 MiB forces three rotations against the 5 MiB limit.
        for _ in 0..18 {
            file.write_all(&chunk).expect("write");
        }
        assert!(dir.join("app.log.1").is_file());
        assert!(dir.join("app.log.2").is_file());
        assert!(dir.join("app.log.3").is_file());
        assert!(!dir.join("app.log.4").exists());
        assert!(file.size < MAX_BYTES);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn masking_scrubs_token_and_key_values() {
        let masked_line = mask_line(b"http://127.0.0.1:9/?token=abc123&key=secret&x=1\n");
        assert_eq!(
            String::from_utf8_lossy(&masked_line),
            "http://127.0.0.1:9/?token=***&key=***&x=1\n"
        );
        let plain_line = mask_line(b"plain line\n");
        assert_eq!(String::from_utf8_lossy(&plain_line), "plain line\n");
    }
}