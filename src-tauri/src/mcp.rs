//! The local MCP server that agents connect to. Every tool ends in [`App::run`], as the window's do.

use crate::app::{App, Reply};
use axum::{Router, extract::{Request, State}, http::{StatusCode, header}, middleware::{self, Next}, response::{IntoResponse, Response}};
use base64::{Engine, prelude::BASE64_STANDARD};
use rmcp::{
    ErrorData, RoleServer, ServerHandler,
    handler::server::skill_catalog::SkillCatalog,
    model::*,
    service::RequestContext,
    transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager},
};
use serde_json::{Value, json};
use std::{borrow::Cow, sync::Arc};

pub const PORT: u16 = 47800;

const INSTRUCTIONS: &str = "Workprint is a video player the user has open on this Mac. You edit the film in it; they watch it change. \
Start with get_state. Times are in seconds. A film is a list of clips (stretches of video assets) with designs placed on top. \
You can't hear or watch video: use look to see frames, before and after you cut. \
Source files are never changed, and every edit can be undone. \
Before cutting, designing or finishing a film, read the matching skill with get_skill.";

/// Name, description, schema properties, required ones, and whether it only reads.
type Spec = (&'static str, &'static str, Value, &'static [&'static str], bool);

fn specs() -> Vec<Spec> {
    let text = |d: &str| json!({"type": "string", "description": d});
    let num = |d: &str| json!({"type": "number", "description": d});
    let values = json!({"type": "object", "additionalProperties": {"type": "string"}, "description": "Field key to value. Image fields take an image asset's id."});
    let shape = json!({"type": "string", "enum": ["wide", "tall", "square"], "description": "16:9, 9:16 or 1:1"});
    let fill = json!({"type": "boolean", "description": "True (usual) fills the frame and crops the picture; false shows all of it with black bars"});
    let focus = num("When cropped, the part to keep: 0 is the left or top, 0.5 the middle, 1 the right or bottom");
    let field = json!({"type": "object", "required": ["key", "label", "kind", "default"], "properties": {
        "key": text("Used as {{key}} in the HTML"), "label": text("Shown to the user"), "kind": {"type": "string", "enum": ["text", "color", "image"]}, "default": text("Starting value")}});
    vec![
        ("get_state", "The open film with each clip's place in it, the designs on it, the other films, and what the user is watching.", json!({}), &[], true),
        ("list_assets", "The user's library of videos, sounds and images.", json!({"query": text("Match names, notes and tags"), "kind": {"type": "string", "enum": ["video", "audio", "image"]}}), &[], true),
        ("import_assets", "Add files, or folders of files, on this Mac to the library. Files stay where they are.", json!({"paths": {"type": "array", "items": {"type": "string"}, "description": "Absolute paths"}}), &["paths"], false),
        ("update_asset", "Rename an asset in the library, or note what is in it. Notes and tags are searchable.", json!({"asset": text("Asset id"), "name": text("New name"), "note": text("What the file shows"), "tags": {"type": "array", "items": {"type": "string"}}}), &["asset"], false),
        ("remove_asset", "Take an asset out of the library. The file is not deleted.", json!({"asset": text("Asset id")}), &["asset"], false),
        ("look", "See frames. Give an asset id to see the source file, or leave it out to see the finished film with its designs. At most 12 times per call.", json!({"asset": text("Asset id"), "times": {"type": "array", "items": {"type": "number"}, "maxItems": 12, "description": "Seconds"}}), &["times"], true),
        ("play", "Control what the user sees. Opens an asset, or the film if no asset is given.", json!({"asset": text("Asset id"), "time": num("Go to this time first"), "paused": {"type": "boolean", "description": "Go there without playing"}}), &[], false),
        ("new_film", "Start a new, empty film and open it.", json!({"name": text("Name"), "shape": shape}), &["name"], false),
        ("open_film", "Open another film.", json!({"film": text("Film id")}), &["film"], false),
        ("rename_film", "Rename the open film.", json!({"name": text("Name")}), &["name"], false),
        ("set_shape", "Change the open film's shape. Clips fill it; use frame_clip to choose what stays in view.", json!({"shape": shape}), &["shape"], false),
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
        ("save_design", "Make a design, or replace one by giving its id. Read the make-a-design skill first.", json!({"design": text("Id of the design to replace"), "name": text("Name"), "description": text("When to use it"), "html": text("HTML and CSS; no scripts"), "fields": {"type": "array", "items": field}, "duration": num("Usual length, 4 if left out")}), &["name", "html"], false),
        ("delete_design", "Delete a design the user or an agent made.", json!({"design": text("Design id")}), &["design"], false),
        ("add_design", "Place a design on the film.", json!({"design": text("Design id"), "at": num("Film time"), "duration": num("Seconds"), "values": values}), &["design", "at"], false),
        ("update_design", "Change a design placed on the film.", json!({"placed": text("Id of the placed design, from get_state"), "at": num("Film time"), "duration": num("Seconds"), "values": values}), &["placed"], false),
        ("remove_design", "Take a placed design off the film.", json!({"placed": text("Id of the placed design")}), &["placed"], false),
        ("undo", "Undo the last edit, whoever made it.", json!({}), &[], false),
        ("redo", "Redo the last undone edit.", json!({}), &[], false),
        ("export", "Start exporting the film to an MP4 in Movies/Workprint. Returns at once; follow it with export_status.", json!({}), &[], false),
        ("export_status", "How the export is going, and where the file is.", json!({}), &[], true),
        ("list_skills", "The skills: short guides to doing a job well here.", json!({}), &[], true),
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

#[derive(Clone)]
struct Server(Arc<App>);

impl Server {
    fn skills(&self) -> Result<SkillCatalog, ErrorData> {
        SkillCatalog::from_dir(&self.0.skills).map_err(|e| ErrorData::internal_error(e.to_string(), None))
    }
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
        self.0.seen(who(context.peer.peer_info().as_ref().map(|i| &i.client_info)));
    }

    async fn list_tools(&self, _: Option<PaginatedRequestParams>, _: RequestContext<RoleServer>) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(tools()))
    }

    async fn call_tool(&self, request: CallToolRequestParams, context: RequestContext<RoleServer>) -> Result<CallToolResponse, ErrorData> {
        if !specs().iter().any(|s| s.0 == request.name) {
            return Err(ErrorData::invalid_params(format!("no tool named {}", request.name), None));
        }
        let args = Value::Object(request.arguments.unwrap_or_default());
        let result = match self.0.clone().run(request.name.to_string(), args, who(context.peer.peer_info().as_ref().map(|i| &i.client_info))).await {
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
        let skills = self.0.list_skills().map_err(|e| ErrorData::internal_error(e.to_string(), None))?;
        Ok(ListPromptsResult::with_all_items(skills.into_iter().map(|s| Prompt::new(s.name, Some(s.description), None)).collect()))
    }
    async fn get_prompt(&self, request: GetPromptRequestParams, _: RequestContext<RoleServer>) -> Result<GetPromptResponse, ErrorData> {
        let text = self.0.skill(&request.name).map_err(|e| ErrorData::invalid_params(e.to_string(), None))?;
        Ok(GetPromptResult::new(vec![PromptMessage::new_text(Role::User, text)]).into())
    }
}

/// Only programs holding the token may connect, and never a web page.
async fn guard(State(app): State<Arc<App>>, request: Request, next: Next) -> Response {
    let sent = request.headers().get(header::AUTHORIZATION).map(|v| Cow::from(v.as_bytes()));
    let want = format!("Bearer {}", app.token);
    let same = sent.is_some_and(|s| s.len() == want.len() && s.iter().zip(want.as_bytes()).fold(0, |d, (a, b)| d | (a ^ b)) == 0);
    if request.headers().contains_key(header::ORIGIN) || !same {
        return (StatusCode::FORBIDDEN, "Copy the connect command from Workprint's Agents page.").into_response();
    }
    next.run(request).await
}

pub async fn serve(app: Arc<App>, listener: tokio::net::TcpListener) -> std::io::Result<()> {
    let shared = app.clone();
    let service = StreamableHttpService::new(move || Ok(Server(shared.clone())), Arc::new(LocalSessionManager::default()), StreamableHttpServerConfig::default());
    let router = Router::new().nest_service("/mcp", service).layer(middleware::from_fn_with_state(app, guard));
    axum::serve(listener, router).await
}
