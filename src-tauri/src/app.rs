//! What the app can do. The window calls [`App::run`] through a Tauri command, agents through MCP.

use crate::{machines::Machine, mcp, media::{self, Drawn, FPS, How, Quality}, mix, render::Renderer, scenes::{self, Work}, speech, store::*};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap, fs, path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError, atomic::{AtomicBool, Ordering}},
    time::{Duration, Instant},
};

/// Tells the window that something happened. The server has none, so there it does nothing.
pub type Tell = Box<dyn Fn(&str, Value) + Send + Sync>;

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
    Done { path: PathBuf, #[serde(skip_serializing_if = "Option::is_none")] subtitles: Option<PathBuf> },
    Failed { reason: String },
}

#[derive(Clone, Serialize)]
pub struct Skill {
    pub name: String,
    pub description: String,
    pub text: String,
    pub own: bool,
}

/// A link that lets another computer send or fetch one file, for a while.
#[derive(Clone)]
pub struct Pass { pub file: Option<PathBuf>, pub made: Instant }

pub struct App {
    pub tell: Tell,
    pub store: Mutex<Store>,
    pub folder: PathBuf,
    pub cache: PathBuf,
    /// Agents elsewhere need it. It can be changed, to shut them out.
    pub token: Mutex<String>,
    exports: PathBuf,
    pub renderer: Renderer,
    pub work: Work,
    pub machines: Mutex<Vec<Machine>>,
    /// Files of scenes sent here by other computers. They aren't in the library.
    pub guests: Mutex<BTreeMap<String, PathBuf>>,
    pub passes: Mutex<BTreeMap<String, Pass>>,
    /// Where other computers reach this one.
    pub address: String,
    /// The user said this is the address (`--url`), so links always use it.
    pub named: bool,
    export: Mutex<Export>,
    stop: AtomicBool,
    /// Agents that have connected since the app opened.
    agents: Mutex<Vec<String>>,
    /// What the window last said it was showing.
    watching: Mutex<Value>,
    #[cfg(feature = "desktop")]
    reports: std::sync::atomic::AtomicUsize,
    /// Transcribing.
    pub hearing: Mutex<speech::Hearing>,
    /// The program that is listening, so it can be stopped.
    pub ear: Mutex<Option<std::process::Child>>,
    pub deaf: AtomicBool,
}

/// How the user or an agent wants the film.
#[derive(Clone, Default, Deserialize)]
#[serde(default)]
struct Wish { name: Option<String>, height: Option<u32>, quality: Quality, loudness: Option<f64>, subtitles: Subtitles }
#[derive(Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Subtitles { #[default] Drawn, File, Both }

/// Where everything is kept. Tests use their own folder, so they never touch the user's library.
pub fn home() -> PathBuf {
    if let Some(p) = std::env::var_os("WORKPRINT_HOME") { return p.into(); }
    let user = PathBuf::from(std::env::var_os("HOME").unwrap_or_default());
    user.join(if cfg!(target_os = "macos") { "Library/Application Support/io.github.shashankanil.workprint.player" } else { ".local/share/workprint" })
}

pub fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn args<T: DeserializeOwned>(value: Value) -> Result<T> {
    serde_json::from_value(value).context("those arguments don't fit")
}

/// Holds an agent's question until the work ends, so it never has to guess how long to sleep.
/// Forty seconds stays inside every agent's own limit for a tool call.
pub async fn settled(running: impl Fn() -> bool) {
    for _ in 0..200 { if !running() { return } tokio::time::sleep(std::time::Duration::from_millis(200)).await }
}

pub async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(work).await?
}

macro_rules! built_in {
    ($($file:literal),*) => { [$(($file, include_str!(concat!("../../designs/", $file, ".html")))),*] };
}

/// The designs that come with the app. The first line of each file describes it.
pub fn built_in_designs() -> Vec<Design> {
    #[derive(Deserialize)]
    struct Head { name: String, description: String, duration: f64, fields: Vec<Field> }
    built_in!("title", "lower-third", "caption", "chapter", "number", "quote", "logo", "end-card", "subtitle").into_iter().map(|(id, file)| {
        let (head, html) = file.split_once('\n').expect("a design file has a first line");
        let head: Head = serde_json::from_str(head.trim_start_matches("<!--").trim_end_matches("-->")).expect("a design's first line is JSON");
        Design { id: id.into(), name: head.name, description: head.description, html: html.into(), fields: head.fields, duration: head.duration, built_in: true }
    }).collect()
}

