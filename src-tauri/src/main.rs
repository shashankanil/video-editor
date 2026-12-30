mod app;
mod mcp;
mod media;
mod render;
mod store;

use app::{App, Reply};
use serde_json::{Value, json};
use std::{borrow::Cow, fs, io::{Read, Seek, SeekFrom}, path::PathBuf, sync::Arc};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent, http::{Request, Response, StatusCode, header}};

type Shared<'a> = State<'a, Arc<App>>;

#[tauri::command]
fn view(app: Shared) -> Value { app.view() }

#[tauri::command]
async fn run(app: Shared<'_>, name: String, args: Value) -> Result<Value, String> {
    match app.inner().clone().run(name, args, String::new()).await {
        Ok(Reply::Text(text)) => Ok(text.into()),
        Ok(Reply::Json(value)) => Ok(value),
        Ok(Reply::Frames(_)) => Ok(Value::Null),
        Err(error) => Err(format!("{error:#}")),
    }
}

#[tauri::command]
fn watching(app: Shared, now: Value) { app.watching(now) }

#[tauri::command]
fn drawn(app: Shared, number: u64, look: Option<String>, error: Option<String>) {
    app.renderer().ready(number, look.ok_or(error.unwrap_or_default()))
}

#[tauri::command]
fn connection(app: Shared) -> Value { json!({"url": format!("http://127.0.0.1:{}/mcp", mcp::PORT), "token": app.token}) }

#[tauri::command]
fn skills(app: Shared) -> Result<Value, String> { Ok(json!(app.list_skills().map_err(|e| e.to_string())?)) }

/// Show a file the app made, an asset, or the skills folder in Finder.
#[tauri::command]
fn reveal(app: Shared, what: String) -> Result<(), String> {
    let path = match what.as_str() {
        "skills" => app.skills.join("first-cut"),
        "export" => match app.view()["export"]["path"].as_str() { Some(p) => PathBuf::from(p), None => return Err("nothing has been exported".into()) },
        id => app.asset_path(id).ok_or("no such asset")?,
    };
    std::process::Command::new("/usr/bin/open").arg("-R").arg(path).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Debug builds with their own folder run `eval.js` from it, so tests can press buttons in the window.
#[cfg(debug_assertions)]
fn listen_for_tests(handle: AppHandle, folder: PathBuf) {
    // macOS stops drawing covered windows.
    if let Some(window) = handle.get_webview_window("main") { let _ = window.set_always_on_top(true); }
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(50));
        let file = folder.join("eval.js");
        let Ok(code) = fs::read_to_string(&file) else { continue };
        let _ = fs::remove_file(&file);
        if let Some(window) = handle.get_webview_window("main") {
            let _ = window.eval(format!("(async () => {{ {code} }})().then((v) => ({{ value: v ?? null }}), (e) => ({{ error: String(e) }})).then((result) => window.__TAURI__.core.invoke('tested', {{ result }}))"));
        }
    });
}

#[tauri::command]
fn tested(result: Value) {
    if let (true, Some(folder)) = (cfg!(debug_assertions), std::env::var_os("WORKPRINT_HOME")) {
        let _ = fs::write(PathBuf::from(folder).join("result.json"), result.to_string());
    }
}

fn mime(path: &std::path::Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4", "mov" => "video/quicktime", "mp3" => "audio/mpeg", "m4a" | "aac" => "audio/mp4",
        "wav" => "audio/wav", "aif" | "aiff" => "audio/aiff", "png" => "image/png", "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif", "webp" => "image/webp", "svg" => "image/svg+xml", _ => "application/octet-stream",
    }
}

fn reply(status: StatusCode, kind: &str, body: Vec<u8>) -> Response<Cow<'static, [u8]>> {
    Response::builder().status(status).header(header::CONTENT_TYPE, kind).body(Cow::from(body)).unwrap()
}

