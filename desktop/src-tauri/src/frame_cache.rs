//! Bounded persistent display pictures. These bytes are NEVER decoded engine
//! input, negative-cache data, export input, or neutral-picker samples.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs::{self, File, FileTimes, OpenOptions};
use std::io::{Read, Write, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_IMAGE: usize = 512 * 1024 * 1024;
const MAX_HEADER: usize = 1024 * 1024;
const DEFAULT_CAP: u64 = 16 * 1024 * 1024 * 1024;
const MAX_CAP: u64 = 64 * 1024 * 1024 * 1024;
const CUSTOM_SUBDIR: &str = "SpektraLab-Frames-v1";
static SERIAL: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Serialize, Deserialize)]
struct Preferences {
    folder: Option<PathBuf>,
    cap_bytes: u64,
}

pub struct FrameCache {
    default_dir: PathBuf,
    preferences_path: PathBuf,
    // Hold this across disk I/O so a switch never races with a cache write.
    preferences: Mutex<Preferences>,
}

struct CacheDirectory {
    dir: PathBuf,
    custom: bool,
}

fn read_settings(path: &Path, limit: u64) -> Option<Vec<u8>> {
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && plain(&m) && m.len() <= limit) {
        return None;
    }
    fs::read(path).ok()
}

impl FrameCache {
    pub fn new(default_dir: PathBuf, preferences_path: PathBuf) -> Self {
        let preferences = read_settings(&preferences_path, MAX_HEADER as u64)
            .and_then(|bytes| serde_json::from_slice::<Preferences>(&bytes).ok())
            .filter(|p| p.cap_bytes <= MAX_CAP && p.folder.as_ref().map_or(true, |folder| folder.is_absolute()))
            .unwrap_or_else(|| Preferences {
                folder: None,
                cap_bytes: read_settings(&default_dir.join("settings.json"), 4096)
                    .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                    .and_then(|v| v["cap_bytes"].as_u64())
                    .filter(|cap| *cap <= MAX_CAP)
                    .unwrap_or(DEFAULT_CAP),
            });
        Self { default_dir, preferences_path, preferences: Mutex::new(preferences) }
    }

    fn directory(&self, preferences: &Preferences) -> CacheDirectory {
        match &preferences.folder {
            Some(folder) => CacheDirectory { dir: folder.join(CUSTOM_SUBDIR), custom: true },
            None => CacheDirectory { dir: self.default_dir.clone(), custom: false },
        }
    }

    fn save_preferences(&self, preferences: &Preferences) -> Result<(), String> {
        let parent = self.preferences_path.parent().ok_or("Cache preferences have no parent directory")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let bytes = serde_json::to_vec(preferences).map_err(|e| e.to_string())?;
        atomic(&self.preferences_path, &bytes, &[])
    }

    pub fn set_directory(&self, folder: Option<PathBuf>) -> Result<(), String> {
        let mut preferences = self.preferences.lock().map_err(|e| e.to_string())?;
        if folder.as_ref().is_some_and(|path| !path.is_absolute()) {
            return Err("Choose an absolute cache folder".into());
        }
        let next = Preferences { folder, cap_bytes: preferences.cap_bytes };
        let directory = self.directory(&next);
        directory.prepare()?;
        // Verify the new directory before persisting the choice.
        let probe = temporary_path(&directory.dir);
        let file = OpenOptions::new().write(true).create_new(true).open(&probe).map_err(|e| e.to_string())?;
        drop(file);
        fs::remove_file(probe).map_err(|e| e.to_string())?;
        directory.trim(next.cap_bytes)?;
        self.save_preferences(&next)?;
        *preferences = next;
        Ok(())
    }

    pub fn status(&self) -> Result<Value, String> {
        let preferences = self.preferences.lock().map_err(|e| e.to_string())?;
        let directory = self.directory(&preferences);
        let entries = directory.entries();
        let (bytes, count) = entries.as_ref().map_or((0, 0), |items| {
            (items.iter().map(|entry| entry.1).sum::<u64>(), items.len())
        });
        Ok(json!({
            "cap_bytes": preferences.cap_bytes, "bytes": bytes, "entries": count,
            "max_entry_bytes": MAX_IMAGE, "path": directory.dir, "custom": directory.custom,
            "error": entries.err()
        }))
    }

