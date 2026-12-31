//! Turns scenes into pictures and videos, on this computer or a linked one.

use crate::{app::{App, Folder, Reply, blocking, lock}, machines::Machine, media::{self, FPS}, mix, sandbox::{self, Allow}, store::*, tools};
use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap, fs, io::{BufRead, BufReader}, path::{Path, PathBuf}, process::Stdio,
    sync::{Arc, Mutex, atomic::{AtomicBool, Ordering::Relaxed}},
};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Progress {
    Running { step: String, progress: f64 },
    Done { #[serde(default)] asset: Option<String> },
    Failed { reason: String },
}

#[derive(Default)]
pub struct Work {
    /// Rendering uses the whole computer, so scenes take turns.
    pub turn: tokio::sync::Mutex<()>,
    pub scenes: Mutex<BTreeMap<String, Progress>>,
    stops: Mutex<BTreeMap<String, Arc<AtomicBool>>>,
    /// Setting up an engine.
    pub setup: Mutex<BTreeMap<String, Progress>>,
}

/// A scene with everything it takes to draw it.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Job {
    pub scene: Scene,
    /// The library files it uses, by the scene's names for them.
    pub files: BTreeMap<String, Asset>,
    pub width: u32,
    pub height: u32,
    /// Moments to draw as separate pictures. A video is made if there are none.
    #[serde(default)]
    pub times: Vec<f64>,
}

/// A scene that comes with Workprint, to begin from. The first line of its file describes it.
#[derive(Clone, Serialize)]
pub struct Starter { id: &'static str, #[serde(flatten)] head: Head, #[serde(skip)] code: &'static str }
#[derive(Clone, Serialize, Deserialize)]
struct Head { name: String, engine: Engine, description: String, duration: f64, files: Vec<String>, fields: Vec<Field> }

macro_rules! starters { ($($file:literal),*) => { [$(($file, include_str!(concat!("../../scenes/", $file)))),*] }; }
pub static STARTERS: std::sync::LazyLock<Vec<Starter>> = std::sync::LazyLock::new(|| {
    starters!("floating-screen.js", "neon-sign.js", "carousel.js", "particles.js", "liquid.glsl", "showroom.py", "swarm.py").into_iter().map(|(file, text)| {
        let (head, code) = text.split_once('\n').expect("a starter has a first line");
        let head = serde_json::from_str(head.trim_start_matches("/*").trim_end_matches("*/").trim_start_matches('#')).expect("a starter's first line is JSON");
        Starter { id: file.split('.').next().unwrap(), head, code }
    }).collect()
});

/// The edit that makes a scene from a starter. Files that aren't given are picked from the library.
pub fn begin(data: &Data, how: serde_json::Value) -> Result<Edit> {
    #[derive(Deserialize)] struct Start { starter: String, #[serde(default)] name: Option<String>, #[serde(default)] files: BTreeMap<String, String>, #[serde(default)] values: BTreeMap<String, String> }
    let Start { starter: id, name, mut files, values } = serde_json::from_value(how).context("those arguments don't fit")?;
    let s = STARTERS.iter().find(|s| s.id == id).with_context(|| format!("no starter called {id}; there are: {}", STARTERS.iter().map(|s| s.id).collect::<Vec<_>>().join(", ")))?;
    // Videos first, because that is what these are for. A scene's own video would be odd in another.
    let own: Vec<_> = data.scenes.iter().filter_map(|s| s.asset.as_ref()).collect();
    let mut fit: Vec<_> = data.assets.iter().filter(|a| matches!(a.kind, Kind::Video | Kind::Image) && !own.contains(&&a.id) && a.path.exists()).collect();
    fit.sort_by_key(|a| a.kind != Kind::Video);
    for (n, key) in s.head.files.iter().enumerate().filter(|(_, k)| !files.contains_key(*k)).collect::<Vec<_>>() {
        ensure!(!fit.is_empty(), "{} shows your footage, so add a video or picture to the library first", s.head.name);
        files.insert(key.clone(), fit[n % fit.len()].id.clone());
    }
    Ok(Edit::SaveScene { scene: None, name: name.unwrap_or(s.head.name.clone()), engine: s.head.engine, code: s.code.into(), duration: Some(s.head.duration), files, fields: s.head.fields.clone(), values })
}

