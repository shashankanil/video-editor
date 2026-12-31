//! The video work on computers other than Macs, done by ffmpeg.

use super::{Drawn, FPS, How, Quality, draw::{Picture, Tables, compose}, plan};
use crate::{store::{Asset, Film, Kind}, tools};
use anyhow::{Context, Result, bail, ensure};
use std::{
    collections::HashMap, fs, io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf}, process::{Child, Command, Stdio},
    sync::{Arc, OnceLock, atomic::{AtomicBool, Ordering}, mpsc}, thread::JoinHandle,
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

struct Info { asset: Asset, /** How many channels, or 0. */ sound: u64, /** Whether it says how its colours are stored. */ said: bool }

fn inspect(path: &Path) -> Result<Info> {
    let mut found = super::blank(path)?;
    if found.kind == Kind::Model { return Ok(Info { asset: found, sound: 0, said: true }); }
    let text = output(Command::new(tools::find("ffprobe")?).args(["-v", "error", "-protocol_whitelist", "file", "-show_format", "-show_streams", "-of", "json"]).arg(&found.path))
        .with_context(|| format!("can't read {}", found.name));
    // ffmpeg can't open every picture that a design can use, such as an SVG.
    let text = match text { Err(_) if found.kind == Kind::Image => return Ok(Info { asset: found, sound: 0, said: true }), text => text? };
    let info: serde_json::Value = serde_json::from_slice(&text)?;
    let number = |v: &serde_json::Value| v.as_str().and_then(|s| s.parse::<f64>().ok()).or(v.as_f64()).unwrap_or(0.0);
    let streams = info["streams"].as_array().context("the file is empty")?;
    if found.kind == Kind::Image {
        let size = |key: &str| streams.first().and_then(|s| s[key].as_u64()).unwrap_or(0) as u32;
        (found.width, found.height) = (size("width"), size("height"));
        return Ok(Info { asset: found, sound: 0, said: true });
    }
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
    let said = streams.iter().find(|s| s["codec_type"] == "video").and_then(|s| s["color_space"].as_str()).is_some_and(|c| c != "unknown");
    Ok(Info { said, sound: streams.iter().find(|s| s["codec_type"] == "audio").map_or(0, |s| s["channels"].as_u64().unwrap_or(2)), asset: found })
}

pub fn probe(path: &Path) -> Result<Asset> { Ok(inspect(path)?.asset) }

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

/// What makes a file's colours right: ones that don't say are taken as others take them.
fn colors(info: &Info) -> &'static str { if info.said || info.asset.height < 720 { "" } else { ":in_color_matrix=bt709" } }

/// How large to read a file: as large as it will be drawn, and no larger than it is.
fn size_for(place: [f64; 4], zoom: f64, a: &Asset) -> (usize, usize) {
    let (w, h) = (a.width.max(1) as f64, a.height.max(1) as f64);
    let share = (place[2] * zoom / w).min(1.0);
    ((w * share).round().max(1.0) as usize, (h * share).round().max(1.0) as usize)
}

/// One picture from a file.
fn picture(info: &Info, at: f64, (width, height): (usize, usize)) -> Result<Picture> {
    let mut trouble = None;
    // The very end of a file has no frame of its own, so step back until there is one.
    for back in [0.0, 0.05, 0.2, 0.6] {
        let mut command = ffmpeg()?;
        if info.asset.kind != Kind::Image { command.args(["-ss", &format!("{:.4}", (at - back).max(0.0))]); }
        command.arg("-i").arg(&info.asset.path).args(["-vf", &format!("scale={width}:{height}:flags=bicubic{},format=rgba", colors(info)), "-frames:v", "1", "-f", "rawvideo", "-"]);
        match output(&mut command) {
            Ok(data) if data.len() == width * height * 4 => return Ok(Picture { width, height, data: Arc::new(data) }),
            Ok(_) => {}
            Err(error) => trouble = Some(error),
        }
    }
    Err(trouble.unwrap_or_else(|| anyhow::anyhow!("{} has no picture at {at:.2}", info.asset.name)))
}

