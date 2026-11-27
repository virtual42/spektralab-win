//! Portable builds carry a marker beside the executable. Durable edits and
//! disposable display frames have separate roots; CWD never chooses either.
use std::{fs, io::Write, path::{Path, PathBuf}};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

#[derive(Clone)]
pub struct StoragePaths {
    pub data: PathBuf,
    pub cache: PathBuf,
    pub logs: PathBuf,
    pub legacy: PathBuf,
    pub portable: bool,
}

pub fn portable_at(executable: &Path) -> Result<Option<PathBuf>, String> {
    let parent = executable.parent().ok_or("Application directory unavailable")?;
    let marker = parent.join("portable.json");
    let bytes = match fs::read(&marker) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Cannot read portable.json: {e}")),
    };
    if bytes.len() > 4096 || serde_json::from_slice::<Value>(&bytes).ok().map_or(true, |v| v["version"] != 1) {
        return Err("Unsupported portable.json; expected version 1".into());
    }
    Ok(Some(parent.to_path_buf()))
}

pub fn portable_directory() -> Result<Option<PathBuf>, String> {
    portable_at(&std::env::current_exe().map_err(|e| e.to_string())?)
}

pub fn instance_identifier(root: &Path, base: &str) -> String {
    use sha2::{Digest,Sha256};
    let canonical=fs::canonicalize(root).unwrap_or_else(|_|root.to_path_buf());
    let identity=canonical.to_string_lossy().replace('\\',"/").to_lowercase();
    format!("{base}.portable.{:x}",Sha256::digest(identity.as_bytes()))
}

pub fn data(app: &AppHandle) -> PathBuf { app.state::<StoragePaths>().data.clone() }

pub fn save_window(window: &tauri::Window, data: &Path) {
    if let (Ok(size), Ok(position), Ok(maximized))=(window.inner_size(),window.outer_position(),window.is_maximized()) {
        // Save normal bounds separately: maximized bounds are not a useful
        // window size on the next display or at a different DPI.
        let target=data.join("window.json");
        let mut value=crate::files::read_store(&target).ok().flatten().unwrap_or(json!({}));
        value["maximized"]=json!(maximized);
        if !maximized {value["width"]=json!(size.width);value["height"]=json!(size.height);value["x"]=json!(position.x);value["y"]=json!(position.y);}
        let _=crate::files::write_atomic(&target,&serde_json::to_vec(&value).unwrap());
    }
}

pub fn restore_window(window: &tauri::WebviewWindow, data: &Path) {
    let Some(value)=crate::files::read_store(&data.join("window.json")).ok().flatten() else{return};
    if let (Some(w),Some(h))=(value["width"].as_u64(),value["height"].as_u64()) {
        if (600..=16384).contains(&w)&&(400..=16384).contains(&h) {let _=window.set_size(tauri::PhysicalSize::new(w as u32,h as u32));}
    }
    if let (Some(x),Some(y),Ok(monitors))=(value["x"].as_i64(),value["y"].as_i64(),window.available_monitors()) {
        if monitors.iter().any(|m| {let p=m.position();let s=m.size();x>=i64::from(p.x)&&y>=i64::from(p.y)&&x<i64::from(p.x)+i64::from(s.width)-100&&y<i64::from(p.y)+i64::from(s.height)-100}) {
            let _=window.set_position(tauri::PhysicalPosition::new(x as i32,y as i32));
        }
    }
    if value["maximized"]==true {let _=window.maximize();}
}

impl StoragePaths {
    pub fn initialize(app: &AppHandle, portable: Option<&Path>) -> Result<Self, Box<dyn std::error::Error>> {
        let legacy = app.path().data_dir()?.join("app.spektralab.desktop");
        let paths = if let Some(root) = portable {
            Self { data: root.join("Data"), cache: root.join("Cache"), logs: root.join("Data/Logs"), legacy, portable: true }
        } else {
            Self { data: legacy.clone(), cache: app.path().app_cache_dir()?, logs: app.path().app_log_dir()?, legacy, portable: false }
        };
        fs::create_dir_all(&paths.data)?;
        // An unwritable portable directory is a visible startup error, never a
        // silent switch to a different store where the photograph looks reset.
        let probe = paths.data.join(format!(".write-probe-{}", std::process::id()));
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&probe)?;
        file.write_all(b"SpektraLab")?; drop(file); fs::remove_file(probe)?;
        Ok(paths)
    }
}

fn plain(path: &Path) -> Result<fs::Metadata, String> {
    let md = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if md.file_type().is_symlink() { return Err("Linked storage entries cannot be imported".into()); }
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        if md.file_attributes() & 0x400 != 0 { return Err("Reparse-point storage entries cannot be imported".into()); }
    }
    Ok(md)
}