const ENGINES: [Engine; 4] = [Engine::Three, Engine::Shader, Engine::Blender, Engine::Cuda];

/// What an engine still needs here: things that can be installed, or why it can't work.
fn needs(engine: Engine) -> Result<Vec<&'static str>> {
    let lacks = |names: &[&'static str]| names.iter().copied().filter(|n| tools::find(n).is_err()).collect::<Vec<_>>();
    let mut needed = match engine {
        Engine::Three | Engine::Shader => if cfg!(feature = "desktop") { vec![] } else { lacks(&["browser"]) },
        Engine::Blender => lacks(&["blender"]),
        Engine::Cuda => {
            ensure!(cfg!(target_os = "linux"), "CUDA needs an NVIDIA card, so it runs on a linked computer");
            ensure!(tools::card().is_some(), "no working NVIDIA card");
            if tools::find("python").is_err() { vec!["cuda"] } else { vec![] }
        }
    };
    if cfg!(target_os = "linux") {
        needed.extend(lacks(&["ffmpeg"]));
        ensure!(tools::find("bwrap").is_ok(), "bubblewrap keeps code from agents apart from your files; install it with your package manager (apt install bubblewrap)");
    }
    Ok(needed)
}

fn megabytes(name: &str) -> u32 { if name == "cuda" { 900 } else { tools::DOWNLOADS.iter().find(|d| d.name == name).map_or(0, |d| d.megabytes) } }

/// The engines here, and what each still needs.
pub fn environments() -> Value {
    let list: Vec<_> = ENGINES.iter().map(|&engine| match needs(engine) {
        Ok(needed) if needed.is_empty() => json!({"engine": engine, "ready": true}),
        Ok(needed) if tools::DOWNLOADS.is_empty() => json!({"engine": engine, "ready": false, "reason": format!("install {} on this computer first", needed.join(" and "))}),
        Ok(needed) => json!({"engine": engine, "ready": false, "can_set_up": true, "download_mb": needed.iter().map(|n| megabytes(n)).sum::<u32>()}),
        Err(reason) => json!({"engine": engine, "ready": false, "reason": reason.to_string()}),
    }).collect();
    json!({"engines": list, "card": tools::card()})
}

pub fn set_up(engine: Engine, say: &dyn Fn(&str, f64)) -> Result<()> {
    for name in needs(engine)? { tools::install(name, say)?; }
    Ok(())
}

impl App {
    fn job(&self, scene: &Scene, times: Vec<f64>) -> Result<Job> {
        let store = lock(&self.store);
        let files = scene.files.iter().map(|(key, id)| Ok((key.clone(), store.data.asset(id)?.clone()))).collect::<Result<_>>()?;
        let (width, height) = if times.is_empty() { (1920, 1080) } else { (960, 540) };
        Ok(Job { scene: scene.clone(), files, width, height, times })
    }

    /// Draw a job's pictures here.
    pub async fn pictures(self: &Arc<Self>, job: &Job, folder: &Path, stop: &Arc<AtomicBool>, progress: impl Fn(f64) + Send + Sync + 'static) -> Result<Vec<PathBuf>> {
        let needed = needs(job.scene.engine)?;
        ensure!(needed.is_empty(), "{} isn't set up on this computer; call set_up_environment", json!(job.scene.engine).as_str().unwrap());
        let times: Vec<f64> = if job.times.is_empty() { (0..(job.scene.duration * FPS).round().max(1.0) as usize).map(|n| n as f64 / FPS).collect() } else { job.times.clone() };
        if matches!(job.scene.engine, Engine::Three | Engine::Shader) {
            let mut value = json!(job);
            // The page finds files by id, not by path.
            for file in value["files"].as_object_mut().unwrap().values_mut() { file.as_object_mut().unwrap().remove("path"); }
            return self.renderer.scene(value, &times, folder, |share| { progress(share); !stop.load(Relaxed) }).await;
        }
        let (job, folder, stop) = (job.clone(), folder.canonicalize()?, stop.clone());
        blocking(move || python(&job, &times, &folder, &stop, &progress)).await
    }

