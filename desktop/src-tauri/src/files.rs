//! The file system the webview may touch, as narrow commands rather than the
//! fs plugin's general access: list a folder's photographs, and read and write
//! a frame's sidecar in the app's own store.
//!
//! Sidecars (ARCHITECTURE.md §7.6, AGENTS.md trap 35) live in
//! `<app data>/Sidecars/<file>-<sha256(path)[:16]>.spektra.json`, never beside
//! the photograph. The JSON is the macOS `Sidecar` shape; the webview owns its
//! contents and this module owns where it goes. A sidecar carries `source`
//! (path, size, inode, volume) so a moved file is recognised; the old
//! `<image>.spektra.json` beside the photo is migrated (moved) on first read.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// Only a missing document starts an empty store. Malformed or unreadable
/// presets must remain intact until the user can recover the original file.
pub fn read_store(path: &Path) -> Result<Option<Value>, String> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|e| e.to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

// Payloads are published before their parent record. Current edits, undo and presets
// can then refer to one immutable selection. Cache eviction never visits this directory.
fn mask_assets(record: &Path) -> Result<PathBuf,String> {
    Ok(record.parent().and_then(Path::parent).ok_or("Invalid edit store")?.join("MaskAssets"))
}
const MASK_BLOCK_BYTES: usize = 64 * 1024;

fn mask_digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

fn store_mask_block(assets: &Path, bytes: &[u8]) -> Result<String, String> {
    let hash = mask_digest(bytes);
    let path = assets.join(&hash);
    match fs::read(&path) {
        Ok(saved) if saved == bytes => (),
        Ok(_) => return Err("Stored mask selection is damaged".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => write_atomic(&path, bytes)?,
        Err(e) => return Err(e.to_string()),
    }
    Ok(hash)
}

fn read_mask_block(assets: &Path, hash: &str) -> Result<Vec<u8>, String> {
    if hash.len() != 64 || !hash.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid mask asset reference".into());
    }
    let bytes = fs::read(assets.join(hash)).map_err(|_| "Missing saved mask selection")?;
    if mask_digest(&bytes) != hash {
        return Err("Stored mask selection is damaged".into());
    }
    Ok(bytes)
}

fn write_raster(assets: &Path, raster: &mut Value) -> Result<(), String> {
    if raster.get("maskAsset").is_some() || raster.get("maskAssetBlocks").is_some() {
        return Err("Invalid mask asset reference".into());
    }
    if raster.get("width").is_none() || raster.get("height").is_none() { return Ok(()); }
    let bytes = serde_json::to_vec(raster).map_err(|e| e.to_string())?;
    if bytes.len() < 1024 { return Ok(()); }
    *raster = if bytes.len() <= MASK_BLOCK_BYTES {
        json!({"maskAsset":store_mask_block(assets, &bytes)?})
    } else {
        let blocks = bytes.chunks(MASK_BLOCK_BYTES)
            .map(|block| store_mask_block(assets, block)).collect::<Result<Vec<_>,_>>()?;
        json!({"maskAsset":mask_digest(&bytes), "maskAssetBlocks":blocks, "byteLength":bytes.len()})
    };
    Ok(())
}

