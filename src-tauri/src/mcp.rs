//! The local MCP server that agents connect to. Every tool ends in [`App::run`], as the window's do.

use crate::{app::{self, App, Folder, Reply, blocking, lock}, connector::{There, pack}, media, scenes::{self, Job, Progress}, store::{Engine, new_id}};
use anyhow::{Context, Result as Any, ensure};
use axum::{Json, Router, body::Body, extract::{DefaultBodyLimit, Path, Request, State}, http::{StatusCode, header}, middleware::{self, Next}, response::{IntoResponse, Response}, routing::{get, post, put}};
use base64::{Engine as _, prelude::BASE64_STANDARD};
use futures_util::StreamExt;
use rmcp::{
    ErrorData, RoleServer, ServerHandler, ServiceExt,
    handler::server::skill_catalog::SkillCatalog,
    model::*,
    service::RequestContext,
    transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{borrow::Cow, collections::HashMap, path::PathBuf, sync::{Arc, LazyLock, Mutex, atomic::{AtomicBool, Ordering::Relaxed}}, time::Instant};
use tokio::io::AsyncWriteExt;

pub const PORT: u16 = 47800;

const INSTRUCTIONS: &str = "Workprint is a light video player that you can edit in. On the user's Mac they watch the film change as you work; on a server there is no window. \
Start with get_state. Times are in seconds. A film is a list of clips (stretches of video assets) with designs placed on top. \
Scenes are videos you make with code: three.js, shaders, Blender or CUDA. Rendering one puts a video in the library, ready to use as a clip. \
You can't hear or watch video: use look and preview_scene to see frames, before and after you change something. \
Source files are never changed, and every edit can be undone. \
Read the matching guide with get_skill first: first-cut, tighten, finish, designs, scenes, blender, cuda, remote.";

/// Name, description, schema properties, required ones, and whether it only reads.
type Spec = (&'static str, &'static str, Value, &'static [&'static str], bool);

