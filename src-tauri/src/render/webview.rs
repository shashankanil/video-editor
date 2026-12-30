use crate::media;
use anyhow::{Context, Result, anyhow, bail};
use block2::RcBlock;
use objc2::{MainThreadMarker, rc::Retained};
use objc2_app_kit::NSImage;
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSError, NSNumber};
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
use serde_json::Value;
use std::{cell::RefCell, collections::HashMap, sync::{Mutex, atomic::{AtomicU64, Ordering}}, time::Duration};
use tauri::{AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

pub struct Page {
    handle: AppHandle,
    waiting: Mutex<HashMap<u64, oneshot::Sender<std::result::Result<Value, String>>>>,
    count: AtomicU64,
}

impl Page {
    pub fn new(handle: AppHandle) -> Self { Self { handle, waiting: Mutex::default(), count: AtomicU64::new(0) } }

    /// The page reports the result of a call.
    pub fn answered(&self, number: u64, result: std::result::Result<Value, String>) {
        if let Some(tell) = self.waiting.lock().unwrap().remove(&number) { let _ = tell.send(result); }
    }

    async fn window(&self) -> Result<WebviewWindow> {
        if let Some(window) = self.handle.get_webview_window("render") { return Ok(window); }
        let window = WebviewWindowBuilder::new(&self.handle, "render", WebviewUrl::App("render.html".into()))
            .visible(false).focused(false).decorations(false).transparent(true).skip_taskbar(true).build()?;
        // It takes a moment to load, and can't answer until then.
        for _ in 0..40 {
            if let Ok(Ok(_)) = self.ask(&window, "if (!window.draw) throw 0", Duration::from_millis(400)).await { return Ok(window); }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let _ = window.destroy();
        bail!("the drawing window didn't open")
    }

    /// The outer error means that no answer came.
    async fn ask(&self, window: &WebviewWindow, code: &str, limit: Duration) -> Result<std::result::Result<Value, String>> {
        let number = self.count.fetch_add(1, Ordering::Relaxed);
        let (tell, told) = oneshot::channel();
        self.waiting.lock().unwrap().insert(number, tell);
        window.eval(format!("(async () => {{ {code} }})().then((value) => ({{ value: value ?? null }}), (error) => ({{ error: String(error?.message ?? error) }})).then((answer) => window.__TAURI__.core.invoke('answered', {{ number: {number}, ...answer }}))"))?;
        let answer = tokio::time::timeout(limit, told).await;
        self.waiting.lock().unwrap().remove(&number);
        Ok(answer??)
    }

    /// Run code on the page and wait for what it returns.
    pub async fn call(&self, code: &str, limit: Duration) -> Result<Value> {
        let window = self.window().await?;
        match self.ask(&window, code, limit).await {
            Ok(answer) => answer.map_err(|e| anyhow!(e)),
            Err(_) => {
                // It may be stuck for good, so the next call gets a new one.
                let _ = window.destroy();
                bail!("no answer after {} seconds", limit.as_secs())
            }
        }
    }

    pub async fn size(&self, width: u32, height: u32) -> Result<()> { Ok(self.window().await?.set_size(LogicalSize::new(width, height))?) }

    /// A PNG of the page. Empty parts are see-through.
    pub async fn shoot(&self, width: u32, _height: u32) -> Result<Vec<u8>> {
        let window = self.window().await?;
        let width = width as f64 / window.scale_factor()?;
        let (tell, told) = oneshot::channel::<Result<Vec<u8>>>();
        window.with_webview(move |view| {
            let main = MainThreadMarker::new().expect("webviews are used on the main thread");
            let tell = RefCell::new(Some(tell));
            let done = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
                let result = unsafe { image.as_ref() }
                    .ok_or_else(|| anyhow!("{}", unsafe { error.as_ref() }.map_or("no picture".into(), |e| e.localizedDescription().to_string())))
                    .and_then(|image| {
                        let picture: Option<Retained<CGImage>> = unsafe { image.CGImageForProposedRect_context_hints(std::ptr::null_mut(), None, None) };
                        media::png(&*picture.context("no picture")?)
                    });
                if let Some(tell) = tell.borrow_mut().take() { let _ = tell.send(result); }
            });
            unsafe {
                let view: &WKWebView = &*view.inner().cast();
                let settings = WKSnapshotConfiguration::new(main);
                settings.setSnapshotWidth(Some(&NSNumber::new_f64(width)));
                view.takeSnapshotWithConfiguration_completionHandler(Some(&settings), &done);
            }
        })?;
        tokio::time::timeout(Duration::from_secs(10), told).await.context("the design took too long to draw")??
    }
}