    pub fn configure(&self, cap_bytes: u64) -> Result<(), String> {
        if cap_bytes > MAX_CAP { return Err("Cache limit must be between 0 and 64 GiB".into()); }
        let mut preferences = self.preferences.lock().map_err(|e| e.to_string())?;
        let next = Preferences { cap_bytes, ..preferences.clone() };
        self.directory(&next).trim(cap_bytes)?;
        self.save_preferences(&next)?;
        *preferences = next;
        Ok(())
    }

    pub fn clear(&self) -> Result<(), String> {
        let preferences = self.preferences.lock().map_err(|e| e.to_string())?;
        self.directory(&preferences).trim(0)
    }

    pub fn store(&self, key: &str, metadata: &Value, payload: &[u8]) -> Result<bool, String> {
        let preferences = self.preferences.lock().map_err(|e| e.to_string())?;
        self.directory(&preferences).store(key, metadata, payload, preferences.cap_bytes)
    }

    pub fn region(&self, key: &str, bounds: [f64;4]) -> Result<Option<(Value,Vec<u8>)>,String> {
        let preferences=self.preferences.lock().map_err(|e|e.to_string())?;
        self.directory(&preferences).region(key,bounds,preferences.cap_bytes)
    }

    pub fn load(&self, key: &str) -> Result<Option<(Value, Vec<u8>)>, String> {
        let preferences = self.preferences.lock().map_err(|e| e.to_string())?;
        self.directory(&preferences).load(key, preferences.cap_bytes)
    }
}

fn temporary_path(dir: &Path) -> PathBuf {
    dir.join(format!(".frame-{}-{}.partial", std::process::id(), SERIAL.fetch_add(1, Ordering::Relaxed)))
}

fn atomic(path: &Path, header: &[u8], payload: &[u8]) -> Result<(), String> {
    let temp = temporary_path(path.parent().ok_or("Cache file has no parent directory")?);
    let mut file = OpenOptions::new().write(true).create_new(true).open(&temp).map_err(|e| e.to_string())?;
    let written = file.write_all(header).and_then(|_| file.write_all(payload)).and_then(|_| file.sync_all());
    drop(file);
    let result = written.and_then(|_| fs::rename(&temp, path));
    if result.is_err() { let _ = fs::remove_file(temp); }
    result.map_err(|e| e.to_string())
}

fn plain(md: &fs::Metadata) -> bool {
    if md.file_type().is_symlink() { return false; }
    #[cfg(windows)]
    { use std::os::windows::fs::MetadataExt; if md.file_attributes() & 0x400 != 0 { return false; } }
    true
}
fn owned(name: &str) -> bool {
    name.len()==69 && name.ends_with(".spfc") && name.as_bytes()[..64].iter().all(|b| b.is_ascii_hexdigit())
}
fn digest(data: &[u8]) -> String { format!("{:x}", Sha256::digest(data)) }
fn ticks(time: SystemTime) -> String { time.duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos().to_string() }

#[cfg(windows)]
fn file_revision(file: &File, _metadata: &fs::Metadata) -> std::io::Result<Value> {
    use crate::files::windows_attributes::{change_time, identity};
    if let (Some(change), Some(id)) = (change_time(file), identity(file)) {
        return Ok(json!({"id":id, "change":change}));
    }
    // This key is requested on interactive edits too. On an unsupported
    // volume a cache miss is preferable to hashing an entire RAW per edit.
    Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "No reliable source revision on this volume"))
}

#[cfg(unix)]
fn file_revision(_file: &File, metadata: &fs::Metadata) -> std::io::Result<Value> {
    use std::os::unix::fs::MetadataExt;
    Ok(json!({"volume":metadata.dev(), "inode":metadata.ino(),
              "change":[metadata.ctime(), metadata.ctime_nsec()]}))
}

fn source_identity(path: &Path) -> Result<Value, String> {
    #[cfg(windows)]
    let file = {
        use std::os::windows::fs::OpenOptionsExt;
        OpenOptions::new().access_mode(0x80).share_mode(7).open(path)
    };
    #[cfg(unix)]
    let file = File::open(path);
    let file = file.map_err(|e| e.to_string())?;
    let md = file.metadata().map_err(|e| e.to_string())?;
    if !md.is_file() { return Err("Cache source is not a file".into()); }
    let revision = file_revision(&file, &md).map_err(|e| e.to_string())?;
    Ok(json!({"path":crate::files::standardized(path), "size":md.len(),
        "modified":ticks(md.modified().map_err(|e| e.to_string())?), "revision":revision}))
}