    /// Render a scene's video, wherever it can be done.
    pub fn render_scene(self: Arc<Self>, id: &str, on: Option<&str>) -> Result<String> {
        let scene = lock(&self.store).data.scene(id)?.clone();
        ensure!(!matches!(lock(&self.work.scenes).get(id), Some(Progress::Running { .. })), "{} is already rendering", scene.name);
        let machine = self.machine_for(scene.engine, on)?;
        let place = machine.as_ref().map_or("this computer".into(), |m| m.name.clone());
        let stop = Arc::new(AtomicBool::new(false));
        lock(&self.work.stops).insert(id.into(), stop.clone());
        self.rendering(id, Progress::Running { step: "Waiting".into(), progress: 0.0 });
        let id = id.to_string();
        tokio::spawn(async move {
            let result = self.clone().make_video(&scene, machine, &stop).await;
            let now = match result {
                Ok(asset) => {
                    (self.tell)("did", json!({"who": "", "text": format!("Rendered {}", scene.name), "undo": false}));
                    Some(Progress::Done { asset: Some(asset.id) })
                }
                Err(_) if stop.load(Relaxed) => None,
                Err(error) => Some(Progress::Failed { reason: format!("{error:#}") }),
            };
            match now { Some(now) => self.rendering(&id, now), None => { lock(&self.work.scenes).remove(&id); } }
            self.changed();
        });
        Ok(place)
    }

    fn rendering(&self, id: &str, now: Progress) {
        (self.tell)("rendering", json!({"scene": id, "now": now}));
        lock(&self.work.scenes).insert(id.into(), now);
    }

    pub fn stop_scene(&self, id: &str) { if let Some(stop) = lock(&self.work.stops).get(id) { stop.store(true, Relaxed); } }

    async fn make_video(self: Arc<Self>, scene: &Scene, machine: Option<Machine>, stop: &Arc<AtomicBool>) -> Result<Asset> {
        let job = self.job(scene, vec![])?;
        let folder = Folder::new()?;
        let part = folder.0.join("scene.mp4");
        let (app, id) = (self.clone(), scene.id.clone());
        let say = move |step: &str, progress: f64| app.rendering(&id, Progress::Running { step: step.into(), progress });
        match machine {
            Some(machine) => machine.render(&job, &folder.0, stop, Arc::new(say)).await?,
            None => { self.film_scene(&job, &folder.0, &part, stop, Arc::new(say)).await?; vec![] }
        };
        fs::create_dir_all(self.folder.join("scenes"))?;
        let kept = self.folder.join("scenes").join(format!("{}.mp4", new_id(&format!("{}-", scene.id))));
        if fs::rename(&part, &kept).is_err() { fs::copy(&part, &kept)?; }
        let mut video = blocking(move || media::probe(&kept)).await?;
        video.name = scene.name.clone();
        video.note = format!("Rendered from the scene {}", scene.name);
        lock(&self.store).rendered(scene, video)
    }

    /// Render a job to a video file here.
    pub async fn film_scene(self: &Arc<Self>, job: &Job, folder: &Path, to: &Path, stop: &Arc<AtomicBool>, say: Arc<dyn Fn(&str, f64) + Send + Sync>) -> Result<()> {
        let _turn = self.work.turn.lock().await;
        let pictures = folder.join("frames");
        fs::create_dir_all(&pictures)?;
        let drawing = say.clone();
        let frames = self.pictures(job, &pictures, stop, move |p| drawing("Drawing frames", p)).await?;
        say("Writing the video", 1.0);
        let (to, stop, w, h) = (to.to_owned(), stop.clone(), job.width, job.height);
        blocking(move || media::encode(&frames, w, h, &to, &stop)).await
    }

