//! Draws designs to pictures, in a hidden window that uses the same code as the preview.

use crate::{media, store::{Design, Film, Overlay}};
use anyhow::{Context, Result, anyhow, bail};
use block2::RcBlock;
use objc2::{MainThreadMarker, rc::Retained};
use objc2_app_kit::NSImage;
use objc2_core_graphics::CGImage;
use objc2_foundation::{NSError, NSNumber};
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
use serde_json::json;
use std::{cell::RefCell, collections::HashMap, path::{Path, PathBuf}, sync::Mutex, time::Duration};
use tauri::{AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

type Waiting = Mutex<Option<(u64, oneshot::Sender<std::result::Result<String, String>>)>>;

pub struct Renderer {
    handle: AppHandle,
    waiting: Waiting,
    /// One picture at a time; holds the number of the last one.
    turn: tokio::sync::Mutex<u64>,
}

impl Renderer {
    pub fn new(handle: AppHandle) -> Self {
        Self { handle, waiting: Mutex::default(), turn: tokio::sync::Mutex::new(0) }
    }

    /// The hidden window reports that a design is laid out. `look` describes how it looks, so equal
    /// looks need only one picture.
    pub fn ready(&self, number: u64, look: std::result::Result<String, String>) {
        let mut waiting = self.waiting.lock().unwrap();
        if waiting.as_ref().is_some_and(|w| w.0 == number) { let _ = waiting.take().unwrap().1.send(look); }
    }

    fn window(&self) -> Result<WebviewWindow> {
        if let Some(window) = self.handle.get_webview_window("render") { return Ok(window); }
        Ok(WebviewWindowBuilder::new(&self.handle, "render", WebviewUrl::App("render.html".into()))
            .visible(false).focused(false).decorations(false).transparent(true).skip_taskbar(true).build()?)
    }

    /// Draw a placed design at each time. `go_on` gets the share done, and stops the work by returning false.
    pub async fn draw(&self, film: &Film, design: &Design, placed: &Overlay, times: &[f64], folder: &Path, go_on: impl Fn(f64) -> bool) -> Result<Vec<PathBuf>> {
        let mut turn = self.turn.lock().await;
        let window = self.window()?;
        window.set_size(LogicalSize::new(film.width, film.height))?;
        let scale = window.scale_factor()?;
        let mut known: HashMap<String, PathBuf> = HashMap::new();
        let mut files = vec![];
        for (n, time) in times.iter().enumerate() {
            if !go_on(n as f64 / times.len() as f64) { bail!("cancelled"); }
            *turn += 1;
            let job = json!({"number": *turn, "design": design, "placed": placed, "time": time, "width": film.width, "height": film.height});
            let mut look = Err(anyhow!("no answer"));
            // The window may still be opening the first time, so ask again until it answers.
            for _ in 0..40 {
                let (tell, told) = oneshot::channel();
                *self.waiting.lock().unwrap() = Some((*turn, tell));
                window.eval(format!("window.draw && window.draw({job})"))?;
                if let Ok(answer) = tokio::time::timeout(Duration::from_millis(500), told).await { look = Ok(answer?); break }
            }
            let look = look.context("the design didn't draw")?.map_err(|e| anyhow!("{}: {e}", design.name))?;
            if let Some(file) = known.get(&look) { files.push(file.clone()); continue }
            let png = shoot(&window, film.width as f64 / scale).await?;
            let file = folder.join(format!("{}-{n}.png", placed.id));
            tokio::fs::write(&file, png).await?;
            known.insert(look, file.clone());
            files.push(file);
        }
        Ok(files)
    }
}

async fn shoot(window: &WebviewWindow, width: f64) -> Result<Vec<u8>> {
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
