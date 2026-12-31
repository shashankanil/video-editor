//! The library, films and designs, and every edit that can be made to them.
//! The window and connected agents both go through [`Store::edit`], so undo covers both.

use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, fs, path::PathBuf};

/// Shortest clip or design, in seconds.
pub const MIN_LENGTH: f64 = 0.04;
const UNDO_LIMIT: usize = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Video,
    Audio,
    Image,
    /// A 3D model, for scenes.
    Model,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Asset {
    pub id: String,
    pub name: String,
    pub path: PathBuf,
    pub kind: Kind,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub tags: Vec<String>,
    /// Goes up when the file is replaced, so nothing shows the old one.
    #[serde(default)]
    pub version: u32,
}

/// What draws a scene.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Three,
    Shader,
    Blender,
    Cuda,
}

/// A picture made by code. Rendering it makes a video in the library.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Scene {
    pub id: String,
    pub name: String,
    pub engine: Engine,
    pub code: String,
    pub duration: f64,
    /// Library files the code uses, by the names it uses for them.
    #[serde(default)]
    pub files: BTreeMap<String, String>,
    /// Knobs: things to change without touching the code.
    #[serde(default)]
    pub fields: Vec<Field>,
    #[serde(default)]
    pub values: BTreeMap<String, String>,
    /// The video made from it, once it has been rendered.
    #[serde(default)]
    pub asset: Option<String>,
    /// The code or length has changed since then.
    #[serde(default)]
    pub stale: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Clip {
    pub id: String,
    pub asset: String,
    /// Where the clip starts and ends in its source file, in seconds.
    pub start: f64,
    pub end: f64,
    /// Fill the film's frame and crop what doesn't fit, or show the whole picture with bars.
    #[serde(default = "yes")]
    pub fill: bool,
    /// Which part of a cropped picture to keep: 0 is the left or top, 1 the right or bottom.
    #[serde(default = "half")]
    pub focus: f64,
    /// 1 is the framing `fill` gives; 2 shows half of it, twice as large.
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub zoom: f64,
    /// Where `focus` is across and down, when the two differ.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<(f64, f64)>,
    /// Move to this zoom and place by the end of the clip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<View>,
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub speed: f64,
    /// 1 is as recorded, 0 silent.
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub volume: f64,
    /// How it takes over from the clip before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub join: Option<Join>,
    /// Seconds of fading to black at its end.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub fade_out: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<Color>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct View { #[serde(default = "one")] pub zoom: f64, #[serde(default = "half")] pub x: f64, #[serde(default = "half")] pub y: f64 }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JoinKind { Dissolve, Black }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Join { pub kind: JoinKind, pub seconds: f64 }

/// The sums are the ones browsers do for `brightness()`, `contrast()` and `saturate()`, then a tint.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Color {
    #[serde(default = "one")] pub brightness: f64,
    #[serde(default = "one")] pub contrast: f64,
    #[serde(default = "one")] pub saturation: f64,
    /// -1 is cold and 1 is warm.
    #[serde(default)] pub warmth: f64,
}
impl Color {
    pub fn grade(&self, rgb: [f64; 3]) -> [f64; 3] {
        let hold = |c: f64| c.clamp(0.0, 1.0);
        let [r, g, b] = rgb.map(|c| hold((hold(c * self.brightness) - 0.5) * self.contrast + 0.5));
        let grey = 0.213 * r + 0.715 * g + 0.072 * b;
        let tint = if self.warmth >= 0.0 { [1.0, 1.0 - 0.08 * self.warmth, 1.0 - 0.32 * self.warmth] } else { [1.0 + 0.32 * self.warmth, 1.0 + 0.08 * self.warmth, 1.0] };
        std::array::from_fn(|i| hold(grey + ([r, g, b][i] - grey) * self.saturation) * tint[i])
    }
}

fn one() -> f64 { 1.0 }
fn is_one(v: &f64) -> bool { *v == 1.0 }
fn is_zero(v: &f64) -> bool { *v == 0.0 }
fn yes() -> bool { true }
fn half() -> f64 { 0.5 }

impl Clip {
    pub fn new(asset: &str, start: f64, end: f64) -> Self {
        Self { id: new_id("c"), asset: asset.into(), start, end, fill: true, focus: 0.5, zoom: 1.0, at: None, to: None, speed: 1.0, volume: 1.0, join: None, fade_out: 0.0, color: None }
    }
    pub fn length(&self) -> f64 {
        (self.end - self.start) / self.speed
    }
}

/// Music, a voice or an effect, placed on the film.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Sound {
    pub id: String,
    /// A sound, or a video whose sound is used.
    pub asset: String,
    /// Film time, in seconds.
    pub at: f64,
    /// The stretch of the file.
    pub start: f64,
    pub end: f64,
    pub volume: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    /// How loud to stay, 0 to 1, while the film's own sound is loud. 1 never drops.
    #[serde(default = "one")]
    pub duck: f64,
}

/// A video or picture over the film: a cutaway, or a small picture in a corner.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Layer {
    pub id: String,
    pub asset: String,
    pub at: f64,
    pub duration: f64,
    /// Where it starts in its file.
    #[serde(default)]
    pub start: f64,
    /// Its middle, and its size, as shares of the frame. It is cropped to that shape.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default = "one")]
    pub opacity: f64,
    /// Seconds it takes to appear and to go.
    #[serde(default)]
    pub fade: f64,
    /// How loud its own sound is.
    #[serde(default)]
    pub volume: f64,
}

/// A design placed over the film.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Overlay {
    pub id: String,
    pub design: String,
    /// Film time, in seconds.
    pub at: f64,
    pub duration: f64,
    #[serde(default)]
    pub values: BTreeMap<String, String>,
    /// One of the film's subtitles, which are replaced together.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub caption: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Film {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub clips: Vec<Clip>,
    #[serde(default)]
    pub overlays: Vec<Overlay>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sounds: Vec<Sound>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub layers: Vec<Layer>,
}

impl Film {
    pub fn length(&self) -> f64 {
        self.clips.iter().map(Clip::length).fold(0.0, |all, one| all + one)
    }

    /// The clip at a film time, and the matching time in its source.
    pub fn at(&self, time: f64) -> Option<(usize, f64)> {
        let mut from = 0.0;
        for (index, clip) in self.clips.iter().enumerate() {
            if time < from + clip.length() || index + 1 == self.clips.len() {
                return Some((index, (clip.start + (time - from) * clip.speed).clamp(clip.start, clip.end)));
            }
            from += clip.length();
        }
        None
    }

    /// Split the clip under `time`. Returns the index of the clip that now starts there.
    fn split(&mut self, time: f64) -> usize {
        let mut from = 0.0;
        for index in 0..self.clips.len() {
            let length = self.clips[index].length();
            if time <= from + MIN_LENGTH / 2.0 {
                return index;
            }
            if time < from + length - MIN_LENGTH / 2.0 {
                let left = &mut self.clips[index];
                let point = left.start + (time - from) * left.speed;
                let mut right = left.clone();
                right.id = new_id("c");
                (right.start, right.join) = (point, None);
                // A movement carries on through the split.
                if let Some(to) = left.to {
                    let (share, (x, y)) = ((time - from) / length, left.at.unwrap_or((left.focus, left.focus)));
                    // The film eases movements, so meet at the place it has reached.
                    let share = share * share * (3.0 - 2.0 * share);
                    let there = View { zoom: left.zoom + (to.zoom - left.zoom) * share, x: x + (to.x - x) * share, y: y + (to.y - y) * share };
                    left.to = Some(there);
                    (right.zoom, right.at) = (there.zoom, Some((there.x, there.y)));
                }
                (left.end, left.fade_out) = (point, 0.0);
                self.clips.insert(index + 1, right);
                return index + 1;
            }
            from += length;
        }
        self.clips.len()
    }

    /// Where a time in a clip is in the film.
    fn find(&self, clip: &str, source: f64) -> Option<f64> {
        let mut from = 0.0;
        for c in &self.clips {
            if c.id == clip { return Some(from + (source.clamp(c.start, c.end) - c.start) / c.speed); }
            from += c.length();
        }
        None
    }

