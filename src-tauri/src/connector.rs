//! `workprint mcp`: what agents start. It passes their calls to the running Workprint, and opens it
//! if it isn't running. Agents' settings hold no key, because this reads it itself.

use crate::{app::{self, Reply}, mcp::PORT};
use anyhow::{Context, Result, bail};
use base64::{Engine as _, prelude::BASE64_STANDARD};
use serde_json::{Value, json};
use std::{path::Path, process::{Command, Stdio}, time::Duration};

pub struct There { base: String, token: Option<String> }

/// A reply as JSON, for going from one Workprint to another.
pub fn pack(reply: Result<Reply>) -> Value {
    match reply {
        Ok(Reply::Text(text)) => json!({"text": text}),
        Ok(Reply::Json(value)) => json!({"json": value}),
        Ok(Reply::Frames(frames)) => json!({"frames": frames.into_iter().map(|(label, jpeg)| (label, BASE64_STANDARD.encode(jpeg))).collect::<Vec<_>>()}),
        Err(error) => json!({"error": format!("{error:#}")}),
    }
}
fn unpack(mut value: Value) -> Result<Reply> {
    if let Some(error) = value["error"].as_str() { bail!("{error}"); }
    if let Some(text) = value["text"].as_str() { return Ok(Reply::Text(text.into())); }
    if let Some(frames) = value["frames"].as_array() {
        return Ok(Reply::Frames(frames.iter().map(|f| Ok((f[0].as_str().unwrap_or_default().into(), BASE64_STANDARD.decode(f[1].as_str().unwrap_or_default())?))).collect::<Result<_>>()?));
    }
    Ok(Reply::Json(value["json"].take()))
}

impl There {
    /// The one on this computer, or the one that WORKPRINT_URL and WORKPRINT_TOKEN name.
    pub fn new() -> Self {
        match std::env::var("WORKPRINT_URL") {
            Ok(url) => Self { base: url.trim_end_matches('/').trim_end_matches("/mcp").into(), token: std::env::var("WORKPRINT_TOKEN").ok() },
            Err(_) => Self { base: format!("http://127.0.0.1:{PORT}"), token: None },
        }
    }
    fn agent() -> ureq::Agent { ureq::Agent::config_builder().http_status_as_error(false).timeout_connect(Some(Duration::from_secs(10))).build().into() }
    fn up(&self) -> bool { Self::agent().get(format!("{}/health", self.base)).call().is_ok_and(|r| r.status() == 200) }

    pub fn run(&self, name: &str, args: Value, who: &str) -> Result<Reply> {
        if !self.up() {
            if std::env::var_os("WORKPRINT_URL").is_some() { bail!("Workprint at {} doesn't answer", self.base); }
            open()?;
            if !(0..120).any(|_| { std::thread::sleep(Duration::from_millis(150)); self.up() }) { bail!("Workprint didn't open. Ask the user to open it."); }
        }
        let token = match &self.token { Some(t) => t.clone(), None => std::fs::read_to_string(app::home().join("token")).context("Workprint has no key yet; open it once")? };
        let mut answer = Self::agent().post(format!("{}/run", self.base)).header("authorization", format!("Bearer {}", token.trim()))
            .send_json(json!({"name": name, "args": args, "who": who})).context("Workprint stopped answering")?;
        if answer.status() != 200 { bail!("Workprint refused: {}", answer.body_mut().read_to_string()?); }
        unpack(answer.body_mut().with_config().limit(256 << 20).read_json()?)
    }
}

/// Open the app without taking the user away from what they are doing, or start the server.
fn open() -> Result<()> {
    let me = std::env::current_exe()?.canonicalize()?;
    if cfg!(target_os = "macos") {
        let bundle = me.ancestors().find(|p| p.extension().is_some_and(|e| e == "app")).unwrap_or(Path::new("/Applications/Workprint.app"));
        Command::new("/usr/bin/open").arg("-g").arg(bundle).status()?;
        return Ok(());
    }
    if Command::new("systemctl").args(["--user", "start", "workprint"]).stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success()) { return Ok(()); }
    use std::os::unix::process::CommandExt;
    let log = std::fs::File::create(app::home().join("server.log"))?;
    Command::new(me).arg("serve").stdin(Stdio::null()).stdout(Stdio::null()).stderr(log).process_group(0).spawn()?;
    Ok(())
}
#[cfg(not(feature = "desktop"))]
/// Make sure the one on this computer is running.
pub fn start() -> Result<()> {
    let here = There { base: format!("http://127.0.0.1:{PORT}"), token: None };
    if here.up() { return Ok(()); }
    open()?;
    if (0..80).any(|_| { std::thread::sleep(Duration::from_millis(100)); here.up() }) { Ok(()) } else { bail!("Workprint didn't start") }
}
