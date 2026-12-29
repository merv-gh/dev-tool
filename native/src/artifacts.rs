use crate::{File, MAX_FILE, MAX_TREE, digest, id};
use anyhow::{Context, Result, ensure};
use icu_normalizer::ComposingNormalizerBorrowed;
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::Path,
    process::{Command, Stdio},
};

fn portable_component(c: &str) -> bool {
    if matches!(c, "" | "." | "..")
        || c.ends_with([' ', '.'])
        || c.contains(['<', '>', '"', '|', '?', '*'])
    {
        return false;
    }
    let stem = c.split('.').next().unwrap().trim_end().to_ascii_uppercase();
    !matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) && !stem
        .strip_prefix("COM")
        .or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|suffix| {
            suffix.len() == 1 && suffix.as_bytes()[0].is_ascii_digit()
                || matches!(suffix, "¹" | "²" | "³")
        })
}
fn folded(s: &str) -> String {
    if s.is_ascii() {
        return s.to_ascii_lowercase();
    }
    let nfc = ComposingNormalizerBorrowed::new_nfc();
    nfc.normalize(&nfc.normalize(s).to_uppercase().to_lowercase())
        .into_owned()
}

pub fn relative(p: &str) -> bool {
    !p.is_empty()
        && p.len() <= 1024
        && !p.contains(['\\', ':'])
        && !p.chars().any(char::is_control)
        && p.split('/').all(portable_component)
}
fn excluded(p: &str) -> bool {
    p.to_ascii_lowercase().split('/').any(|s| {
        matches!(
            s,
            ".git"
                | ".dt"
                | ".gradle"
                | "build"
                | "target"
                | "node_modules"
                | "out"
                | ".ssh"
                | ".aws"
                | ".npmrc"
                | ".netrc"
                | "gradle.properties"
                | "settings.xml"
                | "id_rsa"
                | "id_ed25519"
                | "local.properties"
        ) || s.starts_with(".env")
            || [".jks", ".p12", ".key", ".pem", ".pfx"]
                .iter()
                .any(|e| s.ends_with(e))
    })
}
pub fn validate(files: &[File]) -> Result<()> {
    ensure!(
        !files.is_empty() && files.len() <= 20000,
        "empty or excessive file list"
    );
    let mut names = HashMap::new();
    let mut total = 0;
    for f in files {
        ensure!(
            relative(&f.path) && !excluded(&f.path) && id(&f.sha) && f.size <= MAX_FILE,
            "invalid file manifest"
        );
        // File aliases, conflicting directory spellings and file/directory
        // collisions must fail on the laptop even if the worker is Linux.
        for (i, _) in f.path.match_indices('/') {
            let dir = &f.path[..i];
            let entry = names.entry(folded(dir)).or_insert((dir, true));
            ensure!(*entry == (dir, true), "ambiguous workspace directory");
        }
        ensure!(
            names.insert(folded(&f.path), (&f.path, false)).is_none(),
            "ambiguous workspace path"
        );
        ensure!(names.len() <= 60000, "excessive workspace directories");
        total += f.size;
        ensure!(total <= MAX_TREE, "workspace exceeds 256 MiB");
    }
    Ok(())
}

pub fn read(root: &Path, p: &str) -> Result<Vec<u8>> {
    ensure!(relative(p) && !excluded(p), "excluded source path");
    let path = root.join(p);
    ensure!(
        path.canonicalize()? == path && path.is_file(),
        "source must be an ordinary file without links"
    );
    let mut buf = Vec::new();
    fs::File::open(path)?
        .take(MAX_FILE as u64 + 1)
        .read_to_end(&mut buf)?;
    ensure!(buf.len() <= MAX_FILE, "file exceeds 16 MiB");
    Ok(buf)
}