/// Explicit, copy-only import. Existing portable edits always win. Never
/// imports logs, caches, WebView profiles, credentials or agent permission.
pub fn import_legacy(source: &Path, destination: &Path) -> Result<Value, String> {
    if source == destination { return Err("This build already uses the user data directory".into()); }
    plain(destination)?;
    if !source.exists() { return Ok(json!({"copied":0,"skipped":0})); }
    plain(source)?;
    let mut copied = 0u64; let mut skipped = 0u64;
    for folder in ["MaskAssets", "Sidecars", "History", "Looks", "Watermarks", "Library", "Export", "FilmBrowser", "LensProfiles"] {
        let mut pending = vec![(source.join(folder), destination.join(folder), 0)];
        while let Some((from, to, depth)) = pending.pop() {
            if !from.exists() { continue; }
            if depth > 16 || copied + skipped > 100_000 { return Err("Legacy store exceeds import limits".into()); }
            let md = plain(&from)?;
            if to.exists() { plain(&to)?; }
            if md.is_dir() {
                fs::create_dir_all(&to).map_err(|e| e.to_string())?;
                for entry in fs::read_dir(&from).map_err(|e| e.to_string())? {
                    let entry = entry.map_err(|e| e.to_string())?;
                    pending.push((entry.path(), to.join(entry.file_name()), depth + 1));
                }
            } else if md.is_file() {
                if to.exists() { skipped += 1; continue; }
                if md.len() > 64 * 1024 * 1024 { return Err("Legacy settings file exceeds 64 MiB".into()); }
                let mut bytes = fs::read(&from).map_err(|e| e.to_string())?;
                // Watermark assets are app-owned; relocate only their exact
                // file references. Original-photo paths and identities stay put.
                if from.extension().is_some_and(|e| e == "json") {
                    if let Ok(mut value) = serde_json::from_slice::<Value>(&bytes) {
                        relocate_watermarks(&mut value, &source.join("Watermarks"), &destination.join("Watermarks"));
                        bytes = serde_json::to_vec_pretty(&value).map_err(|e| e.to_string())?;
                    }
                }
                let mut output = fs::OpenOptions::new().write(true).create_new(true).open(&to).map_err(|e| e.to_string())?;
                output.write_all(&bytes).and_then(|_| output.sync_all()).map_err(|e| e.to_string())?;
                copied += 1;
            }
        }
    }
    Ok(json!({"copied":copied,"skipped":skipped}))
}

fn relocate_watermarks(value: &mut Value, old: &Path, new: &Path) {
    match value {
        Value::String(s) => {
            let path = Path::new(s);
            if path.parent() == Some(old) && path.extension().is_some_and(|e| e == "png") {
                if let Some(name) = path.file_name() { *s = new.join(name).to_string_lossy().into_owned(); }
            }
        }
        Value::Array(values) => for v in values { relocate_watermarks(v, old, new); },
        Value::Object(values) => for v in values.values_mut() { relocate_watermarks(v, old, new); },
        _ => (),
    }
}

#[cfg(test)] mod tests {
    use super::*;
    fn scratch() -> PathBuf {
        let root = std::env::temp_dir().join(format!("spk-portable-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&root).unwrap(); root
    }
    #[test] fn marker_is_beside_executable_and_unknown_versions_are_rejected() {
        let root = scratch(); let exe = root.join("spektralab.exe");
        assert!(portable_at(&exe).unwrap().is_none());
        fs::write(root.join("portable.json"), br#"{"version":1}"#).unwrap();
        assert_eq!(portable_at(&exe).unwrap(),Some(root.clone()));
        fs::write(root.join("portable.json"), br#"{"version":99}"#).unwrap();
        assert!(portable_at(&exe).is_err());
    }
    #[test] fn import_preserves_originals_conflicts_and_agent_permissions() {
        let root=scratch(); let old=root.join("old"); let new=root.join("portable");
        for path in [old.join("Sidecars"),old.join("Looks"),old.join("Agents"),new.join("Sidecars")] {fs::create_dir_all(path).unwrap();}
        fs::write(old.join("Sidecars/photo.json"),b"old edit").unwrap();
        fs::write(new.join("Sidecars/photo.json"),b"new edit").unwrap();
        fs::write(old.join("Looks/preset.json"),b"{}").unwrap();
        fs::write(old.join("Agents/access.json"),br#"{"enabled":true}"#).unwrap();
        let result=import_legacy(&old,&new).unwrap(); assert_eq!(result["copied"],1); assert_eq!(result["skipped"],1);
        assert_eq!(fs::read(old.join("Sidecars/photo.json")).unwrap(),b"old edit");
        assert_eq!(fs::read(new.join("Sidecars/photo.json")).unwrap(),b"new edit");
        assert!(!new.join("Agents/access.json").exists());
        assert_eq!(import_legacy(&old,&new).unwrap()["copied"],0);
    }
}
