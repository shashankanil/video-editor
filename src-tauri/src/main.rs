mod agents;
mod app;
mod connector;
#[cfg(feature = "desktop")]
mod desktop;
mod machines;
mod mcp;
mod media;
mod render;
mod sandbox;
mod scenes;
#[cfg(not(feature = "desktop"))]
mod server;
mod store;
mod tools;
mod web;

fn wait<T>(work: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("can't start").block_on(work)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("mcp") => wait(mcp::connector()),
        Some("connect") => connect(),
        #[cfg(feature = "desktop")]
        _ => { desktop::main(); Ok(()) }
        #[cfg(not(feature = "desktop"))]
        _ => server::main(&args),
    };
    if let Err(error) = result { eprintln!("{error:#}"); std::process::exit(1); }
}

/// Add Workprint to every agent on this computer.
fn connect() -> anyhow::Result<()> {
    let found = agents::sync(None)?;
    if found.is_empty() { println!("No agents found here."); }
    for agent in found { println!("{}: {}", agent.name, agent.trouble.unwrap_or_else(|| if agent.on { "ready".into() } else { "turned off".into() })); }
    Ok(())
}
