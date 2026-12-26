use super::{ApiError, error};
use git2::{ObjectType, Oid, Repository, Tree, TreeWalkMode, TreeWalkResult};
use std::{
    fs::File,
    io::{Seek, Write},
    path::Path,
};

fn unavailable() -> ApiError {
    error("Cannot read this Git snapshot. Check that both commits are still available.")
}
pub(super) fn permitted(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 512
        && !path.contains(['\\', '\0', '\n', '\r'])
        && path.split('/').all(|part| {
            let p = part.to_ascii_lowercase();
            !matches!(
                p.as_str(),
                "" | "."
                    | ".."
                    | ".git"
                    | ".ssh"
                    | ".npmrc"
                    | ".netrc"
                    | ".pypirc"
                    | ".aws"
                    | "id_rsa"
                    | "id_ed25519"
                    | "credentials.json"
            ) && !p.starts_with(".env")
                && !p.ends_with(".pem")
                && !p.ends_with(".key")
                && !p.ends_with(".p12")
        })
}
fn tree<'a>(repo: &'a Repository, id: &str) -> Result<Tree<'a>, ApiError> {
    if id.len() != 40 {
        return Err(unavailable());
    }
    let commit = repo
        .find_commit(Oid::from_str(id).map_err(|_| unavailable())?)
        .map_err(|_| unavailable())?;
    commit.tree().map_err(|_| unavailable())
}
fn read(repo: &Repository, id: &str, path: &str) -> Result<Vec<u8>, ApiError> {
    if !permitted(path) {
        return Err(error("Choose a regular tracked source or test file."));
    }
    let entry = tree(repo, id)?
        .get_path(Path::new(path))
        .map_err(|_| unavailable())?;
    if !matches!(entry.filemode(), 0o100644 | 0o100755) {
        return Err(unavailable());
    }
    let blob = repo.find_blob(entry.id()).map_err(|_| unavailable())?;
    if blob.size() > 2_000_000 || blob.is_binary() {
        return Err(error("Select a text file under 2 MB."));
    }
    Ok(blob.content().to_vec())
}
pub(super) fn full(path: &str, id: &str, file: &str) -> Result<String, ApiError> {
    let repo = Repository::open(path).map_err(|_| unavailable())?;
    String::from_utf8(read(&repo, id, file)?).map_err(|_| unavailable())
}

pub fn test_digest(path: &str, reference: &str, test: &str) -> Result<String, ApiError> {
    use sha2::{Digest, Sha256};
    let repo = Repository::open(path).map_err(|_| unavailable())?;
    Ok(format!(
        "{:x}",
        Sha256::digest(read(&repo, reference, test)?)
    ))
}

pub fn head(path: &str) -> Result<String, ApiError> {
    let repo = Repository::open(path).map_err(|_| unavailable())?;
    Ok(repo
        .head()
        .and_then(|r| r.peel_to_commit())
        .map_err(|_| unavailable())?
        .id()
        .to_string())
}

pub fn excerpt(path: &str, before: &str, after: &str, source: &str) -> Result<String, ApiError> {
    let repo = Repository::open(path).map_err(|_| unavailable())?;
    let original = String::from_utf8(read(&repo, before, source)?).map_err(|_| unavailable())?;
    if original.trim().is_empty() {
        return Err(error("An empty file cannot be used as edit context."));
    }
    if original.len() <= 8192 {
        return Ok(original);
    }
    context(path, before, after, source)
}

pub fn context(path: &str, before: &str, after: &str, source: &str) -> Result<String, ApiError> {
    let repo = Repository::open(path).map_err(|_| unavailable())?;
    let old = String::from_utf8(read(&repo, before, source)?).map_err(|_| unavailable())?;
    let new = String::from_utf8(read(&repo, after, source)?).map_err(|_| unavailable())?;
    if old == new {
        return Err(error("Select a source file changed by the recorded task."));
    }
    // Use the changed location to bound context. Never send the reference answer.
    let common = old
        .lines()
        .zip(new.lines())
        .take_while(|(a, b)| a == b)
        .count();
    let snippet = old
        .split_inclusive('\n')
        .skip(common.saturating_sub(20))
        .take(60)
        .collect::<String>();
    if snippet.is_empty() || snippet.len() > 8192 {
        return Err(error("Source excerpt exceeds the replay limit."));
    }
    if old.matches(&snippet).count() != 1 {
        return Err(error("Source context is not unique."));
    }
    Ok(snippet)
}

pub(super) fn append(
    out: &mut tar::Builder<File>,
    path: &str,
    data: &[u8],
    exec: bool,
) -> std::io::Result<()> {
    let mut h = tar::Header::new_gnu();
    h.set_size(data.len() as u64);
    h.set_mode(if exec { 0o755 } else { 0o644 });
    out.append_data(&mut h, path, data)
}

