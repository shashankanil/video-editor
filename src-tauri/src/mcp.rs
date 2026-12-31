//! The local MCP server that agents connect to. Every tool ends in [`App::run`], as the window's do.

use crate::{app::{self, App, Folder, Reply, blocking, lock}, connector::{There, pack}, manage::HERE_ONLY, media, net, scenes::{self, Job, Progress}, store::{Engine, new_id}};
use anyhow::{Context, Result as Any, ensure};
use axum::{Json, Router, body::Body, extract::{ConnectInfo, DefaultBodyLimit, Extension, Path, Request, State}, http::{HeaderMap, StatusCode, header}, middleware::{self, Next}, response::{IntoResponse, Response}, routing::{get, post, put}};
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
use std::{borrow::Cow, collections::HashMap, net::SocketAddr, path::PathBuf, sync::{Arc, LazyLock, Mutex, atomic::{AtomicBool, Ordering::Relaxed}}, time::Instant};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};

pub const PORT: u16 = 47800;

const INSTRUCTIONS: &str = "Workprint is a light video player that you can edit in. On the user's Mac they watch the film change as you work; on a server there is no window. \
Start with get_state. Times are in seconds. A film is a list of clips (stretches of videos, or pictures) with layers, designs and sounds placed on it. \
Scenes are videos you make with code: three.js, shaders, Blender or CUDA. Rendering one puts a video in the library, ready to use as a clip. \
You can't hear or watch video. Use look to see frames, before and after you change something; transcribe and inspect to know what is said, how loud it is, and where it is silent or the shot changes. \
Put related changes in one edit_batch, so the user can undo them together. \
Source files are never changed, and every edit can be undone. \
Read the matching guide with get_skill first: first-cut, tighten, sound, finish, designs, scenes, blender, cuda, remote. \
Everything the user can do in the window, you can do too, settings included; the manage guide says how.";

/// Name, description, schema properties, required ones, and whether it only reads.
type Spec = (&'static str, &'static str, Value, &'static [&'static str], bool);

/// Tools from before 0.4 that others now do better. They still work, and aren't listed.
const OLD: [(&str, &[&str]); 5] = [("trim_clip", &["clip", "start", "end"]), ("frame_clip", &["clip", "fill", "focus"]), ("move_clip", &["clip", "index"]), ("remove_clip", &["clip"]), ("remove_design", &["placed"])];

/// A misspelt setting would otherwise be ignored, and the agent would think it had worked.
pub fn known_fields(name: &str, args: &Value) -> Any<()> {
    static KNOWN: LazyLock<HashMap<&str, Vec<String>>> = LazyLock::new(|| {
        let own = |v: &Value| v.as_object().into_iter().flat_map(|o| o.keys().cloned()).collect::<Vec<_>>();
        let mut all: HashMap<_, _> = specs().into_iter().map(|s| (s.0, own(&s.2))).chain(OLD.iter().map(|(n, f)| (*n, f.iter().map(|f| f.to_string()).collect()))).collect();
        // One clip in set_clips.
        all.insert("a clip", specs().iter().find(|s| s.0 == "set_clips").map(|s| own(&s.2["clips"]["items"]["properties"])).unwrap_or_default());
        all
    });
    let known = KNOWN.get(name).with_context(|| format!("there is no tool called {name}"))?;
    for key in args.as_object().into_iter().flat_map(|a| a.keys()).filter(|k| *k != "edit") { ensure!(known.contains(key), "{name} has no {key}; it has: {}", known.join(", ")); }
    if name == "set_clips" { for clip in args["clips"].as_array().into_iter().flatten() { known_fields("a clip", clip)?; } }
    Ok(())
}

