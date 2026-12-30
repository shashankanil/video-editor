//! The video work on computers other than Macs, done by ffmpeg.

use super::{Drawn, FPS};
use crate::{store::{Asset, Clip, Film, Kind}, tools};
use anyhow::{Context, Result, bail, ensure};
use std::{
    collections::HashMap, fs, io::{BufRead, BufReader, Read},
    path::{Path, PathBuf}, process::{Command, Stdio},
    sync::{OnceLock, atomic::{AtomicBool, Ordering}},
};

fn output(command: &mut Command) -> Result<Vec<u8>> {
    let out = command.stdin(Stdio::null()).output()?;
    ensure!(out.status.success(), "ffmpeg: {}", String::from_utf8_lossy(&out.stderr).trim().lines().last().unwrap_or("failed"));
    Ok(out.stdout)
}
fn ffmpeg() -> Result<Command> {
    let mut command = Command::new(tools::find("ffmpeg")?);
    // Names from the library are always files, never addresses ffmpeg would fetch.
    command.args(["-v", "error", "-nostdin", "-protocol_whitelist", "file,pipe"]);
    Ok(command)
}

struct Info { asset: Asset, sound: bool }

fn inspect(path: &Path) -> Result<Info> {
    let mut found = super::blank(path)?;
    if !matches!(found.kind, Kind::Video | Kind::Audio) { return Ok(Info { asset: found, sound: false }); }
    let text = output(Command::new(tools::find("ffprobe")?).args(["-v", "error", "-protocol_whitelist", "file", "-show_format", "-show_streams", "-of", "json"]).arg(&found.path))
        .with_context(|| format!("can't read {}", found.name))?;
    let info: serde_json::Value = serde_json::from_slice(&text)?;
    let number = |v: &serde_json::Value| v.as_str().and_then(|s| s.parse::<f64>().ok()).or(v.as_f64()).unwrap_or(0.0);
    let streams = info["streams"].as_array().context("the file is empty")?;
    found.duration = number(&info["format"]["duration"]);
    ensure!(found.duration > 0.0, "can't read {}", found.name);
    if found.kind == Kind::Video {
        let video = streams.iter().find(|s| s["codec_type"] == "video").with_context(|| format!("{} has no picture", found.name))?;
        let (w, h) = (video["width"].as_u64().unwrap_or(0) as u32, video["height"].as_u64().unwrap_or(0) as u32);
        let turn = video["side_data_list"].as_array().into_iter().flatten().find_map(|d| d["rotation"].as_f64()).unwrap_or(0.0);
        (found.width, found.height) = if turn.abs() as u32 % 180 == 90 { (h, w) } else { (w, h) };
        found.fps = video["avg_frame_rate"].as_str().and_then(|r| r.split_once('/')).map_or(0.0, |(a, b)| a.parse().unwrap_or(0.0) / b.parse().unwrap_or(1.0_f64).max(1.0));
        if video["duration"].is_string() { found.duration = number(&video["duration"]); }
    }
    Ok(Info { sound: streams.iter().any(|s| s["codec_type"] == "audio"), asset: found })
}

pub fn probe(path: &Path) -> Result<Asset> { Ok(inspect(path)?.asset) }

/// How a clip's picture is placed in a frame. The same sums as the Mac's `compose`.
fn placing(fill: bool, focus: f64, w: u32, h: u32) -> String {
    if fill { format!("scale={w}:{h}:force_original_aspect_ratio=increase,crop={w}:{h}:(iw-{w})*{focus}:(ih-{h})*{focus},setsar=1") }
    else { format!("scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1") }
}

fn still(path: &Path, at: f64, rest: impl Fn(&mut Command)) -> Result<Vec<u8>> {
    // The very end of a file has no frame of its own, so step back until there is one.
    let mut trouble = None;
    for back in [0.0, 0.05, 0.2, 0.6] {
        let mut command = ffmpeg()?;
        command.args(["-ss", &format!("{:.4}", (at - back).max(0.0))]).arg("-i").arg(path);
        rest(&mut command);
        match output(command.args(["-frames:v", "1", "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe", "-"])) {
            Ok(jpeg) if !jpeg.is_empty() => return Ok(jpeg),
            Ok(_) => {}
            Err(error) => trouble = Some(error),
        }
    }
    Err(trouble.unwrap_or_else(|| anyhow::anyhow!("there is no frame at {at:.2}")))
}

pub fn frame(path: &Path, at: f64, max: f64, _exact: bool) -> Result<Vec<u8>> {
    let small = |c: &mut Command| { c.args(["-vf", &format!("scale='min(iw,{max})':'min(ih,{max})':force_original_aspect_ratio=decrease")]); };
    // Asking how long it is takes as long as the frame does, so only do that if there wasn't one.
    still(path, at, small).or_else(|_| still(path, at.min(probe(path)?.duration), small))
}

pub fn film_frame(film: &Film, clip: &Clip, source: &Path, at: f64, designs: &[PathBuf]) -> Result<Vec<u8>> {
    let scale = 1280.0 / film.width.max(film.height) as f64;
    let (w, h) = ((film.width as f64 * scale).round() as u32, (film.height as f64 * scale).round() as u32);
    still(source, at, |c| {
        let mut graph = format!("[0:v]{}[v0]", placing(clip.fill, clip.focus, w, h));
        for (n, design) in designs.iter().enumerate() {
            c.arg("-i").arg(design);
            graph += &format!(";[{0}:v]scale={w}:{h}[d{0}];[v{n}][d{0}]overlay[v{0}]", n + 1);
        }
        c.args(["-filter_complex", &graph, "-map", &format!("[v{}]", designs.len())]);
    })
}

