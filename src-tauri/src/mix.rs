//! All of a film's sound, mixed into one file. The window plays it, and exports use it, so what the user
//! hears is what they get.

use crate::{media::{self, plan}, store::{Asset, Film, JoinKind, Kind}};
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write}, path::{Path, PathBuf}, sync::{Mutex, atomic::{AtomicBool, Ordering::Relaxed}}};

pub const RATE: usize = 48_000;
/// Loudness is worked out for steps this long.
const STEP: usize = RATE / 50;
/// Cuts get a fade too short to hear, so they don't click.
const SOFT: f64 = 0.004;

/// A stretch of a file's sound, and where it goes.
#[derive(Clone, Debug, Serialize)]
struct Piece {
    path: PathBuf, version: u32, start: f64, seconds: f64, speed: f64,
    at: f64, volume: f64, fade_in: f64, fade_out: f64,
    /// How far it drops when something that doesn't make room is heard. `None` never drops.
    duck: Option<f64>,
}

/// Whether playing the clips one after another isn't enough.
pub fn needed(film: &Film) -> bool {
    !film.sounds.is_empty() || film.layers.iter().any(|l| l.volume > 0.0) || film.clips.iter().any(|c| c.volume != 1.0 || c.speed != 1.0 || c.join.is_some() || c.fade_out > 0.0)
}

fn pieces(film: &Film, assets: &[Asset]) -> Vec<Piece> {
    let find = |id: &str| assets.iter().find(|a| a.id == id).filter(|a| matches!(a.kind, Kind::Video | Kind::Audio));
    let (mut out, mut from) = (vec![], 0.0);
    for (i, c) in film.clips.iter().enumerate() {
        let (at, length) = (from, c.length());
        from += length;
        let Some(a) = find(&c.asset).filter(|_| c.volume > 0.0) else { continue };
        let fade_in = match plan::join(film, i) { Some((JoinKind::Dissolve, s)) => s, Some((JoinKind::Black, s)) => if i == 0 { s } else { s / 2.0 }, None => SOFT };
        let (mut tail, mut fade_out) = (0.0, c.fade_out.min(length).max(SOFT));
        match plan::join(film, i + 1) {
            Some((JoinKind::Dissolve, s)) => { tail = s.min((a.duration - c.end).max(0.0) / c.speed); fade_out = tail.max(SOFT); }
            Some((JoinKind::Black, s)) => fade_out = fade_out.max(s / 2.0),
            None => {}
        }
        out.push(Piece { path: a.path.clone(), version: a.version, start: c.start, seconds: length + tail, speed: c.speed, at, volume: c.volume, fade_in, fade_out, duck: None });
    }
    for l in film.layers.iter().filter(|l| l.volume > 0.0) {
        if let Some(a) = find(&l.asset) { out.push(Piece { path: a.path.clone(), version: a.version, start: l.start, seconds: l.duration, speed: 1.0, at: l.at, volume: l.volume, fade_in: l.fade.max(SOFT), fade_out: l.fade.max(SOFT), duck: None }); }
    }
    for s in &film.sounds {
        // One that is longer than the film ends with it, and still fades.
        let seconds = (s.end - s.start).min(from - s.at);
        if seconds <= 0.0 || s.volume == 0.0 { continue }
        if let Some(a) = find(&s.asset) { out.push(Piece { path: a.path.clone(), version: a.version, start: s.start, seconds, speed: 1.0, at: s.at, volume: s.volume, fade_in: s.fade_in.max(SOFT), fade_out: s.fade_out.max(SOFT), duck: (s.duck < 1.0).then_some(s.duck) }); }
    }
    out
}

fn sample(bytes: [u8; 2]) -> f32 { i16::from_le_bytes(bytes) as f32 / 32768.0 }

fn name(of: &impl Serialize) -> Result<String> {
    Ok(Sha256::digest(serde_json::to_vec(of)?).iter().take(12).map(|b| format!("{b:02x}")).collect())
}

/// When a file last changed and how long it is, so a new recording under an old name is noticed.
pub fn stamp(path: &Path) -> (u128, u64) {
    fs::metadata(path).map(|m| (m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis()), m.len())).unwrap_or_default()
}

/// A whole file's sound, for one reader. It can be large, so it goes when that one is done.
struct Once(PathBuf);
impl Once { fn new(cache: &Path, path: &Path, seconds: f64) -> Result<Self> { let raw = Self(cache.join(crate::store::new_id("once"))); fs::write(&raw.0, [])?; media::sound(path, 0.0, seconds, 1.0, &raw.0)?; Ok(raw) } }
impl Drop for Once { fn drop(&mut self) { let _ = fs::remove_file(&self.0); } }

