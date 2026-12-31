//! `workprint mcp`: what agents start. It passes their calls to the running Workprint, and opens it
//! if it isn't running. Agents' settings hold no key, because this reads it itself.

use crate::{app::{self, Reply}, mcp::PORT, media, net::{self, Joined}};
use anyhow::{Context, Result, bail};
use base64::{Engine as _, prelude::BASE64_STANDARD};
use serde_json::{Value, json};
use std::{path::{Path, PathBuf}, process::{Command, Stdio}, time::Duration};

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
    /// The one on this computer, or the one that was joined (or that WORKPRINT_URL and WORKPRINT_TOKEN name).
    pub fn new() -> Self { Joined::read().map_or_else(|| Self { base: format!("http://127.0.0.1:{PORT}"), token: None }, |j| Self::to(&j)) }
    pub fn to(joined: &Joined) -> Self { Self { base: joined.url.clone(), token: Some(joined.key.clone()) } }
    /// Whether it answers, and knows the key.
    pub fn check(&self) -> Result<()> {
        if !self.up() { bail!("nothing answers at {}. Is Workprint open there, and are other computers let in?", self.base); }
        self.ask("get_state", json!({}), "").map(|_| ())
    }
    /// `most` is how long all of it may take. A computer that falls asleep would otherwise never answer.
    fn agent(most: Option<u64>) -> ureq::Agent { ureq::Agent::config_builder().http_status_as_error(false).timeout_connect(Some(Duration::from_secs(10))).timeout_global(most.map(Duration::from_secs)).timeout_recv_response(Some(Duration::from_secs(most.unwrap_or(120)))).build().into() }
    fn up(&self) -> bool { Self::agent(Some(if self.token.is_some() { 10 } else { 3 })).get(format!("{}/health", self.base)).call().is_ok_and(|r| r.status() == 200) }
    fn key(&self) -> Result<String> {
        match &self.token {
            Some(t) if t.is_empty() => bail!("WORKPRINT_URL is set, but WORKPRINT_TOKEN isn't. It is the key that `workprint network` shows on the other computer"),
            Some(t) => Ok(t.clone()),
            None => std::fs::read_to_string(app::home().join("token")).context("Workprint has no key yet; open it once"),
        }
    }
    /// The tools the running Workprint has, which may be a newer or older one than this.
    pub fn tools(&self) -> Option<Value> {
        if !self.up() { return None; }
        let mut answer = Self::agent(Some(20)).get(format!("{}/tools", self.base)).header("authorization", format!("Bearer {}", self.key().ok()?.trim())).call().ok()?;
        if answer.status() == 200 { answer.body_mut().read_json().ok() } else { None }
    }

    pub fn run(&self, name: &str, args: Value, who: &str) -> Result<Reply> {
        if !self.up() {
            if self.token.is_some() { bail!("Workprint at {} doesn't answer. It may be closed, or that computer asleep or off the network. Tell the user, and try again when it is back", self.base); }
            open()?;
            if !(0..120).any(|_| { std::thread::sleep(Duration::from_millis(150)); self.up() }) { bail!("Workprint didn't open. Ask the user to open it."); }
        }
        if self.token.is_some() && name == "import_assets" { return self.bring(&args, who); }
        self.ask(name, args, who)
    }
    fn ask(&self, name: &str, args: Value, who: &str) -> Result<Reply> {
        let token = self.key()?;
        let mut answer = Self::agent(Some(300)).post(format!("{}/run", self.base)).header("authorization", format!("Bearer {}", token.trim()))
            .send_json(json!({"name": name, "args": args, "who": who})).context("Workprint stopped answering")?;
        if answer.status() != 200 { bail!("Workprint refused: {}", answer.body_mut().read_to_string()?); }
        let mut value: Value = answer.body_mut().with_config().limit(256 << 20).read_json()?;
        // Links must go the way this got there, whatever that computer calls itself.
        if let Some(from) = value["json"]["url"].as_str().and_then(|u| u.split_once("/put/").or(u.split_once("/get/"))).map(|(from, _)| from.to_string()) {
            value["json"] = net::readdress(value["json"].take(), &from, &self.base);
        }
        unpack(value)
    }

    /// Files on this computer are sent there. The others are taken to be there already.
    fn bring(&self, args: &Value, who: &str) -> Result<Reply> {
        let paths: Vec<PathBuf> = serde_json::from_value(args["paths"].clone()).context("give a list of paths")?;
        let (mut added, mut failed, mut there) = (vec![], vec![], vec![]);
        for path in paths {
            if !path.exists() { there.push(path); continue }
            let mut files = vec![];
            if path.is_dir() { app::walk(&path, 0, &mut files) } else { files.push(path) }
            for file in files {
                match self.send(&file, who) { Ok(asset) => added.push(asset), Err(e) => failed.push(json!(format!("{}: {e:#}", file.display()))) }
            }
        }
        if !there.is_empty() {
            match self.ask("import_assets", json!({"paths": there}), who) {
                Ok(Reply::Json(more)) => for (list, key) in [(&mut added, "added"), (&mut failed, "failed")] { list.extend(more[key].as_array().into_iter().flatten().cloned()); },
                Ok(_) => {}
                Err(e) => failed.push(json!(format!("{e:#} (looked on this computer and on Workprint's)"))),
            }
        }
        if added.is_empty() { bail!("{}", if failed.is_empty() { "there are no videos, sounds or images there".into() } else { failed.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("; ") }); }
        Ok(Reply::Json(json!({"added": added, "failed": failed})))
    }
    fn send(&self, file: &Path, who: &str) -> Result<Value> {
        media::kind_of(file).context("Workprint can't open that kind of file")?;
        let Reply::Json(pass) = self.ask("upload_url", json!({"name": file.file_name().and_then(|n| n.to_str()).context("the name isn't valid text")?}), who)? else { bail!("no link came back") };
        let url = pass["url"].as_str().context("no link came back")?;
        // Connections drop. The link stays good until a file has arrived whole.
        let mut trouble = None;
        for wait in [0, 1, 4] {
            std::thread::sleep(Duration::from_secs(wait));
            match Self::agent(None).put(url).send(std::fs::File::open(file)?) {
                Ok(mut answer) if answer.status() == 200 => return Ok(answer.body_mut().read_json()?),
                Ok(mut answer) => bail!("{}", answer.body_mut().read_to_string()?),
                Err(e) => trouble = Some(e),
            }
        }
        Err(trouble.unwrap()).context("sending it kept breaking off")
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
