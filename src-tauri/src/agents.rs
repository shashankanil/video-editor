//! Adds Workprint to the agents on this computer: its tools, and the skill that explains them.
//! It changes only its own entry in each settings file, keeps a copy of the file from before, and
//! can take itself out again.

use crate::app::{home, lock};
use anyhow::{Context, Result, ensure};
use jsonc_parser::{ParseOptions, cst::{CstInputValue, CstRootNode}};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::{Path, PathBuf}, process::{Command, Stdio}, sync::Mutex};

const NAME: &str = "workprint";

enum Settings {
    /// Claude Code rewrites its file all the time, so its own command changes it.
    Claude,
    Toml(&'static str),
    /// The file, the list of servers in it, and how an entry is written.
    Json(&'static str, &'static str, Entry),
    /// No tools, only the skill.
    None,
}
#[derive(Clone, Copy)]
enum Entry { Plain, Typed, OpenCode, Zed }

struct Known { id: &'static str, name: &'static str, /** It is installed if one of these exists. */ signs: &'static [&'static str], settings: Settings, skills: Option<&'static str> }

const AGENTS: &[Known] = &[
    Known { id: "claude", name: "Claude Code", signs: &[".claude.json", ".claude"], settings: Settings::Claude, skills: Some(".claude/skills") },
    Known { id: "codex", name: "Codex", signs: &[".codex"], settings: Settings::Toml(".codex/config.toml"), skills: Some(".agents/skills") },
    Known { id: "cursor", name: "Cursor", signs: &[".cursor"], settings: Settings::Json(".cursor/mcp.json", "mcpServers", Entry::Plain), skills: Some(".agents/skills") },
    Known { id: "gemini", name: "Gemini CLI", signs: &[".gemini"], settings: Settings::Json(".gemini/settings.json", "mcpServers", Entry::Plain), skills: Some(".agents/skills") },
    Known { id: "opencode", name: "OpenCode", signs: &[".config/opencode"], settings: Settings::Json(".config/opencode/opencode.json", "mcp", Entry::OpenCode), skills: Some(".agents/skills") },
    Known { id: "grok", name: "Grok", signs: &[".grok"], settings: Settings::Toml(".grok/config.toml"), skills: Some(".grok/skills") },
    Known { id: "droid", name: "Droid", signs: &[".factory"], settings: Settings::Json(".factory/mcp.json", "mcpServers", Entry::Typed), skills: Some(".factory/skills") },
    Known { id: "pi", name: "Pi", signs: &[".pi"], settings: Settings::None, skills: Some(".agents/skills") },
    #[cfg(target_os = "macos")]
    Known { id: "claude-desktop", name: "Claude", signs: &["Library/Application Support/Claude"], settings: Settings::Json("Library/Application Support/Claude/claude_desktop_config.json", "mcpServers", Entry::Plain), skills: None },
    #[cfg(target_os = "macos")]
    Known { id: "vscode", name: "VS Code", signs: &["Library/Application Support/Code/User"], settings: Settings::Json("Library/Application Support/Code/User/mcp.json", "servers", Entry::Typed), skills: None },
    #[cfg(not(target_os = "macos"))]
    Known { id: "vscode", name: "VS Code", signs: &[".config/Code/User"], settings: Settings::Json(".config/Code/User/mcp.json", "servers", Entry::Typed), skills: None },
    Known { id: "zed", name: "Zed", signs: &[".config/zed"], settings: Settings::Json(".config/zed/settings.json", "context_servers", Entry::Zed), skills: None },
];

#[derive(Clone, Default, Serialize, Deserialize)]
struct Memory {
    /// Agents the user turned off.
    #[serde(default)]
    off: Vec<String>,
    /// Agents that have been set up, so the first time can be announced.
    #[serde(default)]
    done: Vec<String>,
    /// Skill folders written, with what was in them.
    #[serde(default)]
    skills: BTreeMap<PathBuf, String>,
}

#[derive(Clone, Serialize)]
pub struct Agent { pub id: &'static str, pub name: &'static str, pub on: bool, /** Set up just now, for the first time. */ pub new: bool, pub trouble: Option<String> }

static TURN: Mutex<()> = Mutex::new(());

/// The folder agents keep their settings in. Tests get one of their own, so they never touch the real ones.
fn user() -> PathBuf { match std::env::var_os("WORKPRINT_HOME") { Some(p) => PathBuf::from(p).join("user"), None => std::env::var_os("HOME").unwrap_or_default().into() } }
fn memory() -> Memory { fs::read(home().join("agents.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default() }
fn remember(memory: &Memory) -> Result<()> { Ok(fs::write(home().join("agents.json"), serde_json::to_vec_pretty(memory)?)?) }

/// A path that stays the same when the app is updated or moved.
fn program() -> Result<PathBuf> {
    let link = home().join("bin").join(NAME);
    let me = std::env::current_exe()?.canonicalize()?;
    if fs::read_link(&link).ok().as_ref() != Some(&me) {
        fs::create_dir_all(link.parent().unwrap())?;
        let _ = fs::remove_file(&link);
        std::os::unix::fs::symlink(me, &link)?;
    }
    Ok(link)
}

/// Replace a settings file. Links are followed, its permissions are kept, and the old one is copied aside.
fn replace(file: &Path, old: Option<&str>, new: &str) -> Result<()> {
    if old == Some(new) { return Ok(()); }
    let file = file.canonicalize().unwrap_or(file.into());
    let folder = file.parent().context("no folder")?;
    fs::create_dir_all(folder)?;
    if let Some(old) = old {
        let kept = home().join("before");
        fs::create_dir_all(&kept)?;
        let name = file.strip_prefix(user()).unwrap_or(&file).to_string_lossy().replace('/', "_");
        // The first copy is the one from before Workprint.
        if !kept.join(&name).exists() {
            use std::os::unix::fs::PermissionsExt;
            fs::write(kept.join(&name), old)?;
            fs::set_permissions(kept.join(&name), fs::Permissions::from_mode(0o600))?;
        }
    }
    let mut part = tempfile::NamedTempFile::new_in(folder)?;
    std::io::Write::write_all(&mut part, new.as_bytes())?;
    if let Ok(now) = fs::metadata(&file) { fs::set_permissions(part.path(), now.permissions())?; }
    // Somebody else may have saved it since.
    ensure!(fs::read_to_string(&file).ok().as_deref() == old, "{} was being changed; try again", file.display());
    part.persist(&file)?;
    Ok(())
}

fn read(file: &Path) -> Result<Option<String>> {
    match fs::read_to_string(file) { Ok(text) => Ok(Some(text)), Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None), Err(e) => Err(e).with_context(|| format!("can't read {}", file.display())) }
}

fn toml(text: &str, program: Option<&str>) -> Result<String> {
    let mut all: toml_edit::DocumentMut = text.parse().context("its settings file has a mistake in it")?;
    match program {
        Some(program) => {
            let servers = all.entry("mcp_servers").or_insert_with(|| { let mut t = toml_edit::Table::new(); t.set_implicit(true); t.into() }).as_table_like_mut().context("mcp_servers isn't a table")?;
            let mut entry = servers.get(NAME).and_then(|e| e.as_table()).cloned().unwrap_or_default();
            // Anything the user added to the entry stays.
            entry["command"] = toml_edit::value(program);
            entry["args"] = toml_edit::value(toml_edit::Array::from_iter(["mcp"]));
            servers.insert(NAME, entry.into());
        }
        None => { if let Some(servers) = all.get_mut("mcp_servers").and_then(|s| s.as_table_like_mut()) { servers.remove(NAME); } }
    }
    Ok(all.to_string())
}

fn json(text: &str, list: &str, entry: Entry, program: Option<&str>) -> Result<String> {
    let root = CstRootNode::parse(if text.trim().is_empty() { "{}\n" } else { text }, &ParseOptions::default()).map_err(|e| anyhow::anyhow!("its settings file has a mistake in it: {e}"))?;
    let all = root.object_value_or_create().context("its settings file isn't a list of settings")?;
    match program {
        Some(program) => {
            let servers = all.object_value_or_create(list).with_context(|| format!("{list} isn't a list"))?;
            let text = |s: &str| CstInputValue::String(s.into());
            let args = CstInputValue::Array(vec![text("mcp")]);
            let value = CstInputValue::Object(match entry {
                Entry::Plain | Entry::Zed => vec![("command".into(), text(program)), ("args".into(), args)],
                Entry::Typed => vec![("type".into(), text("stdio")), ("command".into(), text(program)), ("args".into(), args)],
                Entry::OpenCode => vec![("type".into(), text("local")), ("command".into(), CstInputValue::Array(vec![text(program), text("mcp")])), ("enabled".into(), CstInputValue::Bool(true))],
            });
            match servers.get(NAME) { Some(known) => { known.set_value(value); } None => { servers.append(NAME, value); } }
        }
        None => { if let Some(known) = all.object_value(list).and_then(|s| s.get(NAME)) { known.remove(); } }
    }
    Ok(root.to_string())
}

fn claude(program: Option<&str>) -> Result<()> {
    let known: serde_json::Value = read(&user().join(".claude.json"))?.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let now = &known["mcpServers"][NAME];
    if program.is_some_and(|p| now["command"] == p && now["args"] == serde_json::json!(["mcp"])) || (program.is_none() && now.is_null()) { return Ok(()); }
    // Apps opened from the Dock don't get the user's own PATH.
    let tool = [".local/bin/claude", ".claude/local/claude", ".bun/bin/claude", ".npm-global/bin/claude"].iter().map(|p| user().join(p)).chain(["/opt/homebrew/bin/claude", "/usr/local/bin/claude", "/usr/bin/claude"].map(PathBuf::from))
        .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).map(|p| p.join("claude"))).find(|p| p.is_file()).context("its settings are here, but the claude command isn't")?;
    let run = |args: &[&str]| -> Result<()> {
        let extra = tool.parent().unwrap().to_string_lossy().into_owned();
        let out = Command::new(&tool).args(args).current_dir(home()).env("PATH", format!("{extra}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")).env("HOME", user()).env_remove("CLAUDECODE").stdin(Stdio::null()).output()?;
        ensure!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr).trim());
        Ok(())
    };
    if !now.is_null() { run(&["mcp", "remove", "--scope", "user", NAME])?; }
    if let Some(program) = program { run(&["mcp", "add", "--scope", "user", NAME, "--", program, "mcp"])?; }
    Ok(())
}