    /// Change the clips, and keep everything placed on the film beside the picture it was placed on.
    /// Music that starts with the film stays there.
    fn holding(&mut self, change: impl FnOnce(&mut Self) -> Result<()>) -> Result<()> {
        let spot = |film: &Self, t: f64| film.at(t).filter(|_| t < film.length()).map(|(i, source)| (film.clips[i].id.clone(), source));
        let designs: Vec<_> = self.overlays.iter().map(|o| spot(self, o.at)).collect();
        let layers: Vec<_> = self.layers.iter().map(|l| spot(self, l.at)).collect();
        let sounds: Vec<_> = self.sounds.iter().map(|s| if s.at < 0.05 { None } else { spot(self, s.at) }).collect();
        change(self)?;
        let find = |film: &Self, spot: &Option<(String, f64)>| spot.as_ref().and_then(|(clip, source)| film.find(clip, *source));
        for (i, was) in designs.iter().enumerate() { if let Some(t) = find(self, was) { self.overlays[i].at = t; } }
        for (i, was) in layers.iter().enumerate() { if let Some(t) = find(self, was) { self.layers[i].at = t; } }
        for (i, was) in sounds.iter().enumerate() { if let Some(t) = find(self, was) { self.sounds[i].at = t; } }
        self.trim_placed();
        Ok(())
    }
    /// Nothing may start after the end.
    fn trim_placed(&mut self) {
        let length = self.length();
        self.overlays.retain(|o| o.at < length);
        self.layers.retain(|l| l.at < length);
        self.sounds.retain(|s| s.at < length);
    }