/// The sound of a stretch of a file as 48 kHz stereo, 16 bits, kept for next time. Empty if there is none.
fn decoded(cache: &Path, path: &Path, version: u32, start: f64, seconds: f64, speed: f64) -> Result<PathBuf> {
    let file = cache.join(format!("{}.pcm", name(&(path, version, stamp(path), start, seconds, speed))?));
    if !file.exists() {
        let part = file.with_extension(crate::store::new_id("part"));
        fs::write(&part, [])?;
        media::sound(path, start, seconds, speed, &part).inspect_err(|_| { let _ = fs::remove_file(&part); })?;
        fs::rename(part, &file)?;
    }
    Ok(file)
}

struct Reading { piece: Piece, file: Option<BufReader<fs::File>>, first: usize, length: usize, done: usize }
impl Reading {
    /// Add this piece to a block of the film that starts at sample `from`.
    fn add(&mut self, block: &mut [[f32; 2]], from: usize) -> Result<()> {
        let to = from + block.len();
        if self.first >= to || self.first + self.length <= from { return Ok(()); }
        let begin = self.first.max(from);
        let count = (self.first + self.length).min(to) - begin;
        let mut raw = vec![0; count * 4];
        let mut got = 0;
        if let Some(file) = &mut self.file {
            let here = begin - self.first;
            if here != self.done { file.seek(SeekFrom::Start(here as u64 * 4))?; }
            while got < raw.len() { let n = file.read(&mut raw[got..])?; if n == 0 { break } got += n; }
            self.done = here + got / 4;
        }
        let (volume, fade_in, fade_out) = (self.piece.volume as f32, (self.piece.fade_in * RATE as f64) as f32, (self.piece.fade_out * RATE as f64) as f32);
        for (i, frame) in raw[..got / 4 * 4].as_chunks::<4>().0.iter().enumerate() {
            let here = (begin - self.first + i) as f32;
            // Two that cross stay as loud as one.
            let curve = |p: f32| if p >= 1.0 { 1.0 } else { (p.max(0.0) * std::f32::consts::FRAC_PI_2).sin() };
            let gain = volume * curve(here / fade_in) * curve((self.length as f32 - here) / fade_out);
            let out = &mut block[begin - from + i];
            out[0] += gain * sample([frame[0], frame[1]]);
            out[1] += gain * sample([frame[2], frame[3]]);
        }
        Ok(())
    }
}

/// Where the film's own sound is loud enough that music should make room, for each step: 0 no, 1 fully.
fn room(levels: &[f32]) -> Vec<f32> {
    let mut sorted: Vec<f32> = levels.iter().copied().filter(|l| *l > 1e-4).collect();
    sorted.sort_by(f32::total_cmp);
    let Some(loud) = sorted.get(sorted.len() * 95 / 100) else { return vec![0.0; levels.len()] };
    // Well above the hiss, and not far below the loudest parts.
    let enough = (loud * 0.1).max(0.006);
    // Start going down a little before, and wait for a pause before coming back up.
    let (before, after) = (15, 30);
    let mut want = vec![0.0_f32; levels.len()];
    for (i, _) in levels.iter().enumerate().filter(|(_, l)| **l > enough) { want[i.saturating_sub(before)..(i + after).min(levels.len())].fill(1.0); }
    let mut now = want.first().copied().unwrap_or(0.0);
    for w in &mut want { now = if *w > now { (now + 1.0 / 12.0).min(1.0) } else if *w < now { (now - 1.0 / 35.0).max(0.0) } else { now }; *w = now; }
    want
}

/// Bends the loudest peaks over instead of cutting them off.
fn hold(x: f32) -> f32 { const KNEE: f32 = 0.8; if x.abs() <= KNEE { x } else { x.signum() * (KNEE + (0.985 - KNEE) * ((x.abs() - KNEE) / (0.985 - KNEE)).tanh()) } }

static TURN: Mutex<()> = Mutex::new(());

