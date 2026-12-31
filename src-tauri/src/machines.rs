//! Other computers that run `workprint serve`. This one sends them scenes and gets videos back.
//! Only the user, or an agent on this computer, can add one.

use crate::{app::{App, blocking, lock}, mcp::PORT, scenes::{Job, Progress}, store::{Engine, new_id}, tools};
use anyhow::{Context, Result, anyhow, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap, fs, path::{Path, PathBuf}, process::{Child, Command, Stdio},
    sync::{Arc, LazyLock, Mutex, atomic::{AtomicBool, Ordering::Relaxed}}, time::Duration,
};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Machine {
    pub id: String,
    pub name: String,
    /// What the user would type after `ssh`.
    pub ssh: String,
    /// What it said it can do, the last time it was asked.
    #[serde(default)]
    pub about: Value,
}

struct Link { tunnel: Child, base: String, token: String }
impl Drop for Link { fn drop(&mut self) { let _ = self.tunnel.kill(); let _ = self.tunnel.wait(); } }

static LINKS: LazyLock<Mutex<HashMap<String, Arc<Link>>>> = LazyLock::new(Default::default);

fn ssh(target: &str) -> Result<Command> {
    ensure!(!target.starts_with('-') && !target.is_empty() && !target.contains(char::is_whitespace) && !target.contains(char::is_control), "write it as you would after ssh, like me@computer");
    let mut c = Command::new("ssh");
    // Never waits for a password nobody can see.
    c.args(["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ExitOnForwardFailure=yes"]).stdin(Stdio::null());
    Ok(c)
}

fn http() -> ureq::Agent { ureq::Agent::config_builder().http_status_as_error(false).timeout_connect(Some(Duration::from_secs(10))).build().into() }

