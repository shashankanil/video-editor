//! Running Workprint itself: what the window shows, the agents on this computer, linked computers,
//! and who may connect. The window does these by the same names agents use.

use crate::{agents, app::{App, GUIDES, Reply, args, blocking, lock, plain}, machines::Machine, media, net::{self, Open}, store::Engine};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{fs, path::PathBuf, sync::{Arc, atomic::Ordering}};

/// These decide who gets in and what this computer reaches, so an agent on another computer can't do them.
/// One on this computer could anyway, because it runs as the user.
pub const HERE_ONLY: [&str; 4] = ["set_agent", "link_computer", "unlink_computer", "set_network"];

const PAGES: [&str; 5] = ["watch", "assets", "designs", "scenes", "agents"];

impl App {
    /// Say what an agent did when undo doesn't cover it.
    pub fn told(&self, who: &str, text: String) -> Reply {
        self.changed();
        (self.tell)("did", json!({"who": who, "text": text, "undo": false}));
        Reply::Text(text)
    }

    fn machine(&self, name: &str) -> Result<Machine> {
        let all = lock(&self.machines);
        all.iter().find(|m| m.id == name || m.name == name || m.ssh == name).cloned().with_context(|| format!("no computer called {name} is linked"))
    }

    pub async fn manage(self: &Arc<Self>, name: &str, value: Value, who: &str) -> Result<Reply> {
        #[derive(Deserialize)] struct Show { #[serde(default)] page: Option<String>, #[serde(default)] item: Option<String>, #[serde(default)] full_screen: Option<bool> }
        #[derive(Deserialize)] struct File { #[serde(default)] asset: Option<String> }
        #[derive(Deserialize)] struct Relink { asset: String, path: PathBuf }
        #[derive(Deserialize)] struct Named { skill: String }
        #[derive(Deserialize)] struct Switch { agent: String, on: bool }
        #[derive(Deserialize)] struct Link { ssh: String }
        #[derive(Deserialize)] struct Computer { computer: String }
        #[derive(Deserialize)] struct SetUp { engine: Engine, #[serde(default)] on: Option<String> }
        #[derive(Deserialize)] struct Network { #[serde(default)] tailscale: Option<bool>, #[serde(default)] lan: Option<bool>, #[serde(default)] new_key: bool }
        Ok(match name {
            "show" => {
                let Show { page, item, full_screen } = args(value)?;
                if let Some(page) = &page { ensure!(PAGES.contains(&page.as_str()), "the pages are {}", PAGES.join(", ")); }
                ensure!(page.is_some() || item.is_some() || full_screen.is_some(), "say what to show: a page, an item or full_screen");
                let found = item.as_ref().map(|id| {
                    let store = lock(&self.store);
                    let film = store.data.film()?;
                    Ok::<_, anyhow::Error>(if film.clips.iter().any(|c| c.id == *id) || film.overlays.iter().any(|o| o.id == *id) || film.layers.iter().any(|l| l.id == *id) || film.sounds.iter().any(|s| s.id == *id) { "watch" }
                        else if store.data.design(id).is_ok() { "designs" } else if store.data.scene(id).is_ok() { "scenes" } else if store.data.asset(id).is_ok() { "assets" }
                        else { drop(store); ensure!(self.list_skills()?.iter().any(|s| s.name == *id), "nothing here has the id {id}. Clips and placed things must be in the open film"); "agents" })
                }).transpose()?;
                if let (Some(page), Some(found)) = (&page, found) { ensure!(page == found, "{} is on the {found} page", item.as_deref().unwrap_or_default()); }
                (self.tell)("show", json!({"page": page.as_deref().or(found), "item": item, "full": full_screen}));
                Reply::Text(if cfg!(feature = "desktop") { "The user is seeing it now" } else { "Nobody is watching: this Workprint has no window. Use look." }.into())
            }
            "reveal" => {
                let File { asset } = args(value)?;
                let path = self.finished(asset)?.0;
                ensure!(cfg!(target_os = "macos"), "this Workprint runs on a computer without Finder. The file is {}", path.display());
                ensure!(path.exists(), "{} has moved or been deleted", path.display());
                std::process::Command::new("/usr/bin/open").arg("-R").arg(&path).spawn()?;
                Reply::Text(format!("Showing {} in Finder", path.display()))
            }
            "relink_asset" => {
                let Relink { asset, path } = args(value)?;
                let new = blocking(move || media::probe(&path)).await?;
                let kept = lock(&self.store).relink(&asset, new)?;
                self.told(who, format!("{} is now {}", kept.name, kept.path.display()));
                Reply::Json(json!(kept))
            }
            "cancel_transcription" => {
                ensure!(matches!(*lock(&self.hearing), crate::speech::Hearing::Running { .. }), "nothing is being transcribed");
                self.deaf.store(true, Ordering::Relaxed);
                if let Some(child) = lock(&self.ear).as_mut() { let _ = child.kill(); }
                Reply::Text("Stopping. Files that were finished are kept".into())
            }
            "delete_skill" => {
                let Named { skill } = args(value)?;
                ensure!(plain(&skill), "no skill named {skill}");
                ensure!(skill != "workprint" && !GUIDES.iter().any(|g| g.0 == skill), "{skill} is one of Workprint's own guides, and can't be deleted");
                let folder = self.folder.join("skills").join(&skill);
                fs::remove_file(folder.join("SKILL.md")).with_context(|| format!("no skill named {skill}"))?;
                // Anything else in there is the user's.
                let _ = fs::remove_dir(&folder);
                self.told(who, format!("Deleted the skill {skill}"))
            }
            "list_agents" | "set_agent" => {
                let change = if name == "set_agent" { let Switch { agent, on } = args(value)?; Some((agent, on)) } else { None };
                let asked = change.clone();
                let found = blocking(move || {
                    if let Some((id, _)) = &asked { let known = agents::sync(None)?; ensure!(known.iter().any(|a| a.id == id), "{id} isn't on this computer; it has: {}", known.iter().map(|a| a.id).collect::<Vec<_>>().join(", ")); }
                    agents::sync(asked.as_ref().map(|(id, on)| (id.as_str(), *on)))
                }).await?;
                (self.tell)("agents", json!(found));
                if let (Some((id, on)), false) = (&change, who.is_empty()) {
                    let agent = found.iter().find(|a| a.id == id).map_or(id.as_str(), |a| a.name);
                    self.told(who, format!("Turned Workprint {} in {agent}", if *on { "on" } else { "off" }));
                }
                Reply::Json(json!({"agents": found, "connected": self.connected()}))
            }
            "link_computer" => {
                let Link { ssh } = args(value)?;
                let machine = self.link_machine(ssh.trim().into()).await?;
                self.told(who, format!("Linked {}", machine.name));
                Reply::Json(json!(machine))
            }
            "unlink_computer" => {
                let Computer { computer } = args(value)?;
                let machine = self.machine(&computer)?;
                self.unlink_machine(&machine.id)?;
                self.told(who, format!("Unlinked {}", machine.name))
            }
            "set_up_environment" => {
                let SetUp { engine, on } = args(value)?;
                match on.filter(|on| on != "here") {
                    Some(on) => self.set_up_machine(self.machine(&on)?, engine).await?,
                    None => self.clone().start_setup(engine)?,
                }
                Reply::Text("Started; follow it with list_environments".into())
            }
            "get_network" | "set_network" => {
                if name == "set_network" {
                    let Network { tailscale, lan, new_key } = args(value)?;
                    ensure!(tailscale.is_some() || lan.is_some() || new_key, "say what to change: tailscale, lan or new_key");
                    let old = Open::read();
                    let open = Open { tailscale: tailscale.unwrap_or(old.tailscale), lan: lan.unwrap_or(old.lan) };
                    if open != old { open.keep()?; }
                    if new_key { net::new_key(self)?; }
                    if !who.is_empty() {
                        let mut said = vec![];
                        for (was, is, way) in [(old.tailscale, open.tailscale, "over Tailscale"), (old.lan, open.lan, "from this network")] { if was != is { said.push(format!("{} agents {way}", if is { "Let in" } else { "Shut out" })); } }
                        if new_key { said.push("Made a new key, so other computers have to join again".into()); }
                        if !said.is_empty() { self.told(who, said.join("; ")); }
                    }
                }
                let mut about = net::about(&lock(&self.token));
                (self.tell)("network", about.clone());
                if !who.is_empty() {
                    // What agents read ends up in logs and chats.
                    about.as_object_mut().unwrap().remove("key");
                    about["how"] = "To connect another computer, run `workprint network` on this one. It prints the command, with the key, to run there.".into();
                }
                Reply::Json(about)
            }
            _ => bail!("no tool named {name}"),
        })
    }
}