fn git_paths(root: &Path, switches: &[&str]) -> Result<Vec<u8>> {
    let mut child = Command::new("git")
        .args(["ls-files", "-z"])
        .args(switches)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut data = Vec::new();
    const MAX_LIST: usize = 32 << 20;
    let read = child
        .stdout
        .take()
        .unwrap()
        .take(MAX_LIST as u64 + 1)
        .read_to_end(&mut data);
    if read.is_err() || data.len() > MAX_LIST {
        let _ = child.kill();
    }
    let status = child.wait()?;
    read?;
    ensure!(data.len() <= MAX_LIST, "workspace file list too large");
    ensure!(status.success(), "git ls-files failed");
    Ok(data)
}
fn head(root: &Path) -> Result<Option<String>> {
    let output = Command::new("git")
        .args(["rev-parse", "--verify", "--quiet", "HEAD"])
        .current_dir(root)
        .output()?;
    if !output.status.success() {
        ensure!(
            output.status.code() == Some(1),
            "unable to read Git revision"
        );
        return Ok(None);
    }
    let value = String::from_utf8(output.stdout)?.trim().to_owned();
    ensure!(
        matches!(value.len(), 40 | 64) && value.bytes().all(|c| c.is_ascii_hexdigit()),
        "invalid Git revision"
    );
    Ok(Some(value))
}

pub fn snapshot(root: &Path) -> Result<(Option<String>, Vec<File>)> {
    let revision = head(root)?;
    let tracked = git_paths(root, &["--cached", "--stage"])?;
    let added = git_paths(root, &["--others", "--exclude-standard"])?;
    let mut out = Vec::new();
    let mut total = 0;
    for (indexed, entries) in [(true, tracked), (false, added)] {
        for entry in entries.split(|b| *b == 0).filter(|p| !p.is_empty()) {
            let text = std::str::from_utf8(entry)?;
            let (mode, p) = if indexed {
                let (metadata, path) = text.split_once('\t').context("invalid Git index entry")?;
                let mut fields = metadata.split_whitespace();
                let mode = fields.next().context("missing Git mode")?;
                ensure!(fields.nth(1) == Some("0"), "unresolved index conflict");
                (mode, path)
            } else {
                ("", text)
            };
            if excluded(p) {
                continue;
            }
            ensure!(relative(p), "invalid workspace path");
            ensure!(mode != "160000", "unmaterialized submodule: {p}");
            let meta = match fs::symlink_metadata(root.join(p)) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound && indexed => continue,
                v => v?,
            };
            ensure!(
                matches!(mode, "" | "100644" | "100755") && meta.is_file(),
                "unsupported symlink or index mode: {p}"
            );
            ensure!(out.len() < 20000, "excessive file list");
            let b = read(root, p).with_context(|| format!("cannot snapshot {p}"))?;
            total += b.len();
            ensure!(total <= MAX_TREE, "workspace exceeds 256 MiB");
            ensure!(
                !b.starts_with(b"version https://git-lfs.github.com/spec/"),
                "missing Git LFS content"
            );
            #[cfg(unix)]
            let executable = {
                use std::os::unix::fs::PermissionsExt;
                meta.permissions().mode() & 0o111 != 0
            };
            #[cfg(not(unix))]
            let executable = mode == "100755" || (!indexed && p.ends_with(".sh"));
            out.push(File {
                path: p.to_owned(),
                size: b.len(),
                sha: digest(&b),
                executable,
            });
        }
    }
    ensure!(
        head(root)? == revision,
        "Git revision changed while snapshotting"
    );
    out.sort_by(|a, b| a.path.cmp(&b.path));
    validate(&out)?;
    Ok((revision, out))
}

pub fn materialize(files: &[File], cas: &Path, root: &Path) -> Result<()> {
    validate(files)?;
    ensure!(!root.try_exists()?, "workspace already materialized");
    let stage = tempfile::Builder::new()
        .prefix(".dt-stage-")
        .tempdir_in(root.parent().context("missing work directory")?)?;
    for f in files {
        let mut b = Vec::with_capacity(f.size);
        fs::File::open(cas.join(&f.sha))?
            .take(f.size as u64 + 1)
            .read_to_end(&mut b)?;
        ensure!(
            b.len() == f.size && digest(&b) == f.sha,
            "blob integrity failure"
        );
        let dst = stage.path().join(&f.path);
        fs::create_dir_all(dst.parent().unwrap())?;
        fs::write(&dst, b)?;
        #[cfg(unix)]
        if f.executable {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(dst, fs::Permissions::from_mode(0o755))?;
        }
    }
    fs::rename(stage.path(), root)?;
    let _ = stage.keep();
    Ok(())
}

