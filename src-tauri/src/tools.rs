//! Finds the programs a computer renders with, and installs the ones that are missing.
//! Everything is pinned to one version and checked before it is unpacked.

use anyhow::{Context, Result, bail, ensure};
use sha2::{Digest, Sha256};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}, process::Command};

pub struct Download { pub name: &'static str, url: &'static str, sha256: &'static str, pub megabytes: u32, /** A file inside that proves it is there. */ program: &'static str }

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
pub const DOWNLOADS: &[Download] = &[
    Download { name: "ffmpeg", megabytes: 60, program: "ffmpeg-n8.1.3-1018-g945159fc5b-linux64-gpl-8.1/bin/ffmpeg",
        url: "https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-11-30-12-45/ffmpeg-n8.1.3-1018-g945159fc5b-linux64-gpl-8.1.tar.xz",
        sha256: "3bd3f0fbc19de29dc1ab395ca8539cd4f202d6a95be6a7ff7a8e2ddb966f92da" },
    Download { name: "browser", megabytes: 126, program: "chrome-headless-shell-linux64/chrome-headless-shell",
        url: "https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.107/linux64/chrome-headless-shell-linux64.zip",
        sha256: "a471489f6d63a8bf235009d2a74f4465e9adff3c79eb8620602775a284b999af" },
    Download { name: "blender", megabytes: 387, program: "blender-5.3.1-linux-x64/blender",
        url: "https://download.blender.org/release/Blender5.3/blender-5.3.1-linux-x64.tar.xz",
        sha256: "32949925325bb85ee4273ea4c05841aa7abad81c5549c1543409f6824bc182fe" },
    Download { name: "uv", megabytes: 25, program: "uv-x86_64-unknown-linux-gnu/uv",
        url: "https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz",
        sha256: "5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9" },
];
/// On a Mac, people install Blender themselves, and macOS does the rest.
#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
pub const DOWNLOADS: &[Download] = &[];

const PYTHON: &[&str] = &["cupy-cuda13x==14.3.0", "nvidia-cuda-nvrtc==13.5.79", "nvidia-cuda-runtime==13.5.76", "nvidia-curand==10.4.5.76", "nvidia-cufft==12.5.0.65", "nvidia-cublas==13.11.0.59"];

fn home() -> PathBuf { PathBuf::from(std::env::var_os("HOME").unwrap_or_default()) }

pub fn folder() -> PathBuf {
    std::env::var_os("WORKPRINT_TOOLS").map(PathBuf::from).unwrap_or_else(|| home().join(".local/share/workprint/tools"))
}

fn on_path(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).chain([home().join(".local/bin"), "/opt/homebrew/bin".into(), "/usr/local/bin".into(), "/usr/bin".into()])
        .map(|p| p.join(name)).find(|p| p.is_file())
}

/// Find ffmpeg, ffprobe, browser, blender, uv or python (the one with CUDA).
pub fn find(name: &str) -> Result<PathBuf> {
    let ours = |tool: &str| DOWNLOADS.iter().find(|d| d.name == tool).map(|d| folder().join(tool).join(d.program)).filter(|p| p.is_file());
    let found = match name {
        "ffprobe" => ours("ffmpeg").map(|p| p.with_file_name("ffprobe")),
        "python" => Some(folder().join("cuda/bin/python")).filter(|p| p.exists()),
        "blender" if cfg!(target_os = "macos") => ["/Applications/Blender.app".into(), home().join("Applications/Blender.app")].iter().map(|p: &PathBuf| p.join("Contents/MacOS/Blender")).find(|p| p.is_file()).or_else(|| on_path(name)),
        // Ours is the version this was made for. Another one on the computer may differ.
        _ if DOWNLOADS.iter().any(|d| d.name == name) => ours(name),
        _ => on_path(name),
    };
    found.with_context(|| format!("{name} isn't installed on this computer"))
}

/// The NVIDIA card's name, if there is one that works.
pub fn card() -> Option<String> {
    let out = Command::new("nvidia-smi").args(["--query-gpu=name", "--format=csv,noheader"]).output().ok()?;
    let name = String::from_utf8(out.stdout).ok()?.lines().next()?.trim().to_string();
    (out.status.success() && !name.is_empty()).then_some(name)
}