/// Mix the film, and return the file and how loud it is in LUFS. `loudness` turns all of it up or down to that.
pub fn mix(film: &Film, assets: &[Asset], cache: &Path, loudness: Option<f64>, stop: &AtomicBool) -> Result<(PathBuf, f64)> {
    let list = pieces(film, assets);
    let length = (film.length() * RATE as f64).round() as usize;
    fs::create_dir_all(cache)?;
    let stamps: Vec<_> = list.iter().map(|p| stamp(&p.path)).collect();
    let named = |loudness: Option<f64>| Ok::<_, anyhow::Error>(cache.join(format!("{}.wav", name(&(&list, &stamps, length, loudness))?)));
    // The window may be playing the plain one while this makes a louder one.
    let (file, plain) = (named(loudness)?, named(None)?);
    let said = file.with_extension("lufs");
    let known = || fs::read_to_string(&said).ok().and_then(|t| t.parse().ok()).filter(|_| file.exists());
    if let Some(l) = known() { return Ok((file, l)); }
    // One at a time, or two could tidy up each other's files.
    let _turn = crate::app::lock(&TURN);
    if let Some(l) = known() { return Ok((file, l)); }
    let mut used = HashSet::from([file.clone(), said.clone(), plain]);
    let mut reading = vec![];
    for piece in list {
        if stop.load(Relaxed) { bail!("cancelled"); }
        let from = decoded(cache, &piece.path, piece.version, piece.start, piece.seconds, piece.speed).with_context(|| format!("the sound of {}", piece.path.display()))?;
        let has = fs::metadata(&from)?.len() > 0;
        let open = if has { Some(BufReader::with_capacity(1 << 18, fs::File::open(&from)?)) } else { None };
        used.insert(from);
        reading.push(Reading { first: (piece.at * RATE as f64).round() as usize, length: (piece.seconds * RATE as f64).round() as usize, file: open, piece, done: 0 });
    }
    let block = STEP * 50;
    // What keeps its level: clips, layers, voice-overs and effects.
    let steady = |reading: &mut Vec<Reading>, from: usize, size: usize| -> Result<Vec<[f32; 2]>> {
        let mut out = vec![[0.0; 2]; size];
        for r in reading.iter_mut().filter(|r| r.piece.duck.is_none()) { r.add(&mut out, from)?; }
        Ok(out)
    };
    let mut levels = vec![];
    if reading.iter().any(|r| r.piece.duck.is_some()) { for from in (0..length).step_by(block) { levels.extend(steady(&mut reading, from, block.min(length - from))?.chunks(STEP).map(rms)); } }
    let room = room(&levels);
    let part = file.with_extension("part");
    let mut run = |gain: f32, write: bool| -> Result<f64> {
        let mut out = if write { Some(BufWriter::new(fs::File::create(&part)?)) } else { None };
        if let Some(out) = &mut out { out.write_all(&header(length))?; }
        let mut meter = Meter::default();
        for from in (0..length).step_by(block) {
            if stop.load(Relaxed) { bail!("cancelled"); }
            let size = block.min(length - from);
            let mut all = steady(&mut reading, from, size)?;
            // Each sound makes room by its own amount.
            for r in reading.iter_mut().filter(|r| r.piece.duck.is_some()) {
                let mut one = vec![[0.0; 2]; size];
                r.add(&mut one, from)?;
                let duck = r.piece.duck.unwrap() as f32;
                for (i, (sum, x)) in all.iter_mut().zip(&one).enumerate() {
                    let (n, share) = ((from + i) / STEP, ((from + i) % STEP) as f32 / STEP as f32);
                    let (a, b) = (room[n], *room.get(n + 1).unwrap_or(&room[n]));
                    let gain = 1.0 - (1.0 - duck) * (a + (b - a) * share);
                    sum[0] += x[0] * gain; sum[1] += x[1] * gain;
                }
            }
            let mut bytes = Vec::with_capacity(size * 4);
            for frame in &mut all { for x in frame.iter_mut() { *x = hold(*x * gain); bytes.extend(((*x * 32767.0).round() as i16).to_le_bytes()); } }
            meter.hear(&all);
            if let Some(out) = &mut out { out.write_all(&bytes)?; }
        }
        if let Some(mut out) = out { out.flush()?; }
        Ok(meter.lufs())
    };
    let loud = match loudness {
        Some(want) => {
            let mut now = run(1.0, false)?;
            let mut gain = 1.0;
            // Holding the peaks takes some loudness away, so aim twice.
            for _ in 0..2 { if now > -60.0 { gain = (gain * 10f64.powf((want - now) / 20.0)).min(16.0); now = run(gain as f32, false)?; } }
            run(gain as f32, true)?
        }
        None => run(1.0, true)?,
    };
    fs::rename(&part, &file)?;
    fs::write(&said, loud.to_string())?;
    drop(reading);
    // Sound takes a lot of room: about 12 MB a minute. Keep what this film uses, and a little of what was used before.
    let mut old: Vec<_> = fs::read_dir(cache)?.flatten().filter(|e| !used.contains(&e.path()) && e.path().extension().is_some_and(|x| x == "wav" || x == "pcm"))
        .filter_map(|e| { let m = e.metadata().ok()?; Some((m.modified().ok()?, m.len(), e.path())) }).collect();
    old.sort_by(|a, b| b.0.cmp(&a.0));
    // The newest film may be what the window plays now, if it was changed during this.
    if let Some(n) = old.iter().position(|o| o.2.extension().is_some_and(|x| x == "wav")) { old.remove(n); }
    let mut size = 0;
    for (_, bytes, path) in old { size += bytes; if size > 300 << 20 { let _ = fs::remove_file(path.with_extension("lufs")); let _ = fs::remove_file(path); } }
    Ok((file, loud))
}

