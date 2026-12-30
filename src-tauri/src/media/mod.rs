//! Reading, stills and export. macOS does the work itself on a Mac; ffmpeg does it elsewhere.

#[cfg(target_os = "macos")]
mod mac;
#[cfg(target_os = "macos")]
pub use mac::*;
#[cfg(not(target_os = "macos"))]
mod ffmpeg;
#[cfg(not(target_os = "macos"))]
pub use ffmpeg::*;
#[cfg(test)]
mod tests;

use crate::store::{Asset, Kind, new_id};
use anyhow::{Context, Result};
use std::path::{Path, PathBuf};

pub const FPS: f64 = 30.0;

const VIDEO: &[&str] = &["mp4", "mov", "m4v"];
const AUDIO: &[&str] = &["mp3", "m4a", "wav", "aif", "aiff", "aac"];
const IMAGE: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "svg"];
const MODEL: &[&str] = &["glb"];

pub fn kind_of(path: &Path) -> Option<Kind> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    [(VIDEO, Kind::Video), (AUDIO, Kind::Audio), (IMAGE, Kind::Image), (MODEL, Kind::Model)]
        .into_iter().find(|(list, _)| list.contains(&ext.as_str())).map(|(_, kind)| kind)
}

pub fn mime(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4", "mov" => "video/quicktime", "mp3" => "audio/mpeg", "m4a" | "aac" => "audio/mp4",
        "wav" => "audio/wav", "aif" | "aiff" => "audio/aiff", "png" => "image/png", "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif", "webp" => "image/webp", "svg" => "image/svg+xml", "glb" => "model/gltf-binary",
        "html" => "text/html", "js" => "text/javascript", "css" => "text/css", "json" => "application/json", _ => "application/octet-stream",
    }
}

fn blank(path: &Path) -> Result<Asset> {
    let path = path.canonicalize().with_context(|| format!("can't find {}", path.display()))?;
    let kind = kind_of(&path).with_context(|| format!("{} isn't a kind of file Workprint can open", path.display()))?;
    let name = path.file_name().and_then(|n| n.to_str()).context("the file name isn't valid text")?.to_string();
    Ok(Asset { id: new_id("a"), name, path, kind, duration: 0.0, width: 0, height: 0, fps: 0.0, note: String::new(), tags: vec![], version: 0 })
}

/// A design drawn over a stretch of the film: one PNG per frame. Identical frames share a file.
pub struct Drawn {
    pub at: f64,
    pub duration: f64,
    pub frames: Vec<PathBuf>,
}