    /// Small pictures of a scene at a few moments.
    pub async fn preview_scene(self: &Arc<Self>, id: &str, mut times: Vec<f64>, on: Option<&str>) -> Result<Reply> {
        let scene = lock(&self.store).data.scene(id)?.clone();
        if times.is_empty() { times = [0.1, 0.5, 0.9].iter().map(|s| s * scene.duration).collect(); }
        ensure!(times.len() <= 12 && times.iter().all(|t| (0.0..=scene.duration).contains(t)), "give up to 12 times, from 0 to {}", scene.duration);
        let job = self.job(&scene, times.clone())?;
        let folder = Folder::new()?;
        let stop = Arc::new(AtomicBool::new(false));
        let files = match self.machine_for(scene.engine, on)? {
            Some(machine) => machine.render(&job, &folder.0, &stop, Arc::new(|_, _| ())).await?,
            None => { let _turn = self.work.turn.lock().await; self.pictures(&job, &folder.0, &stop, |_| ()).await? }
        };
        let frames = times.iter().zip(files).map(|(t, f)| Ok((format!("{t:.2} s"), fs::read(f)?))).collect::<Result<Vec<_>>>()?;
        // The middle one stands for the scene until it is rendered.
        fs::write(self.cache.join(format!("{id}.jpg")), &frames[frames.len() / 2].1)?;
        self.changed();
        Ok(Reply::Frames(frames))
    }

    pub fn start_setup(self: Arc<Self>, engine: Engine) -> Result<()> {
        ensure!(!needs(engine)?.is_empty(), "it is already set up");
        ensure!(!tools::DOWNLOADS.is_empty(), "{}", environments()["engines"].as_array().unwrap().iter().find(|e| e["engine"] == json!(engine)).unwrap()["reason"].as_str().unwrap_or("it can't be set up here"));
        let key = json!(engine).as_str().unwrap().to_string();
        {
            let mut setup = lock(&self.work.setup);
            // One at a time, because engines share parts.
            ensure!(!setup.values().any(|p| matches!(p, Progress::Running { .. })), "something is already being set up");
            setup.insert(key.clone(), Progress::Running { step: "Starting".into(), progress: 0.0 });
        }
        std::thread::spawn(move || {
            let result = set_up(engine, &|step, progress| { lock(&self.work.setup).insert(key.clone(), Progress::Running { step: step.into(), progress }); });
            lock(&self.work.setup).insert(key.clone(), match result { Ok(()) => Progress::Done { asset: None }, Err(e) => Progress::Failed { reason: format!("{e:#}") } });
        });
        Ok(())
    }
}

