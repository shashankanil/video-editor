mod agents;
mod app;
mod connector;
#[cfg(feature = "desktop")]
mod desktop;
mod inspect;
mod machines;
mod manage;
mod mcp;
mod media;
mod mix;
mod net;
mod render;
mod sandbox;
mod scenes;
#[cfg(not(feature = "desktop"))]
mod server;
mod speech;
mod store;
mod tools;
mod web;

fn wait<T>(work: impl Future<Output = T>) -> T {
    tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("can't start").block_on(work)
}

fn main() {
    // A build for trying things out must never touch the user's own library, or their agents' settings.
    #[cfg(debug_assertions)]
    if std::env::var_os("WORKPRINT_HOME").is_none() {
        // SAFETY: nothing else is running yet.
        unsafe { std::env::set_var("WORKPRINT_HOME", std::env::temp_dir().join("workprint-dev")); }
    }
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("mcp") => wait(mcp::connector()),
        Some("hear") => speech::worker(&args[1..]),
        Some("connect") => connect(),
        Some("network") => net::network(&args[1..]),
        Some("join") => net::join(&args[1..]).and_then(|()| if args.len() > 2 { connect() } else { Ok(()) }),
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
