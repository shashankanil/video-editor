//! A browser with no window and no network. It is driven over a pipe, and every file it asks for
//! comes from us over the same pipe.

use crate::{sandbox::{self, Allow}, tools, web::Served};
use anyhow::{Context, Result, anyhow, bail};
use base64::{Engine as _, prelude::BASE64_STANDARD};
use serde_json::{Value, json};
use std::{
    collections::HashMap, io::{BufRead, BufReader, Write},
    process::{Child, ChildStdin, Stdio},
    sync::{Arc, Mutex, atomic::{AtomicU64, Ordering}}, time::Duration,
};
use tokio::sync::oneshot;

/// Answers the page's requests for files: a path in, a file out.
pub type Source = Arc<dyn Fn(&str, Option<&str>) -> Served + Send + Sync>;

const HOME: &str = "https://workprint.invalid";

pub struct Page { source: Source, open: tokio::sync::Mutex<Option<Arc<Browser>>> }

struct Browser {
    child: Mutex<Child>,
    pipe: Mutex<ChildStdin>,
    waiting: Mutex<HashMap<u64, oneshot::Sender<std::result::Result<Value, String>>>>,
    count: AtomicU64,
    session: Mutex<String>,
    _folder: tempfile::TempDir,
}

impl Drop for Browser {
    fn drop(&mut self) { let mut child = self.child.lock().unwrap(); let _ = child.kill(); let _ = child.wait(); }
}

impl Browser {
    fn write(&self, message: Value) -> Result<()> {
        let mut text = message.to_string().into_bytes();
        text.push(0);
        self.pipe.lock().unwrap().write_all(&text).context("the browser stopped")
    }
    async fn send(&self, method: &str, params: Value, limit: Duration) -> Result<Value> {
        let id = self.count.fetch_add(1, Ordering::Relaxed);
        let (tell, told) = oneshot::channel();
        self.waiting.lock().unwrap().insert(id, tell);
        let mut message = json!({"id": id, "method": method, "params": params});
        let session = self.session.lock().unwrap().clone();
        if !session.is_empty() { message["sessionId"] = session.into(); }
        self.write(message)?;
        let answer = tokio::time::timeout(limit, told).await;
        self.waiting.lock().unwrap().remove(&id);
        answer.map_err(|_| anyhow!("no answer after {} seconds", limit.as_secs()))?.context("the browser stopped")?.map_err(|e| anyhow!(e))
    }