/// Keys include current filesystem identity, never a stale frontend stat.
pub fn key(descriptor: &Value, engine: &str) -> Result<String,String> {
    let sources=descriptor["sources"].as_array().ok_or("Cache sources are missing")?;
    if sources.is_empty() || sources.len()>3 || engine.is_empty() { return Err("Invalid cache identity".into()); }
    if !matches!(descriptor["kind"].as_str(),Some("print"|"original")) { return Err("Invalid cache kind".into()); }
    let mut identities=Vec::new();
    for source in sources {
        let path=PathBuf::from(source.as_str().ok_or("Invalid cache source")?);
        if !path.is_absolute() { return Err("Cache sources must be absolute".into()); }
        let original = crate::library::resolve_variant(&path)?;
        if original != path {
            identities.push(json!({"variant_source":source_identity(&original)?}));
        }
        identities.push(source_identity(&path)?);
    }
    // Hash the full configuration as a stream. A large set of masks changes the
    // identity without increasing the size of an on-disk cache header.
    let mut hash=Sha256::new();
    serde_json::to_writer(&mut hash,&json!({"schema":3,"engine":engine,"sources":identities,
        "kind":descriptor["kind"],"configuration":descriptor["configuration"]})).map_err(|e|e.to_string())?;
    Ok(format!("{:x}",hash.finalize()))
}

fn valid_image(header: &Value, bytes: usize) -> bool {
    let image=&header["image"];
    let Some(w)=image["width"].as_u64() else{return false};
    let Some(h)=image["height"].as_u64() else{return false};
    let bpp=match image["format"].as_str(){Some("rgba8")=>4,Some("rgba16")=>8,_=>return false};
    w>0&&h>0&&w<=16384&&h<=16384&&w*h*bpp==bytes as u64&&bytes<=MAX_IMAGE
        &&matches!(image["colorSpace"].as_str(),Some("sRGB"|"Display P3"))
}

