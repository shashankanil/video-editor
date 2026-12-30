//! What the app can do. The window calls [`App::run`] through a Tauri command, agents through MCP.

use crate::{media::{self, Drawn, EXPORT_FPS}, render::Renderer, store::*};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap, fs, path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError, atomic::{AtomicBool, Ordering}},
};
use tauri::{AppHandle, Emitter};

pub enum Reply {
    Text(String),
    Json(Value),
    /// A label and a JPEG for each.
    Frames(Vec<(String, Vec<u8>)>),
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Export {
    #[default]
    None,
    Running { step: &'static str, progress: f64 },
    Done { path: PathBuf },
    Failed { reason: String },
}

#[derive(Clone, Serialize)]
pub struct Skill {
    pub name: String,
    pub description: String,
    pub text: String,
}

pub struct App {
    handle: AppHandle,
    store: Mutex<Store>,
    pub skills: PathBuf,
    pub token: String,
    exports: PathBuf,
    renderer: Renderer,
    export: Mutex<Export>,
    stop: AtomicBool,
    /// Agents that have connected since the app opened.
    agents: Mutex<Vec<String>>,
    /// What the window last said it was showing.
    watching: Mutex<Value>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn args<T: DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).context("those arguments don't fit")
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(work).await?
}

macro_rules! built_in {
    ($($file:literal),*) => { [$(($file, include_str!(concat!("../../designs/", $file, ".html")))),*] };
}

/// The designs that come with the app. The first line of each file describes it.
fn built_in_designs() -> Vec<Design> {
    #[derive(Deserialize)]
    struct Head { name: String, description: String, duration: f64, fields: Vec<Field> }
    built_in!("title", "lower-third", "caption", "chapter", "number", "quote", "logo", "end-card").into_iter().map(|(id, file)| {
        let (head, html) = file.split_once('\n').expect("a design file has a first line");
        let head: Head = serde_json::from_str(head.trim_start_matches("<!--").trim_end_matches("-->")).expect("a design's first line is JSON");
        Design { id: id.into(), name: head.name, description: head.description, html: html.into(), fields: head.fields, duration: head.duration, built_in: true }
    }).collect()
}

const SKILLS: [(&str, &str); 4] = [
    ("first-cut", include_str!("../../skills/first-cut/SKILL.md")),
    ("tighten", include_str!("../../skills/tighten/SKILL.md")),
    ("make-a-design", include_str!("../../skills/make-a-design/SKILL.md")),
    ("finish", include_str!("../../skills/finish/SKILL.md")),
];

/// Put the app's skills in the user's folder. One the user has edited is left alone.
fn place_skills(folder: &Path) -> Result<()> {
    let shipped = folder.join(".shipped");
    fs::create_dir_all(&shipped)?;
    for (name, text) in SKILLS {
        let (file, copy) = (folder.join(name).join("SKILL.md"), shipped.join(name));
        let now = fs::read(&file).ok();
        if now.is_none() || now == fs::read(&copy).ok() {
            fs::create_dir_all(folder.join(name))?;
            fs::write(&file, text)?;
            fs::write(&copy, text)?;
        }
    }
    Ok(())
}

fn secret(file: &Path) -> Result<String> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    if let Ok(known) = fs::read_to_string(file) && known.len() >= 32 { return Ok(known); }
    let token: String = (0..4).map(|_| new_id("")).collect();
    let _ = fs::remove_file(file);
    fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(file)?.write_all(token.as_bytes())?;
    Ok(token)
}

impl App {
    pub fn open(handle: AppHandle, folder: &Path, exports: PathBuf) -> Result<Self> {
        fs::create_dir_all(folder)?;
        let skills = folder.join("skills");
        place_skills(&skills)?;
        Ok(Self {
            store: Mutex::new(Store::open(folder.join("library.json"), built_in_designs())?),
            token: secret(&folder.join("token"))?,
            renderer: Renderer::new(handle.clone()),
            handle, skills, exports,
            export: Mutex::default(), stop: AtomicBool::new(false), agents: Mutex::default(), watching: Mutex::new(Value::Null),
        })
    }

    pub fn renderer(&self) -> &Renderer { &self.renderer }

    pub fn asset_path(&self, id: &str) -> Option<PathBuf> {
        lock(&self.store).data.asset(id).ok().map(|a| a.path.clone())
    }

