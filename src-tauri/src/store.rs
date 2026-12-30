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
}

fn yes() -> bool { true }
fn half() -> f64 { 0.5 }

impl Clip {
    pub fn length(&self) -> f64 {
        self.end - self.start
    }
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
}

impl Film {
    pub fn length(&self) -> f64 {
        self.clips.iter().map(Clip::length).sum()
    }

    /// The clip at a film time, and the matching time in its source.
    pub fn at(&self, time: f64) -> Option<(usize, f64)> {
        let mut from = 0.0;
        for (index, clip) in self.clips.iter().enumerate() {
            if time < from + clip.length() || index + 1 == self.clips.len() {
                return Some((index, (clip.start + time - from).clamp(clip.start, clip.end)));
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
                let point = self.clips[index].start + time - from;
                let mut right = self.clips[index].clone();
                right.id = new_id("c");
                right.start = point;
                self.clips[index].end = point;
                self.clips.insert(index + 1, right);
                return index + 1;
            }
            from += length;
        }
        self.clips.len()
    }

    /// Remove a stretch of the film and close the gap. Designs after it move with the film.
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
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Field {
    pub key: String,
    pub label: String,
    /// `text`, `color` or `image` (an image asset's id).
    pub kind: String,
    pub default: String,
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
    pub fn film(&self) -> Result<&Film> {
        self.films.iter().find(|f| f.id == self.film).context("no film is open; call new_film")
    }
    fn film_mut(&mut self) -> Result<&mut Film> {
        let id = &self.film;
        self.films.iter_mut().find(|f| &f.id == id).context("no film is open; call new_film")
    }

    /// Check a clip against its source, and pull it inside the source's length.
    fn clip(&self, asset: &str, start: f64, end: Option<f64>) -> Result<Clip> {
        let source = self.asset(asset)?;
        ensure!(source.kind == Kind::Video, "{} is not a video", source.name);
        let start = start.max(0.0);
        let end = end.unwrap_or(source.duration).min(source.duration);
        ensure!(start.is_finite() && end - start >= MIN_LENGTH,
            "clip {start:.2}-{end:.2} is empty; {} is {:.2} s long", source.name, source.duration);
        Ok(Clip { id: new_id("c"), asset: asset.into(), start, end, fill: true, focus: 0.5 })
    }
}

/// One change to the library, films or designs.
#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "edit", rename_all = "snake_case")]
pub enum Edit {
    NewFilm { name: String, #[serde(default)] shape: Option<String> },
    OpenFilm { film: String },
    RenameFilm { name: String },
    SetShape { shape: String },
    DeleteFilm { film: String },
    AddClip { asset: String, #[serde(default)] start: f64, #[serde(default)] end: Option<f64>, #[serde(default)] index: Option<usize> },
    SetClips { clips: Vec<NewClip> },
    TrimClip { clip: String, start: f64, end: f64 },
    FrameClip { clip: String, #[serde(default)] fill: Option<bool>, #[serde(default)] focus: Option<f64> },
    MoveClip { clip: String, index: usize },
    RemoveClip { clip: String },
    Split { time: f64 },
    CutRanges { ranges: Vec<(f64, f64)> },
    AddDesign { design: String, at: f64, #[serde(default)] duration: Option<f64>, #[serde(default)] values: BTreeMap<String, String> },
    UpdateDesign { placed: String, #[serde(default)] at: Option<f64>, #[serde(default)] duration: Option<f64>, #[serde(default)] values: BTreeMap<String, String> },
    RemoveDesign { placed: String },
    SaveDesign { #[serde(default)] design: Option<String>, name: String, #[serde(default)] description: String, html: String, #[serde(default)] fields: Vec<Field>, #[serde(default)] duration: Option<f64> },
    DeleteDesign { design: String },
    UpdateAsset { asset: String, #[serde(default)] name: Option<String>, #[serde(default)] note: Option<String>, #[serde(default)] tags: Option<Vec<String>> },
    RemoveAsset { asset: String },
}

#[derive(Clone, Debug, Deserialize)]
pub struct NewClip {
    pub asset: String,
    #[serde(default = "yes")]
    pub fill: bool,
    #[serde(default = "half")]
    pub focus: f64,
    #[serde(default)]
    pub start: f64,
    #[serde(default)]
    pub end: Option<f64>,
}

fn shape(name: &str) -> Result<(u32, u32)> {
    Ok(match name {
        "wide" => (1920, 1080),
        "tall" => (1080, 1920),
        "square" => (1080, 1080),
        other => bail!("shape must be wide, tall or square, not {other}"),
    })
}

fn seconds(value: f64) -> String {
    if value >= 60.0 { format!("{}:{:02}", value as u64 / 60, value as u64 % 60) } else { format!("{value:.1} s") }
}

impl Edit {
    /// Apply the edit, and say what it did in a few words.
    fn apply(self, data: &mut Data) -> Result<String> {
        Ok(match self {
            Edit::NewFilm { name, shape: s } => {
                let (width, height) = shape(s.as_deref().unwrap_or("wide"))?;
                let film = Film { id: new_id("f"), name: name.clone(), width, height, clips: vec![], overlays: vec![] };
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
            Edit::SetShape { shape: s } => {
                let (width, height) = shape(&s)?;
                let film = data.film_mut()?;
                (film.width, film.height) = (width, height);
                format!("Made the film {s}")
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
            Edit::AddClip { asset, start, end, index } => {
                let clip = data.clip(&asset, start, end)?;
                let name = data.asset(&asset)?.name.clone();
                let text = format!("Added {} of {name}", seconds(clip.length()));
                let film = data.film_mut()?;
                let index = index.unwrap_or(film.clips.len()).min(film.clips.len());
                film.clips.insert(index, clip);
                text
            }
            Edit::SetClips { clips } => {
                let clips = clips.into_iter().map(|c| Ok(Clip { fill: c.fill, focus: check_focus(c.focus)?, ..data.clip(&c.asset, c.start, c.end)? })).collect::<Result<Vec<_>>>()?;
                let film = data.film_mut()?;
                film.clips = clips;
                let length = film.length();
                film.overlays.retain(|o| o.at < length);
                format!("Rebuilt the film: {} clips, {}", film.clips.len(), seconds(length))
            }
            Edit::TrimClip { clip, start, end } => {
                let film = data.film()?;
                let index = film.clips.iter().position(|c| c.id == clip).context("no clip with that id")?;
                let mut new = data.clip(&film.clips[index].asset, start, Some(end))?;
                (new.id, new.fill, new.focus) = (clip, film.clips[index].fill, film.clips[index].focus);
                let film = data.film_mut()?;
                let change = new.length() - film.clips[index].length();
                film.clips[index] = new;
                format!("{} a clip by {}", if change < 0.0 { "Shortened" } else { "Extended" }, seconds(change.abs()))
            }
            Edit::FrameClip { clip, fill, focus } => {
                let found = data.film_mut()?.clips.iter_mut().find(|c| c.id == clip).context("no clip with that id")?;
                if let Some(focus) = focus { found.focus = check_focus(focus)?; }
                if let Some(fill) = fill { found.fill = fill; }
                "Reframed a clip".into()
            }
            Edit::MoveClip { clip, index } => {
                let film = data.film_mut()?;
                let from = film.clips.iter().position(|c| c.id == clip).context("no clip with that id")?;
                let clip = film.clips.remove(from);
                film.clips.insert(index.min(film.clips.len()), clip);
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
                film.overlays.push(Overlay { id: new_id("o"), design, at, duration, values });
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
            Edit::SaveDesign { design, name, description, html, fields, duration } => {
                ensure!(!name.trim().is_empty(), "a design needs a name");
                ensure!(html.len() <= 200_000, "a design can be at most 200 KB of HTML");
                for field in &fields {
                    ensure!(["text", "color", "image"].contains(&field.kind.as_str()), "field kind must be text, color or image");
                    ensure!(field.key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && !field.key.is_empty(),
                        "field key {:?} may use only letters, digits and _", field.key);
                }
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
            Edit::UpdateAsset { asset, name, note, tags } => {
                let found = data.assets.iter_mut().find(|a| a.id == asset).context("no asset with that id")?;
                if let Some(name) = name { found.name = name; }
                if let Some(note) = note { found.note = note; }
                if let Some(tags) = tags { found.tags = tags; }
                format!("Updated {}", found.name)
            }
            Edit::RemoveAsset { asset } => {
                let name = data.asset(&asset)?.name.clone();
                ensure!(!data.films.iter().any(|f| f.clips.iter().any(|c| c.asset == asset)), "{name} is used in a film");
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
            Edit::NewFilm { name: "Untitled".into(), shape: None }.apply(&mut data)?;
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
    pub fn edit(&mut self, edit: Edit) -> Result<String> {
        let before = self.data.clone();
        let done = edit.apply(&mut self.data).and_then(|text| self.save().map(|()| text));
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

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> Store {
        let file = std::env::temp_dir().join(new_id("workprint-test-")).with_extension("json");
        let design = Design { id: "title".into(), name: "Title".into(), description: String::new(), html: String::new(),
            fields: vec![Field { key: "text".into(), label: "Text".into(), kind: "text".into(), default: String::new() }], duration: 2.0, built_in: true };
        let mut store = Store::open(file, vec![design]).unwrap();
        for id in ["a", "b"] {
            store.add_asset(Asset { id: id.into(), name: id.into(), path: id.into(), kind: Kind::Video, duration: 10.0,
                width: 1920, height: 1080, fps: 30.0, note: String::new(), tags: vec![] }).unwrap();
            store.edit(Edit::AddClip { asset: id.into(), start: 0.0, end: None, index: None }).unwrap();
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
        assert!(s.edit(Edit::SetClips { clips: vec![NewClip { asset: "a".into(), fill: true, focus: 0.5, start: 0.0, end: Some(1.0) }, NewClip { asset: "nope".into(), fill: true, focus: 0.5, start: 0.0, end: None }] }).is_err());
        assert!(s.edit(Edit::CutRanges { ranges: vec![(1.0, 2.0), (f64::NAN, 3.0)] }).is_err());
        assert!(s.edit(Edit::AddClip { asset: "a".into(), start: 11.0, end: None, index: None }).is_err());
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
    fn film_time_maps_to_source_time() {
        let mut s = store();
        s.edit(Edit::TrimClip { clip: s.data.film().unwrap().clips[0].id.clone(), start: 2.0, end: 5.0 }).unwrap();
        let film = s.data.film().unwrap();
        assert_eq!(film.at(1.0), Some((0, 3.0)));
        assert_eq!(film.at(3.5), Some((1, 0.5)));
        assert_eq!(film.at(99.0), Some((1, 10.0)));
    }
}