fn specs() -> Vec<Spec> {
    let text = |d: &str| json!({"type": "string", "description": d});
    let num = |d: &str| json!({"type": "number", "description": d});
    let values = json!({"type": "object", "additionalProperties": {"type": "string"}, "description": "Field key to value. Image fields take an image asset's id."});
    let fill = json!({"type": "boolean", "description": "True (usual) fills the frame and crops the picture; false shows all of it with black bars"});
    let focus = num("When cropped, the part to keep: 0 is the left or top, 0.5 the middle, 1 the right or bottom");
    let files = json!({"type": "object", "additionalProperties": {"type": "string"}, "description": "A name for the code to use, and the asset id of the video, image or model: {\"clip\": \"a1b2\"}"});
    let mut knob = json!({"type": "object", "required": ["key", "label", "kind", "default"], "properties": {"key": text("Name in the code"), "label": text("Shown to the user"), "kind": {"type": "string", "enum": ["text", "color", "number"]}, "default": text("Starting value, as text"), "min": num("For numbers"), "max": num("For numbers")}});
    knob["additionalProperties"] = false.into();
    let engine = json!({"type": "string", "enum": ["three", "shader", "blender", "cuda"]});
    let on = text("Where: \"here\" or a linked computer's name. Left out, it picks one that can");
    let field = json!({"type": "object", "required": ["key", "label", "kind", "default"], "properties": {
        "key": text("Used as {{key}} in the HTML"), "label": text("Shown to the user"), "kind": {"type": "string", "enum": ["text", "color", "image"]}, "default": text("Starting value")}});
    vec![
        ("get_state", "The open film with each clip's place in it, the designs on it, the other films, and what the user is watching.", json!({}), &[], true),
        ("list_assets", "The library of videos, sounds, images and 3D models.", json!({"query": text("Match names, notes and tags"), "kind": {"type": "string", "enum": ["video", "audio", "image", "model"]}}), &[], true),
        ("import_assets", "Add files, or folders of files, on Workprint's computer to the library. Files stay where they are.", json!({"paths": {"type": "array", "items": {"type": "string"}, "description": "Absolute paths"}}), &["paths"], false),
        ("update_asset", "Rename an asset in the library, or note what is in it. Notes and tags are searchable.", json!({"asset": text("Asset id"), "name": text("New name"), "note": text("What the file shows"), "tags": {"type": "array", "items": {"type": "string"}}}), &["asset"], false),
        ("remove_asset", "Take an asset out of the library. The file is not deleted.", json!({"asset": text("Asset id")}), &["asset"], false),
        ("look", "See frames. Give an asset id to see the source file, or leave it out to see the finished film with its designs. At most 12 times per call.", json!({"asset": text("Asset id"), "times": {"type": "array", "items": {"type": "number"}, "maxItems": 12, "description": "Seconds"}}), &["times"], true),
        ("play", "Control what the user sees. Opens an asset, or the film if no asset is given.", json!({"asset": text("Asset id"), "time": num("Go to this time first"), "paused": {"type": "boolean", "description": "Go there without playing"}}), &[], false),
        ("new_film", "Start a new, empty film and open it.", json!({"name": text("Name")}), &["name"], false),
        ("open_film", "Open another film.", json!({"film": text("Film id")}), &["film"], false),
        ("rename_film", "Rename the open film.", json!({"name": text("Name")}), &["name"], false),
        ("set_clips", "Replace every clip in the film with this list, in order. Best for a first cut.", json!({"clips": {"type": "array", "items": {"type": "object", "required": ["asset"], "properties": {"asset": text("Video asset id"), "start": num("Start in the source"), "end": num("End in the source"), "fill": fill, "focus": focus}}}}), &["clips"], false),
        ("add_clip", "Add a stretch of a video to the film.", json!({"asset": text("Video asset id"), "start": num("Start in the source"), "end": num("End in the source"), "index": {"type": "integer", "minimum": 0, "description": "Position in the film; the end if left out"}}), &["asset"], false),
        ("trim_clip", "Set where a clip starts and ends in its source.", json!({"clip": text("Clip id"), "start": num("Start in the source"), "end": num("End in the source")}), &["clip", "start", "end"], false),
        ("frame_clip", "Choose how a clip sits in the film's frame. Matters when their shapes differ.", json!({"clip": text("Clip id"), "fill": fill, "focus": focus}), &["clip"], false),
        ("move_clip", "Move a clip to another position.", json!({"clip": text("Clip id"), "index": {"type": "integer", "minimum": 0}}), &["clip", "index"], false),
        ("remove_clip", "Remove a clip and close the gap.", json!({"clip": text("Clip id")}), &["clip"], false),
        ("split", "Cut the clip at a film time in two.", json!({"time": num("Film time")}), &["time"], false),
        ("cut_ranges", "Remove stretches of the film and close the gaps. All times are film times from before this call.", json!({"ranges": {"type": "array", "items": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2}, "description": "[[start, end], ...]"}}), &["ranges"], false),
        ("list_designs", "The designs that can be placed on a film (titles, captions, cards), with their fields.", json!({}), &[], true),
        ("get_design", "A design's full HTML, to learn from or change.", json!({"design": text("Design id")}), &["design"], true),
        ("save_design", "Make a design, or replace one by giving its id. Read the designs guide first.", json!({"design": text("Id of the design to replace"), "name": text("Name"), "description": text("When to use it"), "html": text("HTML and CSS; no scripts"), "fields": {"type": "array", "items": field}, "duration": num("Usual length, 4 if left out")}), &["name", "html"], false),
        ("delete_design", "Delete a design the user or an agent made.", json!({"design": text("Design id")}), &["design"], false),
        ("add_design", "Place a design on the film.", json!({"design": text("Design id"), "at": num("Film time"), "duration": num("Seconds"), "values": values}), &["design", "at"], false),
        ("update_design", "Change a design placed on the film.", json!({"placed": text("Id of the placed design, from get_state"), "at": num("Film time"), "duration": num("Seconds"), "values": values}), &["placed"], false),
        ("remove_design", "Take a placed design off the film.", json!({"placed": text("Id of the placed design")}), &["placed"], false),
        ("list_scenes", "The starters (ready-made scenes to begin from) and the scenes made so far: which engine each uses, the video asset each one made, and whether its code has changed since (stale).", json!({}), &[], true),
        ("start_scene", "Make a scene from a starter. The quickest way to something that looks good. Then update_scene to turn its knobs, or get_scene and save_scene to change its code.", json!({"starter": text("Starter id, from list_scenes"), "name": text("Name"), "files": files, "values": values}), &["starter"], false),
        ("update_scene", "Change a scene's knobs (values), files, name or length without touching its code.", json!({"scene": text("Scene id"), "name": text("Name"), "duration": num("Seconds"), "files": files, "values": values}), &["scene"], false),
        ("get_scene", "A scene's code and files.", json!({"scene": text("Scene id")}), &["scene"], true),
        ("save_scene", "Make a scene from code, or replace one by giving its id. Read the scenes guide first (and blender or cuda for those). Then preview_scene, fix, and render_scene.", json!({"scene": text("Id of the scene to replace"), "name": text("Name"), "engine": engine, "code": text("three: a JavaScript module. shader: GLSL with mainImage. blender: Python with bpy and wp. cuda: Python defining frame(t, width, height)"), "duration": num("Seconds, 5 if left out"), "files": files, "fields": {"type": "array", "items": knob, "description": "Knobs the user can turn. The code reads them from values"}, "values": values}), &["name", "engine", "code"], false),
        ("delete_scene", "Delete a scene. The video it made stays in the library.", json!({"scene": text("Scene id")}), &["scene"], false),
        ("preview_scene", "See a scene at a few moments, small. Also shows mistakes in its code. Always do this before rendering.", json!({"scene": text("Scene id"), "times": {"type": "array", "items": {"type": "number"}, "maxItems": 12, "description": "Seconds; three moments if left out"}, "on": on}), &["scene"], false),
        ("render_scene", "Start rendering a scene to a 1920x1080 video in the library. Rendering it again replaces the video everywhere it is used. Returns at once; then call scene_status.", json!({"scene": text("Scene id"), "on": on}), &["scene"], false),
        ("scene_status", "Waits for a scene's rendering, 40 seconds at most, and gives the asset id when it is done. Still running? Call it again; never sleep.", json!({"scene": text("Scene id")}), &["scene"], true),
        ("cancel_scene", "Stop rendering a scene.", json!({"scene": text("Scene id")}), &["scene"], false),
        ("list_environments", "Which engines (three, shader, blender, cuda) are ready here and on linked computers, and how setting one up is going.", json!({}), &[], true),
        ("set_up_environment", "Download and install what an engine needs on Workprint's computer, in Workprint's own folder. Tell the user the size first. Returns at once; follow it with list_environments.", json!({"engine": engine}), &["engine"], false),
        ("upload_url", "When you are on a different computer from Workprint: get a link to send it a file with curl.", json!({"name": text("File name with its ending, like beach.mp4")}), &["name"], false),
        ("download_url", "When you are on a different computer from Workprint: get a link to an asset, or to the last export if no asset is given.", json!({"asset": text("Asset id")}), &[], false),
        ("undo", "Undo the last edit, whoever made it.", json!({}), &[], false),
        ("redo", "Redo the last undone edit.", json!({}), &[], false),
        ("export", "Start exporting the film to an MP4. Returns at once; then call export_status, which gives the path.", json!({}), &[], false),
        ("export_status", "Waits for the export, 40 seconds at most, and says where the file is. Still running? Call it again; never sleep.", json!({}), &[], true),
        ("list_skills", "The guides to doing a job well here, and the user's own skills.", json!({}), &[], true),
        ("get_skill", "Read a skill.", json!({"skill": text("Skill name")}), &["skill"], true),
        ("save_skill", "Write a skill of the user's own, when they ask you to remember a way of working.", json!({"skill": text("Lowercase name with hyphens"), "description": text("When to use it"), "text": text("The guide, in Markdown")}), &["skill", "description", "text"], false),
    ]
}