/// The graphics card's encoder if it works here, or else the ordinary one.
fn encoder() -> &'static [&'static str] {
    static FOUND: OnceLock<bool> = OnceLock::new();
    let card = *FOUND.get_or_init(|| ffmpeg().is_ok_and(|mut c| c.args(["-f", "lavfi", "-i", "color=s=256x256:d=0.1", "-c:v", "h264_nvenc", "-f", "null", "-"]).status().is_ok_and(|s| s.success())));
    if card { &["-c:v", "h264_nvenc", "-preset", "p5", "-cq", "19", "-b:v", "0"] } else { &["-c:v", "libx264", "-preset", "medium", "-crf", "18"] }
}

fn watch(mut command: Command, length: f64, stop: &AtomicBool, progress: impl Fn(f64)) -> Result<()> {
    let mut child = command.args(["-progress", "pipe:1"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let mut errors = child.stderr.take().unwrap();
    let said = std::thread::spawn(move || { let mut text = String::new(); let _ = errors.read_to_string(&mut text); text });
    for line in BufReader::new(child.stdout.take().unwrap()).lines().map_while(Result::ok) {
        if stop.load(Ordering::Relaxed) { let _ = child.kill(); let _ = child.wait(); bail!("cancelled"); }
        if let Some(us) = line.strip_prefix("out_time_us=").and_then(|t| t.parse::<f64>().ok()) { progress((us / 1e6 / length).clamp(0.0, 1.0)); }
    }
    let done = child.wait()?;
    let said = said.join().unwrap_or_default();
    ensure!(done.success(), "ffmpeg: {}", said.trim().lines().last().unwrap_or("failed"));
    Ok(())
}

/// ffmpeg reads numbered pictures, so give every frame a numbered name.
fn number(frames: &[PathBuf], folder: &Path) -> Result<PathBuf> {
    fs::create_dir_all(folder)?;
    let ext = frames.first().and_then(|f| f.extension()).and_then(|e| e.to_str()).unwrap_or("png");
    for (n, frame) in frames.iter().enumerate() { std::os::unix::fs::symlink(frame, folder.join(format!("{n:06}.{ext}")))?; }
    Ok(folder.join(format!("%06d.{ext}")))
}

pub fn export(film: &Film, sources: &[Asset], designs: Vec<Drawn>, to: &Path, stop: &AtomicBool, progress: impl Fn(f64)) -> Result<()> {
    ensure!(!film.clips.is_empty(), "the film is empty");
    let work = tempfile::tempdir()?;
    let mut command = ffmpeg()?;
    let mut sounds: HashMap<&str, bool> = HashMap::new();
    let mut graph = String::new();
    for (n, clip) in film.clips.iter().enumerate() {
        let source = sources.iter().find(|a| a.id == clip.asset).context("a clip's file is not in the library")?;
        if !sounds.contains_key(clip.asset.as_str()) { sounds.insert(&clip.asset, inspect(&source.path)?.sound); }
        let length = clip.length();
        command.args(["-ss", &format!("{:.4}", clip.start), "-t", &format!("{length:.4}")]).arg("-i").arg(&source.path);
        graph += &format!("[{n}:v]fps={FPS},{},format=yuv420p,tpad=stop_mode=clone:stop_duration=1,trim=duration={length:.4},setpts=PTS-STARTPTS[v{n}];", placing(clip.fill, clip.focus, film.width, film.height));
        graph += &if sounds[clip.asset.as_str()] { format!("[{n}:a]aresample=48000,aformat=channel_layouts=stereo,apad,atrim=duration={length:.4},asetpts=PTS-STARTPTS[a{n}];") }
            else { format!("anullsrc=r=48000:cl=stereo,atrim=duration={length:.4}[a{n}];") };
    }
    let count = film.clips.len();
    for n in 0..count { graph += &format!("[v{n}][a{n}]"); }
    graph += &format!("concat=n={count}:v=1:a=1[f0][sound]");
    for (n, design) in designs.iter().filter(|d| !d.frames.is_empty()).enumerate() {
        command.args(["-framerate", &FPS.to_string()]).arg("-i").arg(number(&design.frames, &work.path().join(n.to_string()))?);
        graph += &format!(";[{}:v]setpts=PTS+{:.4}/TB[d{n}];[f{n}][d{n}]overlay=eof_action=repeat:enable='between(t,{:.4},{:.4})'[f{}]", count + n, design.at, design.at - 0.001, design.at + design.duration - 0.001, n + 1);
    }
    let last = designs.iter().filter(|d| !d.frames.is_empty()).count();
    command.args(["-filter_complex", &graph, "-map", &format!("[f{last}]"), "-map", "[sound]", "-r", &FPS.to_string(), "-pix_fmt", "yuv420p"])
        .args(encoder()).args(["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-y"]).arg(to);
    watch(command, film.length(), stop, progress)
}

/// Make a silent video from pictures, one per frame.
pub fn encode(frames: &[PathBuf], width: u32, height: u32, to: &Path, stop: &AtomicBool) -> Result<()> {
    let work = tempfile::tempdir()?;
    let mut command = ffmpeg()?;
    command.args(["-framerate", &FPS.to_string()]).arg("-i").arg(number(frames, &work.path().join("f"))?)
        .args(["-vf", &placing(true, 0.5, width, height), "-pix_fmt", "yuv420p"]).args(encoder()).args(["-movflags", "+faststart", "-y"]).arg(to);
    watch(command, frames.len() as f64 / FPS, stop, |_| ())
}