fn specs() -> Vec<Spec> {
    let text = |d: &str| json!({"type": "string", "description": d});
    let num = |d: &str| json!({"type": "number", "description": d});
    let values = json!({"type": "object", "additionalProperties": {"type": "string"}, "description": "Field key to value. Image fields take an image asset's id."});
    let fill = json!({"type": "boolean", "description": "True (usual) fills the frame and crops the picture; false shows all of it with black bars"});
    let focus = num("When cropped, the part to keep: 0 is the left or top, 0.5 the middle, 1 the right or bottom");
    let share = |d: &str| json!({"type": "number", "minimum": 0, "maximum": 1, "description": d});
    let color = json!({"type": ["object", "null"], "additionalProperties": false, "description": "Colour correction: 1 leaves it as it is, and null takes it off", "properties": {"brightness": num("0 to 3"), "contrast": num("0 to 3"), "saturation": num("0 to 3; 0 is black and white"), "warmth": num("-1 cold to 1 warm; 0 leaves it")}});
    let look = [
        ("fill", fill), ("focus", focus),
        ("zoom", num("1 is the usual framing, 2 is twice as close; up to 8")), ("x", share("Where to zoom in: 0 left, 1 right")), ("y", share("0 top, 1 bottom")),
        ("to", json!({"type": ["object", "null"], "additionalProperties": false, "properties": {"zoom": num("1 to 8"), "x": share("0 left, 1 right"), "y": share("0 top, 1 bottom")}, "description": "Glide to this framing by the end of the clip: a slow push in, or a pan. null stops it"})),
        ("speed", num("0.25 to 4; voices keep their pitch. The clip gets shorter or longer")), ("volume", num("1 is as recorded, 0 silent, up to 4")),
        ("join", json!({"type": ["object", "null"], "required": ["kind", "seconds"], "additionalProperties": false, "properties": {"kind": {"type": "string", "enum": ["dissolve", "black"]}, "seconds": num("0.05 to 5; 0.5 is usual")}, "description": "How it takes over from the clip before: dissolve, or dip to black. On the first clip it is a fade in. Film times don't change. null is a plain cut"})),
        ("fade_out", num("Seconds of fading to black at its end, for the last clip")), ("color", color)];
    let with_look = |first: Value| { let mut all = first; for (key, value) in &look { all[*key] = value.clone(); } all };
    let place = |first: Value| { let mut all = first; for (key, value) in [("x", share("Middle, across the frame. 0.5 if left out")), ("y", share("Middle, down the frame")), ("width", share("Share of the frame's width; 1 covers it. A corner picture is about 0.3")), ("height", share("Left out, it keeps the file's shape. Another shape crops it")), ("opacity", share("1 is solid")), ("fade", num("Seconds to appear and to go")), ("volume", num("Its own sound: 0 (usual) to 4"))] { all[key] = value; } all };
    let ids = json!({"type": "array", "items": {"type": "string"}, "minItems": 1});
    let line = json!({"type": "object", "required": ["start", "end", "text"], "additionalProperties": false, "properties": {"start": num("Film time"), "end": num("Film time"), "text": text("What is said")}});
    let files = json!({"type": "object", "additionalProperties": {"type": "string"}, "description": "A name for the code to use, and the asset id of the video, image or model: {\"clip\": \"a1b2\"}"});
    let mut knob = json!({"type": "object", "required": ["key", "label", "kind", "default"], "properties": {"key": text("Name in the code"), "label": text("Shown to the user"), "kind": {"type": "string", "enum": ["text", "color", "number"]}, "default": text("Starting value, as text"), "min": num("For numbers"), "max": num("For numbers")}});
    knob["additionalProperties"] = false.into();
    let engine = json!({"type": "string", "enum": ["three", "shader", "blender", "cuda"]});
    let on = text("Where: \"here\" or a linked computer's name. Left out, it picks one that can");
    let field = json!({"type": "object", "required": ["key", "label", "kind", "default"], "properties": {
        "key": text("Used as {{key}} in the HTML"), "label": text("Shown to the user"), "kind": {"type": "string", "enum": ["text", "color", "image"]}, "default": text("Starting value")}});
    vec![
        ("get_state", "The open film: each clip and where it is, the layers, designs, sounds and subtitles on it. Also the other films, what the user is watching, and the last changes undo would take back. Settings left at their usual value aren't listed.", json!({"film": text("Read another film without opening it, by its id")}), &[], true),
        ("list_assets", "The library of videos, sounds, images and 3D models. missing means the file has moved or been deleted; relink_asset fixes that.", json!({"query": text("Match names, notes and tags"), "kind": {"type": "string", "enum": ["video", "audio", "image", "model"]}}), &[], true),
        ("import_assets", "Add files, or folders of files, to the library. They stay where they are. After `workprint join`, files on your computer are sent to Workprint's. If you reached Workprint by its web address, use upload_url instead.", json!({"paths": {"type": "array", "items": {"type": "string"}, "description": "Absolute paths"}}), &["paths"], false),
        ("update_asset", "Rename an asset in the library, or note what is in it. Notes and tags are searchable.", json!({"asset": text("Asset id"), "name": text("New name"), "note": text("What the file shows"), "tags": {"type": "array", "items": {"type": "string"}}}), &["asset"], false),
        ("remove_asset", "Take an asset out of the library. The file is not deleted.", json!({"asset": text("Asset id")}), &["asset"], false),
        ("relink_asset", "Point an asset at another file: it moved, or there is a better copy. Everything that uses it stays as it is. Undo doesn't cover this; relink it back instead.", json!({"asset": text("Asset id"), "path": text("Absolute path, on Workprint's computer")}), &["asset", "path"], false),
        ("look", "See frames. Give an asset id to see the source file, or leave it out to see the finished film with everything on it. At most 12 times per call.", json!({"asset": text("Asset id"), "times": {"type": "array", "items": {"type": "number"}, "maxItems": 12, "description": "Seconds"}}), &["times"], true),
        ("inspect", "Know what you can't hear. Give an asset id for a file (times are in the file), or leave it out for the film (film times, ready for cut_ranges). loudness: LUFS and peak of the whole file or film. silence: where nothing is said or heard, in clips that have sound. In the film, music with duck is not counted. waveform: levels in dB. shots: where a file's picture cuts. speech: what is said and when, after transcribe.", json!({"asset": text("Asset id"), "want": {"type": "array", "minItems": 1, "items": {"type": "string", "enum": ["loudness", "silence", "waveform", "shots", "speech"]}}, "from": num("Only from here"), "to": num("Only up to here"), "least": num("Shortest silence, 0.4 s if left out"), "under": num("What counts as silent, in dB. Left out, it is worked out from the recording"), "words": {"type": "boolean", "description": "Speech word by word as [start, end, word], for exact cuts"}}), &["want"], true),
        ("transcribe", "Turn speech into text with times, on Workprint's own computer. The first time it downloads 190 MB; tell the user. Waits 40 seconds at most. Still running? Call it again. Then read it with inspect.", json!({"assets": {"type": "array", "items": {"type": "string"}, "description": "Asset ids; the film's clips if left out. Name a voice-over yourself"}, "language": text("A code such as en or hi, if it guessed wrong")}), &[], false),
        ("cancel_transcription", "Stop transcribing.", json!({}), &[], false),
        ("play", "Play or pause for the user. Opens an asset, or the film if no asset is given.", json!({"asset": text("Asset id"), "time": num("Go to this time first"), "paused": {"type": "boolean", "description": "Go there without playing. With nothing else it is a pause"}, "muted": {"type": "boolean", "description": "The window's own sound, for the user's ears only"}}), &[], false),
        ("show", "Take the user to a page or a thing in the window: a clip or something placed on the open film (it is selected, with its settings), a design, a scene, an asset, or a skill.", json!({"page": {"type": "string", "enum": ["watch", "assets", "designs", "scenes", "agents"]}, "item": text("Its id, or a skill's name. The page follows from it"), "full_screen": {"type": "boolean", "description": "The film fills the screen, or not"}}), &[], false),
        ("reveal", "Show a file in Finder: an asset, or the last export if no asset is given. Only on a Mac.", json!({"asset": text("Asset id")}), &[], false),
        ("new_film", "Start a new, empty film and open it.", json!({"name": text("Name")}), &["name"], false),
        ("open_film", "Open another film.", json!({"film": text("Film id")}), &["film"], false),
        ("rename_film", "Rename the open film.", json!({"name": text("Name")}), &["name"], false),
        ("duplicate", "Copy a film, a design or a scene. A film's copy opens, so you can try another version and leave the first alone. A copy of a built-in design can be changed.", json!({"id": text("Id of the film, design or scene"), "name": text("Name of the copy")}), &["id"], false),
        ("delete_film", "Delete a film. The files in it stay in the library.", json!({"film": text("Film id")}), &["film"], false),
        ("edit_batch", "Make several changes as one, all or nothing, with one undo. Each has \"edit\" (the name of any tool here that changes the film, a design or a scene) and that tool's arguments: [{\"edit\": \"add_clip\", \"asset\": \"a1\"}, {\"edit\": \"update_clip\", \"clip\": \"$0\", \"speed\": 2}]. $0 is the id the first one made, $1 the second; an edit that makes several things has none. They happen in order, so times are those after the edits before it.", json!({"edits": {"type": "array", "minItems": 1, "maxItems": 500, "items": {"type": "object", "required": ["edit"], "properties": {"edit": {"type": "string"}}}}}), &["edits"], false),
        ("set_clips", "Replace every clip in the film with this list, in order. Best for a first cut.", json!({"clips": {"type": "array", "items": {"type": "object", "required": ["asset"], "additionalProperties": false, "properties": with_look(json!({"asset": text("Video or image asset id"), "start": num("Start in the source"), "end": num("End in the source; for an image, how long it shows")}))}}}), &["clips"], false),
        ("add_clip", "Add a stretch of a video, or a picture, to the film.", with_look(json!({"asset": text("Video or image asset id"), "start": num("Start in the source"), "end": num("End in the source; for an image, how long it shows"), "index": {"type": "integer", "minimum": 0, "description": "Position in the film; the end if left out"}})), &["asset"], false),
        ("update_clip", "Change a clip: trim it, move it, or set how it looks and sounds. Only what you give changes. What sits on the film keeps to the picture it is on.", with_look(json!({"clip": text("Clip id"), "start": num("New start in the source"), "end": num("New end in the source"), "index": {"type": "integer", "minimum": 0, "description": "New position in the film"}})), &["clip"], false),
        ("remove", "Take clips, layers, designs or sounds off the film. A clip's gap closes.", json!({"ids": ids}), &["ids"], false),
        ("split", "Cut the clip at a film time in two.", json!({"time": num("Film time")}), &["time"], false),
        ("cut_ranges", "Remove stretches of the film and close the gaps. All times are film times from before this call.", json!({"ranges": {"type": "array", "items": {"type": "array", "items": {"type": "number"}, "minItems": 2, "maxItems": 2}, "description": "[[start, end], ...]"}}), &["ranges"], false),
        ("list_designs", "The designs that can be placed on a film (titles, captions, cards), with their fields.", json!({}), &[], true),
        ("get_design", "A design's full HTML, to learn from or change.", json!({"design": text("Design id")}), &["design"], true),
        ("save_design", "Make a design, or replace one by giving its id. Read the designs guide first.", json!({"design": text("Id of the design to replace"), "name": text("Name"), "description": text("When to use it"), "html": text("HTML and CSS; no scripts"), "fields": {"type": "array", "items": field}, "duration": num("Usual length, 4 if left out")}), &["name", "html"], false),
        ("delete_design", "Delete a design the user or an agent made.", json!({"design": text("Design id")}), &["design"], false),
        ("add_design", "Place a design on the film.", json!({"design": text("Design id"), "at": num("Film time"), "duration": num("Seconds"), "values": values}), &["design", "at"], false),
        ("update_design", "Change a design placed on the film.", json!({"placed": text("Id of the placed design, from get_state"), "at": num("Film time"), "duration": num("Seconds"), "values": values}), &["placed"], false),
        ("add_sound", "Put music, a voice or an effect under the film. It plays with the clips' own sound. Set duck to about 0.25 so music drops while people speak.", json!({"asset": text("Sound or video asset id"), "at": num("Film time; the start if left out"), "start": num("Start in the file"), "end": num("End in the file; to the end of the film if left out"), "volume": num("1 is as recorded, up to 4. Music under speech: about 0.4"), "fade_in": num("Seconds"), "fade_out": num("Seconds"), "duck": share("How loud to stay while clips, or sounds that don't drop, are heard. 1 (usual) never drops")}), &["asset"], false),
        ("update_sound", "Change a sound placed on the film. Only what you give changes.", json!({"sound": text("Id of the placed sound"), "at": num("Film time"), "start": num("Start in the file"), "end": num("End in the file"), "volume": num("0 to 4"), "fade_in": num("Seconds"), "fade_out": num("Seconds"), "duck": share("1 never drops")}), &["sound"], false),
        ("add_layer", "Show a video or picture over the film: a cutaway that covers it while the sound goes on, a face in a corner, or a logo. Designs are drawn above it.", place(json!({"asset": text("Video or image asset id"), "at": num("Film time"), "duration": num("Seconds, 4 if left out"), "start": num("Start in the file")})), &["asset", "at"], false),
        ("update_layer", "Change a layer. Only what you give changes.", place(json!({"layer": text("Layer id"), "at": num("Film time"), "duration": num("Seconds"), "start": num("Start in the file")})), &["layer"], false),
        ("set_captions", "Put subtitles on the film, in place of any before. Give one of: from_speech (after transcribe), srt, or lines. An empty list takes them off. Do this after cutting. To fix a word, update_design that line.", json!({"from_speech": {"type": "boolean"}, "srt": text("The text of an .srt or .vtt file"), "lines": {"type": "array", "items": line}, "design": text("Design id: subtitle (usual, plain), caption (words light up), or your own with a text field"), "values": values}), &[], false),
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
        ("set_up_environment", "Download and install what an engine needs, in Workprint's own folder. Tell the user the size first. Returns at once; follow it with list_environments.", json!({"engine": engine, "on": text("A linked computer's name; Workprint's own if left out")}), &["engine"], false),
        ("link_computer", "Link a computer that renders scenes, like one with an NVIDIA card. It needs Workprint installed, and the user's SSH key must already open it. Call it again to refresh what it can do. Only when the user asks.", json!({"ssh": text("What the user types after ssh, like me@computer")}), &["ssh"], false),
        ("unlink_computer", "Stop using a linked computer. Nothing on it changes.", json!({"computer": text("Its name, from list_environments")}), &["computer"], false),
        ("list_agents", "The agents on Workprint's computer: whether Workprint is on in each, what went wrong if it couldn't be added, and which are connected. An agent installed since is added.", json!({}), &[], false),
        ("set_agent", "Turn Workprint on or off in one agent on this computer, by writing or removing it in that agent's settings. New sessions notice. Only when the user asks.", json!({"agent": text("Agent id, from list_agents"), "on": {"type": "boolean"}}), &["agent", "on"], false),
        ("get_network", "Whether agents on other computers can connect, and at which addresses.", json!({}), &[], true),
        ("set_network", "Let agents on other computers in, or shut them out. Only when the user asks, because whoever has the key can edit here. Tell them which you turned on.", json!({"tailscale": {"type": "boolean", "description": "The user's own computers on Tailscale; encrypted"}, "lan": {"type": "boolean", "description": "The home or office network. Others on it could read what is sent"}, "new_key": {"type": "boolean", "description": "Make a new key. Every other computer has to join again"}}), &[], false),
        ("upload_url", "When you are on a different computer from Workprint: get a link to send it a file with curl.", json!({"name": text("File name with its ending, like beach.mp4")}), &["name"], false),
        ("download_url", "When you are on a different computer from Workprint: get a link to an asset, or to the last export if no asset is given, and to its .srt.", json!({"asset": text("Asset id")}), &[], false),
        ("undo", "Undo the last edit, whoever made it.", json!({"steps": {"type": "integer", "minimum": 1, "description": "How many; 1 if left out"}}), &[], false),
        ("redo", "Redo the last undone edit.", json!({"steps": {"type": "integer", "minimum": 1}}), &[], false),
        ("export", "Start exporting the film to an MP4. Returns at once; then call export_status, which gives the path.", json!({"name": text("File name; the film's name if left out"), "height": {"type": "integer", "minimum": 240, "maximum": 2160, "description": "The film's own if left out, which is 1080"}, "quality": {"type": "string", "enum": ["small", "high", "best"], "description": "high if left out"}, "loudness": num("Bring the whole film to this many LUFS: -14 suits YouTube, -16 podcasts. Left out, it stays as mixed"), "subtitles": {"type": "string", "enum": ["drawn", "file", "both"], "description": "On the picture (usual), as an .srt beside it, or both"}}), &[], false),
        ("export_status", "Waits for the export, 40 seconds at most, and says where the file is. Still running? Call it again; never sleep.", json!({}), &[], true),
        ("cancel_export", "Stop the export.", json!({}), &[], false),
        ("list_skills", "The guides to doing a job well here, and the user's own skills.", json!({}), &[], true),
        ("get_skill", "Read a skill.", json!({"skill": text("Skill name")}), &["skill"], true),
        ("save_skill", "Write a skill of the user's own, when they ask you to remember a way of working.", json!({"skill": text("Lowercase name with hyphens"), "description": text("When to use it"), "text": text("The guide, in Markdown")}), &["skill", "description", "text"], false),
        ("delete_skill", "Delete one of the user's own skills. This can't be undone, so ask first.", json!({"skill": text("Skill name")}), &["skill"], false),
    ]
}

