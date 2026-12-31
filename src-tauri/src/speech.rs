//! Turns speech into words with times, on this computer. Nothing that is said leaves it.

use crate::{app::{App, home, lock}, mix, store::{Asset, Data, Film, Kind, Line}, tools};
use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, io::{BufRead, BufReader, Read}, path::{Path, PathBuf}, process::{Command, Stdio}, sync::Arc};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Word { pub start: f64, pub end: f64, pub text: String }
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Speech { pub language: String, pub words: Vec<Word> }

#[derive(Clone, Debug, Default, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Hearing { #[default] None, Running { step: String, progress: f64 }, Failed { reason: String } }

fn file(asset: &Asset) -> PathBuf { let (changed, size) = mix::stamp(&asset.path); home().join("speech").join(format!("{}-{changed:x}-{size:x}.json", asset.id)) }
/// What is said in a file, if it has been transcribed.
pub fn known(asset: &Asset) -> Option<Speech> { serde_json::from_slice(&fs::read(file(asset)).ok()?).ok() }

/// The clips and layers that are heard in a film. Placed sounds are mostly music, so a voice-over has to be named.
pub fn heard(film: &Film, assets: &[Asset]) -> Vec<Asset> {
    let ids: Vec<&str> = film.clips.iter().filter(|c| c.volume > 0.0).map(|c| c.asset.as_str()).chain(film.layers.iter().filter(|l| l.volume > 0.0).map(|l| l.asset.as_str())).collect();
    assets.iter().filter(|a| matches!(a.kind, Kind::Video | Kind::Audio) && ids.contains(&a.id.as_str())).cloned().collect()
}

/// The clips that still have to be transcribed, as a reason to stop.
pub fn ready(film: &Film, assets: &[Asset]) -> Result<()> {
    let left: Vec<_> = heard(film, assets).into_iter().filter(|a| known(a).is_none()).map(|a| a.name).collect();
    ensure!(left.is_empty(), "not transcribed yet: {}. Call transcribe first", left.join(", "));
    Ok(())
}

/// What is said in the film, in film time. Files that haven't been transcribed are left out.
pub fn in_film(film: &Film, assets: &[Asset]) -> Vec<Word> {
    let speech: HashMap<_, _> = assets.iter().filter(|a| film.clips.iter().any(|c| c.asset == a.id) || film.layers.iter().any(|l| l.asset == a.id) || film.sounds.iter().any(|s| s.asset == a.id)).filter_map(|a| Some((a.id.clone(), known(a)?))).collect();
    spoken(film, &speech)
}
fn spoken(film: &Film, speech: &HashMap<String, Speech>) -> Vec<Word> {
    let mut out = vec![];
    let mut add = |asset: &str, start: f64, end: f64, speed: f64, at: f64| for w in speech.get(asset).into_iter().flat_map(|s| &s.words) {
        // A word that was cut through belongs to the side that has most of it.
        let middle = (w.start + w.end) / 2.0;
        if middle < start || middle >= end { continue }
        let place = |t: f64| at + (t.clamp(start, end) - start) / speed;
        out.push(Word { start: place(w.start), end: place(w.end), text: w.text.clone() });
    };
    let mut from = 0.0;
    for c in &film.clips { if c.volume > 0.0 { add(&c.asset, c.start, c.end, c.speed, from); } from += c.length(); }
    for l in film.layers.iter().filter(|l| l.volume > 0.0) { add(&l.asset, l.start, l.start + l.duration, 1.0, l.at); }
    for s in film.sounds.iter().filter(|s| s.volume > 0.0) { add(&s.asset, s.start, s.end, 1.0, s.at); }
    out.retain(|w| w.start < from);
    out.sort_by(|a, b| a.start.total_cmp(&b.start));
    out
}