fn tools() -> Vec<Tool> {
    specs().into_iter().map(|(name, about, properties, required, reads)| {
        let schema = json!({"type": "object", "properties": properties, "required": required, "additionalProperties": false});
        let Value::Object(schema) = schema else { unreachable!() };
        Tool::new(name, about, schema).with_annotations(ToolAnnotations::new().read_only(reads).open_world(false))
    }).collect()
}

/// Does what agents ask: here, or by passing it to a running Workprint.
#[derive(Clone)]
pub enum Server { Here(Arc<App>), There(Arc<There>) }

impl Server {
    async fn run(&self, name: String, args: Value, who: String) -> Any<Reply> {
        match self {
            Self::Here(app) => app.clone().run(name, args, who).await,
            Self::There(there) => { let there = there.clone(); blocking(move || there.run(&name, args, &who)).await }
        }
    }
    fn skills(&self) -> Result<SkillCatalog, ErrorData> {
        SkillCatalog::from_dir(app::home().join("skills")).map_err(|e| ErrorData::internal_error(e.to_string(), None))
    }
}

/// `workprint mcp`: talk to one agent over standard input and output.
pub async fn connector() -> Any<()> {
    app::place_skills()?;
    Server::There(Arc::new(There::new())).serve(rmcp::transport::stdio()).await?.waiting().await?;
    Ok(())
}