fn header(frames: usize) -> Vec<u8> {
    let bytes = (frames * 4) as u32;
    let mut h = b"RIFF".to_vec();
    h.extend((36 + bytes).to_le_bytes());
    h.extend(b"WAVEfmt \x10\0\0\0\x01\0\x02\0");
    h.extend((RATE as u32).to_le_bytes());
    h.extend((RATE as u32 * 4).to_le_bytes());
    h.extend(b"\x04\0\x10\0data");
    h.extend(bytes.to_le_bytes());
    h
}

fn rms(frames: &[[f32; 2]]) -> f32 { (frames.iter().map(|f| f[0] * f[0] + f[1] * f[1]).sum::<f32>() / (2 * frames.len().max(1)) as f32).sqrt() }

/// Loudness as broadcasters measure it (ITU-R BS.1770, with both gates).
#[derive(Default)]
struct Meter { state: [[f64; 4]; 2], sum: f64, count: usize, tenths: Vec<f64> }
impl Meter {
    fn hear(&mut self, frames: &[[f32; 2]]) {
        for frame in frames {
            for (x, s) in frame.iter().zip(&mut self.state) {
                // The two filters of the standard, at 48 kHz.
                let a = *x as f64 + 1.69065929318241 * s[0] - 0.73248077421585 * s[1];
                let b = 1.53512485958697 * a - 2.69169618940638 * s[0] + 1.19839281085285 * s[1];
                (s[1], s[0]) = (s[0], a);
                let c = b + 1.99004745483398 * s[2] - 0.99007225036621 * s[3];
                let d = c - 2.0 * s[2] + s[3];
                (s[3], s[2]) = (s[2], c);
                self.sum += d * d;
            }
            self.count += 1;
            if self.count == RATE / 10 { self.tenths.push(self.sum / self.count as f64); (self.sum, self.count) = (0.0, 0); }
        }
    }
    fn lufs(&self) -> f64 {
        let loud = |p: f64| -0.691 + 10.0 * p.max(1e-12).log10();
        let blocks: Vec<f64> = self.tenths.windows(4).map(|w| w.iter().sum::<f64>() / 4.0).collect();
        let mean = |over: f64| { let some: Vec<f64> = blocks.iter().copied().filter(|b| loud(*b) > over).collect(); (!some.is_empty()).then(|| some.iter().sum::<f64>() / some.len() as f64) };
        let Some(first) = mean(-70.0) else { return -120.0 };
        mean((loud(first) - 10.0).max(-70.0)).map_or(-120.0, loud)
    }
}

/// What can be told about a sound without hearing it.
#[derive(Clone, Serialize, Deserialize)]
pub struct Heard { pub lufs: f64, pub peak_db: f64, /** In dB, fifty for each second. */ pub levels: Vec<f32> }

fn db(x: f32) -> f32 { (20.0 * x.max(1e-6).log10() * 10.0).round() / 10.0 }

/// Listen to a whole file, or to a mix.
pub fn listen(path: &Path, version: u32, seconds: f64, cache: &Path) -> Result<Option<Heard>> {
    fs::create_dir_all(cache)?;
    let file = cache.join(format!("{}.heard", name(&(path, version, stamp(path)))?));
    if let Ok(known) = fs::read(&file) { return Ok(serde_json::from_slice(&known)?); }
    let raw = Once::new(cache, path, seconds)?;
    let mut from = BufReader::with_capacity(1 << 18, fs::File::open(&raw.0)?);
    let (mut meter, mut peak, mut levels, mut bytes) = (Meter::default(), 0.0_f32, vec![], vec![0; STEP * 4]);
    loop {
        let mut got = 0;
        while got < bytes.len() { let n = from.read(&mut bytes[got..])?; if n == 0 { break } got += n; }
        if got < 4 { break }
        let frames: Vec<[f32; 2]> = bytes[..got / 4 * 4].as_chunks::<4>().0.iter().map(|b| [sample([b[0], b[1]]), sample([b[2], b[3]])]).collect();
        peak = frames.iter().flatten().fold(peak, |p, x| p.max(x.abs()));
        meter.hear(&frames);
        levels.push(db(rms(&frames)));
    }
    let heard = (!levels.is_empty()).then(|| Heard { lufs: (meter.lufs() * 10.0).round() / 10.0, peak_db: (db(peak) as f64 * 10.0).round() / 10.0, levels });
    fs::write(file, serde_json::to_vec(&heard)?)?;
    Ok(heard)
}