    /// Everything the window needs to draw itself.
    pub fn view(&self) -> Value {
        let store = lock(&self.store);
        let missing: Vec<_> = store.data.assets.iter().filter(|a| !a.path.exists()).map(|a| &a.id).collect();
        json!({"data": store.data, "missing": missing, "can_undo": store.can_undo(), "can_redo": store.can_redo(),
            "export": *lock(&self.export), "agents": *lock(&self.agents)})
    }

    fn changed(&self) { let _ = self.handle.emit("changed", self.view()); }

    pub fn seen(&self, agent: String) {
        let agent: String = agent.chars().filter(|c| !c.is_control()).take(40).collect();
        let mut agents = lock(&self.agents);
        agents.retain(|a| a != &agent);
        agents.insert(0, agent);
        drop(agents);
        self.changed();
    }

    pub fn watching(&self, now: Value) { *lock(&self.watching) = now; }

    fn did(&self, who: &str, text: String) -> Reply {
        self.changed();
        let _ = self.handle.emit("did", json!({"who": who, "text": text}));
        Reply::Text(text)
    }

    /// Do one thing by name. `who` is an agent's name, or empty for the user.
    pub async fn run(self: Arc<Self>, name: String, value: Value, who: String) -> Result<Reply> {
        #[derive(Deserialize)] struct Paths { paths: Vec<PathBuf> }
        #[derive(Deserialize)] struct Find { #[serde(default)] query: String, #[serde(default)] kind: Option<Kind> }
        #[derive(Deserialize)] struct Look { #[serde(default)] asset: Option<String>, times: Vec<f64> }
        #[derive(Deserialize)] struct One { design: String }
        #[derive(Deserialize)] struct Named { skill: String }
        #[derive(Deserialize)] struct NewSkill { skill: String, description: String, text: String }
        Ok(match name.as_str() {
            "get_state" => Reply::Json(self.state()?),
            "list_assets" => {
                let find: Find = args(value)?;
                let query = find.query.to_lowercase();
                let store = lock(&self.store);
                let found: Vec<_> = store.data.assets.iter().filter(|a| find.kind.is_none_or(|k| a.kind == k)
                    && query.split_whitespace().all(|word| format!("{} {} {}", a.name, a.note, a.tags.join(" ")).to_lowercase().contains(word))).collect();
                Reply::Json(json!(found))
            }
            "import_assets" => {
                let Paths { paths } = args(value)?;
                let (added, failed) = blocking(move || Ok(gather(&paths))).await?;
                ensure!(!added.is_empty() || !failed.is_empty(), "there are no videos, sounds or images there");
                let mut kept = vec![];
                for asset in added { kept.push(lock(&self.store).add_asset(asset)?); }
                if !kept.is_empty() {
                    let text = if kept.len() == 1 { format!("Added {} to the library", kept[0].name) } else { format!("Added {} files to the library", kept.len()) };
                    self.did(&who, text);
                }
                ensure!(!kept.is_empty(), "{}", failed.join("; "));
                Reply::Json(json!({"added": kept, "failed": failed}))
            }
            "look" => {
                let Look { asset, times } = args(value)?;
                ensure!((1..=12).contains(&times.len()), "give 1 to 12 times");
                match asset {
                    Some(id) => {
                        let path = lock(&self.store).data.asset(&id)?.path.clone();
                        ensure!(media::kind_of(&path) == Some(Kind::Video), "only videos have frames");
                        blocking(move || times.into_iter().map(|t| Ok((format!("{t:.2} s"), media::frame(&path, t, 960.0, true)?))).collect::<Result<_>>().map(Reply::Frames)).await?
                    }
                    None => Reply::Frames(self.look_at_film(&times).await?),
                }
            }
            "play" => {
                if let Some(id) = value.get("asset").and_then(Value::as_str) { lock(&self.store).data.asset(id)?; }
                self.handle.emit("play", value)?;
                Reply::Text("The user is seeing it now".into())
            }
            "undo" => { let text = lock(&self.store).undo()?; self.did(&who, text) }
            "redo" => { let text = lock(&self.store).redo()?; self.did(&who, text) }
            "list_designs" => {
                let store = lock(&self.store);
                Reply::Json(store.data.designs.iter().map(|d| json!({"id": d.id, "name": d.name, "description": d.description, "duration": d.duration, "fields": d.fields})).collect())
            }
            "get_design" => { let One { design } = args(value)?; Reply::Json(json!(lock(&self.store).data.design(&design)?)) }
            "export" => { self.clone().start_export()?; Reply::Text("Export started; follow it with export_status".into()) }
            "export_status" => Reply::Json(json!(*lock(&self.export))),
            "cancel_export" => { self.stop.store(true, Ordering::Relaxed); Reply::Text("Stopping".into()) }
            "list_skills" => Reply::Json(self.list_skills()?.into_iter().map(|s| json!({"name": s.name, "description": s.description})).collect()),
            "get_skill" => { let Named { skill } = args(value)?; Reply::Text(self.skill(&skill)?) }
            "save_skill" => {
                let NewSkill { skill, description, text } = args(value)?;
                ensure!(plain(&skill), "a skill's name may use only lowercase letters, digits and hyphens");
                ensure!(!description.contains(['\n', '\r']) && !description.is_empty(), "the description must be one line");
                ensure!(text.len() <= 100_000, "a skill can be at most 100 KB");
                fs::create_dir_all(self.skills.join(&skill))?;
                // A JSON string is also a valid YAML one, whatever it contains.
                fs::write(self.skills.join(&skill).join("SKILL.md"), format!("---\nname: {skill}\ndescription: {}\n---\n\n{text}\n", json!(description)))?;
                self.did(&who, format!("Saved the skill {skill}"))
            }
            _ => {
                let Value::Object(mut fields) = value else { bail!("those arguments don't fit") };
                fields.insert("edit".into(), name.clone().into());
                let edit: Edit = args(Value::Object(fields))?;
                let text = lock(&self.store).edit(edit)?;
                self.did(&who, text.clone());
                // Agents need the new ids and times; the window gets them from the event.
                if who.is_empty() { Reply::Text(String::new()) } else { Reply::Json(json!({"done": text, "film": self.film()?})) }
            }
        })
    }