    async fn start(source: Source, card: bool) -> Result<Arc<Self>> {
        let program = tools::find("browser")?;
        let folder = tempfile::tempdir()?;
        let mut args = vec!["--remote-debugging-pipe", "--headless", "--no-first-run", "--disable-gpu-sandbox", "--hide-scrollbars", "--mute-audio", "--force-color-profile=srgb",
            "--disable-dev-shm-usage", "--disable-background-networking", "--disable-component-update", "--disable-breakpad", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist",
            // One process for the page, so that everything it asks for reaches us.
            "--disable-site-isolation-trials", "--disable-features=IsolateSandboxedIframes,IsolateOrigins,site-per-process",
            // Ours is around it instead, and is stricter: it also takes away the network.
            "--no-sandbox"];
        if card { args.push("--use-angle=gl-egl"); }
        args.push("about:blank");
        // The browser reads commands from 3 and answers on 4.
        let shell: Vec<String> = ["-c".into(), "exec \"$0\" \"$@\" 3<&0 4>&1 </dev/null >/dev/null 2>&1".into(), program.to_string_lossy().into_owned()].into_iter().chain(args.iter().map(|a| a.to_string())).collect();
        let mut child = sandbox::command("/bin/sh".as_ref(), &shell, Allow { folder: folder.path(), read: &[program.parent().unwrap()], cache: None, card: true })?
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        let (pipe, out) = (child.stdin.take().unwrap(), child.stdout.take().unwrap());
        let browser = Arc::new(Self { child: child.into(), pipe: pipe.into(), waiting: Default::default(), count: AtomicU64::new(1), session: Default::default(), _folder: folder });
        let weak = Arc::downgrade(&browser);
        std::thread::spawn(move || {
            let mut out = BufReader::with_capacity(1 << 20, out);
            let mut text = vec![];
            while out.read_until(0, &mut text).is_ok_and(|n| n > 0) {
                let Some(browser) = weak.upgrade() else { return };
                let mut message: Value = serde_json::from_slice(&text[..text.len() - 1]).unwrap_or_default();
                text.clear();
                if let Some(id) = message["id"].as_u64() {
                    let answer = if message["error"].is_object() { Err(message["error"]["message"].as_str().unwrap_or("failed").to_string()) } else { Ok(message["result"].take()) };
                    if let Some(tell) = browser.waiting.lock().unwrap().remove(&id) { let _ = tell.send(answer); }
                } else if message["method"] == "Fetch.requestPaused" {
                    let source = source.clone();
                    // Stills take a moment to make, so they don't hold up the rest.
                    std::thread::spawn(move || { let _ = browser.answer(&source, &message); });
                }
            }
            if let Some(browser) = weak.upgrade() { browser.waiting.lock().unwrap().clear(); }
        });
        let soon = Duration::from_secs(20);
        let page = browser.send("Target.createTarget", json!({"url": "about:blank"}), soon).await?;
        let session = browser.send("Target.attachToTarget", json!({"targetId": page["targetId"], "flatten": true}), soon).await?;
        *browser.session.lock().unwrap() = session["sessionId"].as_str().context("the browser gave no page")?.into();
        browser.send("Fetch.enable", json!({"patterns": [{"urlPattern": "*"}]}), soon).await?;
        browser.send("Page.enable", json!({}), soon).await?;
        browser.send("Emulation.setDefaultBackgroundColorOverride", json!({"color": {"r": 0, "g": 0, "b": 0, "a": 0}}), soon).await?;
        browser.send("Page.navigate", json!({"url": format!("{HOME}/ui/render.html")}), soon).await?;
        for _ in 0..200 {
            if browser.call("return !!window.draw", soon).await.is_ok_and(|v| v == true) { return Ok(browser); }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        bail!("the browser didn't load its page")
    }

    fn answer(&self, source: &Source, message: &Value) -> Result<()> {
        let request = &message["params"]["request"];
        let id = &message["params"]["requestId"];
        let path = request["url"].as_str().unwrap_or("").strip_prefix(HOME);
        let (method, params) = match path {
            Some(path) => {
                let headers = request["headers"].as_object();
                let range = headers.and_then(|h| h.iter().find(|(k, _)| k.eq_ignore_ascii_case("range"))).and_then(|(_, v)| v.as_str());
                let served = source(path.split('?').next().unwrap(), range);
                let headers: Vec<_> = served.headers.iter().map(|(k, v)| json!({"name": k, "value": v})).collect();
                ("Fetch.fulfillRequest", json!({"requestId": id, "responseCode": served.status, "responseHeaders": headers, "body": BASE64_STANDARD.encode(served.body)}))
            }
            None => ("Fetch.failRequest", json!({"requestId": id, "errorReason": "BlockedByClient"})),
        };
        let session = self.session.lock().unwrap().clone();
        self.write(json!({"id": self.count.fetch_add(1, Ordering::Relaxed), "method": method, "params": params, "sessionId": session}))
    }

    async fn call(&self, code: &str, limit: Duration) -> Result<Value> {
        let mut answer = self.send("Runtime.evaluate", json!({"expression": format!("(async () => {{ {code} }})()"), "awaitPromise": true, "returnByValue": true}), limit).await?;
        if let Some(error) = answer.get("exceptionDetails") {
            let text = error["exception"]["description"].as_str().or(error["exception"]["value"].as_str()).or(error["text"].as_str()).unwrap_or("failed");
            bail!("{}", text.split("\n    at ").next().unwrap().trim_start_matches("Error: "));
        }
        Ok(answer["result"]["value"].take())
    }
}

impl Page {
    pub fn new(source: Source) -> Self { Self { source, open: Default::default() } }

    async fn browser(&self) -> Result<Arc<Browser>> {
        let mut open = self.open.lock().await;
        if let Some(browser) = &*open && browser.child.lock().unwrap().try_wait()?.is_none() { return Ok(browser.clone()); }
        *open = None;
        // With the graphics card if it works, and without if not.
        let mut browser = Browser::start(self.source.clone(), true).await;
        let works = match &browser { Ok(b) => b.call("return !!document.createElement('canvas').getContext('webgl2')", Duration::from_secs(20)).await.is_ok_and(|v| v == true), Err(_) => false };
        if !works { drop(browser); browser = Browser::start(self.source.clone(), false).await; }
        let browser = browser.context("can't start the browser that draws designs")?;
        *open = Some(browser.clone());
        Ok(browser)
    }

    /// Run code on the page and wait for what it returns.
    pub async fn call(&self, code: &str, limit: Duration) -> Result<Value> {
        let answer = self.browser().await?.call(code, limit).await;
        // It may be stuck for good, so the next call gets a new one.
        if answer.as_ref().is_err_and(|e| e.to_string().starts_with("no answer")) { *self.open.lock().await = None; }
        answer
    }

    pub async fn size(&self, width: u32, height: u32) -> Result<()> {
        self.browser().await?.send("Emulation.setDeviceMetricsOverride", json!({"width": width, "height": height, "deviceScaleFactor": 1, "mobile": false}), Duration::from_secs(10)).await.map(|_| ())
    }

    /// A PNG of the page. Empty parts are see-through.
    pub async fn shoot(&self, width: u32, height: u32) -> Result<Vec<u8>> {
        let picture = self.browser().await?.send("Page.captureScreenshot", json!({"format": "png", "optimizeForSpeed": true, "clip": {"x": 0, "y": 0, "width": width, "height": height, "scale": 1}}), Duration::from_secs(20)).await?;
        Ok(BASE64_STANDARD.decode(picture["data"].as_str().context("no picture")?)?)
    }
}