/// An agent's name as people know it.
fn who(info: Option<&Implementation>) -> String {
    let name = info.map(|i| i.title.as_deref().unwrap_or(&i.name)).unwrap_or_default();
    match name {
        "" => "Agent".into(),
        "claude-code" => "Claude Code".into(),
        "codex-mcp-client" => "Codex".into(),
        _ => name.chars().filter(|c| !c.is_control()).take(40).collect(),
    }
}

impl ServerHandler for Server {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().enable_prompts().enable_resources().enable_skills_with_directory_read().build())
            .with_server_info(Implementation::new("workprint", env!("CARGO_PKG_VERSION")).with_title("Workprint"))
            .with_instructions(INSTRUCTIONS)
    }

    async fn on_initialized(&self, context: rmcp::service::NotificationContext<RoleServer>) {
        if let Self::Here(app) = self { app.seen(who(context.peer.peer_info().as_ref().map(|i| &i.client_info))); }
    }

    async fn list_tools(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(tools()))
    }

    async fn call_tool(&self, request: CallToolRequestParams, context: RequestContext<RoleServer>) -> Result<CallToolResponse, ErrorData> {
        if !specs().iter().any(|s| s.0 == request.name) {
            return Err(ErrorData::invalid_params(format!("no tool named {}", request.name), None));
        }
        let args = Value::Object(request.arguments.unwrap_or_default());
        let result = match self.run(request.name.to_string(), args, who(context.peer.peer_info().as_ref().map(|i| &i.client_info))).await {
            Ok(Reply::Text(text)) => CallToolResult::success(vec![ContentBlock::text(text)]),
            Ok(Reply::Json(value)) => CallToolResult::success(vec![ContentBlock::text(value.to_string())]),
            Ok(Reply::Frames(frames)) => CallToolResult::success(frames.into_iter().flat_map(|(label, jpeg)| {
                [ContentBlock::text(label), ContentBlock::image(BASE64_STANDARD.encode(jpeg), "image/jpeg")]
            }).collect()),
            Err(error) => CallToolResult::error(vec![ContentBlock::text(format!("{error:#}"))]),
        };
        Ok(result.into())
    }

    // Skills reach clients three ways: as skills, as prompts (slash commands in most apps), and through get_skill.
    async fn list_skills(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> Result<ListSkillsResult, ErrorData> {
        Ok(self.skills()?.list_skills())
    }
    async fn get_skill(&self, request: GetSkillRequestParams, _: RequestContext<RoleServer>) -> Result<GetSkillResult, ErrorData> {
        self.skills()?.get_skill(&request.uri)
    }
    async fn read_resource_directory(&self, request: ReadResourceDirectoryRequestParams, _: RequestContext<RoleServer>) -> Result<ReadResourceDirectoryResult, ErrorData> {
        self.skills()?.read_resource_directory(&request.uri)
    }
    async fn list_resources(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> Result<ListResourcesResult, ErrorData> {
        Ok(ListResourcesResult::with_all_items(self.skills()?.resources()))
    }
    async fn read_resource(&self, request: ReadResourceRequestParams, _: RequestContext<RoleServer>) -> Result<ReadResourceResponse, ErrorData> {
        self.skills()?.read_resource(&request.uri).map(Into::into).ok_or_else(|| ErrorData::resource_not_found(request.uri, None))
    }
    async fn list_prompts(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> Result<ListPromptsResult, ErrorData> {
        Ok(ListPromptsResult::with_all_items(app::GUIDES.iter().map(|(name, text)| Prompt::new(*name, app::about(text), None)).collect()))
    }
    async fn get_prompt(&self, request: GetPromptRequestParams, _: RequestContext<RoleServer>) -> Result<GetPromptResponse, ErrorData> {
        let (_, text) = app::GUIDES.iter().find(|g| g.0 == request.name).ok_or_else(|| ErrorData::invalid_params("no such guide", None))?;
        Ok(GetPromptResult::new(vec![PromptMessage::new_text(Role::User, *text)]).into())
    }
}

/// Only programs holding the token may connect, and never a web page.
async fn guard(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    if request.headers().contains_key(header::ORIGIN) { return (StatusCode::FORBIDDEN, "Web pages can't connect.").into_response(); }
    let sent = request.headers().get(header::AUTHORIZATION).map(|v| Cow::from(v.as_bytes()));
    let want = format!("Bearer {}", app.token);
    let same = sent.is_some_and(|s| s.len() == want.len() && s.iter().zip(want.as_bytes()).fold(0, |d, (a, b)| d | (a ^ b)) == 0);
    // Links carry their own secret, and the health check tells nothing.
    let open = ["/health", "/get/", "/put/"].iter().any(|p| request.uri().path().starts_with(p));
    if !same && !open { return (StatusCode::FORBIDDEN, "That needs Workprint's key. Agents get it by running: workprint mcp").into_response(); }
    next.run(request).await
}

struct Trouble(anyhow::Error);
impl IntoResponse for Trouble { fn into_response(self) -> Response { (StatusCode::BAD_REQUEST, format!("{:#}", self.0)).into_response() } }
impl<E: Into<anyhow::Error>> From<E> for Trouble { fn from(e: E) -> Self { Self(e.into()) } }
type Answer<T> = Result<T, Trouble>;

/// The largest file another computer may send.
const LARGEST: u64 = 16 << 30;

async fn keep(body: Body, to: &std::path::Path) -> Any<()> {
    let mut file = tokio::fs::OpenOptions::new().write(true).create_new(true).open(to).await?;
    let (mut data, mut size) = (body.into_data_stream(), 0);
    while let Some(part) = data.next().await {
        let part = part?;
        size += part.len() as u64;
        ensure!(size <= LARGEST, "that file is too large");
        file.write_all(&part).await?;
    }
    file.flush().await?;
    ensure!(size > 0, "that file is empty");
    Ok(())
}
async fn give(file: PathBuf) -> Answer<Response> {
    let open = tokio::fs::File::open(&file).await?;
    let size = open.metadata().await?.len();
    Ok(([(header::CONTENT_TYPE, media::mime(&file).to_string()), (header::CONTENT_LENGTH, size.to_string())], Body::from_stream(tokio_util::io::ReaderStream::with_capacity(open, 1 << 16))).into_response())
}

#[derive(Deserialize)]
struct Call { name: String, #[serde(default)] args: Value, #[serde(default)] who: String }
async fn run(State(app): State<Arc<App>>, Json(call): Json<Call>) -> Json<Value> {
    let who = if call.who.is_empty() { "Agent".into() } else { call.who };
    Json(pack(app.run(call.name, call.args, who).await))
}

async fn upload(State(app): State<Arc<App>>, Path((secret, name)): Path<(String, String)>, body: Body) -> Answer<Json<Value>> {
    let pass = lock(&app.passes).remove(&secret).filter(|p| p.file.is_none() && p.made.elapsed().as_secs() < 3600).context("that link has been used or is too old; ask for a new one")?;
    drop(pass);
    let name = std::path::Path::new(&name).file_name().and_then(|n| n.to_str()).context("no file name")?.to_string();
    ensure_media(&name)?;
    let folder = app.folder.join("uploads").join(new_id(""));
    tokio::fs::create_dir_all(&folder).await?;
    let file = folder.join(&name);
    let added = async { keep(body, &file).await?; let path = file.clone(); blocking(move || media::probe(&path)).await }.await;
    let asset = match added { Ok(asset) => asset, Err(e) => { let _ = tokio::fs::remove_dir_all(&folder).await; return Err(e.into()); } };
    let asset = lock(&app.store).add_asset(asset)?;
    app.changed();
    Ok(Json(json!(asset)))
}
fn ensure_media(name: &str) -> Any<()> { ensure!(media::kind_of(name.as_ref()).is_some(), "Workprint can't open that kind of file"); Ok(()) }

async fn download(State(app): State<Arc<App>>, Path((secret, _)): Path<(String, String)>) -> Answer<Response> {
    let file = lock(&app.passes).get(&secret).filter(|p| p.made.elapsed().as_secs() < 3600).and_then(|p| p.file.clone()).context("that link is too old; ask for a new one")?;
    give(file).await
}

/// A scene sent here by another computer.
struct Guest { job: Job, folder: Folder, stop: Arc<AtomicBool>, now: Mutex<Progress>, asked: Mutex<Instant> }
impl Drop for Guest { fn drop(&mut self) { self.stop.store(true, Relaxed); } }
static GUESTS: LazyLock<Mutex<HashMap<String, Arc<Guest>>>> = LazyLock::new(Default::default);
fn guest(id: &str) -> Any<Arc<Guest>> { lock(&GUESTS).get(id).cloned().context("no such job").inspect(|g| *lock(&g.asked) = Instant::now()) }

async fn new_job(Json(mut job): Json<Job>) -> Answer<Json<Value>> {
    ensure_size(&job)?;
    let folder = Folder::new()?;
    for (key, asset) in &mut job.files {
        let ext = asset.path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        ensure_media(&format!("a.{ext}"))?;
        // The path and id it had over there mean nothing here.
        asset.path = folder.0.join(format!("in-{key}.{ext}"));
        asset.id = new_id("g");
    }
    let id = new_id("j");
    // The computer that sent a job asks about it all the time. If it stopped, nobody wants the job any more.
    let old: Vec<_> = { let mut all = lock(&GUESTS); let gone: Vec<_> = all.iter().filter(|(_, g)| lock(&g.asked).elapsed().as_secs() > 600).map(|(id, _)| id.clone()).collect(); gone.iter().filter_map(|id| all.remove(id)).collect() };
    drop(old);
    lock(&GUESTS).insert(id.clone(), Arc::new(Guest { job, folder, stop: Default::default(), now: Mutex::new(Progress::Running { step: "Waiting".into(), progress: 0.0 }), asked: Mutex::new(Instant::now()) }));
    Ok(Json(json!({"job": id})))
}
fn ensure_size(job: &Job) -> Any<()> {
    ensure!(job.files.keys().all(|key| !key.is_empty() && key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')), "bad file name");
    ensure!((16..=3840).contains(&job.width) && (16..=3840).contains(&job.height) && job.scene.duration <= 600.0 && job.times.len() <= 12, "that job is too large");
    Ok(())
}
async fn job_file(Path((id, key)): Path<(String, String)>, body: Body) -> Answer<Json<Value>> {
    keep(body, &guest(&id)?.job.files.get(&key).context("the scene has no such file")?.path).await?;
    Ok(Json(Value::Null))
}
async fn start_job(State(app): State<Arc<App>>, Path(id): Path<String>) -> Answer<Json<Value>> {
    let guest = guest(&id)?;
    let ids: Vec<_> = guest.job.files.values().map(|a| (a.id.clone(), a.path.clone())).collect();
    lock(&app.guests).extend(ids.clone());
    // Holding only a weak link lets a deleted job stop.
    let (weak, stop) = (Arc::downgrade(&guest), guest.stop.clone());
    let (job, folder) = (guest.job.clone(), guest.folder.0.clone());
    drop(guest);
    tokio::spawn(async move {
        let note = weak.clone();
        let say = move |step: &str, progress: f64| if let Some(g) = note.upgrade() { *lock(&g.now) = Progress::Running { step: step.into(), progress }; };
        let result = if job.times.is_empty() { app.film_scene(&job, &folder, &folder.join("scene.mp4"), &stop, Arc::new(say)).await }
            else { let _turn = app.work.turn.lock().await; app.pictures(&job, &folder, &stop, |_| ()).await.map(|_| ()) };
        for (id, _) in ids { lock(&app.guests).remove(&id); }
        if let Some(g) = weak.upgrade() { *lock(&g.now) = match result { Ok(()) => Progress::Done { asset: None }, Err(e) => Progress::Failed { reason: format!("{e:#}") } }; }
    });
    Ok(Json(Value::Null))
}
async fn job_status(Path(id): Path<String>) -> Answer<Json<Value>> { Ok(Json(json!(*lock(&guest(&id)?.now)))) }
async fn job_result(Path((id, name)): Path<(String, String)>) -> Answer<Response> {
    let known = name == "scene.mp4" || (name.len() == 9 && name.ends_with(".jpg") && name[..5].bytes().all(|b| b.is_ascii_digit()));
    if !known { return Err(anyhow::anyhow!("no such file").into()); }
    give(guest(&id)?.folder.0.join(name)).await
}
async fn end_job(Path(id): Path<String>) -> Json<Value> { let gone = lock(&GUESTS).remove(&id); drop(gone); Json(Value::Null) }

async fn environments(State(app): State<Arc<App>>) -> Answer<Json<Value>> {
    let mut all = blocking(|| Ok(scenes::environments())).await?;
    all["setup"] = json!(*lock(&app.work.setup));
    all["name"] = std::fs::read_to_string("/etc/hostname").unwrap_or_default().trim().into();
    all["version"] = env!("CARGO_PKG_VERSION").into();
    Ok(Json(all))
}
#[derive(Deserialize)]
struct SetUp { engine: Engine }
async fn set_up(State(app): State<Arc<App>>, Json(what): Json<SetUp>) -> Answer<Json<Value>> { app.start_setup(what.engine)?; Ok(Json(Value::Null)) }

pub async fn serve(app: Arc<App>, listener: tokio::net::TcpListener) -> std::io::Result<()> {
    let shared = app.clone();
    let mut hosts: Vec<String> = ["localhost", "127.0.0.1", "::1"].map(String::from).into();
    hosts.extend(app.address.split("://").nth(1).and_then(|a| a.split('/').next()).map(String::from));
    let service = StreamableHttpService::new(move || Ok(Server::Here(shared.clone())), Arc::new(LocalSessionManager::default()), StreamableHttpServerConfig::default().with_allowed_hosts(hosts));
    let router = Router::new()
        .route("/health", get(|| async { "Workprint" }))
        .route("/run", post(run).layer(DefaultBodyLimit::max(4 << 20)))
        .route("/put/{secret}/{name}", put(upload)).route("/get/{secret}/{name}", get(download))
        .route("/environments", get(environments).post(set_up))
        .route("/jobs", post(new_job)).route("/jobs/{id}", get(job_status).delete(end_job)).route("/jobs/{id}/start", post(start_job)).route("/jobs/{id}/{name}", put(job_file).get(job_result))
        .with_state(app.clone())
        .nest_service("/mcp", service)
        .layer(middleware::from_fn_with_state(app, guard));
    axum::serve(listener, router).await
}
