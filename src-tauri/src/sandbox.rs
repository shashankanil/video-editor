//! Runs programs that carry out code written by agents. They get no network, none of the user's
//! files except the ones a scene names, and one folder to write in. Without a sandbox they don't run.

use crate::tools;
use anyhow::Result;
use std::{path::Path, process::Command};

pub struct Allow<'a> {
    /// The one place it can write.
    pub folder: &'a Path,
    pub read: &'a [&'a Path],
    /// Where it may keep compiled shaders for next time. Only sandboxed programs ever read them.
    pub cache: Option<&'a Path>,
    /// Let it use the graphics card. The Mac always does.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    pub card: bool,
}

#[cfg(target_os = "linux")]
pub fn command(program: &Path, args: &[String], allow: Allow) -> Result<Command> {
    let mut c = Command::new(tools::find("bwrap")?);
    c.args(["--unshare-all", "--die-with-parent", "--new-session", "--clearenv", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"]);
    for path in ["/usr", "/lib", "/lib64", "/bin", "/sbin", "/etc/ld.so.cache", "/etc/ld.so.conf", "/etc/ld.so.conf.d", "/etc/alternatives", "/etc/fonts", "/etc/glvnd", "/etc/OpenCL"] { c.args(["--ro-bind-try", path, path]); }
    if allow.card {
        c.args(["--ro-bind-try", "/sys", "/sys", "--dev-bind-try", "/dev/dri", "/dev/dri"]);
        for entry in std::fs::read_dir("/dev")?.flatten() {
            let path = entry.path();
            if entry.file_name().to_string_lossy().starts_with("nvidia") { c.arg("--dev-bind").arg(&path).arg(&path); }
        }
    }
    for path in allow.read { c.arg("--ro-bind").arg(path).arg(path); }
    c.arg("--bind").arg(allow.folder).arg(allow.folder).arg("--chdir").arg(allow.folder);
    if let Some(cache) = allow.cache { c.arg("--bind").arg(cache).arg(cache); }
    let cache = allow.cache.unwrap_or(allow.folder).as_os_str();
    for (name, value) in [("PATH", "/usr/bin:/bin".as_ref()), ("LANG", "C.UTF-8".as_ref()), ("HOME", allow.folder.as_os_str()), ("XDG_CACHE_HOME", cache), ("CUPY_CACHE_DIR", cache), ("__GL_SHADER_DISK_CACHE_PATH", cache)] { c.arg("--setenv").arg(name).arg(value); }
    c.arg("--").arg(program).args(args);
    Ok(c)
}

#[cfg(target_os = "macos")]
pub fn command(program: &Path, args: &[String], allow: Allow) -> Result<Command> {
    let quote = |p: &Path| format!("(subpath {:?})", p.canonicalize().unwrap_or(p.into()).to_string_lossy());
    let own = program.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).unwrap_or(program);
    let reads: String = allow.read.iter().copied().chain(allow.cache).map(quote).collect();
    // Only the program itself may be started, so nothing outside the sandbox can be asked to act for it.
    let rules = format!("(version 1)(allow default)(deny network*)(deny appleevent-send)(deny lsopen)(deny job-creation)\
        (deny process-exec*)(allow process-exec* {own})\
        (deny file-read* (subpath \"/Users\")(subpath \"/Volumes\")(subpath \"/private/var/folders\")(subpath \"/private/tmp\"))\
        (allow file-read-metadata)(allow file-read* {own}{reads}{folder})\
        (deny file-write*)(allow file-write* {folder}{cache}(literal \"/dev/null\"))", own = quote(own), folder = quote(allow.folder), cache = allow.cache.map(quote).unwrap_or_default());
    let mut c = Command::new(tools::find("sandbox-exec")?);
    c.arg("-p").arg(rules).arg(program).args(args).current_dir(allow.folder).env_clear()
        .env("HOME", allow.folder).env("TMPDIR", allow.folder).env("PATH", "/usr/bin:/bin");
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_sees_only_its_own_folder_and_has_no_network() {
        let folder = tempfile::tempdir().unwrap();
        let secret = std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join(format!(".workprint-test-{}", std::process::id()));
        std::fs::write(&secret, "secret").unwrap();
        // The Mac's rules let only the named program run, so this uses nothing but the shell itself.
        let try_it = |script: String| command("/bin/bash".as_ref(), &["-c".into(), script], Allow { folder: folder.path(), read: &[], cache: None, card: false }).unwrap().output().unwrap();
        let inside = try_it("echo made > here && read x < here && echo \"$x\"".into());
        assert_eq!(String::from_utf8_lossy(&inside.stdout).trim(), "made", "{}", String::from_utf8_lossy(&inside.stderr));
        let outside = try_it(format!("read x < {0} && echo \"$x\"; echo bad > {0}", secret.display()));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let network = try_it(format!("echo hi > /dev/tcp/127.0.0.1/{} && echo reached", listener.local_addr().unwrap().port()));
        let kept = std::fs::read_to_string(&secret).unwrap();
        std::fs::remove_file(&secret).unwrap();
        assert!(!String::from_utf8_lossy(&outside.stdout).contains("secret"));
        assert_eq!(kept, "secret");
        assert!(!String::from_utf8_lossy(&network.stdout).contains("reached"));
    }
}
