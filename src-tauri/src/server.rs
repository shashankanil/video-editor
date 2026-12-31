//! Workprint for a computer with no screen. Agents there edit and render as they would in the app,
//! and a Mac can send it scenes.

use crate::{app::{App, home}, connector, mcp::{self, PORT}, render::{Page, Renderer}, scenes, store::Engine, tools, web};
use anyhow::{Context, Result, bail};
use serde_json::json;
use std::{io::Write, sync::{Arc, OnceLock}};

const HELP: &str = "Workprint: a light video editor that AI agents use.

  workprint setup [blender] [cuda]   get what rendering needs (designs, three.js and shaders always work)
  workprint connect                  add it to the agents on this computer
  workprint serve                    run it (--host 127.0.0.1, --port 47800, --url https://its.address)
  workprint network tailscale        let agents on your other computers in (or: lan, off)
  workprint join <address> <key>     use the Workprint on another computer (or: off)
  workprint status                   what can be rendered here
  workprint mcp                      what agents start";

pub fn main(args: &[String]) -> Result<()> {
    match args.first().map(String::as_str) {
        Some("serve") => crate::wait(serve(&args[1..])),
        Some("setup") => setup(&args[1..]),
        Some("status") => { println!("{}", serde_json::to_string_pretty(&scenes::environments())?); Ok(()) }
        // What a Mac asks for over SSH.
        Some("link") => {
            connector::start()?;
            println!("{}", json!({"port": PORT, "token": std::fs::read_to_string(home().join("token"))?.trim()}));
            Ok(())
        }
        Some("--version") => { println!("{}", env!("CARGO_PKG_VERSION")); Ok(()) }
        _ => { println!("{HELP}"); Ok(()) }
    }
}

fn setup(args: &[String]) -> Result<()> {
    let mut wanted = vec![Engine::Three];
    for arg in args { wanted.push(match arg.as_str() { "blender" => Engine::Blender, "cuda" => Engine::Cuda, other => bail!("setup knows blender and cuda, not {other}") }); }
    let last = std::cell::RefCell::new(String::new());
    for engine in wanted {
        scenes::set_up(engine, &|step, share| {
            let line = format!("{step} {:.0}%", share * 100.0);
            if *last.borrow() != line { print!("\r\x1b[K{line}"); let _ = std::io::stdout().flush(); *last.borrow_mut() = line; }
        })?;
        println!("\r\x1b[K{}: ready", json!(engine).as_str().unwrap());
    }
    Ok(())
}

async fn serve(args: &[String]) -> Result<()> {
    let option = |name: &str| args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned();
    let host = option("--host").unwrap_or("127.0.0.1".into());
    let port: u16 = option("--port").map_or(Ok(PORT), |p| p.parse()).context("--port takes a number")?;
    let address = option("--url").unwrap_or_else(|| format!("http://{host}:{port}")).trim_end_matches('/').to_string();
    let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await.with_context(|| format!("can't listen on {host}:{port}"))?;
    // The browser asks the app for files, and the app owns the browser.
    let app: Arc<OnceLock<Arc<App>>> = Default::default();
    let known = app.clone();
    let page = Page::new(Arc::new(move |path, range| known.get().map_or_else(web::Served::missing, |app| web::serve(app, path, range))));
    let mut opened = App::open(Box::new(|_, _| ()), home().join("exports"), home().join("cache"), address.clone(), Renderer::new(page))?;
    opened.named = option("--url").is_some();
    let opened = Arc::new(opened);
    let _ = app.set(opened.clone());
    println!("Workprint {} is at {address}/mcp. Its key is in {}", env!("CARGO_PKG_VERSION"), home().join("token").display());
    if !["127.0.0.1", "localhost", "::1"].contains(&host.as_str()) && address.starts_with("http:") { eprintln!("Anyone on the way can read plain http. Use it only on a private network such as Tailscale, or put https in front."); }
    if tools::find("ffmpeg").is_err() || tools::find("browser").is_err() { eprintln!("Run `workprint setup` first, or nothing can be rendered."); }
    let mut stop = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    tokio::select! { r = mcp::serve(opened, listener) => r?, _ = stop.recv() => {}, _ = tokio::signal::ctrl_c() => {} }
    Ok(())
}