    /// Remove a stretch of the film and close the gap. What is placed after it moves with the film.
    fn cut(&mut self, start: f64, end: f64) {
        let first = self.split(start);
        let last = self.split(end);
        self.clips.drain(first..last.max(first));
        let removed = end - start;
        self.overlays.retain_mut(|o| {
            let (from, to) = (o.at, o.at + o.duration);
            let shift = |t: f64| if t <= start { t } else if t >= end { t - removed } else { start };
            o.at = shift(from);
            o.duration = shift(to) - o.at;
            o.duration >= MIN_LENGTH
        });
        self.layers.retain_mut(|l| {
            let shift = |t: f64| if t <= start { t } else if t >= end { t - removed } else { start };
            let to = shift(l.at + l.duration);
            // One that starts inside the cut has lost its beginning.
            if l.at > start && l.at < end { l.start += end - l.at; }
            l.at = shift(l.at);
            l.duration = to - l.at;
            l.duration >= MIN_LENGTH
        });
        // Sound that is already playing plays on over the cut.
        self.sounds.retain_mut(|s| {
            if s.at > start && s.at < end { s.start += end - s.at; s.at = start; } else if s.at >= end { s.at -= removed; }
            s.end - s.start >= MIN_LENGTH
        });
        self.trim_placed();
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Field {
    pub key: String,
    pub label: String,
    /// `text`, `color`, `image` (an image asset's id) or, in scenes, `number`.
    pub kind: String,
    pub default: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
}

impl Scene {
    /// Whether two would draw the same thing.
    fn same(&self, other: &Self) -> bool {
        (&self.engine, &self.code, self.duration, &self.files, &self.fields, &self.values) == (&other.engine, &other.code, other.duration, &other.files, &other.fields, &other.values)
    }
}

fn check_fields(fields: &[Field], kinds: &[&str]) -> Result<()> {
    for field in fields {
        ensure!(kinds.contains(&field.kind.as_str()), "field kind must be one of {}", kinds.join(", "));
        ensure!(field.key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && field.key.starts_with(|c: char| c.is_ascii_alphabetic()),
            "field key {:?} may use only letters, digits and _, and starts with a letter", field.key);
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Design {
    pub id: String,
    pub name: String,
    pub description: String,
    pub html: String,
    pub fields: Vec<Field>,
    pub duration: f64,
    #[serde(default)]
    pub built_in: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Data {
    #[serde(default)]
    pub assets: Vec<Asset>,
    #[serde(default)]
    pub films: Vec<Film>,
    #[serde(default)]
    pub designs: Vec<Design>,
    #[serde(default)]
    pub scenes: Vec<Scene>,
    /// The film that is open.
    #[serde(default)]
    pub film: String,
}

impl Data {
    pub fn asset(&self, id: &str) -> Result<&Asset> {
        self.assets.iter().find(|a| a.id == id).with_context(|| format!("no asset with id {id}"))
    }
    pub fn design(&self, id: &str) -> Result<&Design> {
        self.designs.iter().find(|d| d.id == id).with_context(|| format!("no design with id {id}"))
    }
    pub fn scene(&self, id: &str) -> Result<&Scene> {
        self.scenes.iter().find(|s| s.id == id).with_context(|| format!("no scene with id {id}"))
    }
    /// The id of everything that can be made by an edit.
    pub fn ids(&self) -> std::collections::HashSet<String> {
        let on = |f: &Film| -> Vec<String> { [&f.id].into_iter().chain(f.layers.iter().map(|x| &x.id)).chain(f.sounds.iter().map(|x| &x.id)).chain(f.overlays.iter().map(|x| &x.id)).chain(f.clips.iter().map(|x| &x.id)).cloned().collect() };
        self.films.iter().flat_map(on).chain(self.designs.iter().map(|d| d.id.clone())).chain(self.scenes.iter().map(|s| s.id.clone())).collect()
    }
    pub fn film(&self) -> Result<&Film> {
        self.films.iter().find(|f| f.id == self.film).context("no film is open; call new_film")
    }
    fn film_mut(&mut self) -> Result<&mut Film> {
        let id = &self.film;
        self.films.iter_mut().find(|f| &f.id == id).context("no film is open; call new_film")
    }

    fn check_scene(&self, scene: &Scene) -> Result<()> {
        for (key, id) in &scene.files {
            ensure!(key.starts_with(|c: char| c.is_ascii_alphabetic()) && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'), "the file name {key:?} may use only letters, digits and _, and starts with a letter");
            self.asset(id)?;
        }
        for (key, value) in &scene.values {
            let field = scene.fields.iter().find(|f| &f.key == key).with_context(|| format!("{} has no field {key}; it has: {}", scene.name, scene.fields.iter().map(|f| f.key.as_str()).collect::<Vec<_>>().join(", ")))?;
            ensure!(field.kind != "number" || value.parse::<f64>().is_ok_and(f64::is_finite), "{key} must be a number");
            ensure!(field.kind != "color" || (value.len() == 7 && value.starts_with('#') && value[1..].chars().all(|c| c.is_ascii_hexdigit())), "{key} must be a colour like #ff3b5c");
        }
        Ok(())
    }

    /// Check a clip against its source, and pull it inside the source's length.
    fn clip(&self, asset: &str, start: f64, end: Option<f64>, look: Look) -> Result<Clip> {
        let source = self.asset(asset)?;
        ensure!(matches!(source.kind, Kind::Video | Kind::Image), "{} is not a video or picture; for sound use add_sound", source.name);
        ensure!(source.kind != Kind::Image || source.width > 0, "{} can only be used in a design", source.name);
        // A picture lasts as long as you like.
        let last = if source.kind == Kind::Image { 600.0 } else { source.duration };
        let start = start.max(0.0);
        let end = end.unwrap_or(if source.kind == Kind::Image { start + 4.0 } else { last }).min(last);
        ensure!(start.is_finite() && end - start >= MIN_LENGTH,
            "clip {start:.2}-{end:.2} is empty; {} is {:.2} s long", source.name, source.duration);
        let mut clip = Clip::new(asset, start, end);
        look.put(&mut clip, source.kind == Kind::Image)?;
        Ok(clip)
    }

    fn sound(&self, mut s: Sound) -> Result<Sound> {
        let source = self.asset(&s.asset)?;
        ensure!(matches!(source.kind, Kind::Audio | Kind::Video), "{} has no sound", source.name);
        s.start = s.start.max(0.0);
        s.end = s.end.min(source.duration);
        ensure!(s.start.is_finite() && s.end - s.start >= MIN_LENGTH, "{:.2}-{:.2} is empty; {} is {:.2} s long", s.start, s.end, source.name, source.duration);
        within("volume", s.volume, 0.0, 4.0)?;
        within("duck", s.duck, 0.0, 1.0)?;
        within("fade_in", s.fade_in, 0.0, 60.0)?;
        within("fade_out", s.fade_out, 0.0, 60.0)?;
        Ok(s)
    }

    fn layer(&self, mut l: Layer, place: Place) -> Result<Layer> {
        let (film, source) = (self.film()?, self.asset(&l.asset)?);
        let length = film.length();
        ensure!(source.width > 0, "{} can only be used in a design", source.name);
        let shape = source.width as f64 / source.height as f64;
        place.put(&mut l, shape, film.width as f64 / film.height as f64)?;
        ensure!(l.at >= 0.0 && l.at < length, "the film is {length:.2} s long, so nothing can start at {:.2}", l.at);
        l.start = l.start.max(0.0);
        l.duration = l.duration.min(length - l.at);
        if source.kind == Kind::Video { l.duration = l.duration.min(source.duration - l.start); }
        ensure!(l.duration >= MIN_LENGTH, "there is nothing to show from {:.2}", l.start);
        Ok(l)
    }
}

/// One change to the library, films or designs.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "edit", rename_all = "snake_case")]
pub enum Edit {
    NewFilm { name: String },
    OpenFilm { film: String },
    RenameFilm { name: String },
    DeleteFilm { film: String },
    /// Copy a film (and open the copy), a design or a scene.
    Duplicate { id: String, #[serde(default)] name: Option<String> },
    AddClip { asset: String, #[serde(default)] start: f64, #[serde(default)] end: Option<f64>, #[serde(default)] index: Option<usize>, #[serde(flatten)] look: Look },
    SetClips { clips: Vec<NewClip> },
    UpdateClip { clip: String, #[serde(default)] start: Option<f64>, #[serde(default)] end: Option<f64>, #[serde(default)] index: Option<usize>, #[serde(flatten)] look: Look },
    TrimClip { clip: String, start: f64, end: f64 },
    FrameClip { clip: String, #[serde(default)] fill: Option<bool>, #[serde(default)] focus: Option<f64> },
    MoveClip { clip: String, index: usize },
    RemoveClip { clip: String },
    Split { time: f64 },
    CutRanges { ranges: Vec<(f64, f64)> },
    AddDesign { design: String, at: f64, #[serde(default)] duration: Option<f64>, #[serde(default)] values: BTreeMap<String, String> },
    UpdateDesign { placed: String, #[serde(default)] at: Option<f64>, #[serde(default)] duration: Option<f64>, #[serde(default)] values: BTreeMap<String, String> },
    RemoveDesign { placed: String },
    AddSound { asset: String, #[serde(default)] at: f64, #[serde(default)] start: f64, #[serde(default)] end: Option<f64>, #[serde(default)] volume: Option<f64>, #[serde(default)] fade_in: f64, #[serde(default)] fade_out: f64, #[serde(default)] duck: Option<f64> },
    UpdateSound { sound: String, #[serde(default)] at: Option<f64>, #[serde(default)] start: Option<f64>, #[serde(default)] end: Option<f64>, #[serde(default)] volume: Option<f64>, #[serde(default)] fade_in: Option<f64>, #[serde(default)] fade_out: Option<f64>, #[serde(default)] duck: Option<f64> },
    AddLayer { asset: String, at: f64, #[serde(default)] duration: Option<f64>, #[serde(default)] start: Option<f64>, #[serde(flatten)] place: Place },
    UpdateLayer { layer: String, #[serde(default)] at: Option<f64>, #[serde(default)] duration: Option<f64>, #[serde(default)] start: Option<f64>, #[serde(flatten)] place: Place },
    /// Take clips, designs, sounds and layers off the film.
    Remove { ids: Vec<String> },
    /// Put these lines on the film as subtitles, in place of the ones before.
    SetCaptions { lines: Vec<Line>, #[serde(default)] design: Option<String>, #[serde(default)] values: BTreeMap<String, String> },
    SaveDesign { #[serde(default)] design: Option<String>, name: String, #[serde(default)] description: String, html: String, #[serde(default)] fields: Vec<Field>, #[serde(default)] duration: Option<f64> },
    DeleteDesign { design: String },
    SaveScene { #[serde(default)] scene: Option<String>, name: String, engine: Engine, code: String, #[serde(default)] duration: Option<f64>, #[serde(default)] files: BTreeMap<String, String>, #[serde(default)] fields: Vec<Field>, #[serde(default)] values: BTreeMap<String, String> },
    /// Turn a scene's knobs, and leave its code alone.
    UpdateScene { scene: String, #[serde(default)] name: Option<String>, #[serde(default)] duration: Option<f64>, #[serde(default)] files: BTreeMap<String, String>, #[serde(default)] values: BTreeMap<String, String> },
    DeleteScene { scene: String },
    UpdateAsset { asset: String, #[serde(default)] name: Option<String>, #[serde(default)] note: Option<String>, #[serde(default)] tags: Option<Vec<String>> },
    RemoveAsset { asset: String },
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct NewClip {
    pub asset: String,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: Option<f64>,
    #[serde(flatten)]
    pub look: Look,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Line { pub start: f64, pub end: f64, pub text: String }

/// How a clip looks and sounds. Only what is given changes.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Look {
    #[serde(default)] pub fill: Option<bool>,
    #[serde(default)] pub focus: Option<f64>,
    #[serde(default)] pub zoom: Option<f64>,
    #[serde(default)] pub x: Option<f64>,
    #[serde(default)] pub y: Option<f64>,
    /// `null` stops the movement; leaving it out keeps it.
    #[serde(default, deserialize_with = "given")] pub to: Option<Option<View>>,
    #[serde(default)] pub speed: Option<f64>,
    #[serde(default)] pub volume: Option<f64>,
    #[serde(default, deserialize_with = "given")] pub join: Option<Option<Join>>,
    #[serde(default)] pub fade_out: Option<f64>,
    #[serde(default, deserialize_with = "given")] pub color: Option<Option<Color>>,
}
fn given<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<T>>, D::Error> { Option::deserialize(d).map(Some) }

fn within(name: &str, value: f64, from: f64, to: f64) -> Result<f64> {
    ensure!((from..=to).contains(&value), "{name} must be from {from} to {to}");
    Ok(value)
}

impl Look {
    fn put(self, c: &mut Clip, still: bool) -> Result<()> {
        if let Some(v) = self.fill { c.fill = v; }
        if let Some(v) = self.focus { (c.focus, c.at) = (check_focus(v)?, None); }
        if self.x.is_some() || self.y.is_some() {
            let (x, y) = c.at.unwrap_or((c.focus, c.focus));
            c.at = Some((within("x", self.x.unwrap_or(x), 0.0, 1.0)?, within("y", self.y.unwrap_or(y), 0.0, 1.0)?));
        }
        if let Some(v) = self.zoom { c.zoom = within("zoom", v, 1.0, 8.0)?; }
        if let Some(to) = self.to {
            if let Some(v) = to { within("zoom", v.zoom, 1.0, 8.0)?; within("x", v.x, 0.0, 1.0)?; within("y", v.y, 0.0, 1.0)?; }
            c.to = to;
        }
        if let Some(v) = self.speed { ensure!(!still || v == 1.0, "a picture has no speed; change its end"); c.speed = within("speed", v, 0.25, 4.0)?; }
        if let Some(v) = self.volume { c.volume = within("volume", v, 0.0, 4.0)?; }
        if let Some(join) = self.join {
            if let Some(j) = join { within("a join's seconds", j.seconds, 0.05, 5.0)?; }
            c.join = join;
        }
        if let Some(v) = self.fade_out { c.fade_out = within("fade_out", v, 0.0, 10.0)?; }
        if let Some(color) = self.color {
            if let Some(v) = color { within("brightness", v.brightness, 0.0, 3.0)?; within("contrast", v.contrast, 0.0, 3.0)?; within("saturation", v.saturation, 0.0, 3.0)?; within("warmth", v.warmth, -1.0, 1.0)?; }
            c.color = color;
        }
        Ok(())
    }
}

/// Where a layer is, and how it shows. Only what is given changes.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Place {
    #[serde(default)] pub x: Option<f64>,
    #[serde(default)] pub y: Option<f64>,
    #[serde(default)] pub width: Option<f64>,
    #[serde(default)] pub height: Option<f64>,
    #[serde(default)] pub opacity: Option<f64>,
    #[serde(default)] pub fade: Option<f64>,
    #[serde(default)] pub volume: Option<f64>,
}
impl Place {
    /// `shape` is the file's width over its height, and `frame` the film's.
    fn put(self, l: &mut Layer, shape: f64, frame: f64) -> Result<()> {
        if let Some(v) = self.width { l.width = within("width", v, 0.02, 1.0)?; }
        match (self.height, self.width) {
            (Some(v), _) => l.height = within("height", v, 0.02, 1.0)?,
            // Its own shape, unless that would be taller than the frame.
            (None, Some(w)) => l.height = if w == 1.0 { 1.0 } else { (w * frame / shape).min(1.0) },
            _ => {}
        }
        if let Some(v) = self.x { l.x = within("x", v, 0.0, 1.0)?; }
        if let Some(v) = self.y { l.y = within("y", v, 0.0, 1.0)?; }
        if let Some(v) = self.opacity { l.opacity = within("opacity", v, 0.0, 1.0)?; }
        if let Some(v) = self.fade { l.fade = within("fade", v, 0.0, 10.0)?; }
        if let Some(v) = self.volume { l.volume = within("volume", v, 0.0, 4.0)?; }
        Ok(())
    }
}

fn seconds(value: f64) -> String {
    if value >= 60.0 { format!("{}:{:02}", value as u64 / 60, value as u64 % 60) } else { format!("{value:.1} s") }
}

impl Edit {
    /// Apply the edit, and say what it did in a few words.
    fn apply(self, data: &mut Data) -> Result<String> {
        Ok(match self {
            Edit::NewFilm { name } => {
                let film = Film { id: new_id("f"), name: name.clone(), width: 1920, height: 1080, clips: vec![], overlays: vec![], sounds: vec![], layers: vec![] };
                data.film = film.id.clone();
                data.films.push(film);
                format!("Started {name}")
            }
            Edit::OpenFilm { film } => {
                let found = data.films.iter().find(|f| f.id == film).context("no film with that id")?;
                let name = found.name.clone();
                data.film = film;
                format!("Opened {name}")
            }
            Edit::RenameFilm { name } => {
                ensure!(!name.trim().is_empty(), "a film needs a name");
                data.film_mut()?.name = name.clone();
                format!("Renamed the film to {name}")
            }
            Edit::DeleteFilm { film } => {
                let index = data.films.iter().position(|f| f.id == film).context("no film with that id")?;
                ensure!(data.films.len() > 1, "this is the only film");
                let gone = data.films.remove(index);
                if data.film == film {
                    data.film = data.films[index.min(data.films.len() - 1)].id.clone();
                }
                format!("Deleted {}", gone.name)
            }
            Edit::Duplicate { id, name } => {
                if let Some(n) = &name { ensure!(!n.trim().is_empty(), "the copy needs a name"); }
                let called = |old: &str| name.clone().unwrap_or_else(|| format!("{old} copy"));
                if let Some(old) = data.films.iter().find(|f| f.id == id) {
                    let mut new = Film { id: new_id("f"), name: called(&old.name), ..old.clone() };
                    // An id kept from the first film must not change the copy.
                    for c in &mut new.clips { c.id = new_id("c"); }
                    for o in &mut new.overlays { o.id = new_id("o"); }
                    for s in &mut new.sounds { s.id = new_id("u"); }
                    for l in &mut new.layers { l.id = new_id("l"); }
                    let text = format!("Copied {} to {}", old.name, new.name);
                    data.film = new.id.clone();
                    data.films.push(new);
                    text
                } else if let Some(old) = data.designs.iter().find(|d| d.id == id) {
                    let new = Design { id: new_id("d"), name: called(&old.name), built_in: false, ..old.clone() };
                    let text = format!("Copied {} to {}", old.name, new.name);
                    data.designs.push(new);
                    text
                } else {
                    let old = data.scene(&id).ok().context("no film, design or scene with that id")?;
                    let new = Scene { id: new_id("s"), name: called(&old.name), asset: None, stale: false, ..old.clone() };
                    let text = format!("Copied {} to {}", old.name, new.name);
                    data.scenes.push(new);
                    text
                }
            }
            Edit::AddClip { asset, start, end, index, look } => {
                let clip = data.clip(&asset, start, end, look)?;
                let name = data.asset(&asset)?.name.clone();
                let text = format!("Added {} of {name}", seconds(clip.length()));
                let film = data.film_mut()?;
                let index = index.unwrap_or(film.clips.len()).min(film.clips.len());
                film.holding(|film| { film.clips.insert(index, clip); Ok(()) })?;
                text
            }
            Edit::SetClips { clips } => {
                let clips = clips.into_iter().map(|c| data.clip(&c.asset, c.start, c.end, c.look)).collect::<Result<Vec<_>>>()?;
                let film = data.film_mut()?;
                film.clips = clips;
                film.trim_placed();
                format!("Rebuilt the film: {} clips, {}", film.clips.len(), seconds(film.length()))
            }
            Edit::UpdateClip { clip, start, end, index, look } => {
                let film = data.film()?;
                let from = film.clips.iter().position(|c| c.id == clip).context("no clip with that id")?;
                let old = film.clips[from].clone();
                let source = data.asset(&old.asset)?;
                let mut new = data.clip(&old.asset, start.unwrap_or(old.start), Some(end.unwrap_or(old.end)), Look::default())?;
                new = Clip { start: new.start, end: new.end, ..old };
                look.put(&mut new, source.kind == Kind::Image)?;
                ensure!(new.length() >= MIN_LENGTH, "that would leave nothing of the clip");
                data.film_mut()?.holding(|film| {
                    film.clips[from] = new;
                    if let Some(to) = index { let clip = film.clips.remove(from); film.clips.insert(to.min(film.clips.len()), clip); }
                    Ok(())
                })?;
                "Changed a clip".into()
            }
            Edit::TrimClip { clip, start, end } => {
                let length = |data: &Data| data.film().map(|f| f.clips.iter().find(|c| c.id == clip).map_or(0.0, Clip::length));
                let before = length(data)?;
                Edit::UpdateClip { clip: clip.clone(), start: Some(start), end: Some(end), index: None, look: Look::default() }.apply(data)?;
                let change = length(data)? - before;
                format!("{} a clip by {}", if change < 0.0 { "Shortened" } else { "Extended" }, seconds(change.abs()))
            }
            Edit::FrameClip { clip, fill, focus } => {
                Edit::UpdateClip { clip, start: None, end: None, index: None, look: Look { fill, focus, ..Look::default() } }.apply(data)?;
                "Reframed a clip".into()
            }
            Edit::MoveClip { clip, index } => {
                Edit::UpdateClip { clip, start: None, end: None, index: Some(index), look: Look::default() }.apply(data)?;
                "Moved a clip".into()
            }
            Edit::RemoveClip { clip } => {
                let film = data.film_mut()?;
                let index = film.clips.iter().position(|c| c.id == clip).context("no clip with that id")?;
                let start: f64 = film.clips[..index].iter().map(Clip::length).sum();
                let length = film.clips[index].length();
                film.cut(start, start + length);
                format!("Removed a clip ({})", seconds(length))
            }
            Edit::Split { time } => {
                let film = data.film_mut()?;
                let before = film.clips.len();
                film.split(time);
                ensure!(film.clips.len() > before, "there is already a cut at {time:.2}, or the film doesn't reach it");
                format!("Split at {}", seconds(time))
            }
            Edit::CutRanges { mut ranges } => {
                let film = data.film_mut()?;
                let length = film.length();
                ensure!(!ranges.is_empty(), "no ranges given");
                for (start, end) in &mut ranges {
                    ensure!(start.is_finite() && end.is_finite() && *start < *end, "range {start}-{end} is not valid");
                    *start = start.max(0.0);
                    *end = end.min(length);
                }
                // From the end backwards, so earlier times stay correct. Overlaps are cut once.
                ranges.sort_by(|a, b| b.0.total_cmp(&a.0));
                let mut limit = f64::INFINITY;
                for (start, end) in ranges {
                    let end = end.min(limit);
                    limit = limit.min(start);
                    if end - start >= MIN_LENGTH / 2.0 {
                        film.cut(start, end);
                    }
                }
                let removed = length - film.length();
                ensure!(removed > 0.0, "those ranges are outside the film, which is {length:.2} s long");
                format!("Cut {}", seconds(removed))
            }
            Edit::AddDesign { design, at, duration, values } => {
                let found = data.design(&design)?;
                let (name, duration) = (found.name.clone(), duration.unwrap_or(found.duration));
                check_values(found, &values)?;
                let film = data.film_mut()?;
                let length = film.length();
                ensure!(at >= 0.0 && at < length, "the film is {length:.2} s long, so nothing can start at {at:.2}");
                let duration = duration.min(length - at);
                ensure!(duration >= MIN_LENGTH, "a design needs a longer duration");
                film.overlays.push(Overlay { id: new_id("o"), design, at, duration, values, caption: false });
                format!("Added {name} at {}", seconds(at))
            }
            Edit::UpdateDesign { placed, at, duration, values } => {
                let film = data.film()?;
                let length = film.length();
                let mut new = film.overlays.iter().find(|o| o.id == placed).context("no placed design with that id")?.clone();
                let design = data.design(&new.design)?;
                check_values(design, &values)?;
                let name = design.name.clone();
                new.at = at.unwrap_or(new.at).clamp(0.0, (length - MIN_LENGTH).max(0.0));
                new.duration = duration.unwrap_or(new.duration).clamp(MIN_LENGTH, (length - new.at).max(MIN_LENGTH));
                new.values.extend(values);
                *data.film_mut()?.overlays.iter_mut().find(|o| o.id == placed).unwrap() = new;
                format!("Changed {name}")
            }
            Edit::RemoveDesign { placed } => {
                let film = data.film_mut()?;
                let before = film.overlays.len();
                film.overlays.retain(|o| o.id != placed);
                ensure!(film.overlays.len() < before, "no placed design with that id");
                "Removed a design from the film".into()
            }
            Edit::AddSound { asset, at, start, end, volume, fade_in, fade_out, duck } => {
                let length = data.film()?.length();
                ensure!(at >= 0.0 && at < length, "the film is {length:.2} s long, so nothing can start at {at:.2}");
                let end = end.unwrap_or_else(|| start + length - at);
                let sound = data.sound(Sound { id: new_id("m"), asset, at, start, end, volume: volume.unwrap_or(1.0), fade_in, fade_out, duck: duck.unwrap_or(1.0) })?;
                let name = data.asset(&sound.asset)?.name.clone();
                data.film_mut()?.sounds.push(sound);
                format!("Added the sound {name} at {}", seconds(at))
            }
            Edit::UpdateSound { sound, at, start, end, volume, fade_in, fade_out, duck } => {
                let film = data.film()?;
                let length = film.length();
                let old = film.sounds.iter().find(|s| s.id == sound).context("no sound with that id")?.clone();
                let new = data.sound(Sound { at: at.unwrap_or(old.at).clamp(0.0, (length - MIN_LENGTH).max(0.0)), start: start.unwrap_or(old.start), end: end.unwrap_or(old.end), volume: volume.unwrap_or(old.volume),
                    fade_in: fade_in.unwrap_or(old.fade_in), fade_out: fade_out.unwrap_or(old.fade_out), duck: duck.unwrap_or(old.duck), ..old })?;
                *data.film_mut()?.sounds.iter_mut().find(|s| s.id == sound).unwrap() = new;
                "Changed a sound".into()
            }
            Edit::AddLayer { asset, at, duration, start, place } => {
                let source = data.asset(&asset)?;
                ensure!(matches!(source.kind, Kind::Video | Kind::Image), "{} can't be seen", source.name);
                let name = source.name.clone();
                let layer = Layer { id: new_id("l"), asset, at, duration: duration.unwrap_or(4.0), start: start.unwrap_or(0.0), x: 0.5, y: 0.5, width: 1.0, height: 1.0, opacity: 1.0, fade: 0.0, volume: 0.0 };
                let layer = data.layer(layer, place)?;
                data.film_mut()?.layers.push(layer);
                format!("Put {name} over the film at {}", seconds(at))
            }
            Edit::UpdateLayer { layer, at, duration, start, place } => {
                let old = data.film()?.layers.iter().find(|l| l.id == layer).context("no layer with that id")?.clone();
                let new = data.layer(Layer { at: at.unwrap_or(old.at), duration: duration.unwrap_or(old.duration), start: start.unwrap_or(old.start), ..old }, place)?;
                *data.film_mut()?.layers.iter_mut().find(|l| l.id == layer).unwrap() = new;
                "Changed a layer".into()
            }
            Edit::Remove { ids } => {
                ensure!(!ids.is_empty(), "say what to remove");
                let film = data.film_mut()?;
                for id in &ids {
                    let there = film.clips.iter().map(|x| &x.id).chain(film.overlays.iter().map(|x| &x.id)).chain(film.sounds.iter().map(|x| &x.id)).chain(film.layers.iter().map(|x| &x.id)).any(|x| x == id);
                    ensure!(there, "nothing on the film has the id {id}");
                }
                film.overlays.retain(|o| !ids.contains(&o.id));
                film.sounds.retain(|s| !ids.contains(&s.id));
                film.layers.retain(|l| !ids.contains(&l.id));
                // Clips last, because what sits on one goes with it.
                let clips: Vec<_> = film.clips.iter().map(|c| c.id.clone()).filter(|c| ids.contains(c)).collect();
                for clip in clips { Edit::RemoveClip { clip }.apply(data)?; }
                format!("Removed {}", if ids.len() == 1 { "something from the film".into() } else { format!("{} things from the film", ids.len()) })
            }
            Edit::SetCaptions { lines, design, values } => {
                let design = design.unwrap_or("subtitle".into());
                let found = data.design(&design)?;
                let field = found.fields.iter().find(|f| f.kind == "text").with_context(|| format!("{} has no text", found.name))?.key.clone();
                check_values(found, &values)?;
                let film = data.film_mut()?;
                let length = film.length();
                film.overlays.retain(|o| !o.caption);
                let mut count = 0;
                for line in lines {
                    let text = line.text.trim();
                    ensure!(line.start.is_finite() && line.end.is_finite() && line.start >= 0.0 && line.end > line.start, "the line {text:?} has no length");
                    if text.is_empty() || line.start > length - MIN_LENGTH { continue }
                    let mut values = values.clone();
                    values.insert(field.clone(), text.into());
                    film.overlays.push(Overlay { id: new_id("o"), design: design.clone(), at: line.start, duration: (line.end.min(length) - line.start).max(MIN_LENGTH), values, caption: true });
                    count += 1;
                }
                if count == 0 { "Took the subtitles off".into() } else { format!("Put {count} subtitle{} on the film", if count == 1 { "" } else { "s" }) }
            }
            Edit::SaveDesign { design, name, description, html, fields, duration } => {
                ensure!(!name.trim().is_empty(), "a design needs a name");
                ensure!(html.len() <= 200_000, "a design can be at most 200 KB of HTML");
                check_fields(&fields, &["text", "color", "image"])?;
                let duration = duration.unwrap_or(4.0);
                ensure!((0.2..=600.0).contains(&duration), "duration must be 0.2 to 600 seconds");
                let mut new = Design { id: new_id("d"), name: name.clone(), description, html, fields, duration, built_in: false };
                match design {
                    Some(id) => {
                        let old = data.designs.iter_mut().find(|d| d.id == id).context("no design with that id")?;
                        ensure!(!old.built_in, "built-in designs can't be changed; save a new one");
                        new.id = id;
                        *old = new;
                        format!("Updated the design {name}")
                    }
                    None => {
                        data.designs.push(new);
                        format!("Made the design {name}")
                    }
                }
            }
            Edit::DeleteDesign { design } => {
                let found = data.design(&design)?;
                ensure!(!found.built_in, "built-in designs can't be deleted");
                let name = found.name.clone();
                ensure!(!data.films.iter().any(|f| f.overlays.iter().any(|o| o.design == design)), "{name} is used in a film");
                data.designs.retain(|d| d.id != design);
                format!("Deleted the design {name}")
            }
            Edit::SaveScene { scene, name, engine, code, duration, files, fields, values } => {
                ensure!(!name.trim().is_empty(), "a scene needs a name");
                ensure!(!code.trim().is_empty() && code.len() <= 400_000, "a scene needs code, 400 KB at most");
                let duration = duration.unwrap_or(5.0);
                ensure!((0.1..=600.0).contains(&duration), "duration must be 0.1 to 600 seconds");
                check_fields(&fields, &["text", "color", "number"])?;
                let mut new = Scene { id: new_id("s"), name: name.clone(), engine, code, duration, files, fields, values, asset: None, stale: false };
                data.check_scene(&new)?;
                match scene {
                    Some(id) => {
                        let old = data.scenes.iter_mut().find(|s| s.id == id).context("no scene with that id")?;
                        (new.id, new.asset, new.stale) = (id, old.asset.clone(), old.stale || !old.same(&new));
                        *old = new;
                        format!("Updated the scene {name}")
                    }
                    None => {
                        data.scenes.push(new);
                        format!("Made the scene {name}")
                    }
                }
            }
            Edit::UpdateScene { scene, name, duration, files, values } => {
                let old = data.scene(&scene)?;
                let mut new = old.clone();
                if let Some(name) = name { ensure!(!name.trim().is_empty(), "a scene needs a name"); new.name = name; }
                if let Some(duration) = duration { ensure!((0.1..=600.0).contains(&duration), "duration must be 0.1 to 600 seconds"); new.duration = duration; }
                new.files.extend(files);
                new.values.extend(values);
                data.check_scene(&new)?;
                new.stale |= !old.same(&new);
                let text = format!("Changed {}", new.name);
                *data.scenes.iter_mut().find(|s| s.id == scene).unwrap() = new;
                text
            }
            Edit::DeleteScene { scene } => {
                let name = data.scene(&scene)?.name.clone();
                data.scenes.retain(|s| s.id != scene);
                format!("Deleted the scene {name}")
            }
            Edit::UpdateAsset { asset, name, note, tags } => {
                let found = data.assets.iter_mut().find(|a| a.id == asset).context("no asset with that id")?;
                if let Some(name) = name { found.name = name; }
                if let Some(note) = note { found.note = note; }
                if let Some(tags) = tags { found.tags = tags; }
                format!("Updated {}", found.name)
            }
            Edit::RemoveAsset { asset } => {
                let name = data.asset(&asset)?.name.clone();
                ensure!(!data.films.iter().any(|f| f.clips.iter().any(|c| c.asset == asset) || f.sounds.iter().any(|s| s.asset == asset) || f.layers.iter().any(|l| l.asset == asset)), "{name} is used in a film");
                data.assets.retain(|a| a.id != asset);
                format!("Took {name} out of the library")
            }
        })
    }
}

fn check_focus(focus: f64) -> Result<f64> {
    ensure!((0.0..=1.0).contains(&focus), "focus must be from 0 to 1");
    Ok(focus)
}

fn check_values(design: &Design, values: &BTreeMap<String, String>) -> Result<()> {
    for key in values.keys() {
        ensure!(design.fields.iter().any(|f| &f.key == key), "{} has no field {key}; it has: {}", design.name,
            design.fields.iter().map(|f| f.key.as_str()).collect::<Vec<_>>().join(", "));
    }
    Ok(())
}

pub fn new_id(prefix: &str) -> String {
    let mut bytes = [0u8; 5];
    getrandom::fill(&mut bytes).expect("the system has no random numbers");
    prefix.chars().chain(bytes.iter().flat_map(|b| {
        [b >> 4, b & 15].map(|n| char::from_digit(n as u32, 16).unwrap())
    })).collect()
}

/// Put real ids in place of `$0`, only where an id belongs: a title may well say `$50`.
fn fill_in(edit: &mut serde_json::Value, made: &[(String, Option<String>)]) -> Result<()> {
    use serde_json::Value;
    fn ids(value: &mut Value, made: &[(String, Option<String>)]) -> Result<()> {
        match value {
            Value::String(text) => if let Some(n) = text.strip_prefix('$').and_then(|n| n.parse::<usize>().ok()) {
                *text = made.get(n).with_context(|| format!("${n} comes later"))?.1.clone().with_context(|| format!("edit {n} didn't make exactly one thing, so ${n} means nothing"))?;
            },
            Value::Array(list) => for v in list { ids(v, made)?; },
            Value::Object(map) => for v in map.values_mut() { ids(v, made)?; },
            _ => {}
        }
        Ok(())
    }
    for (key, value) in edit.as_object_mut().into_iter().flatten() {
        match key.as_str() {
            "asset" | "clip" | "placed" | "sound" | "layer" | "design" | "scene" | "film" | "ids" | "files" => ids(value, made)?,
            "clips" => for clip in value.as_array_mut().into_iter().flatten() { fill_in(clip, made)?; },
            _ => {}
        }
    }
    Ok(())
}

struct Step {
    before: Data,
    text: String,
}

pub struct Store {
    pub data: Data,
    file: PathBuf,
    undo: Vec<Step>,
    redo: Vec<Step>,
}

impl Store {
    pub fn open(file: PathBuf, built_in: Vec<Design>) -> Result<Self> {
        let mut data: Data = match fs::read(&file) {
            Ok(bytes) => serde_json::from_slice(&bytes).with_context(|| format!("{} is damaged", file.display()))?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Data::default(),
            Err(error) => return Err(error).with_context(|| format!("can't read {}", file.display())),
        };
        data.designs.retain(|d| !d.built_in);
        data.designs.splice(0..0, built_in);
        if data.films.is_empty() {
            Edit::NewFilm { name: "Untitled".into() }.apply(&mut data)?;
        }
        Ok(Self { data, file, undo: vec![], redo: vec![] })
    }

    fn save(&self) -> Result<()> {
        let part = self.file.with_extension("part");
        fs::write(&part, serde_json::to_vec_pretty(&self.data)?)?;
        fs::rename(&part, &self.file)?;
        Ok(())
    }

    /// Apply one edit. If it can't be applied or saved, nothing changes.
    #[cfg(test)]
    pub fn edit(&mut self, edit: Edit) -> Result<String> { self.step(|data| edit.apply(data)) }

    /// Apply several edits as one step. If one can't be applied, none are. In a later edit, `$0` is what
    /// the first one made, `$1` what the second made, and so on. Returns what each did and made.
    pub fn batch(&mut self, edits: Vec<serde_json::Value>) -> Result<Vec<(String, Option<String>)>> {
        ensure!((1..=500).contains(&edits.len()), "give 1 to 500 edits");
        let mut all: Vec<(String, Option<String>)> = vec![];
        let count = edits.len();
        self.step(|data| {
            for (n, mut value) in edits.into_iter().enumerate() {
                let which = || if count > 1 { format!("edit {n}, counting from 0") } else { "can't do that".into() };
                fill_in(&mut value, &all).with_context(which)?;
                let edit = match value["edit"].as_str() {
                    Some("start_scene") => crate::scenes::begin(data, value).with_context(which)?,
                    Some("set_captions") => { crate::speech::fill_lines(&mut value, data).with_context(which)?; serde_json::from_value(value).context("those arguments don't fit").with_context(which)? }
                    _ => serde_json::from_value(value).context("those arguments don't fit").with_context(which)?,
                };
                let (before, films) = (data.ids(), data.films.len());
                let done = edit.apply(data);
                let text = if count > 1 { done.with_context(which)? } else { done? };
                let mut new = data.ids().into_iter().filter(|id| !before.contains(id));
                // A copied film brings many new ids, but it is one thing.
                all.push((text, if data.films.len() > films { Some(data.film.clone()) } else { new.next().filter(|_| new.next().is_none()) }));
            }
            Ok(if count == 1 { all[0].0.clone() } else { format!("{count} changes: {}", all[0].0) })
        })?;
        Ok(all)
    }

    fn step(&mut self, change: impl FnOnce(&mut Data) -> Result<String>) -> Result<String> {
        let before = self.data.clone();
        let done = change(&mut self.data).and_then(|text| self.save().map(|()| text));
        match done {
            Ok(text) => {
                self.undo.push(Step { before, text: text.clone() });
                if self.undo.len() > UNDO_LIMIT { self.undo.remove(0); }
                self.redo.clear();
                Ok(text)
            }
            Err(error) => {
                self.data = before;
                Err(error)
            }
        }
    }

    /// Add files to the library. This can't be undone, because it changes nothing else.
    pub fn add_asset(&mut self, asset: Asset) -> Result<Asset> {
        if let Some(known) = self.data.assets.iter().find(|a| a.path == asset.path) {
            return Ok(known.clone());
        }
        self.data.assets.push(asset.clone());
        // Keep it when undoing an earlier edit.
        for step in self.undo.iter_mut().chain(&mut self.redo) { step.before.assets.push(asset.clone()); }
        self.save()?;
        Ok(asset)
    }

    /// Record the video made from a scene. A second render replaces the first wherever it is used.
    pub fn rendered(&mut self, scene: &Scene, mut video: Asset) -> Result<Asset> {
        let known = scene.asset.clone().or_else(|| self.data.scene(&scene.id).ok()?.asset.clone()).and_then(|id| self.data.asset(&id).ok().cloned());
        if let Some(old) = known {
            (video.id, video.version, video.note, video.tags) = (old.id, old.version + 1, old.note, old.tags);
        }
        let place = |data: &mut Data| {
            replace(data, &video);
            if let Some(s) = data.scenes.iter_mut().find(|s| s.id == scene.id) {
                s.asset = Some(video.id.clone());
                s.stale = !s.same(scene);
            }
        };
        place(&mut self.data);
        for step in self.undo.iter_mut().chain(&mut self.redo) { place(&mut step.before); }
        self.save()?;
        Ok(video)
    }

    /// Point an asset at another file: it moved, or there is a better copy. Undo doesn't cover this, as with `add_asset`.
    pub fn relink(&mut self, id: &str, mut new: Asset) -> Result<Asset> {
        let old = self.data.asset(id)?.clone();
        ensure!(new.kind == old.kind, "{} isn't the same kind of file as {}", new.name, old.name);
        if let Some(other) = self.data.assets.iter().find(|a| a.path == new.path && a.id != id) { bail!("that file is already in the library as {}", other.id); }
        if new.kind != Kind::Image {
            let ends = |f: &Film| -> Vec<f64> { f.clips.iter().filter(|c| c.asset == id).map(|c| c.end).chain(f.sounds.iter().filter(|s| s.asset == id).map(|s| s.end)).chain(f.layers.iter().filter(|l| l.asset == id).map(|l| l.start + l.duration)).collect() };
            let last = self.data.films.iter().flat_map(ends).fold(0.0, f64::max);
            // The same recording can differ by a few frames between copies.
            ensure!(last <= new.duration + 0.25, "that file is {}, and films use this one up to {}", seconds(new.duration), seconds(last));
        }
        (new.id, new.name, new.version, new.note, new.tags) = (old.id, old.name, old.version + 1, old.note, old.tags);
        replace(&mut self.data, &new);
        for step in self.undo.iter_mut().chain(&mut self.redo).filter(|s| s.before.assets.iter().any(|a| a.id == id)) { replace(&mut step.before, &new); }
        self.save()?;
        Ok(new)
    }

    /// The newest changes, newest first: what undo would take back, and what redo would bring back.
    pub fn history(&self, most: usize) -> (Vec<&str>, Vec<&str>) {
        let last = |steps: &'_ [Step]| -> Vec<usize> { (0..steps.len()).rev().take(most).collect() };
        (last(&self.undo).into_iter().map(|i| self.undo[i].text.as_str()).collect(), last(&self.redo).into_iter().map(|i| self.redo[i].text.as_str()).collect())
    }

    pub fn undo(&mut self) -> Result<String> {
        let step = self.undo.pop().context("nothing to undo")?;
        let after = std::mem::replace(&mut self.data, step.before);
        self.redo.push(Step { before: after, text: step.text.clone() });
        self.save()?;
        Ok(format!("Undid: {}", step.text))
    }

    pub fn redo(&mut self) -> Result<String> {
        let step = self.redo.pop().context("nothing to redo")?;
        let before = std::mem::replace(&mut self.data, step.before);
        self.undo.push(Step { before, text: step.text.clone() });
        self.save()?;
        Ok(format!("Redid: {}", step.text))
    }

    pub fn can_undo(&self) -> bool { !self.undo.is_empty() }
    pub fn can_redo(&self) -> bool { !self.redo.is_empty() }
}

/// Put a file in place of the one an asset had, and keep clips inside it.
fn replace(data: &mut Data, new: &Asset) {
    match data.assets.iter_mut().find(|a| a.id == new.id) { Some(a) => *a = new.clone(), None => data.assets.push(new.clone()) }
    if new.kind == Kind::Image { return; }
    for clip in data.films.iter_mut().flat_map(|f| &mut f.clips).filter(|c| c.asset == new.id) {
        clip.end = clip.end.min(new.duration);
        clip.start = clip.start.min((clip.end - MIN_LENGTH).max(0.0));
    }
    for sound in data.films.iter_mut().flat_map(|f| &mut f.sounds).filter(|s| s.asset == new.id) {
        sound.end = sound.end.min(new.duration);
        sound.start = sound.start.min((sound.end - MIN_LENGTH).max(0.0));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        let file = std::env::temp_dir().join(new_id("workprint-test-")).with_extension("json");
        let design = Design { id: "title".into(), name: "Title".into(), description: String::new(), html: String::new(),
            fields: vec![Field { key: "text".into(), label: "Text".into(), kind: "text".into(), default: String::new(), min: None, max: None }], duration: 2.0, built_in: true };
        let mut store = Store::open(file, vec![design]).unwrap();
        for id in ["a", "b"] {
            store.add_asset(Asset { id: id.into(), name: id.into(), path: id.into(), kind: Kind::Video, duration: 10.0,
                width: 1920, height: 1080, fps: 30.0, note: String::new(), tags: vec![], version: 0 }).unwrap();
            store.edit(Edit::AddClip { asset: id.into(), start: 0.0, end: None, index: None, look: Look::default() }).unwrap();
        }
        store
    }
    fn clips(store: &Store) -> Vec<(String, f64, f64)> {
        store.data.film().unwrap().clips.iter().map(|c| (c.asset.clone(), c.start, c.end)).collect()
    }

    #[test]
    fn cutting_across_clips_closes_the_gap() {
        let mut s = store();
        s.edit(Edit::CutRanges { ranges: vec![(8.0, 13.0)] }).unwrap();
        assert_eq!(clips(&s), [("a".into(), 0.0, 8.0), ("b".into(), 3.0, 10.0)]);
    }

    #[test]
    fn several_ranges_use_the_times_before_the_cut_even_when_they_overlap() {
        let mut s = store();
        s.edit(Edit::CutRanges { ranges: vec![(1.0, 2.0), (4.0, 6.0), (5.0, 7.0)] }).unwrap();
        assert_eq!(clips(&s), [("a".into(), 0.0, 1.0), ("a".into(), 2.0, 4.0), ("a".into(), 7.0, 10.0), ("b".into(), 0.0, 10.0)]);
    }

    #[test]
    fn designs_move_shrink_and_disappear_with_the_film() {
        let mut s = store();
        for at in [1.0, 4.0, 5.0, 12.0] {
            s.edit(Edit::AddDesign { design: "title".into(), at, duration: Some(2.0), values: BTreeMap::new() }).unwrap();
        }
        s.edit(Edit::CutRanges { ranges: vec![(5.0, 8.0)] }).unwrap();
        let placed: Vec<_> = s.data.film().unwrap().overlays.iter().map(|o| (o.at, o.duration)).collect();
        assert_eq!(placed, [(1.0, 2.0), (4.0, 1.0), (9.0, 2.0)]);
    }

    #[test]
    fn a_failed_edit_changes_nothing() {
        let mut s = store();
        let before = s.data.clone();
        assert!(s.edit(Edit::SetClips { clips: vec![NewClip { asset: "a".into(), end: Some(1.0), ..NewClip::default() }, NewClip { asset: "nope".into(), ..NewClip::default() }] }).is_err());
        assert!(s.edit(Edit::CutRanges { ranges: vec![(1.0, 2.0), (f64::NAN, 3.0)] }).is_err());
        assert!(s.edit(Edit::AddClip { asset: "a".into(), start: 11.0, end: None, index: None, look: Look::default() }).is_err());
        assert_eq!(s.data, before);
    }

    #[test]
    fn undo_and_redo_survive_new_assets() {
        let mut s = store();
        s.edit(Edit::Split { time: 3.0 }).unwrap();
        s.add_asset(Asset { id: "n".into(), path: "n".into(), ..s.data.assets[0].clone() }).unwrap();
        s.undo().unwrap();
        assert_eq!(clips(&s).len(), 2);
        assert!(s.data.asset("n").is_ok());
        s.redo().unwrap();
        assert_eq!(clips(&s).len(), 3);
        assert_eq!(Store::open(s.file.clone(), vec![]).unwrap().data.film().unwrap().clips.len(), 3);
    }

    #[test]
    fn rendering_a_scene_again_replaces_its_video_even_after_undo() {
        let mut s = store();
        s.edit(Edit::SaveScene { scene: None, name: "Rings".into(), engine: Engine::Three, code: "1".into(), duration: Some(5.0), files: BTreeMap::new(), fields: vec![], values: BTreeMap::new() }).unwrap();
        let video = |id: &str, duration| Asset { id: id.into(), path: id.into(), duration, ..store().data.assets[0].clone() };
        let first = s.rendered(&s.data.scenes[0].clone(), video("v1", 5.0)).unwrap();
        s.edit(Edit::AddClip { asset: first.id.clone(), start: 0.0, end: None, index: None, look: Look::default() }).unwrap();
        s.edit(Edit::SaveScene { scene: Some(s.data.scenes[0].id.clone()), name: "Rings".into(), engine: Engine::Three, code: "2".into(), duration: Some(3.0), files: BTreeMap::new(), fields: vec![], values: BTreeMap::new() }).unwrap();
        assert!(s.data.scenes[0].stale);
        let again = s.rendered(&s.data.scenes[0].clone(), video("v2", 3.0)).unwrap();
        assert_eq!((again.id.as_str(), again.version), ("v1", 1));
        assert!(!s.data.scenes[0].stale);
        assert_eq!(s.data.film().unwrap().clips[2].end, 3.0);
        s.undo().unwrap();
        assert_eq!(s.data.asset("v1").unwrap().path, PathBuf::from("v2"));
        assert!(s.data.scenes[0].stale, "the older code no longer matches the video");
    }

    #[test]
    fn a_copied_film_leaves_the_first_alone() {
        let mut s = store();
        let first = s.data.film().unwrap().clone();
        let done = s.batch(vec![serde_json::json!({"edit": "duplicate", "id": first.id}), serde_json::json!({"edit": "rename_film", "name": "Short"})]).unwrap();
        assert_eq!(done[0].1.as_deref(), Some(s.data.film.as_str()));
        let copy = s.data.film().unwrap().clone();
        assert_eq!((copy.name.as_str(), copy.clips.len()), ("Short", first.clips.len()));
        assert!(s.edit(Edit::Remove { ids: vec![first.clips[0].id.clone()] }).is_err(), "ids from the first film mean nothing in the copy");
        s.edit(Edit::Remove { ids: vec![copy.clips[0].id.clone()] }).unwrap();
        assert_eq!(s.data.films.iter().find(|f| f.id == first.id), Some(&first));
        assert_eq!(s.history(1).0.len(), 1);
    }

    #[test]
    fn a_moved_file_can_be_found_again() {
        let mut s = store();
        let id = s.data.film().unwrap().clips[0].asset.clone();
        let old = s.data.asset(&id).unwrap().clone();
        let file = |duration, kind| Asset { id: "x".into(), name: "x".into(), path: "elsewhere".into(), duration, kind, ..old.clone() };
        assert!(s.relink(&id, file(0.5, old.kind)).is_err(), "too short for what the film uses");
        assert!(s.relink(&id, file(20.0, Kind::Audio)).is_err());
        let film = s.data.film().unwrap().clone();
        let new = s.relink(&id, file(20.0, old.kind)).unwrap();
        assert_eq!((new.id, new.name, new.version, new.path), (id.clone(), old.name.clone(), old.version + 1, PathBuf::from("elsewhere")));
        assert_eq!(s.data.film().unwrap(), &film);
        s.edit(Edit::RenameFilm { name: "B".into() }).unwrap();
        s.undo().unwrap();
        assert_eq!(s.data.asset(&id).unwrap().path, PathBuf::from("elsewhere"), "undo doesn't bring back a file that is gone");
    }

    #[test]
    fn film_time_maps_to_source_time() {
        let mut s = store();
        s.edit(Edit::TrimClip { clip: s.data.film().unwrap().clips[0].id.clone(), start: 2.0, end: 5.0 }).unwrap();
        let film = s.data.film().unwrap();
        assert_eq!(film.at(1.0), Some((0, 3.0)));
        assert_eq!(film.at(3.5), Some((1, 0.5)));
        assert_eq!(film.at(99.0), Some((1, 10.0)));
    }

    fn many(s: &mut Store, edits: serde_json::Value) -> Result<Vec<(String, Option<String>)>> { s.batch(serde_json::from_value(edits).unwrap()) }

    #[test]
    fn a_batch_is_one_step_and_all_or_nothing() {
        use serde_json::json;
        let mut s = store();
        let before = s.data.clone();
        assert!(many(&mut s, json!([{"edit": "split", "time": 3}, {"edit": "split", "time": 99}])).is_err());
        assert_eq!(s.data, before);
        let made = many(&mut s, json!([{"edit": "add_clip", "asset": "a", "end": 2, "index": 0}, {"edit": "update_clip", "clip": "$0", "speed": 2, "join": {"kind": "black", "seconds": 0.5}}, {"edit": "add_sound", "asset": "b", "volume": 0.4}])).unwrap();
        let film = s.data.film().unwrap();
        assert_eq!((Some(&film.clips[0].id), film.clips[0].length()), (made[0].1.as_ref(), 1.0));
        assert_eq!((film.sounds[0].start, film.sounds[0].end), (0.0, 10.0));
        s.undo().unwrap();
        assert_eq!(s.data, before);
        // Only ids are filled in, never words, and only when there is one to mean.
        many(&mut s, json!([{"edit": "add_clip", "asset": "a", "end": 2, "index": 0}, {"edit": "add_design", "design": "title", "at": 0.5, "duration": 1}, {"edit": "rename_film", "name": "$0"}])).unwrap();
        assert_eq!(s.data.film().unwrap().name, "$0");
        assert!(many(&mut s, json!([{"edit": "set_clips", "clips": [{"asset": "a"}, {"asset": "b"}]}, {"edit": "update_clip", "clip": "$0", "speed": 2}])).is_err());
        // A clip and what sits on it can go together, in any order.
        let film = s.data.film().unwrap();
        let ids = [film.clips[0].id.clone(), film.overlays[0].id.clone()];
        many(&mut s, json!([{"edit": "remove", "ids": ids}, {"edit": "set_captions", "design": "title", "srt": "1\n00:00:01,000 --> 00:00:02,000\n$5 each"}])).unwrap();
        let film = s.data.film().unwrap();
        assert_eq!((film.clips.len(), film.overlays.len()), (before.film().unwrap().clips.len(), 1));
    }

    #[test]
    fn what_is_placed_stays_beside_its_picture() {
        use serde_json::json;
        let mut s = store();
        many(&mut s, json!([{"edit": "add_design", "design": "title", "at": 12, "duration": 2}, {"edit": "add_sound", "asset": "a"}, {"edit": "add_sound", "asset": "a", "at": 12}, {"edit": "add_layer", "asset": "b", "at": 12, "width": 0.3}])).unwrap();
        let placed = |s: &Store| { let f = s.data.film().unwrap(); (f.overlays[0].at, f.sounds[0].at, f.sounds[1].at, f.layers[0].at) };
        let first = s.data.film().unwrap().clips[0].id.clone();
        many(&mut s, json!([{"edit": "update_clip", "clip": first, "end": 6}])).unwrap();
        assert_eq!(placed(&s), (8.0, 0.0, 8.0, 8.0));
        many(&mut s, json!([{"edit": "update_clip", "clip": first, "speed": 2}])).unwrap();
        assert_eq!(placed(&s), (5.0, 0.0, 5.0, 5.0));
        many(&mut s, json!([{"edit": "update_clip", "clip": first, "index": 1}])).unwrap();
        assert_eq!(placed(&s), (2.0, 0.0, 2.0, 2.0));
        many(&mut s, json!([{"edit": "cut_ranges", "ranges": [[1, 3]]}])).unwrap();
        let f = s.data.film().unwrap();
        assert_eq!((f.sounds[0].at, f.sounds[1].at, f.sounds[1].start, f.layers[0].at, f.layers[0].start), (0.0, 1.0, 1.0, 1.0, 1.0));
    }

    #[test]
    fn clips_can_be_fast_split_and_moving() {
        use serde_json::json;
        let mut s = store();
        let id = s.data.film().unwrap().clips[0].id.clone();
        many(&mut s, json!([{"edit": "update_clip", "clip": id, "speed": 2, "to": {"zoom": 2}}])).unwrap();
        assert_eq!(s.data.film().unwrap().at(1.0), Some((0, 2.0)));
        s.edit(Edit::Split { time: 2.5 }).unwrap();
        let f = s.data.film().unwrap();
        assert_eq!((f.clips[0].end, f.clips[1].start, f.clips[0].to.unwrap().zoom, f.clips[1].zoom, f.clips[1].to.unwrap().zoom), (5.0, 5.0, 1.5, 1.5, 2.0));
        many(&mut s, json!([{"edit": "update_clip", "clip": id, "to": null}])).unwrap();
        assert!(s.data.film().unwrap().clips[0].to.is_none());
        assert!(many(&mut s, json!([{"edit": "update_clip", "clip": id, "speed": 9}])).is_err());
    }

    #[test]
    fn subtitles_are_replaced_together() {
        use serde_json::json;
        let mut s = store();
        s.data.designs.push(Design { id: "subtitle".into(), ..s.data.designs[0].clone() });
        s.edit(Edit::AddDesign { design: "title".into(), at: 1.0, duration: None, values: BTreeMap::new() }).unwrap();
        many(&mut s, json!([{"edit": "set_captions", "lines": [{"start": 0, "end": 1, "text": "One"}, {"start": 1, "end": 2, "text": "Two"}]}])).unwrap();
        many(&mut s, json!([{"edit": "set_captions", "lines": [{"start": 0, "end": 1, "text": "Three"}]}])).unwrap();
        assert_eq!(s.data.film().unwrap().overlays.iter().map(|o| o.caption).collect::<Vec<_>>(), [false, true]);
    }
}