/// Install what an engine needs. `say` gets a step and how far it is, 0 to 1.
pub fn install(name: &str, say: &dyn Fn(&str, f64)) -> Result<()> {
    match name {
        "cuda" => {
            ensure!(card().is_some(), "this computer has no working NVIDIA card");
            if find("python").is_ok() { return Ok(()); }
            if find("uv").is_err() { fetch("uv", say)?; }
            say("Installing CUDA for Python", 0.5);
            let part = folder().join("cuda.part");
            let _ = fs::remove_dir_all(&part);
            let uv = |args: &[&str]| -> Result<()> {
                // Kept beside the other tools, so removing the folder removes everything.
                let out = Command::new(find("uv")?).env("UV_PYTHON_INSTALL_DIR", folder().join("python")).env("UV_NO_CONFIG", "1").args(args).output()?;
                ensure!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr).trim());
                Ok(())
            };
            let path = part.to_str().context("the folder's path isn't valid text")?;
            uv(&["venv", "--relocatable", "--managed-python", "--python", "3.13", path])?;
            let mut args = vec!["pip", "install", "--no-cache", "--only-binary", ":all:", "--python", path];
            args.extend(PYTHON);
            uv(&args)?;
            fs::rename(part, folder().join("cuda"))?;
            Ok(())
        }
        name if find(name).is_ok() => Ok(()),
        name => fetch(name, say),
    }
}

/// What turns speech into words, in about a hundred languages.
pub const SPEECH_MB: u32 = 190;
pub fn speech_model(say: &dyn Fn(&str, f64)) -> Result<PathBuf> {
    let file = folder().join("speech-small-q5.bin");
    if !file.exists() {
        fs::create_dir_all(folder())?;
        let part = folder().join("speech.download");
        download(&format!("Downloading what understands speech ({SPEECH_MB} MB)"), "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-small-q5_1.bin",
            "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb", SPEECH_MB, &part, say)?;
        fs::rename(part, &file)?;
    }
    Ok(file)
}

fn download(text: &str, url: &str, sha256: &str, megabytes: u32, to: &Path, say: &dyn Fn(&str, f64)) -> Result<()> {
    say(text, 0.0);
    let response = ureq::get(url).call().with_context(|| format!("{text} failed"))?;
    let size = response.headers().get("content-length").and_then(|v| v.to_str().ok()?.parse::<f64>().ok()).unwrap_or(megabytes as f64 * 1e6);
    let (mut body, mut file, mut sum, mut got) = (response.into_body().into_reader(), fs::File::create(to)?, Sha256::new(), 0.0);
    let mut chunk = vec![0; 1 << 18];
    loop {
        let n = body.read(&mut chunk)?;
        if n == 0 { break }
        file.write_all(&chunk[..n])?;
        sum.update(&chunk[..n]);
        got += n as f64;
        say(text, (got / size).min(1.0));
    }
    drop(file);
    let sum: String = sum.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if sum != sha256 { let _ = fs::remove_file(to); bail!("{text}: what arrived is damaged or was changed, so it isn't used"); }
    Ok(())
}

fn fetch(name: &str, say: &dyn Fn(&str, f64)) -> Result<()> {
    let Some(item) = DOWNLOADS.iter().find(|d| d.name == name) else {
        bail!("{}", if name == "blender" { "install Blender from blender.org, then try again" } else { "there is no download of this for this computer" })
    };
    fs::create_dir_all(folder())?;
    let archive = folder().join(format!("{name}.download"));
    download(&format!("Downloading {name} ({} MB)", item.megabytes), item.url, item.sha256, item.megabytes, &archive, say)?;
    say(&format!("Unpacking {name}"), 1.0);
    let part = folder().join(format!("{name}.part"));
    let _ = fs::remove_dir_all(&part);
    fs::create_dir_all(&part)?;
    unpack(&archive, item.url, &part)?;
    ensure!(part.join(item.program).is_file(), "{name} unpacked without its program");
    let _ = fs::remove_dir_all(folder().join(name));
    fs::rename(part, folder().join(name))?;
    fs::remove_file(archive)?;
    Ok(())
}

fn unpack(archive: &Path, url: &str, to: &Path) -> Result<()> {
    if url.ends_with(".zip") {
        zip::ZipArchive::new(fs::File::open(archive)?)?.extract(to)?;
        return Ok(());
    }
    let done = Command::new("tar").arg("-xf").arg(archive).arg("-C").arg(to).status()?;
    ensure!(done.success(), "can't unpack {}", archive.display());
    Ok(())
}