fn design(path: &Path) -> Result<Picture> {
    let mut decoder = png::Decoder::new(BufReader::new(fs::File::open(path)?));
    decoder.set_transformations(png::Transformations::ALPHA | png::Transformations::STRIP_16 | png::Transformations::EXPAND);
    let mut reader = decoder.read_info()?;
    let mut data = vec![0; reader.output_buffer_size().context("a design's picture is too large")?];
    let info = reader.next_frame(&mut data)?;
    data.truncate(info.buffer_size());
    if info.color_type == png::ColorType::GrayscaleAlpha { data = data.chunks_exact(2).flat_map(|p| [p[0], p[0], p[0], p[1]]).collect(); }
    Ok(Picture { width: info.width as usize, height: info.height as usize, data: Arc::new(data) })
}

fn known<'a>(all: &'a mut HashMap<String, Info>, assets: &[Asset], id: &str) -> Result<&'a Info> {
    if !all.contains_key(id) { all.insert(id.into(), inspect(&assets.iter().find(|a| a.id == id).context("a file is not in the library")?.path)?); }
    Ok(&all[id])
}

/// One finished frame of the film, as a JPEG 1280 pixels long at most.
pub fn film_frame(film: &Film, assets: &[Asset], at: f64, designs: &[PathBuf]) -> Result<Vec<u8>> {
    let scale = 1280.0 / film.width.max(film.height) as f64;
    let (width, height) = ((film.width as f64 * scale).round() as usize, (film.height as f64 * scale).round() as usize);
    let mut files = HashMap::new();
    let mut all = vec![];
    for s in plan::shown(film, assets, at, width as f64, height as f64) {
        let info = known(&mut files, assets, &s.asset)?;
        let one = picture(info, s.at, size_for(s.place, 1.0, &info.asset))?;
        all.push((s, one));
    }
    let designs = designs.iter().map(|p| design(p)).collect::<Result<Vec<_>>>()?;
    let frame = compose(&all, &designs, width, height, &mut Tables::default());
    let mut child = ffmpeg()?.args(["-f", "rawvideo", "-pix_fmt", "rgba", "-s", &format!("{width}x{height}"), "-i", "pipe:0", "-c:v", "mjpeg", "-q:v", "3", "-f", "image2pipe", "-"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut to = child.stdin.take().unwrap();
    let writing = std::thread::spawn(move || to.write_all(&frame));
    let done = child.wait_with_output()?;
    writing.join().ok().context("the picture was lost")??;
    ensure!(done.status.success() && !done.stdout.is_empty(), "can't make the picture");
    Ok(done.stdout)
}

/// Reads a video's frames in order, one for each frame of the film. It works ahead a little, in its own thread.
struct Reel { frames: mpsc::Receiver<Picture>, now: Option<Picture>, child: Child, reading: Option<JoinHandle<()>>, name: String }
impl Reel {
    fn open(info: &Info, from: f64, speed: f64, (width, height): (usize, usize)) -> Result<Self> {
        // The frame on show at `from` may have started a moment before it.
        let early = from.min(0.2);
        let mut child = ffmpeg()?.args(["-ss", &format!("{:.4}", from - early)]).arg("-i").arg(&info.asset.path)
            .args(["-map", "0:v:0", "-vf", &format!("setpts=(PTS-{early:.4}/TB)/{speed},fps={FPS}:start_time=0,scale={width}:{height}:flags=bicubic{},format=rgba", colors(info)), "-f", "rawvideo", "-"])
            .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        let mut out = child.stdout.take().unwrap();
        let (give, frames) = mpsc::sync_channel(4);
        let reading = std::thread::spawn(move || loop {
            let mut data = vec![0; width * height * 4];
            if out.read_exact(&mut data).is_err() || give.send(Picture { width, height, data: Arc::new(data) }).is_err() { return }
        });
        Ok(Self { frames, now: None, child, reading: Some(reading), name: info.asset.name.clone() })
    }
    /// The next frame. The last one stays when there are no more.
    fn next(&mut self) -> Result<Picture> {
        if let Ok(new) = self.frames.recv() { self.now = Some(new); }
        self.now.clone().with_context(|| format!("{} can't be read there", self.name))
    }
}
impl Drop for Reel {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        // Letting go of the frames first frees a thread that waits to give one.
        self.frames = mpsc::channel().1;
        if let Some(t) = self.reading.take() { let _ = t.join(); }
    }
}

/// The graphics card's encoder if it works here, or else the ordinary one.
fn encoder(quality: Quality) -> Vec<String> {
    static FOUND: OnceLock<bool> = OnceLock::new();
    let card = *FOUND.get_or_init(|| ffmpeg().is_ok_and(|mut c| c.args(["-f", "lavfi", "-i", "color=s=256x256:d=0.1", "-c:v", "h264_nvenc", "-f", "null", "-"]).status().is_ok_and(|s| s.success())));
    let level = match quality { Quality::Small => 27, Quality::High => 19, Quality::Best => 14 }.to_string();
    let args: [&str; 8] = if card { ["-c:v", "h264_nvenc", "-preset", "p5", "-b:v", "0", "-cq", &level] } else { ["-c:v", "libx264", "-preset", "medium", "-tune", "film", "-crf", &level] };
    args.map(String::from).to_vec()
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

/// Write the film with its mixed sound. `progress` gets 0 to 1; set `stop` to cancel.
pub fn export(film: &Film, assets: &[Asset], designs: Vec<Drawn>, mixed: &Path, how: &How, to: &Path, stop: &AtomicBool, progress: impl Fn(f64)) -> Result<()> {
    ensure!(!film.clips.is_empty(), "the film is empty");
    let (width, height) = (how.width as usize, how.height as usize);
    let count = ((film.length() * FPS).round() as usize).max(1);
    let mut child = ffmpeg()?.args(["-f", "rawvideo", "-pix_fmt", "rgba", "-s", &format!("{width}x{height}"), "-r", &FPS.to_string(), "-i", "pipe:0"]).arg("-i").arg(mixed)
        .args(["-map", "0:v", "-map", "1:a", "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"])
        .args(encoder(how.quality)).args(["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-y"]).arg(to).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn()?;
    let mut errors = child.stderr.take().unwrap();
    let said = std::thread::spawn(move || { let mut text = String::new(); let _ = errors.read_to_string(&mut text); text });
    let mut into = child.stdin.take().unwrap();
    let (give, frames) = mpsc::sync_channel::<Vec<u8>>(3);
    let writing = std::thread::spawn(move || { for frame in frames { if into.write_all(&frame).is_err() { return } } });
    let result = (|| -> Result<()> {
        let (mut files, mut reels, mut stills, mut tables) = (HashMap::new(), HashMap::<String, Reel>::new(), HashMap::<String, Picture>::new(), Tables::default());
        let mut last: Option<(PathBuf, Picture)> = None;
        for n in 0..count {
            if stop.load(Ordering::Relaxed) { bail!("cancelled"); }
            let at = n as f64 / FPS;
            let all = plan::shown(film, assets, at, width as f64, height as f64);
            reels.retain(|of, _| all.iter().any(|s| &s.of == of));
            let mut pictures = vec![];
            for s in all {
                let info = known(&mut files, assets, &s.asset)?;
                let clip = film.clips.iter().find(|c| c.id == s.of);
                // One that comes closer is read as large as it will get.
                let closer = clip.and_then(|c| c.to.map(|to| (to.zoom.max(c.zoom) / plan::view(c, 0.0).0).max(1.0))).unwrap_or(1.0);
                let one = if info.asset.kind == Kind::Image {
                    if !stills.contains_key(&s.of) { stills.insert(s.of.clone(), picture(info, 0.0, size_for(s.place, closer, &info.asset))?); }
                    stills[&s.of].clone()
                } else {
                    if !reels.contains_key(&s.of) { reels.insert(s.of.clone(), Reel::open(info, s.at, clip.map_or(1.0, |c| c.speed), size_for(s.place, closer, &info.asset))?); }
                    reels.get_mut(&s.of).unwrap().next()?
                };
                pictures.push((s, one));
            }
            stills.retain(|of, _| pictures.iter().any(|(s, _)| &s.of == of));
            let mut over = vec![];
            for path in designs.iter().filter_map(|d| d.at(at)) {
                let one = match &last { Some((known, one)) if known == path => one.clone(), _ => design(path)? };
                last = Some((path.to_path_buf(), one.clone()));
                over.push(one);
            }
            // It only stops taking frames when ffmpeg has gone; what it said comes below.
            if give.send(compose(&pictures, &over, width, height, &mut tables)).is_err() { break }
            if n % 10 == 0 { progress(n as f64 / count as f64); }
        }
        Ok(())
    })();
    drop(give);
    if result.is_err() { let _ = child.kill(); }
    let _ = writing.join();
    let done = child.wait()?;
    let said = said.join().unwrap_or_default();
    result?;
    ensure!(done.success(), "ffmpeg: {}", said.trim().lines().last().unwrap_or("failed"));
    Ok(())
}

/// Write a stretch of a file's sound as 48 kHz stereo, 16 bits. Nothing is written if it has none.
pub fn sound(path: &Path, start: f64, seconds: f64, speed: f64, to: &Path) -> Result<()> {
    let channels = inspect(path)?.sound;
    if channels == 0 { return Ok(()); }
    // ffmpeg would make one channel quieter when it becomes two. Players don't.
    let stereo = if channels == 1 { "pan=stereo|c0=c0|c1=c0" } else { "aformat=channel_layouts=stereo" };
    // One step can halve or double it.
    let (mut left, mut steps) = (speed, String::new());
    while !(0.5..=2.0).contains(&left) { let step = if left > 1.0 { 2.0 } else { 0.5 }; steps += &format!(",atempo={step}"); left /= step; }
    if left != 1.0 { steps += &format!(",atempo={left}"); }
    output(ffmpeg()?.args(["-ss", &format!("{start:.5}"), "-t", &format!("{:.5}", seconds * speed)]).arg("-i").arg(path)
        // Sound that starts later than the picture keeps its place.
        .args(["-map", "0:a:0", "-af", &format!("aresample=48000:async=1:first_pts=0,{stereo}{steps}"), "-t", &format!("{seconds:.5}"), "-f", "s16le", "-y"]).arg(to)).map(|_| ())
}

/// See a video as 64 by 36 pixels (blue, green, red, nothing), thirty times a second.
pub fn small(path: &Path, mut see: impl FnMut(f64, &[u8]) -> bool) -> Result<()> {
    let mut child = ffmpeg()?.arg("-i").arg(path).args(["-map", "0:v:0", "-vf", &format!("fps={FPS},scale=64:36:flags=area,format=bgra"), "-f", "rawvideo", "-"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
    let mut out = BufReader::with_capacity(1 << 18, child.stdout.take().unwrap());
    let mut frame = vec![0; 64 * 36 * 4];
    let mut n = 0;
    while out.read_exact(&mut frame).is_ok() {
        if !see(n as f64 / FPS, &frame) { let _ = child.kill(); let _ = child.wait(); return Ok(()); }
        n += 1;
    }
    ensure!(child.wait()?.success() && n > 0, "it can't be read to the end");
    Ok(())
}

/// Make a silent video from pictures, one per frame.
pub fn encode(frames: &[PathBuf], width: u32, height: u32, to: &Path, stop: &AtomicBool) -> Result<()> {
    let work = tempfile::tempdir()?;
    let mut command = ffmpeg()?;
    command.args(["-framerate", &FPS.to_string()]).arg("-i").arg(number(frames, &work.path().join("f"))?)
        .args(["-vf", &format!("scale={width}:{height}:force_original_aspect_ratio=increase:out_color_matrix=bt709:out_range=tv,crop={width}:{height},setsar=1,format=yuv420p"), "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"]).args(encoder(Quality::High)).args(["-movflags", "+faststart", "-y"]).arg(to);
    watch(command, frames.len() as f64 / FPS, stop, |_| ())
}
