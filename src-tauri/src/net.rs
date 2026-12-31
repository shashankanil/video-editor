//! Letting agents on other computers in. Off until the user turns it on. This computer's own agents always work.

use crate::{app::{App, home}, mcp::PORT};
use anyhow::{Result, bail, ensure};
use rmcp::transport::streamable_http_server::session::store::{SessionState, SessionStore, SessionStoreError};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashMap, fs, io::Write, net::{IpAddr, Ipv4Addr, SocketAddr}, os::unix::fs::{OpenOptionsExt, PermissionsExt}, path::Path, sync::Arc, time::Duration};
use tokio::task::JoinHandle;

/// Who may connect besides this computer. The key is needed either way.
#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize, Deserialize)]
pub struct Open {
    /// The user's own computers on Tailscale. What is sent is encrypted.
    #[serde(default)]
    pub tailscale: bool,
    /// Every computer on the home or office network. What is sent can be read by others on it.
    #[serde(default)]
    pub lan: bool,
}

impl Open {
    pub fn read() -> Self { fs::read(home().join("network.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default() }
    pub fn keep(self) -> Result<()> { fs::create_dir_all(home())?; Ok(fs::write(home().join("network.json"), serde_json::to_vec(&self)?)?) }
    fn wants(self, way: Way) -> bool { match way { Way::Tailscale => self.tailscale, Way::Lan => self.lan } }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Way { Tailscale, Lan }

fn way(name: &str, ip: Ipv4Addr) -> Option<Way> {
    let [a, b, ..] = ip.octets();
    // Containers and virtual machines have networks of their own that nobody else is on.
    if ["docker", "br-", "veth", "virbr", "vmnet", "bridge", "lo"].iter().any(|p| name.starts_with(p)) { return None; }
    if a == 100 && (64..128).contains(&b) { return (name.starts_with("utun") || name.starts_with("tailscale")).then_some(Way::Tailscale); }
    (ip.is_private() && !name.starts_with("utun") && !name.starts_with("tun") && !name.starts_with("wg")).then_some(Way::Lan)
}

/// This computer's addresses that others could use.
fn addresses() -> Vec<(Way, Ipv4Addr)> {
    let mut found: Vec<_> = if_addrs::get_if_addrs().unwrap_or_default().into_iter()
        .filter_map(|i| match i.ip() { IpAddr::V4(ip) => way(&i.name, ip).map(|w| (w, ip)), _ => None }).collect();
    found.sort_by_key(|(w, ip)| (*w == Way::Lan, *ip));
    found.dedup();
    found
}

/// What the window and `workprint network` show.
pub fn about(app_key: &str) -> Value {
    let open = Open::read();
    let list: Vec<_> = addresses().into_iter().map(|(way, ip)| json!({"way": way, "url": format!("http://{ip}:{PORT}"), "on": open.wants(way)})).collect();
    json!({"tailscale": open.tailscale, "lan": open.lan, "addresses": list, "key": app_key})
}

/// Keep listening on the addresses the user allows, as networks come and go.
pub fn watch(app: Arc<App>, router: axum::Router) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut open: HashMap<Ipv4Addr, JoinHandle<()>> = HashMap::new();
        let mut said = None;
        loop {
            let wanted = Open::read();
            let ips: Vec<_> = if wanted == Open::default() { vec![] } else { addresses().into_iter().filter(|(w, _)| wanted.wants(*w)).map(|(_, ip)| ip).collect() };
            open.retain(|ip, task| { let stay = ips.contains(ip) && !task.is_finished(); if !stay { task.abort(); } stay });
            let mut trouble = None;
            for ip in ips {
                if open.contains_key(&ip) { continue }
                match tokio::net::TcpListener::bind(SocketAddr::from((ip, PORT))).await {
                    Ok(listener) => { let router = router.clone(); open.insert(ip, tokio::spawn(async move { let _ = axum::serve(listener, router.into_make_service_with_connect_info::<SocketAddr>()).await; })); println!("Agents elsewhere can connect to http://{ip}:{PORT}/mcp"); }
                    // `--host 0.0.0.0` already covers it.
                    Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {}
                    Err(e) => trouble = Some(format!("Can't listen on {ip}: {e}")),
                }
            }
            if trouble.is_some() && trouble != said { (app.tell)("trouble", trouble.clone().into()); }
            said = trouble;
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    })
}

/// The address an agent used to get here, so the links it is given work from where it is.
pub fn reached(headers: &axum::http::HeaderMap) -> Option<String> {
    let text = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let host = text("x-forwarded-host").or(text("host"))?;
    if host.is_empty() || host.len() > 255 || !host.bytes().all(|b| b.is_ascii_alphanumeric() || b".-:[]_".contains(&b)) { return None; }
    // `tailscale serve` and other proxies say when they were asked over https.
    let safe = text("x-forwarded-proto").is_some_and(|p| p.eq_ignore_ascii_case("https"));
    Some(format!("{}://{host}", if safe { "https" } else { "http" }))
}

/// Whether a request comes from this computer. One that came through a proxy counts as from elsewhere.
pub fn nearby(from: Option<SocketAddr>, headers: &axum::http::HeaderMap) -> bool {
    let passed_on = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "forwarded", "via"].iter().any(|h| headers.contains_key(*h));
    let to_here = reached(headers).is_some_and(|to| ["http://127.0.0.1:", "http://localhost:", "http://[::1]:"].iter().any(|h| to.starts_with(h)));
    from.is_some_and(|a| a.ip().is_loopback()) && to_here && !passed_on
}

/// Point the links in an answer at the address the agent used.
pub fn readdress(mut value: Value, from: &str, to: &str) -> Value {
    for key in ["url", "how", "subtitles_url"] { if let Some(text) = value[key].as_str() { value[key] = text.replace(from, to).into(); } }
    value
}

// ---- Using a Workprint on another computer

/// The Workprint this computer's agents use, when it isn't the one here.
#[derive(Clone, Serialize, Deserialize)]
pub struct Joined { pub url: String, pub key: String }

impl Joined {
    pub fn read() -> Option<Self> {
        if let Ok(url) = std::env::var("WORKPRINT_URL") { return Some(Self { url: tidy(&url), key: std::env::var("WORKPRINT_TOKEN").unwrap_or_default() }); }
        fs::read(home().join("joined.json")).ok().and_then(|b| serde_json::from_slice(&b).ok())
    }
}
fn tidy(url: &str) -> String { url.trim().trim_end_matches('/').trim_end_matches("/mcp").trim_end_matches('/').into() }

pub fn write_secret(file: &Path, text: &str) -> Result<()> {
    if let Some(folder) = file.parent() { fs::create_dir_all(folder)?; }
    let mut out = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(file)?;
    out.set_permissions(fs::Permissions::from_mode(0o600))?;
    Ok(out.write_all(text.as_bytes())?)
}

/// `workprint join <url> <key>`, and `workprint join off`.
pub fn join(args: &[String]) -> Result<()> {
    let file = home().join("joined.json");
    match args {
        [] => match Joined::read() { Some(j) => println!("Agents here use Workprint at {}", j.url), None => println!("Agents here use this computer's own Workprint") },
        [off] if off == "off" => { let _ = fs::remove_file(file); println!("Agents here use this computer's own Workprint again"); }
        [url, key] => {
            let joined = Joined { url: tidy(url), key: key.trim().into() };
            ensure!(joined.url.starts_with("http://") || joined.url.starts_with("https://"), "the address starts with http:// or https://");
            crate::connector::There::to(&joined).check()?;
            write_secret(&file, &serde_json::to_string(&joined)?)?;
            println!("Agents here now use Workprint at {}. Go back with: workprint join off", joined.url);
        }
        _ => bail!("workprint join <address> <key>, or: workprint join off"),
    }
    Ok(())
}

/// `workprint network [tailscale|lan|off]`. A running Workprint notices within two seconds.
pub fn network(args: &[String]) -> Result<()> {
    let mut open = Open::read();
    for arg in args { match arg.as_str() { "tailscale" => open.tailscale = true, "lan" => open.lan = true, "off" => open = Open::default(), other => bail!("workprint network knows tailscale, lan and off, not {other}") } }
    if !args.is_empty() { open.keep()?; }
    fs::create_dir_all(home())?;
    let key = crate::app::secret(&home().join("token"))?;
    let all = about(key.trim());
    let on: Vec<_> = all["addresses"].as_array().into_iter().flatten().filter(|a| a["on"] == true).filter_map(|a| a["url"].as_str()).collect();
    if open == Open::default() { println!("Only agents on this computer can connect. To let others in: workprint network tailscale"); return Ok(()); }
    if on.is_empty() { println!("On, but this computer isn't connected to that network now."); }
    for url in on {
        println!("On another computer, for every agent there:\n  workprint join {url} {0}\nOr straight from Claude Code:\n  claude mcp add --transport http workprint {url}/mcp --header \"Authorization: Bearer {0}\"", key.trim());
    }
    if open.lan { println!("Others on this network could read what is sent. Tailscale encrypts it."); }
    Ok(())
}

/// Remembers agents' sessions, so an agent that connected before a restart, or thought for a long time, can go on.
pub struct Sessions;
fn session(id: &str) -> Option<std::path::PathBuf> { (!id.is_empty() && id.len() <= 100 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')).then(|| home().join("sessions").join(format!("{id}.json"))) }
impl Sessions {
    pub fn tidy() {
        for file in fs::read_dir(home().join("sessions")).into_iter().flatten().flatten() {
            if file.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e > Duration::from_secs(7 * 86400))) { let _ = fs::remove_file(file.path()); }
        }
    }
}
#[async_trait::async_trait]
impl SessionStore for Sessions {
    async fn load(&self, id: &str) -> Result<Option<SessionState>, SessionStoreError> { Ok(session(id).and_then(|f| fs::read(f).ok()).and_then(|b| serde_json::from_slice(&b).ok())) }
    async fn store(&self, id: &str, state: &SessionState) -> Result<(), SessionStoreError> {
        if let Some(file) = session(id) { write_secret(&file, &serde_json::to_string(state)?)?; }
        Ok(())
    }
    // Quiet sessions are closed too, and those must be able to come back. Old ones go in `tidy`.
    async fn delete(&self, _: &str) -> Result<(), SessionStoreError> { Ok(()) }
}

/// Make a new key. Everything elsewhere has to join again; agents here read it for themselves.
pub fn new_key(app: &App) -> Result<()> {
    let file = home().join("token");
    let key: String = (0..4).map(|_| crate::store::new_id("")).collect();
    write_secret(&file, &key)?;
    *crate::app::lock(&app.token) = key;
    // Links made with the old one stop working too.
    crate::app::lock(&app.passes).clear();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn networks_are_told_apart() {
        let is = |name, ip: [u8; 4]| way(name, ip.into());
        assert_eq!(is("utun4", [100, 101, 102, 103]), Some(Way::Tailscale));
        assert_eq!(is("tailscale0", [100, 90, 80, 70]), Some(Way::Tailscale));
        assert_eq!(is("en0", [192, 168, 1, 7]), Some(Way::Lan));
        assert_eq!(is("en0", [100, 70, 0, 1]), None, "a phone company's shared addresses look like Tailscale's");
        assert_eq!(is("docker0", [172, 17, 0, 1]), None);
        assert_eq!(is("en0", [8, 8, 8, 8]), None);
        assert_eq!(is("lo0", [127, 0, 0, 1]), None);
    }
    #[test]
    fn links_use_the_address_the_agent_used() {
        let ask = |list: &[(&'static str, &str)]| { let mut h = axum::http::HeaderMap::new(); for (k, v) in list { h.insert(*k, v.parse().unwrap()); } reached(&h) };
        assert_eq!(ask(&[("host", "100.1.2.3:47800")]).unwrap(), "http://100.1.2.3:47800");
        assert_eq!(ask(&[("host", "mac.tail1.ts.net"), ("x-forwarded-proto", "https")]).unwrap(), "https://mac.tail1.ts.net");
        assert_eq!(ask(&[("host", "a' ; rm")]), None);
        let near = |from: &str, list: &[(&'static str, &str)]| { let mut h = axum::http::HeaderMap::new(); for (k, v) in list { h.insert(*k, v.parse().unwrap()); } nearby(Some(from.parse().unwrap()), &h) };
        assert!(near("127.0.0.1:5", &[("host", "127.0.0.1:47800")]));
        assert!(!near("100.90.80.70:5", &[("host", "127.0.0.1:47800")]), "the name it used proves nothing");
        assert!(!near("127.0.0.1:5", &[("host", "mac.tail1.ts.net")]));
        assert!(!near("127.0.0.1:5", &[("host", "127.0.0.1:47800"), ("x-forwarded-for", "100.90.80.70")]));
        let there = readdress(json!({"url": "http://127.0.0.1:47800/put/x", "how": "curl 'http://127.0.0.1:47800/put/x'"}), "http://127.0.0.1:47800", "http://h:1");
        assert_eq!(there, json!({"url": "http://h:1/put/x", "how": "curl 'http://h:1/put/x'"}));
    }
}