impl CacheDirectory {
    fn prepare(&self) -> Result<(),String> {
        if self.custom {
            let parent = self.dir.parent().ok_or("Cache folder has no parent directory")?;
            let metadata = fs::symlink_metadata(parent).map_err(|e| e.to_string())?;
            if !metadata.is_dir() || !plain(&metadata) { return Err("Choose an existing cache folder".into()); }
        }
        match fs::symlink_metadata(&self.dir) {
            Ok(metadata) if metadata.is_dir() && plain(&metadata) => Ok(()),
            Ok(_) => Err("Cache root must be a plain directory".into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let result = if self.custom { fs::create_dir(&self.dir) } else { fs::create_dir_all(&self.dir) };
                result.map_err(|e| e.to_string())
            }
            Err(e) => Err(e.to_string()),
        }
    }
    fn entries(&self)->Result<Vec<(PathBuf,u64,SystemTime)>,String>{
        self.prepare()?;let mut items=Vec::new();
        for e in fs::read_dir(&self.dir).map_err(|e|e.to_string())? {
            let e=e.map_err(|e|e.to_string())?;
            if !owned(&e.file_name().to_string_lossy()){continue;}
            let md=fs::symlink_metadata(e.path()).map_err(|e|e.to_string())?;
            if md.is_file()&&plain(&md){items.push((e.path(),md.len(),md.modified().unwrap_or(UNIX_EPOCH)));}
        }Ok(items)
    }
    fn trim(&self,cap:u64)->Result<(),String>{
        let mut items=self.entries()?;items.sort_by_key(|i|i.2);
        let mut bytes: u64=items.iter().map(|i|i.1).sum();
        for (path,size,_) in items { if bytes<=cap {break;} fs::remove_file(path).map_err(|e|e.to_string())?;bytes=bytes.saturating_sub(size); }
        Ok(())
    }
    fn store(&self,key:&str,metadata:&Value,payload:&[u8],cap:u64)->Result<bool,String>{
        if key.len()!=64||!key.bytes().all(|b|b.is_ascii_hexdigit()){return Err("Invalid cache key".into());}
        if cap == 0 || !valid_image(metadata,payload.len()){return Ok(false);}
        self.prepare()?;
        let row=metadata["image"]["width"].as_u64().unwrap() as usize * if metadata["image"]["format"]=="rgba16" {8} else {4};
        let stripes:Vec<String>=payload.chunks(row*128).map(digest).collect();
        let h=serde_json::to_vec(&json!({"version":2,"key":key,"checksum":digest(payload),"stripe_rows":128,"stripes":stripes,"metadata":metadata})).map_err(|e|e.to_string())?;
        if h.len()>MAX_HEADER || payload.len()as u64+h.len()as u64+12>cap{return Ok(false);}
        let mut head=Vec::with_capacity(h.len()+12);head.extend_from_slice(b"SPFC");head.extend_from_slice(&(h.len()as u32).to_le_bytes());
        head.extend_from_slice(&(payload.len()as u32).to_le_bytes());head.extend_from_slice(&h);
        let path=self.dir.join(format!("{key}.spfc"));
        if fs::symlink_metadata(&path).is_ok_and(|md|!plain(&md)){return Err("Cache entry is not a plain file".into());}
        atomic(&path,&head,payload)?;self.trim(cap)?;Ok(true)
    }
    // Read only intersecting, independently authenticated scanline tiles.
    // No full-frame allocation is needed to revisit a zoomed photograph.
    fn region(&self,key:&str,bounds:[f64;4],cap:u64)->Result<Option<(Value,Vec<u8>)>,String>{
        if key.len()!=64 || !key.bytes().all(|b|b.is_ascii_hexdigit()) || bounds.iter().any(|v|!v.is_finite()) {return Err("Invalid detail request".into());}
        if cap==0{return Ok(None)}
        self.prepare()?; let path=self.dir.join(format!("{key}.spfc"));
        let Ok(md)=fs::symlink_metadata(&path)else{return Ok(None)};
        if !md.is_file()||!plain(&md){return Ok(None)}
        let read=(||->Result<Option<(Value,Vec<u8>)>,String>{
            let mut f=OpenOptions::new().read(true).write(true).open(&path).map_err(|e|e.to_string())?;
            let mut prefix=[0;12];f.read_exact(&mut prefix).map_err(|e|e.to_string())?;
            let hl=u32::from_le_bytes(prefix[4..8].try_into().unwrap())as usize;
            let bytes=u32::from_le_bytes(prefix[8..12].try_into().unwrap())as usize;
            if &prefix[..4]!=b"SPFC"||hl>MAX_HEADER||bytes>MAX_IMAGE||md.len()!=(12+hl+bytes)as u64{return Err("Detail bounds".into())}
            let mut raw=vec![0;hl];f.read_exact(&mut raw).map_err(|e|e.to_string())?;
            let h:Value=serde_json::from_slice(&raw).map_err(|e|e.to_string())?;
            if h["version"]==1{return Ok(None)} // Old previews remain readable by load().
            if h["version"]!=2||h["key"]!=key||h["stripe_rows"]!=128||!valid_image(&h["metadata"],bytes){return Err("Detail schema".into())}
            let iw=h["metadata"]["image"]["width"].as_u64().unwrap()as usize;
            let ih=h["metadata"]["image"]["height"].as_u64().unwrap()as usize;
            let bpp=if h["metadata"]["image"]["format"]=="rgba16"{8}else{4};
            let x=(bounds[0].clamp(0.,1.)*iw as f64).floor()as usize;
            let y=(bounds[1].clamp(0.,1.)*ih as f64).floor()as usize;
            let right=(bounds[2].clamp(0.,1.)*iw as f64).ceil()as usize;
            let bottom=(bounds[3].clamp(0.,1.)*ih as f64).ceil()as usize;
            if right<=x||bottom<=y{return Ok(None)}
            let w=right-x;let height=bottom-y;
            if w*height*bpp>128*1024*1024{return Ok(None)}
            let hashes=h["stripes"].as_array().ok_or("Missing detail checksums")?;
            if hashes.len()!=ih.div_ceil(128){return Err("Detail checksum count".into())}
            let row=iw*bpp;let mut out=vec![0;w*height*bpp];
            for tile in y/128..=(bottom-1)/128 {
                let start=tile*128;let end=(start+128).min(ih);
                f.seek(SeekFrom::Start((12+hl+start*row)as u64)).map_err(|e|e.to_string())?;
                let mut data=vec![0;(end-start)*row];f.read_exact(&mut data).map_err(|e|e.to_string())?;
                if hashes[tile].as_str()!=Some(digest(&data).as_str()){return Err("Detail checksum".into())}
                for sy in start.max(y)..end.min(bottom) {let src=(sy-start)*row+x*bpp;let dest=(sy-y)*w*bpp;out[dest..dest+w*bpp].copy_from_slice(&data[src..src+w*bpp]);}
            }
            let mut meta=h["metadata"].clone();meta["image"]["width"]=json!(w);meta["image"]["height"]=json!(height);
            meta["region"]=json!([x as f64/iw as f64,y as f64/ih as f64,w as f64/iw as f64,height as f64/ih as f64]);
            let _=f.set_times(FileTimes::new().set_modified(SystemTime::now()));
            Ok(Some((meta,out)))
        })();
        match read{Ok(v)=>Ok(v),Err(_)=>{let _=fs::remove_file(path);Ok(None)}}
    }
    fn load(&self,key:&str,cap:u64)->Result<Option<(Value,Vec<u8>)>,String>{
        if key.len()!=64||!key.bytes().all(|b|b.is_ascii_hexdigit()){return Err("Invalid cache key".into());}
        if cap == 0 {return Ok(None);}
        self.prepare()?;
        let path=self.dir.join(format!("{key}.spfc"));
        let Ok(md)=fs::symlink_metadata(&path)else{return Ok(None)};
        if !md.is_file()||!plain(&md){return Ok(None);}
        let result=(||{
            if md.len()>MAX_IMAGE as u64+MAX_HEADER as u64+12{return Err("Oversize cache".to_string());}
            let mut f=OpenOptions::new().read(true).write(true).open(&path).map_err(|e|e.to_string())?;let mut head=[0u8;12];f.read_exact(&mut head).map_err(|e|e.to_string())?;
            if &head[..4]!=b"SPFC"{return Err("Cache magic".into());}
            let h=u32::from_le_bytes(head[4..8].try_into().unwrap())as usize;let p=u32::from_le_bytes(head[8..12].try_into().unwrap())as usize;
            if h>MAX_HEADER||p>MAX_IMAGE||md.len()!=(12+h+p)as u64{return Err("Cache bounds".into());}
            let mut header=vec![0;h];f.read_exact(&mut header).map_err(|e|e.to_string())?;
            let header:Value=serde_json::from_slice(&header).map_err(|e|e.to_string())?;
            if !matches!(header["version"].as_u64(),Some(1|2))||header["key"]!=key||!valid_image(&header["metadata"],p){return Err("Cache schema".into());}
            let mut payload=vec![0;p];f.read_exact(&mut payload).map_err(|e|e.to_string())?;
            if header["checksum"].as_str()!=Some(digest(&payload).as_str()){return Err("Cache checksum".into());}
            let _=f.set_times(FileTimes::new().set_modified(SystemTime::now()));
            Ok((header["metadata"].clone(),payload))
        })();
        match result{Ok(v)=>Ok(Some(v)),Err(_)=>{let _=fs::remove_file(path);Ok(None)}}
    }
}