    fn film(&self) -> Result<Value> {
        let store = lock(&self.store);
        let film = store.data.film()?;
        let mut from = 0.0;
        let round = |t: f64| (t * 1000.0).round() / 1000.0;
        let clips: Vec<_> = film.clips.iter().map(|c| {
            let at = from;
            from += c.length();
            json!({"id": c.id, "asset": c.asset, "name": store.data.asset(&c.asset).map(|a| a.name.as_str()).unwrap_or("missing"),
                "film_time": [round(at), round(from)], "source_time": [round(c.start), round(c.end)]})
        }).collect();
        Ok(json!({"id": film.id, "name": film.name, "size": [film.width, film.height], "length": round(film.length()), "clips": clips, "designs": film.overlays}))
    }

    fn state(&self) -> Result<Value> {
        let film = self.film()?;
        let films: Vec<_> = lock(&self.store).data.films.iter().map(|f| json!({"id": f.id, "name": f.name})).collect();
        Ok(json!({"film": film, "films": films, "watching": *lock(&self.watching)}))
    }

    pub fn list_skills(&self) -> Result<Vec<Skill>> {
        let mut found = vec![];
        for entry in fs::read_dir(&self.skills)? {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if !plain(&name) { continue }
            let Ok(text) = fs::read_to_string(self.skills.join(&name).join("SKILL.md")) else { continue };
            let raw = text.lines().take(10).find_map(|l| l.strip_prefix("description:")).unwrap_or("").trim();
            let description = serde_json::from_str(raw).unwrap_or_else(|_| raw.to_string());
            found.push(Skill { name, description, text });
        }
        found.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(found)
    }

    pub fn skill(&self, name: &str) -> Result<String> {
        ensure!(plain(name), "no skill named {name}");
        fs::read_to_string(self.skills.join(name).join("SKILL.md")).with_context(|| format!("no skill named {name}"))
    }

    async fn look_at_film(&self, times: &[f64]) -> Result<Vec<(String, Vec<u8>)>> {
        let (film, assets, designs) = self.snapshot()?;
        ensure!(!film.clips.is_empty(), "the film is empty");
        let folder = Folder::new()?;
        let mut frames = vec![];
        for &t in times {
            let t = t.clamp(0.0, (film.length() - 0.01).max(0.0));
            let (index, source_time) = film.at(t).context("the film is empty")?;
            let source = assets.iter().find(|a| a.id == film.clips[index].asset).context("a clip's file is not in the library")?.path.clone();
            let mut over = vec![];
            for o in film.overlays.iter().filter(|o| t >= o.at && t < o.at + o.duration) {
                over.extend(self.renderer.draw(&film, &designs[&o.design], o, &[t - o.at], &folder.0, |_| true).await?);
            }
            let film = film.clone();
            let jpeg = blocking(move || media::film_frame(&film, &source, source_time, &over)).await?;
            frames.push((format!("{t:.2} s"), jpeg));
        }
        Ok(frames)
    }