/// Run a Blender or CUDA scene in the sandbox. It leaves numbered pictures in the folder.
fn python(job: &Job, times: &[f64], folder: &Path, stop: &AtomicBool, progress: &dyn Fn(f64)) -> Result<Vec<PathBuf>> {
    let mut files = BTreeMap::new();
    for (key, asset) in &job.files {
        let ext = asset.path.extension().and_then(|e| e.to_str()).unwrap_or("bin");
        // Copies, at the film's own frame rate, so the scene can count frames and never touches the original.
        let copy = folder.join(format!("{key}.{}", if asset.kind == Kind::Video { "mp4" } else { ext }));
        if asset.kind == Kind::Video {
            let shape = asset.width.max(2) as f64 / asset.height.max(2) as f64;
            let (w, h) = if shape > 1.0 { (1920.0, 1920.0 / shape) } else { (1920.0 * shape, 1920.0) };
            let even = |n: f64| (n / 2.0).round() as u32 * 2;
            let clip = Clip::new(&asset.id, 0.0, asset.duration.min(120.0));
            let film = Film { id: String::new(), name: String::new(), width: even(w), height: even(h), clips: vec![clip], overlays: vec![], sounds: vec![], layers: vec![] };
            let (mixed, _) = mix::mix(&film, std::slice::from_ref(asset), &folder.join("sound"), None, stop)?;
            media::export(&film, std::slice::from_ref(asset), vec![], &mixed, &media::How { width: film.width, height: film.height, quality: Default::default() }, &copy, stop, |_| ())?;
        } else { fs::copy(&asset.path, &copy)?; }
        files.insert(key, json!({"path": copy, "kind": asset.kind}));
    }
    let (engine, program, harness) = match job.scene.engine {
        Engine::Blender => ("Blender", tools::find("blender")?, include_str!("engines/blender.py")),
        Engine::Cuda => ("CUDA", tools::find("python")?, include_str!("engines/cuda.py")),
        _ => bail!("not a Python scene"),
    };
    let ffmpeg = tools::find("ffmpeg").unwrap_or_default();
    fs::write(folder.join("job.json"), json!({"width": job.width, "height": job.height, "fps": FPS as u32, "duration": job.scene.duration, "times": times, "files": files, "fields": job.scene.fields, "values": job.scene.values, "ffmpeg": ffmpeg}).to_string())?;
    fs::write(folder.join("scene.py"), &job.scene.code)?;
    fs::write(folder.join("run.py"), harness)?;
    let cache = tools::folder().join("compiled").join(engine);
    fs::create_dir_all(&cache)?;
    let args: Vec<String> = match job.scene.engine {
        Engine::Blender => ["-b", "--factory-startup", "--disable-autoexec", "--offline-mode", "--python-exit-code", "3", "-P", "run.py"].map(String::from).into(),
        _ => ["-I", "-B", "run.py"].map(String::from).into(),
    };
    let (home, bin) = (tools::folder(), ffmpeg.parent().map(Path::to_owned).unwrap_or_default());
    let mut read: Vec<&Path> = vec![program.ancestors().nth(1).unwrap()];
    if job.scene.engine == Engine::Cuda { read = vec![&home]; } else if cfg!(target_os = "linux") { read.push(&bin); }
    // How Blender draws. Each way needs less from the computer than the one before.
    let run = |way: &str| -> Result<std::result::Result<(), String>> {
        let mut args = args.clone();
        if !way.is_empty() && way != "cycles" { args.splice(0..0, ["--gpu-backend".to_string(), way.to_string()]); }
        let mut command = sandbox::command(&program, &args, Allow { folder, read: &read, cache: Some(&cache), card: true })?;
        if way == "cycles" { fs::write(folder.join("job.json"), { let mut j: Value = serde_json::from_slice(&fs::read(folder.join("job.json"))?)?; j["cycles"] = true.into(); j.to_string() })?; }
        let log = folder.join("log.txt");
        let mut child = command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(fs::File::create(&log)?).spawn()?;
        let out = BufReader::new(child.stdout.take().unwrap());
        let (tell, lines) = std::sync::mpsc::channel();
        std::thread::spawn(move || for line in out.lines().map_while(std::result::Result::ok) { if tell.send(line).is_err() { return } });
        let (mut trouble, mut said, mut quiet) = (None::<String>, vec![], std::time::Instant::now());
        loop {
            use std::sync::mpsc::RecvTimeoutError::*;
            match lines.recv_timeout(std::time::Duration::from_millis(200)) {
                Ok(line) => {
                    quiet = std::time::Instant::now();
                    if let Some(text) = &mut trouble { text.push_str(&line); text.push('\n'); }
                    else if line == "wp:error" { trouble = Some(String::new()); }
                    else if let Some(n) = line.strip_prefix("wp:").and_then(|n| n.parse::<f64>().ok()) { progress(n / times.len() as f64); }
                    else { said.push(line); if said.len() > 30 { said.remove(0); } }
                }
                Err(Timeout) => {}
                Err(Disconnected) => break,
            }
            let stuck = quiet.elapsed().as_secs() > 300;
            if stop.load(Relaxed) || stuck { let _ = child.kill(); let _ = child.wait(); bail!(if stuck { "no new frame in 5 minutes, so it was stopped" } else { "cancelled" }); }
        }
        let status = child.wait()?;
        if status.success() { return Ok(Ok(())); }
        Ok(Err(match trouble {
            // Only the scene's own lines help its author.
            Some(text) => { let from = text.find("  File \"scene.py\"").unwrap_or(0); text[from..].trim().into() }
            None => format!("crash: {}\n{}", said.join("\n"), fs::read_to_string(log)?).chars().take(3000).collect(),
        }))
    };
    let ways: &[&str] = if job.scene.engine != Engine::Blender || cfg!(target_os = "macos") { &["", "cycles"] } else { &["vulkan", "opengl", "cycles"] };
    let mut result = run(ways[0])?;
    for way in &ways[1..] { if job.scene.engine == Engine::Blender && result.as_ref().is_err_and(|e| e.starts_with("crash:")) { result = run(way)?; } }
    result.map_err(|e| anyhow!("{engine} stopped. {e}"))?;
    let frames: Vec<_> = (0..times.len()).map(|n| folder.join(format!("{n:05}.jpg"))).collect();
    frames.iter().find(|f| !f.is_file()).map_or(Ok(()), |f| Err(anyhow!("{} is missing", f.display()))).context("the scene didn't draw every frame")?;
    Ok(frames)
}