/// What takes something away, or changes settings that undo doesn't cover. Apps may ask the user before these.
const CAREFUL: [&str; 11] = ["delete_film", "delete_design", "delete_scene", "delete_skill", "remove_asset", "relink_asset", "save_skill", "set_agent", "link_computer", "unlink_computer", "set_network"];

fn tools() -> Vec<Tool> {
    specs().into_iter().map(|(name, about, properties, required, reads)| {
        let schema = json!({"type": "object", "properties": properties, "required": required, "additionalProperties": false});
        let Value::Object(schema) = schema else { unreachable!() };
        Tool::new(name, about, schema).with_annotations(ToolAnnotations::new().read_only(reads).destructive(CAREFUL.contains(&name)).open_world(false))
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
        if let Self::There(there) = self {
            let there = there.clone();
            if let Ok(Ok(Some(list))) = tokio::task::spawn_blocking(move || there.tools()).await.map(|v| v.map(serde_json::from_value::<Vec<Tool>>).transpose()) { return Ok(ListToolsResult::with_all_items(list)); }
        }
        Ok(ListToolsResult::with_all_items(tools()))
    }

    async fn call_tool(&self, request: CallToolRequestParams, context: RequestContext<RoleServer>) -> Result<CallToolResponse, ErrorData> {
        if matches!(self, Self::Here(_)) && !specs().iter().any(|s| s.0 == request.name) && !OLD.iter().any(|o| o.0 == request.name) {
            return Err(ErrorData::invalid_params(format!("no tool named {}", request.name), None));
        }
        let parts = context.extensions.get::<axum::http::request::Parts>();
        if let (Self::Here(_), Err(e)) = (self, allowed(&request.name, parts.and_then(|p| p.extensions.get::<Nearby>()))) { return Ok(CallToolResult::error(vec![ContentBlock::text(e.to_string())]).into()); }
        let args = Value::Object(request.arguments.unwrap_or_default());
        let mut reply = self.run(request.name.to_string(), args, who(context.peer.peer_info().as_ref().map(|i| &i.client_info))).await;
        if let (Self::Here(app), Some(parts)) = (self, parts) { reply = from_there(app, &parts.headers, reply); }
        let result = match reply {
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
async fn guard(State(app): State<Arc<App>>, mut request: Request, next: Next) -> Response {
    if request.headers().contains_key(header::ORIGIN) { return (StatusCode::FORBIDDEN, "Web pages can't connect.").into_response(); }
    let sent = request.headers().get(header::AUTHORIZATION).map(|v| Cow::from(v.as_bytes()));
    let want = format!("Bearer {}", lock(&app.token));
    let same = sent.is_some_and(|s| s.len() == want.len() && s.iter().zip(want.as_bytes()).fold(0, |d, (a, b)| d | (a ^ b)) == 0);
    // Links carry their own secret, and the health check tells nothing.
    let open = ["/health", "/get/", "/put/"].iter().any(|p| request.uri().path().starts_with(p));
    if !same && !open { return (StatusCode::FORBIDDEN, "That needs Workprint's key. Agents get it by running: workprint mcp").into_response(); }
    let from = request.extensions().get::<ConnectInfo<SocketAddr>>().map(|c| c.0);
    let nearby = Nearby(!app.named && net::nearby(from, request.headers()));
    request.extensions_mut().insert(nearby);
    next.run(request).await
}

/// Whether a request comes from this computer.
#[derive(Clone, Copy)]
struct Nearby(bool);
fn allowed(tool: &str, nearby: Option<&Nearby>) -> Any<()> {
    ensure!(!HERE_ONLY.contains(&tool) || nearby.is_some_and(|n| n.0), "{tool} works only for agents on Workprint's own computer, because it decides who gets in there and what it reaches. Ask the user to do it on the Agents page there, or in a terminal with `workprint network`");
    Ok(())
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
    while let Some(part) = tokio::time::timeout(std::time::Duration::from_secs(60), data.next()).await.context("nothing more arrived for a minute")? {
        let part = part?;
        size += part.len() as u64;
        ensure!(size <= LARGEST, "that file is too large");
        file.write_all(&part).await?;
    }
    file.flush().await?;
    ensure!(size > 0, "that file is empty");
    Ok(())
}
/// Send a file, or the rest of one, so a download that breaks off can go on (`curl -C -`).
async fn give(file: PathBuf, headers: &HeaderMap) -> Answer<Response> {
    let mut open = tokio::fs::File::open(&file).await?;
    let size = open.metadata().await?.len();
    let from = headers.get(header::RANGE).and_then(|r| r.to_str().ok()?.strip_prefix("bytes=")?.strip_suffix('-')?.parse::<u64>().ok());
    if from.is_some_and(|f| f >= size) { return Ok((StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{size}"))]).into_response()); }
    if let Some(from) = from { open.seek(std::io::SeekFrom::Start(from)).await?; }
    let body = Body::from_stream(tokio_util::io::ReaderStream::with_capacity(open, 1 << 16));
    let mut answer = ([(header::CONTENT_TYPE, media::mime(&file).to_string()), (header::CONTENT_LENGTH, (size - from.unwrap_or(0)).to_string()), (header::ACCEPT_RANGES, "bytes".into())], body).into_response();
    if let Some(from) = from {
        *answer.status_mut() = StatusCode::PARTIAL_CONTENT;
        answer.headers_mut().insert(header::CONTENT_RANGE, format!("bytes {from}-{}/{size}", size - 1).parse()?);
    }
    Ok(answer)
}

#[derive(Deserialize)]
struct Call { name: String, #[serde(default)] args: Value, #[serde(default)] who: String }
async fn run(State(app): State<Arc<App>>, Extension(nearby): Extension<Nearby>, headers: HeaderMap, Json(call): Json<Call>) -> Json<Value> {
    if let Err(e) = allowed(&call.name, Some(&nearby)) { return Json(pack(Err(e))); }
    let who = if call.who.is_empty() { "Agent".into() } else { call.who };
    Json(pack(from_there(&app, &headers, app.clone().run(call.name, call.args, who).await)))
}
/// Links must work from the computer that asked for them.
fn from_there(app: &App, headers: &HeaderMap, reply: Any<Reply>) -> Any<Reply> {
    Ok(match (reply?, net::reached(headers).filter(|_| !app.named)) { (Reply::Json(value), Some(to)) if value["url"].is_string() => Reply::Json(net::readdress(value, &app.address, &to)), (reply, _) => reply })
}

/// An upload that hasn't arrived whole. It goes away however it ends; `App::open` clears what a crash left.
struct Part(PathBuf);
impl Drop for Part { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); } }

async fn upload(State(app): State<Arc<App>>, Path((secret, name)): Path<(String, String)>, body: Body) -> Answer<Json<Value>> {
    let known = lock(&app.passes).get(&secret).is_some_and(|p| p.file.is_none() && p.made.elapsed().as_secs() < 3600);
    if !known { return Err(anyhow::anyhow!("that link has been used or is too old; ask for a new one").into()); }
    let name = std::path::Path::new(&name).file_name().and_then(|n| n.to_str()).context("no file name")?.to_string();
    ensure_media(&name)?;
    let uploads = app.folder.join("uploads");
    let part = Part(uploads.join(new_id("part-")));
    tokio::fs::create_dir_all(&part.0).await?;
    let file = part.0.join(&name);
    keep(body, &file).await?;
    let mut asset = blocking(move || media::probe(&file)).await?;
    // Only now is the link used up, so an upload that breaks off can be tried again.
    if lock(&app.passes).remove(&secret).is_none() { return Err(anyhow::anyhow!("that link was used by another upload").into()); }
    let folder = uploads.join(new_id(""));
    std::fs::rename(&part.0, &folder)?;
    asset.path = folder.join(&name);
    let asset = lock(&app.store).add_asset(asset)?;
    app.changed();
    Ok(Json(json!(asset)))
}
fn ensure_media(name: &str) -> Any<()> { ensure!(media::kind_of(name.as_ref()).is_some(), "Workprint can't open that kind of file"); Ok(()) }

async fn download(State(app): State<Arc<App>>, headers: HeaderMap, Path((secret, _)): Path<(String, String)>) -> Answer<Response> {
    let file = lock(&app.passes).get(&secret).filter(|p| p.made.elapsed().as_secs() < 3600).and_then(|p| p.file.clone()).context("that link is too old; ask for a new one")?;
    give(file, &headers).await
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
async fn job_result(headers: HeaderMap, Path((id, name)): Path<(String, String)>) -> Answer<Response> {
    let known = name == "scene.mp4" || (name.len() == 9 && name.ends_with(".jpg") && name[..5].bytes().all(|b| b.is_ascii_digit()));
    if !known { return Err(anyhow::anyhow!("no such file").into()); }
    give(guest(&id)?.folder.0.join(name), &headers).await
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
    net::Sessions::tidy();
    // Any name for this computer will do: every request needs the key, and `guard` turns web pages away.
    let mut config = StreamableHttpServerConfig::default().disable_allowed_hosts();
    config.session_store = Some(Arc::new(net::Sessions));
    let service = StreamableHttpService::new(move || Ok(Server::Here(shared.clone())), Arc::new(LocalSessionManager::default()), config);
    let router = Router::new()
        .route("/health", get(|| async { "Workprint" }))
        .route("/tools", get(|| async { Json(tools()) }))
        .route("/run", post(run).layer(DefaultBodyLimit::max(4 << 20)))
        .route("/put/{secret}/{name}", put(upload)).route("/get/{secret}/{name}", get(download))
        .route("/environments", get(environments).post(set_up))
        .route("/jobs", post(new_job)).route("/jobs/{id}", get(job_status).delete(end_job)).route("/jobs/{id}/start", post(start_job)).route("/jobs/{id}/{name}", put(job_file).get(job_result))
        .with_state(app.clone())
        .nest_service("/mcp", service)
        .layer(middleware::from_fn_with_state(app.clone(), guard));
    let others = net::watch(app, router.clone());
    let result = axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()).await;
    others.abort();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    /// The window asks for things by the same names, so nothing in it can be out of an agent's reach.
    #[test]
    fn agents_can_do_all_that_the_window_does() {
        let page = include_str!("../../ui/app.js");
        let known: Vec<_> = specs().into_iter().map(|s| s.0).collect();
        let mut used = 0;
        for call in ["act('", "put('", "name: '"] {
            for name in page.split(call).skip(1).filter_map(|rest| rest.split('\'').next()).filter(|n| call != "name: '" || n.contains('_') && !n.contains(' ')) {
                used += 1;
                assert!(known.contains(&name), "the window uses {name}, which agents don't have");
            }
        }
        assert!(used > 30, "found only {used} calls");
        // What is left is drawing, and reading what other tools give.
        let desktop = include_str!("desktop.rs");
        let commands = desktop.split("generate_handler![").nth(1).unwrap().split(']').next().unwrap();
        assert_eq!(commands, "view, run, watching, answered, skills, engines, tested");
    }
    #[test]
    fn only_agents_here_decide_who_gets_in() {
        for tool in HERE_ONLY {
            assert!(specs().iter().any(|s| s.0 == tool));
            assert!(allowed(tool, Some(&Nearby(true))).is_ok() && allowed(tool, Some(&Nearby(false))).is_err() && allowed(tool, None).is_err());
        }
        assert!(allowed("add_clip", Some(&Nearby(false))).is_ok());
    }
}