    fn snapshot(&self) -> Result<(Film, Vec<Asset>, BTreeMap<String, Design>)> {
        let store = lock(&self.store);
        let film = store.data.film()?.clone();
        let designs = film.overlays.iter().map(|o| Ok((o.design.clone(), store.data.design(&o.design)?.clone()))).collect::<Result<_>>()?;
        Ok((film, store.data.assets.clone(), designs))
    }

    fn start_export(self: Arc<Self>) -> Result<()> {
        let (film, assets, designs) = self.snapshot()?;
        ensure!(!film.clips.is_empty(), "the film is empty");
        {
            let mut export = lock(&self.export);
            ensure!(!matches!(*export, Export::Running { .. }), "an export is already running");
            *export = Export::Running { step: "Drawing designs", progress: 0.0 };
        }
        self.stop.store(false, Ordering::Relaxed);
        self.changed();
        tauri::async_runtime::spawn(async move {
            let result = self.export_film(film, assets, designs).await;
            *lock(&self.export) = match result {
                Ok(path) => Export::Done { path },
                Err(_) if self.stop.load(Ordering::Relaxed) => Export::None,
                Err(error) => Export::Failed { reason: format!("{error:#}") },
            };
            self.changed();
        });
        Ok(())
    }

    fn exporting(&self, step: &'static str, progress: f64) {
        let now = Export::Running { step, progress };
        let _ = self.handle.emit("exporting", &now);
        *lock(&self.export) = now;
    }

    async fn export_film(self: &Arc<Self>, film: Film, assets: Vec<Asset>, designs: BTreeMap<String, Design>) -> Result<PathBuf> {
        let folder = Folder::new()?;
        let length = film.length();
        let total: f64 = film.overlays.iter().map(|o| o.duration).sum();
        let (mut drawn, mut before) = (vec![], 0.0);
        for o in &film.overlays {
            let duration = o.duration.min(length - o.at);
            let times: Vec<f64> = (0..(duration * EXPORT_FPS).ceil() as usize).map(|n| n as f64 / EXPORT_FPS).collect();
            let frames = self.renderer.draw(&film, &designs[&o.design], o, &times, &folder.0, |share| {
                self.exporting("Drawing designs", (before + o.duration * share) / total);
                !self.stop.load(Ordering::Relaxed)
            }).await?;
            before += o.duration;
            drawn.push(Drawn { at: o.at, duration, frames });
        }
        fs::create_dir_all(&self.exports)?;
        let safe: String = film.name.chars().map(|c| if c == '/' || c == ':' || c.is_control() { '-' } else { c }).collect();
        let safe = safe.trim_start_matches('.').trim();
        let to = (1..).map(|n| self.exports.join(if n == 1 { format!("{safe}.mp4") } else { format!("{safe} {n}.mp4") })).find(|p| !p.exists()).unwrap();
        // Written under another name first, so a half-finished file never looks finished.
        let part = folder.0.join("film.mp4");
        let app = self.clone();
        blocking(move || {
            media::export(&film, &assets, drawn, &part, &app.stop, |p| app.exporting("Writing the film", p))?;
            if fs::rename(&part, &to).is_err() { fs::copy(&part, &to)?; }
            Ok(to)
        }).await
    }
}

fn plain(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A temporary folder that goes away when it is dropped.
struct Folder(PathBuf);
impl Folder {
    fn new() -> Result<Self> {
        let path = std::env::temp_dir().join(new_id("workprint-"));
        fs::create_dir(&path)?;
        Ok(Self(path))
    }
}
impl Drop for Folder {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

/// Find the media in files and folders. Returns what can be used, and why the rest can't.
fn gather(paths: &[PathBuf]) -> (Vec<Asset>, Vec<String>) {
    fn walk(path: &Path, depth: usize, files: &mut Vec<PathBuf>) {
        let Ok(entries) = fs::read_dir(path) else { return };
        let mut entries: Vec<_> = entries.flatten().map(|e| e.path()).filter(|p| !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'))).collect();
        entries.sort();
        for entry in entries {
            if files.len() >= 500 { return }
            if entry.is_dir() && !entry.is_symlink() { if depth < 4 { walk(&entry, depth + 1, files) } }
            else if media::kind_of(&entry).is_some() { files.push(entry) }
        }
    }
    let mut files = vec![];
    for path in paths { if path.is_dir() { walk(path, 0, &mut files) } else { files.push(path.clone()) } }
    let (mut good, mut bad) = (vec![], vec![]);
    for file in files {
        match media::probe(&file) { Ok(asset) => good.push(asset), Err(error) => bad.push(format!("{error:#}")) }
    }
    (good, bad)
}