fn read_raster(assets: &Path, raster: &mut Value) -> Result<(), String> {
    let Some(hash) = raster.get("maskAsset").and_then(Value::as_str) else {
        return if raster.get("maskAsset").is_some() || raster.get("maskAssetBlocks").is_some() { Err("Invalid mask asset digest".into()) } else { Ok(()) };
    };
    let bytes = if let Some(blocks) = raster.get("maskAssetBlocks") {
        let blocks = blocks.as_array().ok_or("Invalid mask asset block list")?;
        let length = raster.get("byteLength").and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok()).ok_or("Invalid mask asset length")?;
        if length == 0 || blocks.len() != length.div_ceil(MASK_BLOCK_BYTES) {
            return Err("Invalid mask asset block count".into());
        }
        let mut bytes = Vec::new();
        for block in blocks {
            let chunk = read_mask_block(assets, block.as_str().ok_or("Invalid mask asset block")?)?;
            if chunk.len() != MASK_BLOCK_BYTES.min(length-bytes.len()) {
                return Err("Stored mask block has an unexpected length".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if mask_digest(&bytes) != hash { return Err("Stored mask selection is damaged".into()); }
        bytes
    } else {
        read_mask_block(assets, hash)?
    };
    *raster = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    Ok(())
}

fn visit_masks(value: &mut Value, assets: &Path, writing: bool) -> Result<(), String> {
    match value {
        Value::Array(items) => for item in items { visit_masks(item, assets, writing)?; },
        Value::Object(fields) => for (key, child) in fields {
            if key == "raster" || key == "depthMap" {
                if !child.is_object() { continue; }
                if writing { write_raster(assets, child)?; } else { read_raster(assets, child)?; }
            } else {
                visit_masks(child, assets, writing)?;
            }
        },
        _ => (),
    }
    Ok(())
}
pub fn read_edit_store(path:&Path)->Result<Option<Value>,String>{
    let mut record=read_store(path)?;
    if let Some(v)=&mut record {visit_masks(v,&mask_assets(path)?,false)?;}
    Ok(record)
}
pub fn write_edit_store(path:&Path,mut value:Value)->Result<(),String>{
    visit_masks(&mut value,&mask_assets(path)?,true)?;
    write_atomic(path,&serde_json::to_vec_pretty(&value).map_err(|e|e.to_string())?)
}

pub const IMAGE_EXTENSIONS: &[&str] = &[
    // RAW (LibRaw)
    "3fr", "ari", "arw", "bay", "cr2", "cr3", "crw", "dcr", "dng", "erf", "fff", "gpr", "iiq", "k25", "kdc", "mef",
    "mos", "mrw", "nef", "nrw", "orf", "pef", "raf", "raw", "rw2", "rwl", "sr2", "srf", "srw", "x3f",
    // rasters
    "tif", "tiff", "jpg", "jpeg", "png", "heic", "heif", "hif", "exr", "spkvariant",
];

pub fn is_image(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .map(|e| IMAGE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

#[derive(Serialize)]
pub struct Entry {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub mtime_ms: f64,
}

pub(crate) fn entry(p: &Path) -> Option<Entry> {
    let md = fs::metadata(p).ok()?;
    let mtime_ms = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0);
    Some(Entry {
        path: p.display().to_string(),
        name: p.file_name()?.to_string_lossy().into_owned(),
        size: md.len(),
        mtime_ms,
    })
}

/// Photographs in the folder and its children, without following links or
/// Windows junctions (a linked parent could otherwise recurse forever).
pub fn list_images(dir: &Path) -> Result<Vec<Entry>, String> {
    let mut pending = vec![dir.to_path_buf()];
    let mut out = Vec::new();
    while let Some(folder) = pending.pop() {
        let rd = fs::read_dir(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
        for d in rd {
            let d = d.map_err(|e| e.to_string())?;
            if d.file_name().to_string_lossy().starts_with('.') { continue; }
            let md = fs::symlink_metadata(d.path()).map_err(|e| e.to_string())?;
            if md.file_type().is_symlink() { continue; }
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                // FILE_ATTRIBUTE_REPARSE_POINT or FILE_ATTRIBUTE_HIDDEN.
                if md.file_attributes() & (0x400 | 0x2) != 0 { continue; }
            }
            if md.is_dir() { pending.push(d.path()); }
            else if md.is_file() && is_image(&d.path()) {
                if let Some(e) = entry(&d.path()) { out.push(e); }
            }
        }
    }
    out.sort_by_key(|e| (e.name.to_lowercase(), e.path.to_lowercase()));
    Ok(out)
}

/// Dropped or argv paths → photographs: files kept if they are images, a
/// directory expanded recursively.
pub fn expand(paths: &[String]) -> Vec<Entry> {
    let mut out = Vec::new();
    for p in paths {
        let path = PathBuf::from(p);
        if path.is_dir() {
            if let Ok(mut v) = list_images(&path) {
                out.append(&mut v);
            }
        } else if path.is_file() && (is_image(&path) || crate::pairs::is_pair(&path)) {
            if let Some(e) = entry(&path) {
                out.push(e);
            }
        }
    }
    out
}

/// The path the sidecar key hashes: absolute, `.`/`..` resolved, without
/// following symlinks (as `URL.standardizedFileURL` does on macOS).
pub fn standardized(p: &Path) -> PathBuf {
    let abs = if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir().map(|d| d.join(p)).unwrap_or_else(|_| p.to_path_buf())
    };
    let mut out = PathBuf::new();
    for c in abs.components() {
        match c {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

#[cfg(windows)]
fn key_path(image: &Path) -> PathBuf {
    let Ok(path) = fs::canonicalize(image) else { return standardized(image) };
    // Windows returns the stored spelling and a verbatim prefix. Use the
    // ordinary spelling for keys so existing drive and UNC records still match.
    ordinary_windows_path(path)
}

#[cfg(windows)]
fn ordinary_windows_path(path: PathBuf) -> PathBuf {
    use std::path::{Component, Prefix};
    let mut parts = path.components();
    let Some(Component::Prefix(prefix)) = parts.next() else { return path };
    let mut out = match prefix.kind() {
        Prefix::VerbatimDisk(drive) => PathBuf::from(format!("{}:\\", char::from(drive))),
        Prefix::VerbatimUNC(server, share) => {
            let mut name = std::ffi::OsString::from(r"\\");
            name.push(server); name.push(r"\"); name.push(share);
            PathBuf::from(name)
        }
        _ => return path,
    };
    for part in parts { if let Component::Normal(name) = part { out.push(name); } }
    out
}

/// Windows OLE and some Vulkan drivers require a short process image name.
/// A volume's existing short alias refers to the same executable and resources.
pub fn compatible_program_path(program: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        #[link(name = "kernel32")]
        extern "system" {
            fn GetShortPathNameW(path: *const u16, out: *mut u16, size: u32) -> u32;
        }
        if program.as_os_str().encode_wide().count() < 260 { return program; }
        if let Ok(absolute) = program.canonicalize() {
            let wide: Vec<_> = absolute.as_os_str().encode_wide().chain(Some(0)).collect();
            let mut alias = [0u16; 260];
            let count = unsafe {
                GetShortPathNameW(wide.as_ptr(), alias.as_mut_ptr(), alias.len() as u32)
            } as usize;
            if count > 0 && count < alias.len() {
                return ordinary_windows_path(PathBuf::from(OsString::from_wide(&alias[..count])));
            }
        }
    }
    program
}

#[cfg(not(windows))]
fn key_path(image: &Path) -> PathBuf { standardized(image) }

fn key_for_path(path: &Path) -> String {
    let digest = Sha256::digest(path.to_string_lossy().as_bytes());
    let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    format!("{name}-{}.spektra.json", &hex[..16])
}

pub fn sidecar_key(image: &Path) -> String { key_for_path(&key_path(image)) }

pub fn identity(image: &Path) -> Value {
    let path = standardized(image).display().to_string();
    let mut v = json!({"path": path});
    if let Ok(md) = fs::metadata(image) {
        v["size"] = json!(md.len());
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            v["inode"] = json!(md.ino());
            v["volumeID"] = json!(md.dev());
        }
        #[cfg(windows)]
        if let Some((volume, file)) = windows_file_identity(image) {
            // Keep Windows IDs separate from the Mac/Unix integer fields.
            // Strings preserve all 128 bits through the JavaScript sidecar.
            v["windowsVolumeID"] = json!(volume);
            v["windowsFileID"] = json!(file);
        }
    }
    v
}

#[cfg(windows)]
fn windows_file_identity(image: &Path) -> Option<(String, String)> {
    use std::os::windows::fs::OpenOptionsExt;
    // Only attributes are requested, with read/write/delete sharing. Saving
    // an edit must not keep the photograph locked against a later rename.
    let file = fs::OpenOptions::new().access_mode(0x80).share_mode(7).open(image).ok()?;
    windows_attributes::identity(&file)
}

#[cfg(windows)]
pub(crate) mod windows_attributes {
    use std::{ffi::c_void, fs::File, ptr::null_mut};
    use std::os::windows::io::AsRawHandle;

    #[derive(Default)]
    #[repr(C)]
    struct FileIdInfo { volume: u64, id: [u8; 16] }
    #[derive(Default)]
    #[repr(C)]
    struct FileBasicInfo { creation: i64, access: i64, write: i64, change: i64, attributes: u32 }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetFileInformationByHandleEx(handle: *mut c_void, class: i32, data: *mut c_void, bytes: u32) -> i32;
        fn GetVolumeInformationByHandleW(handle: *mut c_void, label: *mut u16, label_len: u32,
            serial: *mut u32, component_len: *mut u32, flags: *mut u32, fs_name: *mut u16, fs_len: u32) -> i32;
    }

    pub(crate) fn identity(file: &File) -> Option<(String, String)> {
        let mut info = FileIdInfo::default();
        // FileIdInfo (18) returns the volume and all 128 file-ID bits.
        let ok = unsafe { GetFileInformationByHandleEx(file.as_raw_handle(), 18,
            (&mut info as *mut FileIdInfo).cast(), std::mem::size_of_val(&info) as u32) };
        if ok == 0 || info.id == [0; 16] { return None; }
        Some((format!("{:016x}", info.volume), info.id.iter().map(|b| format!("{b:02x}")).collect()))
    }

    pub(crate) fn change_time(file: &File) -> Option<i64> {
        let handle = file.as_raw_handle();
        let mut name = [0u16; 32];
        // Only NTFS and ReFS are known here to maintain ChangeTime independently
        // of a restored last-write time. Ask on this handle, including for shares.
        let ok = unsafe { GetVolumeInformationByHandleW(handle, null_mut(), 0, null_mut(), null_mut(),
            null_mut(), name.as_mut_ptr(), name.len() as u32) };
        let fs = String::from_utf16_lossy(&name[..name.iter().position(|v| *v == 0).unwrap_or(name.len())]);
        if ok == 0 || !(fs.eq_ignore_ascii_case("NTFS") || fs.eq_ignore_ascii_case("ReFS")) { return None; }
        let mut basic = FileBasicInfo::default();
        // FileBasicInfo (0) writes four LARGE_INTEGER timestamps and the attributes.
        let ok = unsafe { GetFileInformationByHandleEx(handle, 0,
            (&mut basic as *mut FileBasicInfo).cast(), std::mem::size_of_val(&basic) as u32) };
        (ok != 0 && basic.change > 0).then_some(basic.change)
    }
}

fn source_matches(a: &Value, b: &Value) -> bool {
    let keys = if b.get("windowsFileID").is_some() {
        ["windowsFileID", "windowsVolumeID", "size"]
    } else {
        ["inode", "volumeID", "size"]
    };
    keys.iter().all(|k| a.get(*k).is_some_and(|v| !v.is_null()) && a.get(*k) == b.get(*k))
}

fn read_sidecar(path: &Path) -> Result<Option<Value>, String> {
    let value = (if path.parent().and_then(Path::file_name)==Some(std::ffi::OsStr::new("Sidecars")) {read_edit_store(path)}else{read_store(path)}).map_err(|e| format!("Cannot read photo edits ({}): {e}", path.display()))?;
    if value.as_ref().is_some_and(|v| !v.is_object()) {
        return Err(format!("Invalid photo edit document: {}", path.display()));
    }
    Ok(value)
}

/// Write whole: a temporary beside the target, then a rename.
pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = target.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    static SERIAL: AtomicU64 = AtomicU64::new(0);
    let (tmp, mut file) = loop {
        let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
        let tmp = target.with_extension(format!("partial-{}-{serial}", std::process::id()));
        match fs::OpenOptions::new().write(true).create_new(true).open(&tmp) {
            Ok(file) => break (tmp, file),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("{}: {e}", target.display())),
        }
    };
    let write = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    let result = write.and_then(|_| fs::rename(&tmp, target));
    if result.is_err() { let _ = fs::remove_file(&tmp); }
    result.map_err(|e| format!("{}: {e}", target.display()))
}

pub struct SidecarStore {
    pub dir: PathBuf,
}

impl SidecarStore {
    pub fn path_for(&self, image: &Path) -> PathBuf {
        self.dir.join(sidecar_key(image))
    }

    /// The frame's sidecar, or `None` for a frame never edited. Recognises a
    /// moved file by its fingerprint and migrates a neighbour sidecar.
    pub fn load(&self, image: &Path) -> Result<Option<Value>, String> {
        let own = self.path_for(image);
        if let Some(v) = read_sidecar(&own)? {
            return Ok(Some(v));
        }
        // Moved or renamed: a sidecar whose remembered file is gone and whose
        // fingerprint is this file's.
        let wanted = identity(image);
        #[cfg(windows)]
        let canonical = key_path(image);
        let mut recovered: Option<(PathBuf, Value)> = None;
        #[cfg(windows)]
        {
            let legacy = self.dir.join(key_for_path(&standardized(image)));
            if legacy != own {
                if let Some(mut value) = read_sidecar(&legacy)? {
                    value["source"] = wanted.clone();
                    recovered = Some((legacy, value));
                }
            }
        }
        if cfg!(windows) || wanted.get("inode").is_some() {
            if let Ok(rd) = fs::read_dir(&self.dir) {
                for d in rd.filter_map(Result::ok) {
                    let p = d.path();
                    if recovered.as_ref().is_some_and(|(previous, _)| previous == &p) { continue; }
                    if !p.to_string_lossy().ends_with(".spektra.json") {
                        continue;
                    }
                    let Ok(Some(mut v)) = read_sidecar(&p) else { continue };
                    let Some(src) = v.get("source").cloned() else { continue };
                    let remembered = src.get("path").and_then(Value::as_str).unwrap_or("");
                    let prior = Path::new(remembered);
                    if remembered.is_empty() { continue; }
                    let moved = !prior.exists() && source_matches(&src, &wanted);
                    #[cfg(windows)]
                    let old_spelling = prior.file_name().zip(canonical.file_name()).is_some_and(|(a,b)|
                        a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()) && key_path(prior) == canonical;
                    #[cfg(not(windows))]
                    let old_spelling = false;
                    if moved || old_spelling {
                        if recovered.is_some() { return Err("Multiple earlier edit files match this photo; all have been preserved.".into()); }
                        v["source"] = wanted.clone();
                        recovered = Some((p, v));
                    }
                }
            }
        }
        if let Some((previous, v)) = recovered {
            self.save(image, &v)?;
            if previous != own { let _ = fs::remove_file(previous); }
            return Ok(Some(v));
        }
        // The old home, beside the photograph: moved into the store.
        let neighbours = [
            image.with_file_name(format!(
                "{}.spektra.json",
                image.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
            )),
            image.with_extension("spektra.json"),
        ];
        for n in neighbours {
            if let Some(mut v) = read_sidecar(&n)? {
                v["source"] = wanted.clone();
                self.save(image, &v)?;
                let _ = fs::remove_file(&n);
                return Ok(Some(v));
            }
        }
        Ok(None)
    }

    pub fn save(&self, image: &Path, sidecar: &Value) -> Result<PathBuf, String> {
        let mut v = sidecar.clone();
        v["source"] = identity(image);
        let target = self.path_for(image);
        read_sidecar(&target)?;
        write_edit_store(&target,v)?;
        Ok(target)
    }

    pub fn remove(&self, image: &Path) -> Result<(), String> {
        let p = self.path_for(image);
        if p.exists() {
            fs::remove_file(&p).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_and_sidecar_share_verified_assets_and_keep_last_good_edit() {
        let root=std::env::temp_dir().join(format!("spk-mask-assets-{}",std::process::id()));
        let side=root.join("Sidecars").join("photo.json");let history=root.join("History").join("photo.json");
        let value=json!({"parts":[{"raster":{"width":64,"height":32,"values":vec![9;2048]}}]});
        write_edit_store(&side,value.clone()).unwrap();
        write_edit_store(&history,json!([value.clone(),value.clone()])).unwrap();
        assert_eq!(fs::read_dir(root.join("MaskAssets")).unwrap().count(),1);
        assert_eq!(read_edit_store(&side).unwrap(),Some(value.clone()));
        assert_eq!(read_edit_store(&history).unwrap(),Some(json!([value.clone(),value])));
        let before=fs::read(&side).unwrap();
        assert!(write_edit_store(&side,json!({"raster":{"maskAsset":"invalid"}})).is_err());
        assert_eq!(fs::read(&side).unwrap(),before);
        fs::remove_dir_all(&root).unwrap();
    }
    #[test]
    fn large_selection_reuses_unchanged_blocks_and_verifies_every_block() {
        let root=std::env::temp_dir().join(format!("spk-mask-blocks-{}", std::process::id()));
        let side=root.join("Sidecars/one.json");
        let mut selection=json!({"raster":{"width":512,"height":512,"values":vec![128u8;512*512]}});
        write_edit_store(&side,selection.clone()).unwrap();
        let original=read_store(&side).unwrap().unwrap();
        let blocks=original["raster"]["maskAssetBlocks"].as_array().unwrap();
        assert!(blocks.len()>2);
        selection["raster"]["values"][200]=json!(129);
        write_edit_store(&side,selection.clone()).unwrap();
        let next=read_store(&side).unwrap().unwrap();
        let changed=next["raster"]["maskAssetBlocks"].as_array().unwrap();
        assert_ne!(blocks[0],changed[0]);
        assert_eq!(&blocks[1..],&changed[1..]);
        assert_eq!(read_edit_store(&side).unwrap(),Some(selection));
        fs::write(root.join("MaskAssets").join(changed[1].as_str().unwrap()),b"damaged").unwrap();
        assert!(read_edit_store(&side).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn store_missing_is_empty_but_damaged_or_unreadable_is_an_error() {
        let root = std::env::temp_dir().join(format!("spk-look-store-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let file = root.join("looks.json");
        assert_eq!(read_store(&root.join("missing.json")).unwrap(), None);
        fs::write(&file, br#"{"version":1,"presets":[]}"#).unwrap();
        assert_eq!(read_store(&file).unwrap(), Some(json!({"version":1,"presets":[]})));
        fs::write(&file, b"{damaged").unwrap();
        assert!(read_store(&file).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"{damaged");
        assert!(read_store(&root).is_err());
        fs::remove_file(&file).unwrap();
        fs::remove_dir(&root).unwrap();
    }

    #[test]
    fn key_is_name_and_sixteen_hex() {
        // Use an absolute native path: a POSIX root on Windows inherits the
        // current drive, and PathBuf serializes it with backslashes.
        #[cfg(windows)]
        let (input, expected) = (r"C:\photos\a\..\b\DSC_0001.NEF", r"C:\photos\b\DSC_0001.NEF");
        #[cfg(not(windows))]
        let (input, expected) = ("/photos/a/../b/DSC_0001.NEF", "/photos/b/DSC_0001.NEF");
        let k = sidecar_key(Path::new(input));
        assert!(k.starts_with("DSC_0001.NEF-"));
        assert!(k.ends_with(".spektra.json"));
        let hex = &k["DSC_0001.NEF-".len()..k.len() - ".spektra.json".len()];
        assert_eq!(hex.len(), 16);
        // `..` resolved: the same key as the standardized path.
        assert_eq!(k, sidecar_key(Path::new(expected)));
        // Hash the explicit expected path, independently of standardized().
        let d = Sha256::digest(expected.as_bytes());
        let want: String = d.iter().take(8).map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, want);
    }

    #[test]
    fn rejected_replace_cleans_only_its_own_temporary_file() {
        let root = std::env::temp_dir().join(format!("spk-write-failure-{}", std::process::id()));
        let target = root.join("record.json");
        fs::create_dir_all(&target).unwrap();
        assert!(write_atomic(&target, b"new settings").is_err());
        assert!(target.is_dir());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn case_aliases_share_edits_including_legacy_spelling() {
        let root = std::env::temp_dir().join(format!("spk-case-edit-{}", std::process::id()));
        let store = SidecarStore { dir: root.join("Sidecars") };
        fs::create_dir_all(&store.dir).unwrap();
        let image = root.join("MixedCase.png");
        let alias = root.join("mixedcase.png");
        fs::write(&image, b"owned").unwrap();
        let digest = Sha256::digest(standardized(&alias).to_string_lossy().as_bytes());
        let legacy = store.dir.join(format!("mixedcase.png-{}.spektra.json", &format!("{digest:x}")[..16]));
        fs::write(&legacy, json!({"source": identity(&alias), "exposure": 0.75}).to_string()).unwrap();
        assert_eq!(store.load(&image).unwrap().unwrap()["exposure"], 0.75);
        assert_eq!(store.path_for(&alias), store.path_for(&image));
        store.save(&alias, &json!({"exposure": -0.5})).unwrap();
        assert_eq!(store.load(&image).unwrap().unwrap()["exposure"], -0.5);
        assert_eq!(fs::read_dir(&store.dir).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn save_load_and_neighbour_migration() {
        let root = std::env::temp_dir().join(format!("spk-sidecar-test-{}", std::process::id()));
        let photos = root.join("photos");
        fs::create_dir_all(&photos).unwrap();
        let img = photos.join("x.tif");
        fs::write(&img, b"not really a tiff").unwrap();
        let store = SidecarStore { dir: root.join("Sidecars") };
        assert!(store.load(&img).unwrap().is_none());
        // A neighbour sidecar is migrated into the store.
        fs::write(photos.join("x.tif.spektra.json"), br#"{"schemaVersion":3,"params":{}}"#).unwrap();
        let v = store.load(&img).unwrap().unwrap();
        assert_eq!(v["schemaVersion"], 3);
        assert!(!photos.join("x.tif.spektra.json").exists());
        assert!(store.path_for(&img).exists());
        // Moved: same inode, old path gone.
        let moved = photos.join("y.tif");
        fs::rename(&img, &moved).unwrap();
        #[cfg(any(unix, windows))]
        {
            let v = store.load(&moved).unwrap().unwrap();
            assert_eq!(v["schemaVersion"], 3);
            assert!(store.path_for(&moved).exists());
            assert!(!store.path_for(&img).exists());
            assert_eq!(v["source"]["path"], standardized(&moved).display().to_string());
        }
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn identical_copy_does_not_inherit_moved_edits() {
        let root = std::env::temp_dir().join(format!("spk-file-id-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let original = root.join("原片.tif");
        let copy = root.join("副本.tif");
        fs::write(&original, b"same image bytes").unwrap();
        let store = SidecarStore { dir: root.join("Sidecars") };
        store.save(&original, &json!({"schemaVersion":3,"params":{"exposure":2}})).unwrap();
        fs::copy(&original, &copy).unwrap();
        let first = identity(&original);
        let second = identity(&copy);
        assert!(!source_matches(&first, &second));
        fs::remove_file(&original).unwrap();
        assert!(store.load(&copy).unwrap().is_none());
        assert!(store.path_for(&original).exists());
        let moved = root.join("移动后.tif");
        store.save(&copy, &json!({"schemaVersion":3,"params":{"exposure":-1}})).unwrap();
        fs::rename(&copy, &moved).unwrap();
        assert_eq!(store.load(&moved).unwrap().unwrap()["params"]["exposure"], -1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn identity_requires_volume_file_and_size() {
        let original = json!({"windowsFileID":"001122", "windowsVolumeID":"aabb", "size":42});
        assert!(source_matches(&original, &original));
        for changed in [
            json!({"windowsFileID":"001122", "windowsVolumeID":"ccdd", "size":42}),
            json!({"windowsFileID":"001122", "windowsVolumeID":"aabb", "size":43}),
            json!({"windowsFileID":"different", "windowsVolumeID":"aabb", "size":42}),
            json!({"size":42}),
            json!({"inode":null,"volumeID":null,"size":42}),
        ] {
            assert!(!source_matches(&original, &changed));
        }
    }

    #[test]
    fn nested_photos_are_included_and_hidden_folders_skipped() {
        let root = std::env::temp_dir().join(format!("spk-nested-test-{}", std::process::id()));
        fs::create_dir_all(root.join("nested/deeper")).unwrap();
        fs::create_dir_all(root.join(".hidden")).unwrap();
        for p in ["A.ARW", "nested/B.NEF", "nested/deeper/C.JPG", ".hidden/no.png", "nested/no.txt"] {
            fs::write(root.join(p), b"fixture").unwrap();
        }
        let names: Vec<_> = list_images(&root).unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(names, vec!["A.ARW", "B.NEF", "C.JPG"]);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn image_filter() {
        assert!(is_image(Path::new("a/B.NEF")));
        assert!(is_image(Path::new("a/b.tiff")));
        assert!(!is_image(Path::new("a/b.xmp")));
        assert!(!is_image(Path::new("a/b.spektra.json")));
    }
}