/// The one skill agents get: a short start, and a guide for each kind of work.
const SKILL: &str = include_str!("../../skills/workprint/SKILL.md");
macro_rules! guides { ($($name:literal),*) => { [$(($name, include_str!(concat!("../../skills/workprint/guides/", $name, ".md")))),*] }; }
pub const GUIDES: [(&str, &str); 10] = guides!("first-cut", "tighten", "sound", "finish", "designs", "scenes", "blender", "cuda", "remote", "manage");

/// What a skill says it is for, from its first lines.
pub fn about(text: &str) -> Option<String> {
    let raw = text.lines().take(10).find_map(|l| l.strip_prefix("description:"))?.trim();
    Some(serde_json::from_str(raw).unwrap_or_else(|_| raw.to_string()))
}

pub fn write_skill(folder: &Path) -> Result<()> {
    fs::create_dir_all(folder.join("guides"))?;
    fs::write(folder.join("SKILL.md"), SKILL)?;
    for (name, text) in GUIDES { fs::write(folder.join("guides").join(format!("{name}.md")), text)?; }
    Ok(())
}

/// Put ours beside the user's own. The four separate skills of 0.2 are now guides.
pub fn place_skills() -> Result<PathBuf> {
    let folder = home().join("skills");
    fs::create_dir_all(&folder)?;
    let shipped = folder.join(".shipped");
    for old in ["first-cut", "tighten", "make-a-design", "finish"] {
        let file = folder.join(old).join("SKILL.md");
        if let (Ok(now), Ok(copy)) = (fs::read(&file), fs::read(shipped.join(old))) && now == copy { let _ = fs::remove_dir_all(folder.join(old)); }
    }
    let _ = fs::remove_dir_all(shipped);
    write_skill(&folder.join("workprint"))?;
    Ok(folder)
}

pub fn secret(file: &Path) -> Result<String> {
    use std::{io::Write, os::unix::fs::OpenOptionsExt};
    if let Ok(known) = fs::read_to_string(file) && known.len() >= 32 { return Ok(known); }
    let token: String = (0..4).map(|_| new_id("")).collect();
    let _ = fs::remove_file(file);
    fs::OpenOptions::new().write(true).create_new(true).mode(0o600).open(file)?.write_all(token.as_bytes())?;
    Ok(token)
}