/// Subtitles can come as lines, as a file's text, or from what is said in the film as it is now.
pub fn fill_lines(edit: &mut Value, data: &Data) -> Result<()> {
    let fields = edit.as_object_mut().context("those arguments don't fit")?;
    let srt = fields.remove("srt");
    let speech = fields.remove("from_speech").is_some_and(|v| v == true);
    ensure!([srt.is_some(), speech, fields.contains_key("lines")].iter().filter(|x| **x).count() == 1, "give one of lines, srt and from_speech");
    let found = if let Some(srt) = srt { from_srt(srt.as_str().context("srt is the text of the file")?)? } else if speech {
        ready(data.film()?, &data.assets)?;
        let found = lines(&in_film(data.film()?, &data.assets));
        ensure!(!found.is_empty(), "nobody speaks in the film");
        found
    } else { return Ok(()) };
    fields.insert("lines".into(), json!(found));
    Ok(())
}

/// Words as lines that are comfortable to read: two short rows at most, broken where the speaker pauses.
pub fn lines(words: &[Word]) -> Vec<Line> {
    let mut out: Vec<Line> = vec![];
    let mut open = false;
    for (i, w) in words.iter().enumerate() {
        let text = w.text.trim();
        if text.is_empty() { continue }
        let pause = i > 0 && w.start - words[i - 1].end > 0.7;
        match out.last_mut().filter(|l| open && !pause && l.text.chars().count() + text.chars().count() < 64 && w.end - l.start <= 5.5) {
            Some(line) => { line.text += " "; line.text += text; line.end = w.end; }
            None => out.push(Line { start: w.start, end: w.end, text: text.into() }),
        }
        let line = out.last().unwrap();
        let count = line.text.chars().count();
        open = !(text.ends_with(['.', '?', '!', '।', '。', '？', '！']) && count > 12 || text.ends_with([',', ';', ':', '،', '、']) && count > 42);
    }
    // Leave short ones up long enough to read, without touching the next.
    for i in 0..out.len() {
        let next = out.get(i + 1).map_or(f64::INFINITY, |l| l.start);
        let line = &mut out[i];
        line.end = line.end.max(line.start + 0.8).max(if next - line.end < 0.3 { next } else { line.end + 0.2 }).min(next).max(line.start + 0.05);
    }
    out
}

fn stamp(t: f64) -> String { let ms = (t * 1000.0).round() as u64; format!("{:02}:{:02}:{:02},{:03}", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000) }
pub fn to_srt(lines: &[Line]) -> String { lines.iter().enumerate().map(|(i, l)| format!("{}\n{} --> {}\n{}\n\n", i + 1, stamp(l.start), stamp(l.end), l.text)).collect() }
/// Reads SRT and WebVTT.
pub fn from_srt(text: &str) -> Result<Vec<Line>> {
    let time = |t: &str| -> Option<f64> { t.trim().split_whitespace().next()?.replace(',', ".").split(':').try_fold(0.0, |all, part| Some(all * 60.0 + part.parse::<f64>().ok()?)) };
    let mut out = vec![];
    for block in text.replace('\r', "").split("\n\n") {
        let mut rows = block.lines().skip_while(|l| !l.contains("-->"));
        let Some((from, to)) = rows.next().and_then(|r| r.split_once("-->")) else { continue };
        let (start, end) = (time(from).with_context(|| format!("can't read the time {from:?}"))?, time(to).with_context(|| format!("can't read the time {to:?}"))?);
        let mut inside = false;
        let words: String = rows.collect::<Vec<_>>().join(" ").chars().filter(|c| match c { '<' => { inside = true; false } '>' if inside => { inside = false; false } _ => !inside }).collect();
        if !words.trim().is_empty() { out.push(Line { start, end, text: words.trim().into() }); }
    }
    ensure!(!out.is_empty(), "there are no subtitles in that text");
    Ok(out)
}