// Build from Git objects, never from the checkout or a repository-supplied filter.
pub fn archive(
    path: &str,
    commit: &str,
    reference: &str,
    test: &str,
    edit: Option<(&str, &str, &str)>,
) -> Result<File, ApiError> {
    archive_batch(
        path,
        commit,
        reference,
        test,
        &edit.into_iter().collect::<Vec<_>>(),
    )
}

pub fn archive_batch(
    path: &str,
    commit: &str,
    reference: &str,
    test: &str,
    edits: &[(&str, &str, &str)],
) -> Result<File, ApiError> {
    archive_files(path, commit, reference, test, edits, &[])
}
pub(super) fn archive_files(
    path: &str,
    commit: &str,
    reference: &str,
    test: &str,
    edits: &[(&str, &str, &str)],
    created: &[(&str, &str)],
) -> Result<File, ApiError> {
    let repo = Repository::open(path).map_err(|_| unavailable())?;
    let tree = tree(&repo, commit)?;
    let mut out = tar::Builder::new(tempfile::tempfile().map_err(|_| unavailable())?);
    let mut bytes = 0;
    let mut count = 0;
    let mut failed = false;
    if !test.is_empty() {
        let data = read(&repo, reference, test)?;
        append(&mut out, test, &data, false).map_err(|_| unavailable())?;
    }
    for &(file, data) in created {
        if file == test || !permitted(file) {
            return Err(error("New file conflicts with the snapshot."));
        }
        for ancestor in Path::new(file)
            .ancestors()
            .take_while(|p| !p.as_os_str().is_empty())
        {
            match tree.get_path(ancestor) {
                Ok(e) if ancestor != Path::new(file) && e.kind() == Some(ObjectType::Tree) => (),
                Err(e) if e.code() == git2::ErrorCode::NotFound => (),
                _ => return Err(error("New file conflicts with the snapshot.")),
            }
        }
        append(&mut out, file, data.as_bytes(), false).map_err(|_| unavailable())?;
    }
    for &(source, find, replace) in edits {
        if source == test || find.is_empty() {
            return Err(unavailable());
        }
        let text = String::from_utf8(read(&repo, commit, source)?).map_err(|_| unavailable())?;
        if text.matches(find).count() != 1 {
            return Err(error("Ambiguous model edit."));
        }
        append(
            &mut out,
            source,
            text.replacen(find, replace, 1).as_bytes(),
            tree.get_path(Path::new(source))
                .map_err(|_| unavailable())?
                .filemode()
                == 0o100755,
        )
        .map_err(|_| unavailable())?;
    }
    tree.walk(TreeWalkMode::PreOrder, |root, e| {
        let Some(name) = e.name() else {
            return TreeWalkResult::Skip;
        };
        let file = format!("{root}{name}");
        if !permitted(&file) || file == test || edits.iter().any(|x| x.0 == file) {
            return TreeWalkResult::Skip;
        }
        if e.kind() == Some(ObjectType::Tree) {
            return TreeWalkResult::Ok;
        }
        if !matches!(e.filemode(), 0o100644 | 0o100755) {
            return TreeWalkResult::Skip;
        }
        count += 1;
        let Ok((size, _)) = repo.odb().and_then(|db| db.read_header(e.id())) else {
            failed = true;
            return TreeWalkResult::Abort;
        };
        bytes += size;
        if count > 30000
            || bytes > 192 * 1024 * 1024
            || repo.find_blob(e.id()).ok().is_none_or(|b| {
                append(&mut out, &file, b.content(), e.filemode() == 0o100755).is_err()
            })
        {
            failed = true;
            return TreeWalkResult::Abort;
        }
        TreeWalkResult::Ok
    })
    .map_err(|_| unavailable())?;
    if failed {
        return Err(error(
            "Snapshot unavailable or exceeds 192 MiB / 30,000 files.",
        ));
    }
    let mut file = out.into_inner().map_err(|_| unavailable())?;
    file.flush()
        .and_then(|_| file.rewind())
        .map_err(|_| unavailable())?;
    Ok(file)
}

#[cfg(test)]
mod tests {
    #[test]
    fn replay_excludes_sensitive_and_unsafe_paths() {
        for path in [
            "../outside",
            "/abs",
            "lib/.env.local",
            ".git/config",
            "a/key.pem",
            "a\\b",
            "credentials.json",
        ] {
            assert!(!super::permitted(path))
        }
        assert!(super::permitted("src/example.test.js"));
    }
}