fn hash(folder: &Path) -> Option<String> {
    let mut sum = Sha256::new();
    let mut files = vec![folder.join("SKILL.md")];
    let mut more: Vec<_> = fs::read_dir(folder.join("guides")).ok()?.flatten().map(|e| e.path()).collect();
    more.sort();
    files.extend(more);
    for file in files { sum.update(file.file_name()?.as_encoded_bytes()); sum.update(fs::read(file).ok()?); }
    Some(sum.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Put the skill where an agent looks for it. One the user changed, or that isn't ours, stays as it is.
fn skill(list: &Path, on: bool, memory: &mut Memory) -> Result<()> {
    let folder = list.join(NAME);
    let ours = fs::symlink_metadata(&folder).is_err() || memory.skills.get(&folder).is_some_and(|known| Some(known) == hash(&folder).as_ref());
    if !ours { return Ok(()); }
    if folder.exists() { fs::remove_dir_all(&folder)?; }
    memory.skills.remove(&folder);
    if on {
        crate::app::write_skill(&folder)?;
        memory.skills.insert(folder.clone(), hash(&folder).context("the skill wasn't written")?);
    }
    Ok(())
}

fn apply(agent: &Known, on: bool) -> Result<()> {
    let program = program()?;
    let program = on.then(|| program.to_string_lossy());
    match agent.settings {
        Settings::Claude => claude(program.as_deref()),
        Settings::Toml(file) => {
            let file = user().join(file);
            let old = read(&file)?;
            if !on && old.is_none() { return Ok(()); }
            replace(&file, old.as_deref(), &toml(old.as_deref().unwrap_or(""), program.as_deref())?)
        }
        Settings::Json(file, list, entry) => {
            let file = user().join(file);
            let old = read(&file)?;
            if !on && old.is_none() { return Ok(()); }
            replace(&file, old.as_deref(), &json(old.as_deref().unwrap_or(""), list, entry, program.as_deref())?)
        }
        Settings::None => Ok(()),
    }
}

/// Bring every agent on this computer up to date. `change` turns one on or off first.
pub fn sync(change: Option<(&str, bool)>) -> Result<Vec<Agent>> {
    let _turn = lock(&TURN);
    let mut memory = memory();
    if let Some((id, on)) = change { memory.off.retain(|o| o != id); if !on { memory.off.push(id.into()); } }
    let here: Vec<&Known> = AGENTS.iter().filter(|a| a.signs.iter().any(|s| user().join(s).exists())).collect();
    let mut found = vec![];
    for agent in &here {
        let on = !memory.off.iter().any(|o| o == agent.id);
        // Turned off is left alone, except at the moment it is turned off.
        let trouble = if on || change.is_some_and(|c| c.0 == agent.id) { apply(agent, on).err().map(|e| format!("{e:#}")) } else { None };
        let new = on && trouble.is_none() && !memory.done.iter().any(|d| d == agent.id);
        if new { memory.done.push(agent.id.into()); }
        found.push(Agent { id: agent.id, name: agent.name, on, new, trouble });
    }
    // Several agents share a skills folder, so it stays while any of them is on.
    let mut lists: BTreeMap<&str, bool> = BTreeMap::new();
    for agent in &here { if let Some(list) = agent.skills { *lists.entry(list).or_default() |= !memory.off.iter().any(|o| o == agent.id); } }
    for (list, on) in lists { skill(&user().join(list), on, &mut memory)?; }
    remember(&memory)?;
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toml_keeps_everything_else() {
        let before = "# mine\nmodel = \"x\" # why\n\n[mcp_servers.other]\ncommand = \"a\"\n\n[features]\nb = true\n";
        let after = toml(before, Some("/w")).unwrap();
        assert!(after.contains("# mine\nmodel = \"x\" # why") && after.contains("[mcp_servers.other]\ncommand = \"a\"") && after.contains("[features]\nb = true"));
        assert!(after.contains("[mcp_servers.workprint]\ncommand = \"/w\"\nargs = [\"mcp\"]"), "{after}");
        assert_eq!(toml(&after, Some("/w")).unwrap(), after, "a second time changes nothing");
        assert_eq!(toml(&after, None).unwrap(), before);
        assert!(toml("", Some("/w")).unwrap().starts_with("[mcp_servers.workprint]"));
        assert!(toml("a = = 1", Some("/w")).is_err());
    }

    #[test]
    fn json_keeps_comments_and_the_other_servers() {
        let before = "// top\n{\n  \"theme\": \"One\", // dark\n  \"context_servers\": {\n    \"other\": { \"command\": \"a\" }\n  }\n}\n";
        let after = json(before, "context_servers", Entry::Zed, Some("/w")).unwrap();
        assert!(after.contains("// top") && after.contains("// dark") && after.contains("\"other\": { \"command\": \"a\" }") && after.contains("\"/w\""), "{after}");
        assert_eq!(json(&after, "context_servers", Entry::Zed, Some("/w")).unwrap(), after, "a second time changes nothing");
        assert!(!json(&after, "context_servers", Entry::Zed, None).unwrap().contains("workprint"));
        let new: serde_json::Value = serde_json::from_str(&json("", "mcp", Entry::OpenCode, Some("/w")).unwrap()).unwrap();
        assert_eq!(new["mcp"]["workprint"]["command"], serde_json::json!(["/w", "mcp"]));
        assert!(json("{ oops", "mcp", Entry::Plain, Some("/w")).is_err());
    }
}