impl App {
    /// Transcribe files that haven't been yet. Answers when it is done, or with how far it is after a while.
    pub async fn transcribe(self: &Arc<Self>, ids: Vec<String>, language: Option<String>, patient: bool) -> Result<Value> {
        if let Some(l) = &language { ensure!(l == "auto" || (2..=3).contains(&l.len()) && l.bytes().all(|b| b.is_ascii_lowercase()), "language is a short code such as en or hi"); }
        let all: Vec<Asset> = {
            let store = lock(&self.store);
            if ids.is_empty() { heard(store.data.film()?, &store.data.assets) } else { ids.iter().map(|id| store.data.asset(id).cloned()).collect::<Result<_>>()? }
        };
        ensure!(!all.is_empty(), "no clip in the film has sound; name the assets to transcribe");
        for a in &all { ensure!(matches!(a.kind, Kind::Video | Kind::Audio), "{} has no sound", a.name); }
        // Asking for another language means the first try was wrong.
        let wanted = language.clone().filter(|l| l != "auto");
        let left = || all.iter().filter(|a| known(a).is_none_or(|s| wanted.as_ref().is_some_and(|l| !s.language.is_empty() && *l != s.language))).cloned().collect::<Vec<_>>();
        let todo = left();
        {
            let mut now = lock(&self.hearing);
            if !todo.is_empty() && !matches!(*now, Hearing::Running { .. }) {
                *now = Hearing::Running { step: "Starting".into(), progress: 0.0 };
                let app = self.clone();
                self.deaf.store(false, std::sync::atomic::Ordering::Relaxed);
                std::thread::spawn(move || {
                    let say = |step: &str, progress: f64| *lock(&app.hearing) = Hearing::Running { step: step.into(), progress };
                    let result = todo.iter().enumerate().try_for_each(|(i, a)| write_down(&app, a, language.as_deref().unwrap_or("auto"), &app.cache.join("sound"), &|step, p| say(step, if step == HEARING { (i as f64 + p) / todo.len() as f64 } else { p })));
                    *lock(&app.hearing) = match result { Ok(()) => Hearing::None, Err(e) => Hearing::Failed { reason: format!("{e:#}") } };
                });
            }
        }
        if patient { crate::app::settled(|| matches!(*lock(&self.hearing), Hearing::Running { .. })).await; }
        // A voice-over looks like music from here, so say what wasn't listened to.
        let unheard: Vec<String> = if ids.is_empty() { let store = lock(&self.store); store.data.film()?.sounds.iter().filter(|s| s.volume > 0.0 && s.duck >= 1.0).filter_map(|s| store.data.asset(&s.asset).ok()).filter(|a| known(a).is_none()).map(|a| format!("{} ({})", a.name, a.id)).collect() } else { vec![] };
        let mut now = lock(&self.hearing);
        if let Hearing::Failed { reason } = &*now { let reason = reason.clone(); *now = Hearing::None; bail!("{reason}"); }
        if let Hearing::Running { .. } = &*now { return Ok(json!(*now)); }
        // Other files were being heard when this was asked.
        if !left().is_empty() { return Ok(json!({"state": "running", "step": "Other files went first", "next": "Call it again to start these"})); }
        let done: Vec<_> = all.iter().filter_map(|a| known(a).map(|s| json!({"asset": a.id, "name": a.name, "language": s.language, "words": s.words.len()}))).collect();
        let mut answer = json!({"state": "done", "assets": done, "next": "Read it with inspect (want: speech), or put it on the film with set_captions (from_speech: true)"});
        if !unheard.is_empty() { answer["left_out"] = json!({"sounds": unheard, "note": "If one is a voice-over, transcribe it by its id"}); }
        Ok(answer)
    }
}

const HEARING: &str = "Listening";

fn write_down(app: &App, asset: &Asset, language: &str, cache: &Path, say: &dyn Fn(&str, f64)) -> Result<()> {
    let stopped = || if app.deaf.load(std::sync::atomic::Ordering::Relaxed) { Err(anyhow!("cancelled")) } else { Ok(()) };
    let model = tools::speech_model(say)?;
    stopped()?;
    say(HEARING, 0.0);
    // A program of its own, so the memory comes back and a crash takes nothing with it.
    let mut child = Command::new(std::env::current_exe()?).arg("hear").arg(&model).arg(&asset.path).args([&asset.duration.to_string(), language]).arg(cache)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let mut errors = child.stderr.take().unwrap();
    let said = std::thread::spawn(move || { let mut text = String::new(); let _ = errors.read_to_string(&mut text); text });
    let out = child.stdout.take().unwrap();
    *lock(&app.ear) = Some(child);
    // It may have been cancelled just before there was anything to stop.
    if stopped().is_err() { if let Some(child) = lock(&app.ear).as_mut() { let _ = child.kill(); } }
    let mut found = None;
    for line in BufReader::new(out).lines().map_while(Result::ok) {
        if let Some(p) = line.strip_prefix("p ") { say(HEARING, p.parse().unwrap_or(0.0)); }
        if let Some(text) = line.strip_prefix("done ") { found = Some(text.to_string()); }
    }
    let child = lock(&app.ear).take();
    let ok = child.context("it is gone")?.wait()?.success();
    let said = said.join().unwrap_or_default();
    stopped()?;
    let found = found.filter(|_| ok).with_context(|| format!("can't transcribe {}: {}", asset.name, said.trim().lines().last().unwrap_or("it stopped")))?;
    let to = file(asset);
    fs::create_dir_all(to.parent().unwrap())?;
    fs::write(&to, found)?;
    Ok(())
}

