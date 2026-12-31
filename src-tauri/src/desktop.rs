//! The Mac app: a window over the same [`App`] that agents use.

use crate::{app::{App, Reply, lock}, mcp, net::{self, Open}, render::{Page, Renderer}, store::Engine, web::{self, Served}};
use serde_json::{Value, json};
use std::{path::PathBuf, sync::Arc};
#[cfg(debug_assertions)]
use std::fs;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent, http::Response};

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

/// The hidden drawing window answers a call.
#[tauri::command]
fn answered(app: Shared, number: u64, value: Option<Value>, error: Option<String>) {
    app.renderer.page.answered(number, match error { Some(e) => Err(e), None => Ok(value.unwrap_or_default()) })
}

#[tauri::command]
fn skills(app: Shared) -> Result<Value, String> { Ok(json!(app.list_skills().map_err(|e| e.to_string())?)) }

/// The agents on this Mac. `id` and `on` turn one on or off first.
#[tauri::command(async)]
fn agents(id: Option<String>, on: Option<bool>) -> Result<Value, String> {
    crate::agents::sync(id.as_deref().zip(on)).map(|a| json!(a)).map_err(|e| format!("{e:#}"))
}

#[tauri::command(async)]
fn engines() -> Value { crate::scenes::environments() }

/// Only the window may link computers, because that uses the user's own SSH keys.
#[tauri::command]
async fn link(app: Shared<'_>, ssh: String) -> Result<Value, String> { app.inner().link_machine(ssh.trim().into()).await.map(|m| json!(m)).map_err(|e| format!("{e:#}")) }
#[tauri::command]
fn unlink(app: Shared, id: String) -> Result<(), String> { app.unlink_machine(&id).map_err(|e| e.to_string()) }
#[tauri::command]
async fn set_up(app: Shared<'_>, id: String, engine: Engine) -> Result<(), String> { app.inner().set_up_machine(&id, engine).await.map_err(|e| format!("{e:#}")) }

/// Who may connect from other computers. Only the user can change it.
#[tauri::command]
fn network(app: Shared, open: Option<Open>, new_key: bool) -> Result<Value, String> {
    if let Some(open) = open { open.keep().map_err(|e| e.to_string())?; }
    if new_key { net::new_key(&app).map_err(|e| e.to_string())?; }
    Ok(net::about(&lock(&app.token)))
}

/// Show a file the app made, an asset, or the skills folder in Finder.
#[tauri::command]
fn reveal(app: Shared, what: String) -> Result<(), String> {
    let path = match what.as_str() {
        "skills" => app.folder.join("skills").join("workprint"),
        "export" => match app.view()["export"]["path"].as_str() { Some(p) => PathBuf::from(p), None => return Err("nothing has been exported".into()) },
        id => app.asset_file(id).ok_or("no such asset")?.0,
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
        let _ = std::fs::write(PathBuf::from(folder).join("result.json"), result.to_string());
    }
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

pub fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("media", |context, request, answer| {
            let handle = context.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let app = handle.state::<Arc<App>>();
                let range = request.headers().get("range").and_then(|v| v.to_str().ok());
                let Served { status, headers, body } = web::serve(&app, request.uri().path(), range);
                let mut response = Response::builder().status(status);
                for (name, value) in headers { response = response.header(name, value); }
                let response = response.body(body).unwrap();
                // The player drops requests when it moves on, on the main thread. Answering there too means never answering a dropped one.
                let _ = handle.run_on_main_thread(move || answer.respond(response));
            });
        })
        .invoke_handler(tauri::generate_handler![view, run, watching, answered, skills, agents, engines, link, unlink, set_up, network, reveal, tested])
        .setup(|tauri| {
            let handle = tauri.handle();
            let test = std::env::var_os("WORKPRINT_HOME").map(PathBuf::from);
            let exports = match &test { Some(p) => p.join("exports"), None => handle.path().video_dir()?.join("Workprint") };
            let cache = match &test { Some(p) => p.join("cache"), None => handle.path().app_cache_dir()?.join("frames") };
            let window = handle.clone();
            let tell = Box::new(move |event: &str, value: Value| { let _ = window.emit(event, value); });
            let app = Arc::new(App::open(tell, exports, cache, format!("http://127.0.0.1:{}", mcp::PORT), Renderer::new(Page::new(handle.clone())))?);
            handle.manage(app.clone());
            let window = tauri::WebviewWindowBuilder::from_config(handle, &tauri.config().app.windows[0])?.build()?;
            window.show()?;
            #[cfg(debug_assertions)]
            if let Some(folder) = test { listen_for_tests(handle.clone(), folder); }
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