impl Machine {
    fn link(&self) -> Result<Arc<Link>> {
        let mut links = lock(&LINKS);
        if let Some(link) = links.get(&self.id) {
            if http().get(format!("{}/health", link.base)).call().is_ok_and(|r| r.status() == 200) { return Ok(link.clone()); }
            links.remove(&self.id);
        }
        // Starting it is harmless if it already runs.
        let out = ssh(&self.ssh)?.args(["--", &self.ssh, "PATH=$HOME/.local/bin:$PATH; workprint link"]).output()?;
        let said = String::from_utf8_lossy(&out.stderr).trim().to_string();
        // The first time, ssh asks a question that nobody would see here.
        if said.contains("Host key verification failed") { bail!("this computer hasn't connected to {0} before. Run `ssh {0}` once in a terminal, answer yes if it is the right one, then link it again", self.ssh); }
        if !out.status.success() {
            bail!("{}", if out.status.code() == Some(127) { format!("Workprint isn't installed on {}", self.name) } else if said.is_empty() { "ssh failed".into() } else { said.lines().last().unwrap().to_string() });
        }
        let told: Value = serde_json::from_slice(out.stdout.split(|b| *b == b'\n').rfind(|l| l.starts_with(b"{")).context("that computer's Workprint gave no answer")?)?;
        let port = std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?.port();
        let mut tunnel = ssh(&self.ssh)?.args(["-N", "-L", &format!("127.0.0.1:{port}:127.0.0.1:{}", told["port"].as_u64().unwrap_or(PORT as u64)), "--", &self.ssh]).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
        let base = format!("http://127.0.0.1:{port}");
        for _ in 0..100 {
            if http().get(format!("{base}/health")).call().is_ok_and(|r| r.status() == 200) {
                let link = Arc::new(Link { tunnel, base, token: told["token"].as_str().unwrap_or("").into() });
                links.insert(self.id.clone(), link.clone());
                return Ok(link);
            }
            if let Some(status) = tunnel.try_wait()? { bail!("the connection to {} closed ({status})", self.name); }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = tunnel.kill();
        bail!("{} didn't answer", self.name)
    }

    fn call(&self, method: &str, path: &str, body: Value) -> Result<Value> {
        let link = self.link()?;
        let request = ureq::http::Request::builder().method(method).uri(format!("{}{path}", link.base)).header("authorization", format!("Bearer {}", link.token)).header("content-type", "application/json").body(body.to_string())?;
        let mut answer = http().run(request).with_context(|| format!("lost the connection to {}", self.name))?;
        let text = answer.body_mut().with_config().limit(64 << 20).read_to_string()?;
        ensure!(answer.status().is_success(), "{}", text.trim());
        Ok(serde_json::from_str(&text)?)
    }
    fn send(&self, path: &str, file: &Path) -> Result<()> {
        let link = self.link()?;
        let mut answer = http().put(format!("{}{path}", link.base)).header("authorization", format!("Bearer {}", link.token)).send(fs::File::open(file)?)?;
        ensure!(answer.status().is_success(), "{}", answer.body_mut().read_to_string()?);
        Ok(())
    }
    fn fetch(&self, path: &str, to: &Path) -> Result<()> {
        let link = self.link()?;
        let answer = http().get(format!("{}{path}", link.base)).header("authorization", format!("Bearer {}", link.token)).call()?;
        ensure!(answer.status().is_success(), "{} no longer has the file", self.name);
        std::io::copy(&mut answer.into_body().into_reader(), &mut fs::File::create(to)?)?;
        Ok(())
    }

    pub fn ask(&self) -> Result<Value> { self.call("GET", "/environments", Value::Null) }

    /// Have it render a job. The video lands in the folder as `scene.mp4`, or the pictures are returned.
    pub async fn render(&self, job: &Job, folder: &Path, stop: &Arc<AtomicBool>, say: Arc<dyn Fn(&str, f64) + Send + Sync>) -> Result<Vec<PathBuf>> {
        let (me, job, folder, stop) = (self.clone(), job.clone(), folder.to_owned(), stop.clone());
        blocking(move || {
            say(&format!("Connecting to {}", me.name), 0.0);
            let id = me.call("POST", "/jobs", json!(job))?["job"].as_str().context("it gave no job")?.to_string();
            let result = (|| {
                for (n, (key, asset)) in job.files.iter().enumerate() {
                    say(&format!("Sending files to {}", me.name), n as f64 / job.files.len() as f64);
                    me.send(&format!("/jobs/{id}/{key}"), &asset.path)?;
                }
                me.call("POST", &format!("/jobs/{id}/start"), Value::Null)?;
                loop {
                    if stop.load(Relaxed) { bail!("cancelled"); }
                    match serde_json::from_value(me.call("GET", &format!("/jobs/{id}"), Value::Null)?)? {
                        Progress::Running { step, progress } => say(&format!("{step} on {}", me.name), progress),
                        Progress::Failed { reason } => bail!("{reason}"),
                        Progress::Done { .. } => break,
                    }
                    std::thread::sleep(Duration::from_millis(400));
                }
                say(&format!("Getting it from {}", me.name), 1.0);
                if job.times.is_empty() { me.fetch(&format!("/jobs/{id}/scene.mp4"), &folder.join("scene.mp4"))?; return Ok(vec![]); }
                (0..job.times.len()).map(|n| { let to = folder.join(format!("{n:05}.jpg")); me.fetch(&format!("/jobs/{id}/{n:05}.jpg"), &to)?; Ok(to) }).collect()
            })();
            // Leave nothing behind over there.
            let _ = me.call("DELETE", &format!("/jobs/{id}"), Value::Null);
            result
        }).await
    }
}

fn ready(about: &Value, engine: Engine) -> bool { about["engines"].as_array().is_some_and(|l| l.iter().any(|e| e["engine"] == json!(engine) && e["ready"] == true)) }

impl App {
    fn keep_machines(&self) -> Result<()> {
        let list = lock(&self.machines).clone();
        Ok(fs::write(self.folder.join("machines.json"), serde_json::to_vec_pretty(&list)?)?)
    }