/// `workprint hear …`, which the app starts for itself.
pub fn worker(args: &[String]) -> Result<()> {
    let [model, path, seconds, language, cache] = args else { bail!("Workprint uses this itself") };
    let sound = mix::for_speech(path.as_ref(), seconds.parse()?, cache.as_ref())?;
    if sound.is_empty() { println!("done {}", serde_json::to_string(&Speech::default())?); return Ok(()); }
    whisper_rs::install_logging_hooks();
    let trouble = |e: whisper_rs::WhisperError| anyhow!("{e}");
    // Finds when each word is said from what the model listens to. Its own guesses run into the pauses.
    let mut open = whisper_rs::WhisperContextParameters::default();
    open.dtw_parameters.mode = whisper_rs::DtwMode::ModelPreset { model_preset: whisper_rs::DtwModelPreset::Small };
    let context = whisper_rs::WhisperContext::new_with_params(model, open).map_err(trouble)?;
    let mut state = context.create_state().map_err(trouble)?;
    let mut how = whisper_rs::FullParams::new(whisper_rs::SamplingStrategy::Greedy { best_of: 3 });
    how.set_n_threads(std::thread::available_parallelism().map_or(4, |n| n.get().min(8)) as i32);
    how.set_language(Some(language));
    how.set_token_timestamps(true);
    how.set_max_len(1);
    how.set_split_on_word(true);
    how.set_suppress_nst(true);
    // Without this, one mistake can repeat itself to the end.
    how.set_no_context(true);
    for quiet in [whisper_rs::FullParams::set_print_progress, whisper_rs::FullParams::set_print_realtime, whisper_rs::FullParams::set_print_special, whisper_rs::FullParams::set_print_timestamps] { quiet(&mut how, false); }
    how.set_progress_callback_safe(|p: i32| println!("p {}", p as f64 / 100.0));
    state.full(how, &sound).map_err(trouble)?;
    // Each word, and the moments of its first and last letters.
    let mut words: Vec<(String, f64, f64)> = vec![];
    for part in state.as_iter() {
        let text = part.to_str_lossy().map_err(trouble)?.into_owned();
        // Notes such as [MUSIC] and (laughs) aren't words.
        if text.trim().is_empty() || text.trim_start().starts_with(['[', '(', '♪']) { continue }
        if let Some(last) = words.last_mut().filter(|_| !text.starts_with(' ') && text.trim().chars().all(|c| c.is_ascii_punctuation())) { last.0 += text.trim(); continue }
        let heard: Vec<f64> = (0..part.n_tokens()).filter_map(|i| part.get_token(i)).filter(|t| t.to_str_lossy().is_ok_and(|t| t.chars().any(|c| !c.is_ascii_punctuation() && !c.is_whitespace())))
            .map(|t| t.token_data().t_dtw as f64 / 100.0).filter(|t| *t >= 0.0).collect();
        let first = heard.first().copied().unwrap_or(part.start_timestamp() as f64 / 100.0);
        words.push((text.trim().into(), first, heard.last().copied().unwrap_or(first)));
    }
    let words = between(&words, &mix::quiet(&sound), sound.len() as f64 / 16_000.0);
    let language = whisper_rs::get_lang_str(state.full_lang_id_from_state()).unwrap_or(language).to_string();
    println!("done {}", serde_json::to_string(&Speech { language, words })?);
    Ok(())
}