/// Fingerprint actual native code and every staged resource. The caller caches
/// this once per application launch; a new build cannot reuse old image data.
pub fn engine_fingerprint(program:&Path,resources:&Path)->Result<String,String>{
    fn walk(root:&Path,files:&mut Vec<PathBuf>)->Result<(),String>{
        for e in fs::read_dir(root).map_err(|e|e.to_string())?{
            let e=e.map_err(|e|e.to_string())?;let md=fs::symlink_metadata(e.path()).map_err(|e|e.to_string())?;
            if !plain(&md){return Err("Reparse resources cannot be fingerprinted".into());}
            if md.is_dir(){walk(&e.path(),files)?;}else if md.is_file(){files.push(e.path());}
        }Ok(())
    }
    let mut files=vec![program.to_path_buf()];walk(resources,&mut files)?;files.sort();
    let mut hash=Sha256::new();let mut chunk=[0u8;65536];
    for path in files {hash.update(path.to_string_lossy().as_bytes());let mut f=File::open(path).map_err(|e|e.to_string())?;
        loop{let n=f.read(&mut chunk).map_err(|e|e.to_string())?;if n==0{break;}hash.update(&chunk[..n]);}}
    Ok(format!("{:x}",hash.finalize()))
}

#[cfg(test)]mod tests{
    use super::*;
    #[test]
    fn in_place_edits_invalidate_each_source_even_with_preserved_mtime() {
        let root = std::env::temp_dir().join(format!("spk-cache-revision-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let original = root.join("original.tif");
        let other = root.join("other.tif");
        let variant = root.join("copy.spkvariant");
        fs::write(&original, b"red").unwrap();
        fs::write(&other, b"sky").unwrap();
        fs::write(&variant, json!({"kind":"spektralab-variant","version":1,"source":original}).to_string()).unwrap();
        let sources = [json!([original]), json!([variant]), json!([other, original])];
        let keys = || sources.iter().map(|paths| {
            key(&json!({"kind":"print","sources":paths,"configuration":{}}), "engine").unwrap()
        }).collect::<Vec<_>>();
        let before = keys();
        let modified = fs::metadata(&original).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let mut file = OpenOptions::new().write(true).open(&original).unwrap();
        file.write_all(b"ice").unwrap();
        file.set_modified(modified).unwrap();
        drop(file);
        let after = keys();
        assert_eq!(modified, fs::metadata(&original).unwrap().modified().unwrap());
        assert!(before.iter().zip(&after).all(|(a,b)| a != b));
        assert_eq!(after, keys());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]fn detail_tiles_are_exact_bounded_and_independently_verified(){
        let root=std::env::temp_dir().join(format!("spk-cache-detail-{}",std::process::id()));fs::create_dir_all(&root).unwrap();
        let cache=FrameCache::new(root.join("frames"),root.join("settings.json"));
        let key=digest(b"detail");let image=json!({"image":{"width":32,"height":400,"format":"rgba16","colorSpace":"Display P3"}});
        let pixels:Vec<u8>=(0..32*400*8).map(|i|(i%251)as u8).collect();assert!(cache.store(&key,&image,&pixels).unwrap());
        let (meta,region)=cache.region(&key,[0.25,0.3,0.75,0.7]).unwrap().unwrap();
        assert_eq!(meta["image"]["width"],16);assert_eq!(meta["image"]["height"],160);
        for row in 0..160 {assert_eq!(&region[row*16*8..(row+1)*16*8],&pixels[((row+120)*32+8)*8..((row+120)*32+24)*8]);}
        let path=root.join("frames").join(format!("{key}.spfc"));let mut raw=fs::read(&path).unwrap();
        // Damage a tile outside the visible region. Reading the first tile
        // succeeds; reading the damaged tile rejects and evicts the entry.
        *raw.last_mut().unwrap()^=1;fs::write(&path,raw).unwrap();
        assert!(cache.region(&key,[0.,0.,1.,0.1]).unwrap().is_some());
        assert!(cache.region(&key,[0.,0.9,1.,1.]).unwrap().is_none());assert!(!path.exists());
        assert!(cache.region(&key,[f64::NAN,0.,1.,1.]).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]fn persistence_eviction_corruption_and_source_identity(){
        let root=std::env::temp_dir().join(format!("spk-cache-test-{}-{}",std::process::id(),SERIAL.fetch_add(1,Ordering::Relaxed)));
        fs::create_dir_all(&root).unwrap();
        let dir = root.join("cache");
        let settings = root.join("preferences.json");
        let cache = FrameCache::new(dir.clone(), settings.clone());
        let source=root.join("source.raw");fs::write(&source,b"source").unwrap();
        let d=json!({"kind":"print","sources":[source],"configuration":{"film":"a","display":"srgb"}});
        let a=key(&d,"engine-a").unwrap();assert_ne!(a,key(&d,"engine-b").unwrap());
        let metadata=json!({"image":{"width":2,"height":2,"format":"rgba16","colorSpace":"sRGB"},"geometry":{"rotation":0}});
        assert!(cache.store(&a,&metadata,&[17;32]).unwrap());
        let reopened = FrameCache::new(dir.clone(), settings);
        assert_eq!(reopened.load(&a).unwrap().unwrap(),(metadata.clone(),vec![17;32]));
        fs::write(dir.join("unrelated.txt"),b"keep").unwrap();
        fs::write(&source,b"source changed").unwrap();assert_ne!(a,key(&d,"engine-a").unwrap());
        fs::write(dir.join(format!("{a}.spfc")),b"SPFC\xff\xff\xff\xff\xff\xff\xff\xff").unwrap();
        assert!(cache.load(&a).unwrap().is_none());assert!(!dir.join(format!("{a}.spfc")).exists());
        cache.configure(600).unwrap();
        for i in 0..8{let k=digest(&[i]);cache.store(&k,&metadata,&[i;32]).unwrap();}
        assert!(cache.status().unwrap()["bytes"].as_u64().unwrap()<=600);
        cache.clear().unwrap();assert_eq!(cache.status().unwrap()["entries"],0);
        assert_eq!(fs::read(dir.join("unrelated.txt")).unwrap(),b"keep");
        cache.configure(0).unwrap();assert!(!cache.store(&a,&metadata,&[1;32]).unwrap());
        assert!(cache.load("../escape").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn directory_choice_preserves_the_limit_and_can_recover_from_a_missing_drive() {
        let root = std::env::temp_dir().join(format!(
            "spk-cache-location-{}-{}", std::process::id(), SERIAL.fetch_add(1, Ordering::Relaxed)
        ));
        let default_dir = root.join("default");
        let custom_folder = root.join("照片缓存");
        let settings = root.join("data").join("display-cache.json");
        fs::create_dir_all(&default_dir).unwrap();
        fs::write(default_dir.join("settings.json"), br#"{"cap_bytes":4096}"#).unwrap();
        fs::create_dir(&custom_folder).unwrap();
        fs::write(custom_folder.join("original.raw"), b"keep").unwrap();

        let cache = FrameCache::new(default_dir.clone(), settings.clone());
        let key = digest(b"frame");
        let image = json!({"image":{"width":2,"height":2,"format":"rgba8","colorSpace":"sRGB"}});
        assert!(cache.store(&key, &image, &[1; 16]).unwrap());
        assert!(cache.set_directory(Some(root.join("missing"))).is_err());
        assert!(cache.set_directory(Some(PathBuf::from("relative"))).is_err());
        assert!(!settings.exists());
        assert_eq!(cache.status().unwrap()["path"], json!(default_dir));

        cache.set_directory(Some(custom_folder.clone())).unwrap();
        assert!(cache.load(&key).unwrap().is_none());
        assert!(cache.store(&key, &image, &[2; 16]).unwrap());
        let reopened = FrameCache::new(default_dir.clone(), settings.clone());
        let status = reopened.status().unwrap();
        assert_eq!(status["path"], json!(custom_folder.join(CUSTOM_SUBDIR)));
        assert_eq!(status["cap_bytes"], 4096);
        assert_eq!(status["custom"], true);
        assert_eq!(reopened.load(&key).unwrap().unwrap().1, vec![2; 16]);
        assert!(default_dir.join(format!("{key}.spfc")).exists());
        assert_eq!(fs::read(custom_folder.join("original.raw")).unwrap(), b"keep");

        fs::rename(&custom_folder, root.join("disconnected")).unwrap();
        let reopened = FrameCache::new(default_dir.clone(), settings.clone());
        let status = reopened.status().unwrap();
        assert_eq!(status["path"], json!(custom_folder.join(CUSTOM_SUBDIR)));
        assert!(status["error"].is_string());
        assert!(reopened.store(&key, &image, &[3; 16]).is_err());
        assert!(!custom_folder.exists());
        reopened.set_directory(None).unwrap();
        assert_eq!(reopened.load(&key).unwrap().unwrap().1, vec![1; 16]);
        let restored = FrameCache::new(default_dir.clone(), settings).status().unwrap();
        assert_eq!(restored["path"], json!(default_dir));
        assert_eq!(restored["cap_bytes"], 4096);
        assert_eq!(restored["custom"], false);
        fs::remove_dir_all(root).unwrap();
    }
}
