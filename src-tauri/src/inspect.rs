//! Tells agents, who can't hear or watch, what a file or the film sounds like and where its shots change.

use crate::{app::{App, lock}, media, mix, speech, store::{Asset, Film, Kind}};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{fs, path::Path, sync::{Arc, Mutex, atomic::AtomicBool}, time::Duration};

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Want { Loudness, Silence, Waveform, Shots, Speech }

#[derive(Clone, Deserialize)]
pub struct Ask {
    #[serde(default)] asset: Option<String>,
    want: Vec<Want>,
    #[serde(default)] from: Option<f64>,
    #[serde(default)] to: Option<f64>,
    /// Silence: how quiet, in dB, and how long at least.
    #[serde(default)] under: Option<f32>,
    #[serde(default)] least: Option<f64>,
    /// Speech: each word with its times.
    #[serde(default)] words: bool,
}

static TURN: Mutex<()> = Mutex::new(());
fn round(t: f64) -> f64 { (t * 100.0).round() / 100.0 }

impl App {
    pub async fn inspect(self: &Arc<Self>, ask: Ask) -> Result<Value> {
        ensure!(!ask.want.is_empty(), "say what you want: loudness, silence, waveform, shots or speech");
        let (film, assets) = { let store = lock(&self.store); if let Some(id) = &ask.asset { store.data.asset(id)?; } (store.data.film()?.clone(), store.data.assets.clone()) };
        let cache = self.cache.join("sound");
        // Going through an hour of video takes longer than agents wait for a tool. It goes on, and what it finds is kept.
        let work = tokio::task::spawn_blocking(move || {
            let _turn = lock(&TURN);
            match &ask.asset { Some(id) => of_asset(assets.iter().find(|a| &a.id == id).context("no such asset")?, &ask, &cache), None => of_film(&film, &assets, &ask, &cache) }
        });
        match tokio::time::timeout(Duration::from_secs(40), work).await { Ok(done) => done?, Err(_) => Ok(json!({"state": "running", "next": "It is a long file. Ask the same again; what is done is kept"})) }
    }
}

fn spoken(words: Vec<speech::Word>, from: f64, to: f64, each: bool) -> Value {
    let words: Vec<_> = words.into_iter().filter(|w| w.end > from && w.start < to).collect();
    if each { return words.iter().map(|w| json!([round(w.start), round(w.end), w.text])).collect(); }
    speech::lines(&words).iter().map(|l| json!([round(l.start), round(l.end), l.text])).collect()
}
fn pairs(list: impl IntoIterator<Item = (f64, f64)>, from: f64, to: f64) -> Value { list.into_iter().map(|(a, b)| (a.max(from), b.min(to))).filter(|(a, b)| b - a > 0.02).map(|(a, b)| json!([round(a), round(b)])).collect() }

fn of_asset(a: &Asset, ask: &Ask, cache: &Path) -> Result<Value> {
    ensure!(matches!(a.kind, Kind::Video | Kind::Audio), "{} has no sound or shots; use look", a.name);
    let (from, to) = (ask.from.unwrap_or(0.0).max(0.0), ask.to.unwrap_or(a.duration).min(a.duration));
    ensure!(from < to, "from must be before to, and inside the file, which is {} s long", round(a.duration));
    let mut out = json!({"asset": a.id, "name": a.name, "times": "source"});
    if ask.want.iter().any(|w| matches!(w, Want::Loudness | Want::Silence | Want::Waveform)) {
        match mix::listen(&a.path, a.version, a.duration, cache)? {
            None => out["sound"] = "none".into(),
            Some(h) => {
                if ask.want.contains(&Want::Loudness) { out["loudness"] = json!({"lufs": h.lufs, "peak_db": h.peak_db}); }
                if ask.want.contains(&Want::Silence) { let under = ask.under.unwrap_or(h.floor()); out["silence"] = pairs(h.silences(under, ask.least.unwrap_or(0.4)), from, to); out["silence_under_db"] = under.into(); }
                if ask.want.contains(&Want::Waveform) { out["waveform_db"] = json!({"from": from, "to": to, "levels": h.drawn(from, to, 200)}); }
            }
        }
    }
    if ask.want.contains(&Want::Shots) {
        ensure!(a.kind == Kind::Video, "{} has no picture", a.name);
        out["shots"] = shots(a, cache)?.into_iter().filter(|t| *t > from && *t < to).map(round).collect();
    }
    if ask.want.contains(&Want::Speech) {
        let s = speech::known(a).context("not transcribed yet; call transcribe first")?;
        out["language"] = s.language.into();
        out["speech"] = spoken(s.words, from, to, ask.words);
    }
    Ok(out)
}