/// Where words start and end: at the pauses between them, or else just before the next one is recognised.
fn between(words: &[(String, f64, f64)], quiet: &[(f64, f64)], length: f64) -> Vec<Word> {
    let mut out: Vec<Word> = vec![];
    let pause = |from: f64, to: f64| quiet.iter().map(|(a, b)| (a.max(from), b.min(to))).filter(|(a, b)| b - a > 0.05).max_by(|x, y| (x.1 - x.0).total_cmp(&(y.1 - y.0)));
    for (i, (text, first, last)) in words.iter().enumerate() {
        let start = match i.checked_sub(1).map(|p| &words[p]) {
            Some(before) => pause(before.2, first + 0.05).map_or((first - 0.08).max(before.2), |p| p.1),
            None => pause(0.0, first + 0.05).map_or((first - 0.25).max(0.0), |p| p.1),
        };
        let end = match words.get(i + 1) {
            Some(next) => pause(*last, next.1 + 0.05).map_or((next.1 - 0.08).max(*last), |p| p.0),
            None => pause(*last, length).map_or((last + 0.4).min(length), |p| p.0),
        };
        out.push(Word { start, end: end.max(start + 0.02), text: text.clone() });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Clip;
    fn word(start: f64, end: f64, text: &str) -> Word { Word { start, end, text: text.into() } }

    #[test]
    fn words_follow_the_cuts() {
        let speech = HashMap::from([("a".to_string(), Speech { language: "en".into(), words: vec![word(0.0, 0.4, "One"), word(2.0, 2.4, "two"), word(4.0, 4.4, "three")] })]);
        let film = Film { id: "f".into(), name: "f".into(), width: 1920, height: 1080, clips: vec![Clip { speed: 2.0, ..Clip::new("a", 3.0, 5.0) }, Clip::new("a", 1.5, 3.0)], overlays: vec![], sounds: vec![], layers: vec![] };
        let got = spoken(&film, &speech);
        assert_eq!(got.iter().map(|w| (w.text.as_str(), (w.start * 10.0).round(), (w.end * 10.0).round())).collect::<Vec<_>>(), [("three", 5.0, 7.0), ("two", 15.0, 19.0)]);
    }

    #[test]
    fn words_end_where_the_pause_begins() {
        let got = between(&[("by".into(), 0.9, 0.9), ("hand.".into(), 1.34, 1.34), ("It".into(), 3.06, 3.06)], &[(1.4, 2.98), (3.4, 9.0)], 9.0);
        assert_eq!(got.iter().map(|w| (w.start, w.end)).collect::<Vec<_>>(), [(0.65, 1.26), (1.26, 1.4), (2.98, 3.4)]);
    }

    #[test]
    fn lines_break_at_sentences_and_pauses() {
        let words = [word(0.0, 0.3, "We"), word(0.3, 0.6, "build"), word(0.6, 1.2, "them."), word(1.25, 1.6, "By"), word(1.6, 2.0, "hand"), word(4.0, 4.1, "Always")];
        let got = lines(&words);
        assert_eq!(got.iter().map(|l| l.text.as_str()).collect::<Vec<_>>(), ["We build them.", "By hand", "Always"]);
        assert_eq!((got[0].end, got[2].end), (1.25, 4.8));
        assert!(got.windows(2).all(|w| w[0].end <= w[1].start));
    }

    #[test]
    fn subtitle_files_go_both_ways() {
        let lines = vec![Line { start: 1.5, end: 3.25, text: "Hello".into() }, Line { start: 3661.0, end: 3662.0, text: "there".into() }];
        assert_eq!(from_srt(&to_srt(&lines)).unwrap(), lines);
        assert_eq!(from_srt("WEBVTT\n\n00:01.000 --> 00:02.000 align:start\n<v Bob>Hi\nyou").unwrap(), [Line { start: 1.0, end: 2.0, text: "Hi you".into() }]);
        assert!(from_srt("nothing").is_err());
    }
}