impl Heard {
    /// Stretches quieter than `under` dB that last at least `least` seconds.
    pub fn silences(&self, under: f32, least: f64) -> Vec<(f64, f64)> {
        let (mut out, mut from) = (vec![], None);
        for (i, l) in self.levels.iter().chain([&0.0]).enumerate() {
            match (from, *l < under && i < self.levels.len()) {
                (None, true) => from = Some(i),
                (Some(f), false) => { if (i - f) as f64 / 50.0 >= least { out.push((f as f64 / 50.0, i as f64 / 50.0)); } from = None; }
                _ => {}
            }
        }
        out
    }
    /// The level that separates sound from the room it was recorded in.
    pub fn floor(&self) -> f32 {
        let mut all = self.levels.clone();
        all.sort_by(f32::total_cmp);
        let at = |share: usize| all[(all.len() - 1) * share / 100];
        (at(10) + 8.0).min(at(90) - 14.0).clamp(-60.0, -30.0)
    }
    pub fn drawn(&self, from: f64, to: f64, most: usize) -> Vec<i32> {
        let cut = &self.levels[((from * 50.0) as usize).min(self.levels.len())..((to * 50.0).ceil() as usize).min(self.levels.len())];
        cut.chunks(cut.len().div_ceil(most).max(1)).map(|c| c.iter().copied().fold(-120.0, f32::max).round() as i32).collect()
    }
}

/// A clip's sound for transcribing: 16 kHz, one channel.
pub fn for_speech(path: &Path, seconds: f64, cache: &Path) -> Result<Vec<f32>> {
    fs::create_dir_all(cache)?;
    let raw = Once::new(cache, path, seconds)?;
    let mut from = BufReader::with_capacity(1 << 18, fs::File::open(&raw.0)?);
    let (mut out, mut bytes) = (vec![], [0; 12]);
    while from.read_exact(&mut bytes).is_ok() {
        // Three steps become one; averaging them keeps the highest sounds from folding back.
        out.push(bytes.as_chunks::<2>().0.iter().map(|b| sample(*b)).sum::<f32>() / 6.0);
    }
    Ok(out)
}

/// The pauses in a clip's sound, however short, as `for_speech` gives it.
pub fn quiet(sound: &[f32]) -> Vec<(f64, f64)> {
    let heard = Heard { lufs: 0.0, peak_db: 0.0, levels: sound.chunks(320).map(|c| db((c.iter().map(|x| x * x).sum::<f32>() / c.len() as f32).sqrt())).collect() };
    heard.silences(heard.floor(), 0.05)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn tone(seconds: usize, volume: f32) -> Vec<[f32; 2]> { (0..seconds * RATE).map(|i| [volume * (i as f32 * 997.0 * std::f32::consts::TAU / RATE as f32).sin(); 2]).collect() }

    #[test]
    fn loudness_matches_the_standard() {
        // A 997 Hz tone at full scale on one channel is -3.01 LUFS; on both, 0.
        let mut m = Meter::default();
        m.hear(&tone(5, 0.1));
        assert!((m.lufs() + 20.0).abs() < 0.1, "{}", m.lufs());
        assert_eq!(Meter::default().lufs(), -120.0);
    }

    #[test]
    fn music_makes_room_for_speech_and_comes_back() {
        let mut levels = vec![0.0005; 500];
        levels[200..300].fill(0.1);
        let r = room(&levels);
        assert_eq!((r[100], r[200], r[299], r[400]), (0.0, 1.0, 1.0, 0.0));
        assert!(r.windows(2).all(|w| (w[0] - w[1]).abs() < 0.1), "no jumps");
        assert!(room(&[0.0; 50]).iter().all(|x| *x == 0.0));
    }

    #[test]
    fn silences_are_found() {
        let mut levels = vec![-20.0; 100];
        levels[50..90].fill(-70.0);
        let h = Heard { lufs: 0.0, peak_db: 0.0, levels };
        assert_eq!(h.silences(-50.0, 0.5), [(1.0, 1.8)]);
        assert!(h.silences(-50.0, 1.0).is_empty());
        assert_eq!(h.drawn(0.0, 2.0, 4).len(), 4);
    }
}