pub fn reports(root: &Path, node: bool) -> Result<Vec<String>> {
    let mut total = 0;
    let mut out = Vec::new();
    for e in walkdir::WalkDir::new(root).max_depth(40) {
        let e = e?;
        if !e.file_type().is_file() {
            continue;
        }
        let path = e.path();
        let dir = path.parent().unwrap();
        let name = e.file_name().to_string_lossy();
        let xml = name.starts_with("TEST-")
            && name.ends_with(".xml")
            && (dir.ends_with("build/test-results/test")
                || dir.ends_with("target/surefire-reports"));
        if !(if node {
            path == root.join(".dt-report.jsonl")
        } else {
            xml
        }) {
            continue;
        }
        total += e.metadata()?.len();
        ensure!(
            total <= 8 << 20 && out.len() < 2000,
            "report quota exceeded"
        );
        out.push(fs::read_to_string(path)?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reject_paths() {
        for p in ["../bad", "/root", "dir//p", "C:/file", "a/./b", "a\\..\\b"] {
            assert!(!relative(p))
        }
        for p in [
            "foo/.env.local",
            ".git/config",
            "bar/dev.pem",
            "node_modules/a",
            "src/.ssh/id_ed25519",
        ] {
            assert!(excluded(p))
        }
    }
    #[test]
    fn ambiguous_paths_never_reach_materialization() {
        let file = |s: &str| File {
            path: s.into(),
            sha: digest("x"),
            size: 1,
            executable: false,
        };
        for (one, two) in [
            ("A", "a"),
            ("Écho/a", "e\u{301}cho/b"),
            ("a", "A/x"),
            ("dir/x", "DIR"),
            ("café", "cafe\u{301}"),
            ("Straße", "STRASSE"),
        ] {
            assert!(validate(&[file(one), file(two)]).is_err(), "{one}, {two}");
        }
        assert!(validate(&[file("Écho/foo"), file("Écho/bar")]).is_ok());
        for path in [
            "x/CON",
            "x/Nul.txt",
            "LPT2",
            "COM1.sh",
            "x/has?glob",
            "dir./x",
        ] {
            assert!(!relative(path));
        }
    }
    #[test]
    fn dirty_new_deleted_and_unmaterialized_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let git = |args: &[&str]| {
            let result = Command::new("git")
                .current_dir(&root)
                .args([
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                    "-c",
                    "commit.gpgsign=false",
                ])
                .args(args)
                .output()
                .unwrap();
            assert!(
                result.status.success(),
                "{}",
                String::from_utf8_lossy(&result.stderr)
            );
        };
        git(&["init", "-q"]);
        fs::write(root.join("deleted"), "old").unwrap();
        fs::write(root.join("tracked"), "initial").unwrap();
        git(&["add", "-f", "tracked", "deleted"]);
        git(&["commit", "-qm", "fixture"]);
        fs::write(root.join("tracked"), "changed").unwrap();
        fs::write(root.join("new"), "added").unwrap();
        fs::write(root.join(".env"), "excluded").unwrap();
        fs::remove_file(root.join("deleted")).unwrap();
        let (revision, files) = snapshot(&root).unwrap();
        let revision = revision.unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].path, "new");
        assert_eq!(files[1].sha, digest("changed"));
        git(&[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("160000,{revision},submodule"),
        ]);
        assert!(
            snapshot(&root)
                .unwrap_err()
                .to_string()
                .contains("submodule")
        );
    }
    #[test]
    fn corrupted_blob_is_never_run() {
        let t = tempfile::tempdir().unwrap();
        let sha = digest("ok");
        fs::write(t.path().join(&sha), "no").unwrap();
        let file = File {
            path: "a".into(),
            size: 2,
            sha,
            executable: false,
        };
        let dst = t.path().join("src");
        assert!(materialize(std::slice::from_ref(&file), t.path(), &dst).is_err());
        assert!(!dst.exists());
        fs::write(t.path().join(&file.sha), "ok").unwrap();
        materialize(&[file], t.path(), &dst).unwrap();
        assert_eq!(fs::read(dst.join("a")).unwrap(), b"ok");
    }
}