fn of_film(film: &Film, assets: &[Asset], ask: &Ask, cache: &Path) -> Result<Value> {
    ensure!(!film.clips.is_empty(), "the film is empty");
    ensure!(!ask.want.contains(&Want::Shots), "the film's cuts are in get_state; name an asset to find the shots in it");
    let length = film.length();
    let (from, to) = (ask.from.unwrap_or(0.0).max(0.0), ask.to.unwrap_or(length).min(length));
    ensure!(from < to, "from must be before to, and inside the film, which is {} s long", round(length));
    let mut out = json!({"film": film.id, "name": film.name, "times": "film"});
    if ask.want.iter().any(|w| matches!(w, Want::Loudness | Want::Waveform)) {
        let (file, _) = mix::mix(film, assets, cache, None, &AtomicBool::new(false))?;
        if let Some(h) = mix::listen(&file, 0, length, cache)? {
            if ask.want.contains(&Want::Loudness) { out["loudness"] = json!({"lufs": h.lufs, "peak_db": h.peak_db}); }
            if ask.want.contains(&Want::Waveform) { out["waveform_db"] = json!({"from": from, "to": to, "levels": h.drawn(from, to, 200)}); }
        }
    }
    if ask.want.contains(&Want::Silence) {
        // In the clips' own sound: under music there would never be any. A clip with no sound was put there to be seen.
        let (mut found, mut at): (Vec<(f64, f64)>, f64) = (vec![], 0.0);
        for c in &film.clips {
            let heard = assets.iter().find(|a| a.id == c.asset && a.kind == Kind::Video).map(|a| mix::listen(&a.path, a.version, a.duration, cache)).transpose()?.flatten().filter(|_| c.volume > 0.0);
            let quiet = heard.map_or(vec![], |h| h.silences(ask.under.unwrap_or(h.floor()), 0.04));
            for (a, b) in quiet.into_iter().map(|(a, b)| (a.max(c.start), b.min(c.end))).filter(|(a, b)| b > a) {
                let (a, b) = (at + (a - c.start) / c.speed, at + (b - c.start) / c.speed);
                match found.last_mut().filter(|l| a - l.1 < 0.03) { Some(last) => last.1 = b, None => found.push((a, b)) }
            }
            at += c.length();
        }
        // Nor is it silent where a layer or a voice-over is heard. Music that drops for voices doesn't count.
        let over = film.layers.iter().filter(|l| l.volume > 0.0).map(|l| (&l.asset, l.start, l.start + l.duration, l.at))
            .chain(film.sounds.iter().filter(|s| s.volume > 0.0 && s.duck >= 1.0).map(|s| (&s.asset, s.start, s.end, s.at)));
        let mut names = vec![];
        for (id, start, end, at) in over {
            let Some(a) = assets.iter().find(|a| a.id == *id && matches!(a.kind, Kind::Video | Kind::Audio)) else { continue };
            let Some(h) = mix::listen(&a.path, a.version, a.duration, cache)? else { continue };
            names.push(a.name.as_str());
            let mut said = start;
            for (a, b) in h.silences(ask.under.unwrap_or(h.floor()), 0.04).into_iter().map(|(a, b)| (a.max(start), b.min(end))).filter(|(a, b)| b > a).chain([(end, end)]) {
                if a > said { found = without(found, (at + said - start, at + a - start)); }
                said = b;
            }
        }
        if !names.is_empty() { out["silence_also_heard"] = json!({"sounds": names, "note": "Not silent while these are heard. Is one of them music? Give it duck, and it is left out"}); }
        out["silence"] = pairs(found.into_iter().filter(|(a, b)| b - a >= ask.least.unwrap_or(0.4)), from, to);
    }
    if ask.want.contains(&Want::Speech) {
        speech::ready(film, assets)?;
        out["speech"] = spoken(speech::in_film(film, assets), from, to, ask.words);
    }
    Ok(out)
}

fn without(list: Vec<(f64, f64)>, (from, to): (f64, f64)) -> Vec<(f64, f64)> {
    list.into_iter().flat_map(|(a, b)| if to <= a || from >= b { [(a, b), (0.0, 0.0)] } else { [(a, from), (to, b)] }).filter(|(a, b)| b > a).collect()
}

/// Where the picture changes all at once.
fn shots(a: &Asset, cache: &Path) -> Result<Vec<f64>> {
    fs::create_dir_all(cache)?;
    let file = cache.join({ let (changed, size) = mix::stamp(&a.path); format!("{}-{changed:x}-{size:x}.shots", a.id) });
    if let Ok(known) = fs::read(&file) { return Ok(serde_json::from_slice(&known)?); }
    let (mut before, mut changes): (Vec<u8>, Vec<(f64, f64)>) = (vec![], vec![]);
    media::small(&a.path, |t, now| {
        if before.len() == now.len() { changes.push((t, now.chunks(4).zip(before.chunks(4)).map(|(a, b)| (0..3).map(|i| a[i].abs_diff(b[i]) as f64).sum::<f64>()).sum::<f64>() / (now.len() as f64 * 0.75))); }
        before = now.to_vec();
        true
    })?;
    let cuts = cuts(&changes);
    fs::write(file, serde_json::to_vec(&cuts)?)?;
    Ok(cuts)
}
/// A cut is a change that is large, and much larger than those around it. Fast movement is large for longer.
fn cuts(changes: &[(f64, f64)]) -> Vec<f64> {
    let mut out: Vec<f64> = vec![];
    for (i, (t, size)) in changes.iter().enumerate() {
        let mut near: Vec<f64> = changes[i.saturating_sub(6)..(i + 7).min(changes.len())].iter().map(|c| c.1).collect();
        near.sort_by(f64::total_cmp);
        if *size > 10.0 && *size > 3.5 * near[near.len() / 2] + 4.0 && out.last().is_none_or(|l| t - l > 0.2) { out.push(*t); }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_voice_over_breaks_a_silence() {
        assert_eq!(without(vec![(1.0, 5.0), (8.0, 9.0)], (2.0, 3.0)), [(1.0, 2.0), (3.0, 5.0), (8.0, 9.0)]);
        assert_eq!(without(vec![(1.0, 5.0), (8.0, 9.0)], (0.0, 8.5)), [(8.5, 9.0)]);
    }
    #[test]
    fn a_cut_stands_out_and_movement_does_not() {
        let list = |f: &dyn Fn(usize) -> f64| (0..60).map(|i| (i as f64 / 30.0, f(i))).collect::<Vec<_>>();
        assert_eq!(cuts(&list(&|i| if i == 30 { 40.0 } else { 2.0 })), [1.0]);
        assert!(cuts(&list(&|i| if (20..40).contains(&i) { 40.0 } else { 2.0 })).is_empty());
    }
}
