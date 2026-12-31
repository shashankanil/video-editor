//! Files for the window and the drawing page: the interface itself, library files and stills.

use crate::{app::App, media};
use anyhow::Result;
use include_dir::{Dir, include_dir};
use std::{fs, io::{Read, Seek, SeekFrom}, path::Path};

static UI: Dir = include_dir!("$CARGO_MANIFEST_DIR/../ui");

pub struct Served { pub status: u16, pub headers: Vec<(&'static str, String)>, pub body: Vec<u8> }

impl Served {
    fn new(status: u16, kind: &str, body: Vec<u8>) -> Self {
        // Scenes run in a frame of their own that belongs to no site, so they need leave to read these.
        Self { status, headers: vec![("Content-Type", kind.into()), ("Access-Control-Allow-Origin", "*".into())], body }
    }
    pub fn missing() -> Self { Self::new(404, "text/plain", vec![]) }
}

/// - `/ui/…` is part of the interface.
/// - `/file/<asset>` is a file in the library.
/// - `/frame/<asset>/<ms>` is a small still from it, kept for next time, and `/shot/<asset>/<ms>` a full one.
///
/// - `/mix/<name>` is the sound of a whole film.
///
/// Nothing else on the computer can be read.
pub fn serve(app: &App, path: &str, range: Option<&str>) -> Served {
    answer(app, path, range).unwrap_or_else(|_| Served::missing())
}

fn answer(app: &App, path: &str, range: Option<&str>) -> Result<Served> {
    let path = path.trim_matches('/');
    if let Some(name) = path.strip_prefix("ui/") {
        let Some(file) = UI.get_file(name) else { return Ok(Served::missing()) };
        let mut served = Served::new(200, media::mime(name.as_ref()), file.contents().to_vec());
        if name == "scene.html" {
            // A scene may load the libraries here and the files it was given, and can't reach anything else.
            served.headers.push(("Content-Security-Policy", "default-src 'none'; script-src media: https://workprint.invalid blob: 'unsafe-inline' 'unsafe-eval'; connect-src media: https://workprint.invalid blob:; img-src media: https://workprint.invalid blob: data:; style-src 'unsafe-inline'; worker-src 'none'".into()));
        } else if name.ends_with(".html") {
            served.headers.push(("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-src 'self'; connect-src 'none'".into()));
        }
        return Ok(served);
    }
    if let Some(scene) = path.strip_prefix("poster/") {
        // Scene ids are letters and digits, so this can't leave the folder.
        if !scene.bytes().all(|b| b.is_ascii_alphanumeric()) { return Ok(Served::missing()); }
        return Ok(Served::new(200, "image/jpeg", fs::read(app.cache.join(format!("{scene}.jpg")))?));
    }
    let parts: Vec<&str> = path.split('/').collect();
    let (what, id) = match parts[..] { [what, id, ..] => (what, id), _ => return Ok(Served::missing()) };
    // Mixes are named by what is in them: letters and digits, so nothing else can be reached.
    if what == "mix" {
        if !id.strip_suffix(".wav").is_some_and(|n| n.bytes().all(|b| b.is_ascii_alphanumeric())) { return Ok(Served::missing()); }
        return part(&app.cache.join("sound").join(id), range);
    }
    let Some((path, version)) = app.asset_file(id) else { return Ok(Served::missing()) };
    let ms = || parts.get(2).unwrap_or(&"0").parse::<u64>();
    match what {
        "frame" => {
            let ms = ms()?;
            // Asset ids are made by this app and never reused, so they are safe as file names.
            let file = app.cache.join(format!("{id}-{version}-{ms}.jpg"));
            let jpeg = match fs::read(&file) {
                Ok(known) => known,
                Err(_) => { let new = media::frame(&path, ms as f64 / 1000.0, 320.0, false)?; let _ = fs::write(&file, &new); new }
            };
            Ok(Served::new(200, "image/jpeg", jpeg))
        }
        "shot" => Ok(Served::new(200, "image/jpeg", media::frame(&path, ms()? as f64 / 1000.0, 1920.0, true)?)),
        "file" => part(&path, range),
        _ => Ok(Served::missing()),
    }
}

fn part(path: &Path, range: Option<&str>) -> Result<Served> {
    let mut file = fs::File::open(path)?;
    let size = file.metadata()?.len();
    let Some((from, to)) = range.and_then(|v| v.strip_prefix("bytes=")).and_then(|v| v.split_once('-')) else {
        let mut body = vec![];
        // Only pictures are asked for whole; video players always ask for a range.
        file.take(64 << 20).read_to_end(&mut body)?;
        return Ok(Served::new(200, media::mime(path), body));
    };
    let last = size.saturating_sub(1);
    let (from, to) = match (from.parse::<u64>().ok(), to.parse::<u64>().ok()) {
        (Some(from), to) => (from, to.unwrap_or(last).min(last)),
        (None, Some(tail)) => (size.saturating_sub(tail), last),
        _ => (0, last),
    };
    if from > to { let mut none = Served::new(416, "text/plain", vec![]); none.headers.push(("Content-Range", format!("bytes */{size}"))); return Ok(none); }
    // Answer long requests in pieces, so a big film never sits in memory.
    let to = to.min(from + (4 << 20) - 1);
    let mut body = vec![0; (to - from + 1) as usize];
    file.seek(SeekFrom::Start(from))?;
    file.read_exact(&mut body)?;
    let mut served = Served::new(206, media::mime(path), body);
    served.headers.extend([("Content-Range", format!("bytes {from}-{to}/{size}")), ("Accept-Ranges", "bytes".into())]);
    Ok(served)
}