    /// Where to render: here if it can be done, or else the first linked computer that can.
    pub fn machine_for(&self, engine: Engine, on: Option<&str>) -> Result<Option<Machine>> {
        let machines = lock(&self.machines).clone();
        match on {
            Some("here") => return Ok(None),
            Some(name) => return machines.iter().find(|m| m.id == name || m.name == name).cloned().map(Some).ok_or_else(|| anyhow!("no computer called {name} is linked")),
            None => {}
        }
        if ready(&crate::scenes::environments(), engine) { return Ok(None); }
        if let Some(machine) = machines.into_iter().find(|m| ready(&m.about, engine)) { return Ok(Some(machine)); }
        let name = json!(engine);
        let name = name.as_str().unwrap();
        if !tools::DOWNLOADS.is_empty() { bail!("{name} isn't set up yet; call set_up_environment, then list_environments to follow it") }
        bail!("nothing here can render {name}, and no linked computer can either. link_computer adds one the user can reach with ssh{}", if engine == Engine::Blender { ", or install Blender on this Mac" } else { "" })
    }

    /// Link a computer, or ask one again what it can do.
    pub async fn link_machine(self: &Arc<Self>, ssh: String) -> Result<Machine> {
        let known = lock(&self.machines).iter().find(|m| m.ssh == ssh).cloned();
        let host = ssh.rsplit('@').next().unwrap_or(&ssh).to_string();
        let mut machine = known.unwrap_or_else(|| Machine { id: new_id("m"), name: host, ssh, about: Value::Null });
        let machine = blocking(move || {
            machine.about = machine.ask()?;
            if let Some(name) = machine.about["name"].as_str().filter(|n| !n.is_empty()) { machine.name = name.into(); }
            Ok(machine)
        }).await?;
        {
            let mut all = lock(&self.machines);
            match all.iter_mut().find(|m| m.id == machine.id) { Some(m) => *m = machine.clone(), None => all.push(machine.clone()) }
        }
        self.keep_machines()?;
        self.changed();
        Ok(machine)
    }
    pub fn unlink_machine(&self, id: &str) -> Result<()> {
        lock(&self.machines).retain(|m| m.id != id);
        lock(&LINKS).remove(id);
        self.keep_machines()?;
        self.changed();
        Ok(())
    }
    /// Start setting up an engine on a linked computer. `list_environments` and the window follow it.
    pub async fn set_up_machine(self: &Arc<Self>, machine: Machine, engine: Engine) -> Result<()> {
        let (there, key) = (machine.clone(), json!(engine).as_str().unwrap().to_string());
        blocking(move || there.call("POST", "/environments", json!({"engine": engine}))).await?;
        let app = self.clone();
        tokio::spawn(async move {
            let (name, id, ssh) = (machine.name.clone(), machine.id.clone(), machine.ssh.clone());
            let watch = app.clone();
            let result = blocking(move || loop {
                let about = machine.ask()?;
                let now = about["setup"][&key].clone();
                if let Some(m) = lock(&watch.machines).iter_mut().find(|m| m.id == machine.id) { m.about = about; }
                (watch.tell)("setup", json!({"machine": machine.id, "engine": engine, "now": now}));
                match now["state"].as_str() {
                    Some("running") => std::thread::sleep(Duration::from_millis(700)),
                    Some("failed") => bail!("{}", now["reason"].as_str().unwrap_or("it failed")),
                    _ => return Ok(()),
                }
            }).await;
            // Ask what it can do now, unless it was unlinked in the meantime.
            if lock(&app.machines).iter().any(|m| m.id == id) { let _ = app.link_machine(ssh).await; }
            (app.tell)("setup", json!({"machine": id, "engine": engine, "now": Value::Null}));
            if let Err(e) = result { (app.tell)("trouble", format!("Setting up {name} failed: {e:#}").into()); }
        });
        Ok(())
    }
}