impl App {
    pub fn open(tell: Tell, exports: PathBuf, cache: PathBuf, address: String, renderer: Renderer) -> Result<Self> {
        let folder = home();
        fs::create_dir_all(&folder)?;
        fs::create_dir_all(&cache)?;
        place_skills()?;
        let mut store = Store::open(folder.join("library.json"), built_in_designs())?;
        // Before 0.4, pictures were kept without their size.
        for old in fs::read_dir(folder.join("uploads")).into_iter().flatten().flatten().filter(|f| f.file_name().to_string_lossy().starts_with("part-")) { let _ = fs::remove_dir_all(old.path()); }
        // Sound that was being read when Workprint closed.
        for old in fs::read_dir(cache.join("sound")).into_iter().flatten().flatten().filter(|f| { let n = f.file_name(); let n = n.to_string_lossy(); n.starts_with("once") || n.contains(".part") }) { let _ = fs::remove_file(old.path()); }
        for a in store.data.assets.iter_mut().filter(|a| a.kind == Kind::Image && a.width == 0) { if let Ok(new) = media::probe(&a.path) { (a.width, a.height) = (new.width, new.height); } }
        Ok(Self {
            store: Mutex::new(store),
            token: Mutex::new(secret(&folder.join("token"))?),
            machines: Mutex::new(fs::read(folder.join("machines.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()),
            tell, renderer, exports, cache, address, named: false, folder,
            work: Work::default(), guests: Mutex::default(), passes: Mutex::default(),
            export: Mutex::default(), stop: AtomicBool::new(false), agents: Mutex::default(), watching: Mutex::new(Value::Null),
            #[cfg(feature = "desktop")]
            reports: Default::default(),
            hearing: Mutex::default(), ear: Mutex::default(), deaf: AtomicBool::new(false),
        })
    }

    /// An asset's file, and how many times it has been replaced.
    pub fn asset_file(&self, id: &str) -> Option<(PathBuf, u32)> {
        lock(&self.store).data.asset(id).ok().map(|a| (a.path.clone(), a.version)).or_else(|| lock(&self.guests).get(id).map(|p| (p.clone(), 0)))
    }

    /// Make a link that works for an hour. It is unguessable, and good for one file.
    fn pass(&self, file: Option<PathBuf>, way: &str, name: &str) -> String {
        let secret: String = (0..4).map(|_| new_id("")).collect();
        let mut passes = lock(&self.passes);
        passes.retain(|_, p| p.made.elapsed() < Duration::from_secs(3600));
        passes.insert(secret.clone(), Pass { file, made: Instant::now() });
        let name: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || ".-_".contains(c) { c } else { '-' }).collect();
        format!("{}/{way}/{secret}/{name}", self.address)
    }

    /// Everything the window needs to draw itself.
    pub fn view(&self) -> Value {
        let store = lock(&self.store);
        let missing: Vec<_> = store.data.assets.iter().filter(|a| !a.path.exists()).map(|a| &a.id).collect();
        json!({"data": store.data, "missing": missing, "can_undo": store.can_undo(), "can_redo": store.can_redo(),
            "export": *lock(&self.export), "agents": *lock(&self.agents), "rendering": *lock(&self.work.scenes), "machines": *lock(&self.machines)})
    }

    pub fn changed(&self) { (self.tell)("changed", self.view()); }

    pub fn seen(&self, agent: String) {
        let mut agents = lock(&self.agents);
        agents.retain(|a| a != &agent);
        agents.insert(0, agent);
        drop(agents);
        self.changed();
    }

    pub fn connected(&self) -> Vec<String> { lock(&self.agents).clone() }

    /// A file to hand over: an asset, or the last export and its subtitles.
    pub fn finished(&self, asset: Option<String>) -> Result<(PathBuf, Option<PathBuf>)> {
        if let Some(id) = asset { return Ok((self.asset_file(&id).with_context(|| format!("no asset with id {id}"))?.0, None)); }
        match &*lock(&self.export) { Export::Done { path, subtitles } => Ok((path.clone(), subtitles.clone())), _ => bail!("no finished export; call export first, or name an asset") }
    }

    #[cfg(feature = "desktop")]
    pub fn watching(&self, now: Value) { *lock(&self.watching) = now; self.reports.fetch_add(1, Ordering::Relaxed); }

    /// Ask the window what it is showing. By itself it says so only now and then, and hardly ever while other windows cover it.
    #[cfg(feature = "desktop")]
    async fn ask_window(&self) {
        let before = self.reports.load(Ordering::Relaxed);
        (self.tell)("report", Value::Null);
        for _ in 0..30 {
            if self.reports.load(Ordering::Relaxed) != before { return; }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    fn did(&self, who: &str, text: String) -> Reply {
        self.changed();
        (self.tell)("did", json!({"who": who, "text": text, "undo": true}));
        Reply::Text(text)
    }

    /// Do one thing by name. `who` is an agent's name, or empty for the user.
    pub async fn run(self: Arc<Self>, name: String, value: Value, who: String) -> Result<Reply> {
        #[derive(Deserialize)] struct Paths { paths: Vec<PathBuf> }
        #[derive(Deserialize)] struct Find { #[serde(default)] query: String, #[serde(default)] kind: Option<Kind> }
        #[derive(Deserialize)] struct Look { #[serde(default)] asset: Option<String>, times: Vec<f64> }
        #[derive(Deserialize)] struct One { design: String }
        #[derive(Deserialize)] struct Named { skill: String }
        #[derive(Deserialize)] struct Which { scene: String, #[serde(default)] times: Vec<f64>, #[serde(default)] on: Option<String> }
        #[derive(Deserialize)] struct Name { name: String }
        #[derive(Deserialize)] struct Open { #[serde(default)] film: Option<String> }
        #[derive(Deserialize)] struct Fetch { #[serde(default)] asset: Option<String> }
        #[derive(Deserialize)] struct Steps { #[serde(default)] steps: Option<usize> }
        #[derive(Deserialize)] struct Hear { #[serde(default)] assets: Vec<String>, #[serde(default)] language: Option<String> }
        #[derive(Deserialize)] struct Batch { edits: Vec<Value> }
        #[derive(Deserialize)] struct NewSkill { skill: String, description: String, text: String }
        if !who.is_empty() && !lock(&self.agents).contains(&who) { self.seen(who.clone()); }
        // A misspelt setting must not look as if it worked. `mix` is only for the window.
        if !who.is_empty() && name != "mix" { mcp::known_fields(&name, &value)?; }
        Ok(match name.as_str() {
            "get_state" => {
                let Open { film } = args(value)?;
                #[cfg(feature = "desktop")]
                self.ask_window().await;
                Reply::Json(self.state(film.as_deref())?)
            }
            "list_assets" => {
                let find: Find = args(value)?;
                let query = find.query.to_lowercase();
                let store = lock(&self.store);
                let found: Vec<_> = store.data.assets.iter().filter(|a| find.kind.is_none_or(|k| a.kind == k)
                    && query.split_whitespace().all(|word| format!("{} {} {}", a.name, a.note, a.tags.join(" ")).to_lowercase().contains(word))).collect();
                Reply::Json(found.into_iter().map(|a| { let mut one = json!(a); if !a.path.exists() { one["missing"] = true.into(); } one }).collect())
            }
            "import_assets" => {
                let Paths { paths } = args(value)?;
                let (added, failed) = blocking(move || Ok(gather(&paths))).await?;
                ensure!(!added.is_empty() || !failed.is_empty(), "there are no videos, sounds or images there");
                let mut kept = vec![];
                for asset in added { kept.push(lock(&self.store).add_asset(asset)?); }
                if !kept.is_empty() {
                    let text = if kept.len() == 1 { format!("Added {} to the library", kept[0].name) } else { format!("Added {} files to the library", kept.len()) };
                    self.told(&who, text);
                }
                ensure!(!kept.is_empty(), "{}", failed.join("; "));
                Reply::Json(json!({"added": kept, "failed": failed}))
            }
            "look" => {
                let Look { asset, times } = args(value)?;
                ensure!((1..=12).contains(&times.len()), "give 1 to 12 times");
                match asset {
                    Some(id) => {
                        let a = lock(&self.store).data.asset(&id)?.clone();
                        if a.kind == Kind::Image {
                            ensure!(a.width > 0, "{} can only be seen inside a design", a.name);
                            let film = Film { id: String::new(), name: String::new(), width: a.width, height: a.height, clips: vec![Clip::new(&a.id, 0.0, 4.0)], overlays: vec![], sounds: vec![], layers: vec![] };
                            return Ok(Reply::Frames(vec![(a.name.clone(), blocking(move || media::film_frame(&film, &[a], 0.0, &[])).await?)]));
                        }
                        ensure!(a.kind == Kind::Video, "only videos and pictures can be seen");
                        let path = a.path;
                        blocking(move || times.into_iter().map(|t| Ok((format!("{t:.2} s"), media::frame(&path, t, 960.0, true)?))).collect::<Result<_>>().map(Reply::Frames)).await?
                    }
                    None => Reply::Frames(self.look_at_film(&times).await?),
                }
            }
            "play" => {
                if let Some(id) = value.get("asset").and_then(Value::as_str) { lock(&self.store).data.asset(id)?; }
                (self.tell)("play", value);
                Reply::Text(if cfg!(feature = "desktop") { "The user is seeing it now" } else { "Nobody is watching: this Workprint has no window. Use look." }.into())
            }
            "undo" | "redo" => {
                let Steps { steps } = args(value)?;
                let mut said: Vec<String> = vec![];
                for _ in 0..steps.unwrap_or(1).clamp(1, 200) {
                    let mut store = lock(&self.store);
                    match if name == "undo" { store.undo() } else { store.redo() } { Ok(text) => said.push(text), Err(e) if said.is_empty() => return Err(e), Err(_) => break }
                }
                self.told(&who, said.join("; "))
            }
            "inspect" => Reply::Json(self.inspect(args(value)?).await?),
            "transcribe" => { let Hear { assets, language } = args(value)?; Reply::Json(self.transcribe(assets, language, !who.is_empty()).await?) }
            // The window plays this in place of the clips' own sound.
            "mix" => {
                let (film, assets, _) = self.snapshot()?;
                if film.clips.is_empty() || !mix::needed(&film) { return Ok(Reply::Json(Value::Null)); }
                let cache = self.cache.join("sound");
                let (file, _) = blocking(move || mix::mix(&film, &assets, &cache, None, &AtomicBool::new(false))).await?;
                Reply::Json(json!(file.file_name().unwrap_or_default().to_string_lossy()))
            }
            "edit_batch" => {
                let Batch { edits } = args(value)?;
                if !who.is_empty() {
                    for (n, e) in edits.iter().enumerate() {
                        let what = e["edit"].as_str().with_context(|| format!("edit {n} doesn't say which edit it is: {{\"edit\": \"add_clip\", …}}"))?;
                        mcp::known_fields(what, e).with_context(|| format!("edit {n}, counting from 0"))?;
                    }
                }
                let done = lock(&self.store).batch(edits)?;
                self.did(&who, if done.len() == 1 { done[0].0.clone() } else { format!("{} changes at once: {}", done.len(), done[0].0) });
                Reply::Json(json!({"done": done.iter().map(|(text, id)| json!({"text": text, "id": id})).collect::<Vec<_>>(), "film": self.film(false)?}))
            }
            "list_designs" => {
                let store = lock(&self.store);
                Reply::Json(store.data.designs.iter().map(|d| json!({"id": d.id, "name": d.name, "description": d.description, "duration": d.duration, "fields": d.fields})).collect())
            }
            "get_design" => { let One { design } = args(value)?; Reply::Json(json!(lock(&self.store).data.design(&design)?)) }
            "list_scenes" => {
                let store = lock(&self.store);
                let work = lock(&self.work.scenes);
                let own: Vec<_> = store.data.scenes.iter().map(|s| json!({"id": s.id, "name": s.name, "engine": s.engine, "duration": s.duration, "files": s.files, "fields": s.fields, "values": s.values, "asset": s.asset, "stale": s.stale, "rendering": work.get(&s.id)})).collect();
                Reply::Json(json!({"scenes": own, "starters": *scenes::STARTERS}))
            }
            "get_scene" => { let Which { scene, .. } = args(value)?; Reply::Json(json!(lock(&self.store).data.scene(&scene)?)) }
            "preview_scene" => { let Which { scene, times, on } = args(value)?; self.preview_scene(&scene, times, on.as_deref()).await? }
            "render_scene" => {
                let Which { scene, on, .. } = args(value)?;
                Reply::Text(format!("Rendering on {}; scene_status waits for it", self.clone().render_scene(&scene, on.as_deref())?))
            }
            "scene_status" => {
                let Which { scene, .. } = args(value)?;
                let now = || lock(&self.work.scenes).get(&scene).cloned();
                if !who.is_empty() { settled(|| matches!(now(), Some(scenes::Progress::Running { .. }))).await }
                Reply::Json(json!(now().context("that scene hasn't been rendered since Workprint opened; see list_scenes")?))
            }
            "cancel_scene" => { let Which { scene, .. } = args(value)?; self.stop_scene(&scene); Reply::Text("Stopping".into()) }
            "list_environments" => {
                let mut here = blocking(|| Ok(scenes::environments())).await?;
                here["setup"] = json!(*lock(&self.work.setup));
                let linked: Vec<_> = lock(&self.machines).iter().map(|m| json!({"name": m.name, "ssh": m.ssh, "engines": m.about["engines"], "card": m.about["card"], "setup": m.about["setup"]})).collect();
                Reply::Json(json!({"here": here, "linked": linked}))
            }
            "show" | "reveal" | "relink_asset" | "cancel_transcription" | "delete_skill" | "list_agents" | "set_agent" | "link_computer" | "unlink_computer" | "set_up_environment" | "get_network" | "set_network" => self.manage(&name, value, &who).await?,
            "upload_url" => {
                let Name { name } = args(value)?;
                let file = Path::new(&name).file_name().and_then(|n| n.to_str()).context("give a file name")?;
                ensure!(media::kind_of(file.as_ref()).is_some(), "Workprint can't open that kind of file");
                let url = self.pass(None, "put", file);
                Reply::Json(json!({"url": url, "how": format!("curl -T '<file>' '{url}'"), "note": "Works once, for an hour. The answer is the new asset."}))
            }
            "download_url" => {
                let Fetch { asset } = args(value)?;
                let (file, subtitles) = self.finished(asset)?;
                let link = |file: PathBuf| { let name = file.file_name().unwrap_or_default().to_string_lossy().into_owned(); self.pass(Some(file), "get", &name) };
                let mut links = json!({"url": link(file), "note": "Works for an hour."});
                if let Some(srt) = subtitles { links["subtitles_url"] = link(srt).into(); }
                Reply::Json(links)
            }
            "export" => { self.clone().start_export(args(value)?)?; Reply::Text("Export started; export_status waits for it".into()) }
            "export_status" => {
                if !who.is_empty() { settled(|| matches!(*lock(&self.export), Export::Running { .. })).await }
                Reply::Json(json!(*lock(&self.export)))
            }
            "cancel_export" => { self.stop.store(true, Ordering::Relaxed); Reply::Text("Stopping".into()) }
            "list_skills" => Reply::Json(self.list_skills()?.into_iter().map(|s| json!({"name": s.name, "description": s.description})).collect()),
            "get_skill" => { let Named { skill } = args(value)?; Reply::Text(self.skill(&skill)?) }
            "save_skill" => {
                let NewSkill { skill, description, text } = args(value)?;
                ensure!(plain(&skill), "a skill's name may use only lowercase letters, digits and hyphens");
                ensure!(!description.contains(['\n', '\r']) && !description.is_empty(), "the description must be one line");
                ensure!(text.len() <= 100_000, "a skill can be at most 100 KB");
                ensure!(skill != "workprint" && !GUIDES.iter().any(|g| g.0 == skill), "Workprint already has a guide called {skill}");
                let folder = self.folder.join("skills").join(&skill);
                fs::create_dir_all(&folder)?;
                // A JSON string is also a valid YAML one, whatever it contains.
                fs::write(folder.join("SKILL.md"), format!("---\nname: {skill}\ndescription: {}\n---\n\n{text}\n", json!(description)))?;
                self.told(&who, format!("Saved the skill {skill}"))
            }
            _ => {
                let Value::Object(mut fields) = value else { bail!("those arguments don't fit") };
                fields.insert("edit".into(), name.clone().into());
                let same = fields.get(if name == "save_scene" { "scene" } else { "design" }).and_then(Value::as_str).map(String::from);
                let (text, new) = lock(&self.store).batch(vec![Value::Object(fields)])?.remove(0);
                self.did(&who, text.clone());
                if ["save_scene", "save_design", "start_scene"].contains(&name.as_str()) { return Ok(Reply::Json(json!({"done": text, "id": new.or(same)}))); }
                // Agents need the new ids and times; the window gets them from the event.
                if who.is_empty() { Reply::Text(String::new()) } else { Reply::Json(json!({"done": text, "id": new, "film": self.film(false)?})) }
            }
        })
    }

    /// The film as agents see it. Subtitles are many, so they are only counted unless `all`.
    fn film(&self, all: bool) -> Result<Value> { self.film_called(None, all) }
    fn film_called(&self, id: Option<&str>, all: bool) -> Result<Value> {
        let store = lock(&self.store);
        let film = match id { Some(id) => store.data.films.iter().find(|f| f.id == id).context("no film with that id")?, None => store.data.film()? };
        let mut from = 0.0;
        let round = |t: f64| (t * 1000.0).round() / 1000.0;
        let clips: Vec<_> = film.clips.iter().map(|c| {
            let at = from;
            from += c.length();
            let mut one = json!({"id": c.id, "asset": c.asset, "name": store.data.asset(&c.asset).map(|a| a.name.as_str()).unwrap_or("missing"),
                "film_time": [round(at), round(from)], "source_time": [round(c.start), round(c.end)]});
            // What was left as it was isn't mentioned.
            let Value::Object(rest) = json!(c) else { unreachable!() };
            for (key, value) in rest { if !["id", "asset", "start", "end"].contains(&key.as_str()) { one[key.as_str()] = value; } }
            one
        }).collect();
        let named = |asset: &str, thing: Value| { let mut thing = thing; thing["name"] = store.data.asset(asset).map(|a| a.name.as_str()).unwrap_or("missing").into(); thing };
        let layers: Vec<_> = film.layers.iter().map(|l| named(&l.asset, json!(l))).collect();
        let sounds: Vec<_> = film.sounds.iter().map(|s| named(&s.asset, json!(s))).collect();
        let (lines, designs): (Vec<_>, Vec<_>) = film.overlays.iter().partition(|o| o.caption);
        let mut out = json!({"id": film.id, "name": film.name, "size": [film.width, film.height], "length": round(film.length()), "clips": clips, "designs": designs, "layers": layers, "sounds": sounds});
        if !lines.is_empty() {
            out["subtitles"] = if all { lines.iter().map(|o| json!({"id": o.id, "design": o.design, "start": round(o.at), "end": round(o.at + o.duration), "values": o.values})).collect() } else { json!(format!("{} lines; get_state lists them", lines.len())) };
        }
        Ok(out)
    }

    fn state(&self, film: Option<&str>) -> Result<Value> {
        let film = self.film_called(film, true)?;
        let store = lock(&self.store);
        let films: Vec<_> = store.data.films.iter().map(|f| json!({"id": f.id, "name": f.name, "length": (f.length() * 1000.0).round() / 1000.0, "clips": f.clips.len(), "open": f.id == store.data.film})).collect();
        let (undo, redo) = store.history(8);
        Ok(json!({"film": film, "films": films, "undo": undo, "redo": redo, "watching": *lock(&self.watching)}))
    }

    /// The guides that come with Workprint, then the user's own skills.
    pub fn list_skills(&self) -> Result<Vec<Skill>> {
        let read = |name: &str, text: String, own| Skill { name: name.into(), description: about(&text).unwrap_or_default(), text, own };
        let mut found: Vec<_> = GUIDES.iter().map(|(name, text)| read(name, text.to_string(), false)).collect();
        let mut names: Vec<_> = fs::read_dir(self.folder.join("skills"))?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| plain(n) && n != "workprint").collect();
        names.sort();
        for name in names { if let Ok(text) = fs::read_to_string(self.folder.join("skills").join(&name).join("SKILL.md")) { found.push(read(&name, text, true)); } }
        Ok(found)
    }

    fn skill(&self, name: &str) -> Result<String> {
        if name == "workprint" { return Ok(SKILL.into()); }
        self.list_skills()?.into_iter().find(|s| s.name == name).map(|s| s.text).with_context(|| format!("no skill named {name}"))
    }

    async fn look_at_film(&self, times: &[f64]) -> Result<Vec<(String, Vec<u8>)>> {
        let (film, assets, designs) = self.snapshot()?;
        ensure!(!film.clips.is_empty(), "the film is empty");
        let folder = Folder::new()?;
        let mut frames = vec![];
        for &t in times {
            let t = t.clamp(0.0, (film.length() - 0.01).max(0.0));
            let mut over = vec![];
            for o in film.overlays.iter().filter(|o| t >= o.at && t < o.at + o.duration) {
                over.extend(self.renderer.draw(&film, &designs[&o.design], o, &[t - o.at], &folder.0, |_| true).await?);
            }
            let (film, assets) = (film.clone(), assets.clone());
            let jpeg = blocking(move || media::film_frame(&film, &assets, t, &over)).await?;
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

    fn start_export(self: Arc<Self>, wish: Wish) -> Result<()> {
        let (film, assets, designs) = self.snapshot()?;
        ensure!(!film.clips.is_empty(), "the film is empty");
        ensure!(wish.height.is_none_or(|h| (240..=2160).contains(&h)), "height is from 240 to 2160");
        ensure!(wish.loudness.is_none_or(|l| (-40.0..=-6.0).contains(&l)), "loudness is from -40 to -6 LUFS; -14 suits YouTube");
        ensure!(wish.subtitles == Subtitles::Drawn || film.overlays.iter().any(|o| o.caption), "the film has no subtitles; call set_captions first");
        {
            let mut export = lock(&self.export);
            ensure!(!matches!(*export, Export::Running { .. }), "an export is already running");
            *export = Export::Running { step: "Drawing designs", progress: 0.0 };
        }
        self.stop.store(false, Ordering::Relaxed);
        self.changed();
        tokio::spawn(async move {
            let result = self.export_film(film, assets, designs, wish).await;
            *lock(&self.export) = match result {
                Ok((path, subtitles)) => Export::Done { path, subtitles },
                Err(_) if self.stop.load(Ordering::Relaxed) => Export::None,
                Err(error) => Export::Failed { reason: format!("{error:#}") },
            };
            self.changed();
        });
        Ok(())
    }

    fn exporting(&self, step: &'static str, progress: f64) {
        let now = Export::Running { step, progress };
        (self.tell)("exporting", json!(now));
        *lock(&self.export) = now;
    }

    async fn export_film(self: &Arc<Self>, mut film: Film, assets: Vec<Asset>, designs: BTreeMap<String, Design>, wish: Wish) -> Result<(PathBuf, Option<PathBuf>)> {
        let mut srt = None;
        if wish.subtitles != Subtitles::Drawn {
            let mut lines: Vec<_> = film.overlays.iter().filter(|o| o.caption).map(|o| Line { start: o.at, end: o.at + o.duration,
                text: designs[&o.design].fields.iter().find(|f| f.kind == "text").and_then(|f| o.values.get(&f.key)).cloned().unwrap_or_default() }).collect();
            lines.sort_by(|a, b| a.start.total_cmp(&b.start));
            srt = Some(speech::to_srt(&lines));
            if wish.subtitles == Subtitles::File { film.overlays.retain(|o| !o.caption); }
        }
        let folder = Folder::new()?;
        let length = film.length();
        let total: f64 = film.overlays.iter().map(|o| o.duration).sum();
        let (mut drawn, mut before) = (vec![], 0.0);
        for o in &film.overlays {
            let duration = o.duration.min(length - o.at);
            let times: Vec<f64> = (0..(duration * FPS).ceil() as usize).map(|n| n as f64 / FPS).collect();
            let frames = self.renderer.draw(&film, &designs[&o.design], o, &times, &folder.0, |share| {
                self.exporting("Drawing designs", (before + o.duration * share) / total);
                !self.stop.load(Ordering::Relaxed)
            }).await?;
            before += o.duration;
            drawn.push(Drawn { at: o.at, duration, frames });
        }
        fs::create_dir_all(&self.exports)?;
        let safe: String = wish.name.as_deref().unwrap_or(&film.name).trim_end_matches(".mp4").chars().map(|c| if c == '/' || c == ':' || c.is_control() { '-' } else { c }).collect();
        let safe = match safe.trim_start_matches('.').trim() { "" => "Film", s => s };
        let to = (1..).map(|n| self.exports.join(if n == 1 { format!("{safe}.mp4") } else { format!("{safe} {n}.mp4") })).find(|p| !p.exists()).unwrap();
        // Written under another name first, so a half-finished file never looks finished.
        let part = folder.0.join("film.mp4");
        let app = self.clone();
        blocking(move || {
            app.exporting("Mixing the sound", 0.0);
            let (mixed, _) = mix::mix(&film, &assets, &app.cache.join("sound"), wish.loudness, &app.stop)?;
            let height = wish.height.unwrap_or(film.height) / 2 * 2;
            let how = How { width: (height as f64 * film.width as f64 / film.height as f64 / 2.0).round() as u32 * 2, height, quality: wish.quality };
            media::export(&film, &assets, drawn, &mixed, &how, &part, &app.stop, |p| app.exporting("Writing the film", p))?;
            if fs::rename(&part, &to).is_err() { fs::copy(&part, &to)?; }
            let beside = srt.map(|text| { let file = to.with_extension("srt"); fs::write(&file, text).map(|()| file) }).transpose()?;
            Ok((to, beside))
        }).await
    }
}

pub fn plain(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A temporary folder that goes away when it is dropped.
pub struct Folder(pub PathBuf);
impl Folder {
    pub fn new() -> Result<Self> {
        let path = std::env::temp_dir().join(new_id("workprint-"));
        fs::create_dir(&path)?;
        Ok(Self(path.canonicalize()?))
    }
}
impl Drop for Folder {
    fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); }
}

/// The media files in a folder, up to 500.
pub fn walk(path: &Path, depth: usize, files: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(path) else { return };
    let mut entries: Vec<_> = entries.flatten().map(|e| e.path()).filter(|p| !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'))).collect();
    entries.sort();
    for entry in entries {
        if files.len() >= 500 { return }
        if entry.is_dir() && !entry.is_symlink() { if depth < 4 { walk(&entry, depth + 1, files) } }
        else if media::kind_of(&entry).is_some() { files.push(entry) }
    }
}

/// Find the media in files and folders. Returns what can be used, and why the rest can't.
pub fn gather(paths: &[PathBuf]) -> (Vec<Asset>, Vec<String>) {
    let mut files = vec![];
    for path in paths { if path.is_dir() { walk(path, 0, &mut files) } else { files.push(path.clone()) } }
    let (mut good, mut bad) = (vec![], vec![]);
    for file in files {
        match media::probe(&file) { Ok(asset) => good.push(asset), Err(error) => bad.push(format!("{error:#}")) }
    }
    (good, bad)
}