/// `media://localhost/file/<asset>` is a file in the library, and `/frame/<asset>/<ms>` a small still from it.
/// The window can't read any other file.
fn serve_media(app: &App, cache: &std::path::Path, request: &Request<Vec<u8>>) -> anyhow::Result<Response<Cow<'static, [u8]>>> {
    let parts: Vec<&str> = request.uri().path().trim_matches('/').split('/').collect();
    let missing = || reply(StatusCode::NOT_FOUND, "text/plain", vec![]);
    let (what, id) = match parts[..] { [what, id, ..] => (what, id), _ => return Ok(missing()) };
    let Some(path) = app.asset_path(id) else { return Ok(missing()) };
    if what == "frame" {
        let ms: u64 = parts.get(2).unwrap_or(&"0").parse()?;
        // Asset ids are made by this app and never reused, so they are safe as file names.
        let file = cache.join(format!("{id}-{ms}.jpg"));
        let jpeg = match fs::read(&file) {
            Ok(known) => known,
            Err(_) => { let new = media::frame(&path, ms as f64 / 1000.0, 320.0, false)?; let _ = fs::write(&file, &new); new }
        };
        return Ok(reply(StatusCode::OK, "image/jpeg", jpeg));
    }
    let mut file = fs::File::open(&path)?;
    let size = file.metadata()?.len();
    let range = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("bytes=")).and_then(|v| v.split_once('-'));
    let Some((from, to)) = range else {
        let mut body = vec![];
        // Only pictures are asked for whole; video players always ask for a range.
        file.take(64 << 20).read_to_end(&mut body)?;
        return Ok(reply(StatusCode::OK, mime(&path), body));
    };
    let (from, to) = match (from.parse::<u64>().ok(), to.parse::<u64>().ok()) {
        (Some(from), to) => (from, to.unwrap_or(size - 1).min(size - 1)),
        (None, Some(last)) => (size.saturating_sub(last), size - 1),
        _ => (0, size - 1),
    };
    if from > to { return Ok(Response::builder().status(StatusCode::RANGE_NOT_SATISFIABLE).header(header::CONTENT_RANGE, format!("bytes */{size}")).body(Cow::from(vec![]))?); }
    // Answer long requests in pieces, so a big film never sits in memory.
    let to = to.min(from + (4 << 20) - 1);
    let mut body = vec![0; (to - from + 1) as usize];
    file.seek(SeekFrom::Start(from))?;
    file.read_exact(&mut body)?;
    let mut response = reply(StatusCode::PARTIAL_CONTENT, mime(&path), body);
    response.headers_mut().insert(header::CONTENT_RANGE, format!("bytes {from}-{to}/{size}").parse()?);
    response.headers_mut().insert(header::ACCEPT_RANGES, "bytes".parse()?);
    Ok(response)
}

/// Files dropped on the window, or opened from Finder.
fn open_files(handle: &AppHandle, paths: Vec<PathBuf>, dropped: bool) {
    let Some(app) = handle.try_state::<Arc<App>>().map(|a| a.inner().clone()) else { return };
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        let _ = match app.run("import_assets".into(), json!({"paths": paths}), String::new()).await {
            Ok(Reply::Json(found)) => handle.emit("opened", json!({"added": found["added"], "failed": found["failed"], "dropped": dropped})),
            Err(error) => handle.emit("trouble", format!("{error:#}")),
            _ => Ok(()),
        };
    });
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("media", |context, request, answer| {
            let handle = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let cache = handle.path().app_cache_dir().map(|c| c.join("frames")).unwrap_or_default();
                let app = handle.state::<Arc<App>>();
                answer.respond(serve_media(&app, &cache, &request).unwrap_or_else(|_| reply(StatusCode::NOT_FOUND, "text/plain", vec![])));
            });
        })
        .invoke_handler(tauri::generate_handler![view, run, watching, drawn, connection, skills, reveal, tested])
        .setup(|tauri| {
            let handle = tauri.handle();
            // Tests use their own folder, so they never touch the user's library.
            let folder = match std::env::var_os("WORKPRINT_HOME") { Some(p) => PathBuf::from(p), None => handle.path().app_data_dir()? };
            let exports = match std::env::var_os("WORKPRINT_HOME") { Some(p) => PathBuf::from(p).join("exports"), None => handle.path().video_dir()?.join("Workprint") };
            fs::create_dir_all(handle.path().app_cache_dir()?.join("frames"))?;
            let app = Arc::new(App::open(handle.clone(), &folder, exports)?);
            handle.manage(app.clone());
            let window = tauri::WebviewWindowBuilder::from_config(handle, &tauri.config().app.windows[0])?.build()?;
            window.show()?;
            #[cfg(debug_assertions)]
            if std::env::var_os("WORKPRINT_HOME").is_some() { listen_for_tests(handle.clone(), folder.clone()); }
            let handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                let result = match tokio::net::TcpListener::bind(("127.0.0.1", mcp::PORT)).await { Ok(listener) => mcp::serve(app, listener).await, Err(error) => Err(error) };
                if let Err(error) = result {
                    eprintln!("agents can't connect: {error}");
                    // The window may still be loading.
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    let _ = handle.emit("trouble", format!("Agents can't connect, because port {} is in use. Quit the other Workprint, then open this one again.", mcp::PORT));
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" { return }
            match event {
                WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => open_files(window.app_handle(), paths.clone(), true),
                // The hidden drawing window would otherwise keep the app running.
                WindowEvent::Destroyed => window.app_handle().exit(0),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("Workprint can't start");
    app.run(|handle, event| {
        if let RunEvent::Opened { urls } = event {
            open_files(handle, urls.into_iter().filter_map(|u| u.to_file_path().ok()).collect(), false);
        }
    });
}
