//! Draws designs and web scenes to pictures, on a hidden page that uses the same code as the preview.
//! The app uses a hidden window for it. The server uses a browser with no window.

#[cfg(feature = "desktop")]
mod webview;
#[cfg(feature = "desktop")]
pub use webview::Page;
#[cfg(not(feature = "desktop"))]
mod chrome;
#[cfg(not(feature = "desktop"))]
pub use chrome::Page;

use crate::store::{Design, Film, Overlay};
use anyhow::{Context, Result, bail};
use base64::{Engine as _, prelude::BASE64_STANDARD};
use serde_json::{Value, json};
use std::{collections::HashMap, path::{Path, PathBuf}, time::Duration};

pub struct Renderer {
    pub page: Page,
    /// The page does one job at a time.
    turn: tokio::sync::Mutex<()>,
}

impl Renderer {
    pub fn new(page: Page) -> Self { Self { page, turn: Default::default() } }

    /// Draw a placed design at each time. `go_on` gets the share done, and stops the work by returning false.
    pub async fn draw(&self, film: &Film, design: &Design, placed: &Overlay, times: &[f64], folder: &Path, go_on: impl Fn(f64) -> bool) -> Result<Vec<PathBuf>> {
        let _turn = self.turn.lock().await;
        self.page.size(film.width, film.height).await?;
        // Equal looks need only one picture.
        let mut known: HashMap<String, PathBuf> = HashMap::new();
        let mut files = vec![];
        for (n, time) in times.iter().enumerate() {
            if !go_on(n as f64 / times.len() as f64) { bail!("cancelled"); }
            let job = json!({"design": design, "placed": placed, "time": time, "width": film.width, "height": film.height});
            let look = self.page.call(&format!("return draw({job})"), Duration::from_secs(20)).await.with_context(|| format!("the design {} didn't draw", design.name))?;
            let look = look.as_str().unwrap_or_default().to_string();
            if let Some(file) = known.get(&look) { files.push(file.clone()); continue }
            let file = folder.join(format!("{}-{n}.png", placed.id));
            tokio::fs::write(&file, self.page.shoot(film.width, film.height).await?).await?;
            known.insert(look, file.clone());
            files.push(file);
        }
        Ok(files)
    }

    /// Run a three.js or shader scene, and keep a picture at each time.
    pub async fn scene(&self, job: Value, times: &[f64], folder: &Path, go_on: impl Fn(f64) -> bool) -> Result<Vec<PathBuf>> {
        let _turn = self.turn.lock().await;
        let result = async {
            self.page.call(&format!("return startScene({job})"), Duration::from_secs(60)).await?;
            let mut files = vec![];
            for (n, time) in times.iter().enumerate() {
                if !go_on(n as f64 / times.len() as f64) { bail!("cancelled"); }
                let picture = self.page.call(&format!("return sceneFrame({time})"), Duration::from_secs(30)).await?;
                let file = folder.join(format!("{n:05}.jpg"));
                tokio::fs::write(&file, BASE64_STANDARD.decode(picture.as_str().context("the scene gave no picture")?)?).await?;
                files.push(file);
            }
            Ok(files)
        }.await;
        let _ = self.page.call("endScene()", Duration::from_secs(5)).await;
        result
    }
}
