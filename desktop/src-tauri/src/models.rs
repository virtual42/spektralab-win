//! Optional CPU mask weights. Only an explicit install operation contacts a pinned source.
mod transfer;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap}, fs::{self, File, OpenOptions}, io, path::{Path, PathBuf},
    sync::{atomic::{AtomicU8, Ordering}, Arc, Mutex, OnceLock}, time::{Duration, Instant},
};
use tauri::ipc::JavaScriptChannelId;

#[derive(Deserialize)]
struct Model {
    file: String, path: String, source: String, bytes: u64, sha256: String,
    #[serde(rename="regionalSource")]
    regional: Option<String>,
}
#[derive(Deserialize)]
struct Catalog { models: Vec<Model>, groups: BTreeMap<String, Vec<String>> }
fn catalog() -> &'static Catalog {
    static ITEMS: OnceLock<Catalog> = OnceLock::new();
    ITEMS.get_or_init(|| serde_json::from_str(include_str!("../../../engine/host/models/windows-smart-masks.json")).expect("validated model catalog"))
}
struct Locations { app: PathBuf, store: PathBuf }
impl Locations {
    fn current() -> Result<Self, String> {
        if !cfg!(windows) { return Err("Model installation is available on Windows".into()); }
        let executable = std::env::current_exe().map_err(|e| e.to_string())?;
        let app = executable.parent().ok_or("Missing executable directory")?.to_owned();
        let store = if crate::storage_paths::portable_at(&executable)?.is_some() {
            app.join("Models")
        } else {
            PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Local application data unavailable")?).join("SpektraLab/Models")
        };
        Ok(Self { app, store })
    }
    fn active(&self, m: &Model) -> PathBuf {
        let local = self.store.join(&m.file);
        if local.is_file() { local } else { self.app.join(&m.path) }
    }
}

fn valid(path: &Path, model: &Model, control: &Control) -> Result<bool, String> {
    control.check()?;
    let file = match File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.to_string()),
    };
    if file.metadata().map_err(|e| e.to_string())?.len() != model.bytes { return Ok(false); }
    let mut hash = Sha256::new();
    transfer::copy_checked(file, &mut hash, control, |_| {})?;
    Ok(format!("{:x}", hash.finalize()) == model.sha256)
}

#[derive(Serialize, Debug)]
#[serde(rename_all="camelCase")]
pub struct Feature { ready: bool, missing_bytes: u64, total_bytes: u64, model_scope: bool }
fn status(loc: &Locations, cat: &Catalog) -> BTreeMap<String, Feature> {
    let files: HashMap<_,_> = cat.models.iter().map(|m| (&m.file, (m, valid(&loc.active(m), m, &Control::default()).unwrap_or(false)))).collect();
    cat.groups.iter().map(|(group, names)| {
        let mut missing_bytes=0;
        let mut total_bytes=0;
        let mut model_scope = true;
        for name in names {
            let (model, installed) = files[name];
            total_bytes += model.bytes;
            if !installed { missing_bytes += model.bytes; model_scope &= model.regional.is_some(); }
        }
        (group.clone(), Feature { ready: missing_bytes==0, missing_bytes, total_bytes, model_scope })
    }).collect()
}
#[tauri::command]
pub async fn model_status() -> Result<BTreeMap<String, Feature>, String> {
    tauri::async_runtime::spawn_blocking(|| Ok(status(&Locations::current()?, catalog()))).await.map_err(|e|e.to_string())?
}

const CANCELLED: &str = "model_install_cancelled";
#[derive(Default)]
struct Control(AtomicU8);
impl Control {
    const RUNNING: u8 = 0;
    const STOPPED: u8 = 1;
    const COMMITTING: u8 = 2;
    fn cancel(&self) -> bool {
        self.0.compare_exchange(Self::RUNNING, Self::STOPPED, Ordering::SeqCst, Ordering::SeqCst).is_ok()
    }
    fn check(&self) -> Result<(), String> {
        if self.0.load(Ordering::SeqCst) == Self::STOPPED { Err(CANCELLED.into()) } else { Ok(()) }
    }
    fn begin_commit(&self) -> Result<(), String> {
        self.0.compare_exchange(Self::RUNNING, Self::COMMITTING, Ordering::SeqCst, Ordering::SeqCst)
            .map(|_| ()).map_err(|_| CANCELLED.into())
    }
}

type Jobs = Mutex<HashMap<String, (Option<String>, Arc<Control>)>>;
fn jobs() -> &'static Jobs {
    static JOBS: OnceLock<Jobs> = OnceLock::new();
    JOBS.get_or_init(Mutex::default)
}
struct Registration(String);
impl Registration {
    fn start(group: &str, id: Option<String>) -> Result<(Self, Arc<Control>), String> {
        if !catalog().groups.contains_key(group) { return Err("Unknown model group".into()); }
        let mut jobs = jobs().lock().unwrap_or_else(|e| e.into_inner());
        if jobs.contains_key(group) { return Err("这项模型已有安装任务。".into()); }
        let control = Arc::new(Control::default());
        jobs.insert(group.into(), (id, control.clone()));
        Ok((Self(group.into()), control))
    }
}
impl Drop for Registration {
    fn drop(&mut self) { jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0); }
}
#[tauri::command]
pub fn model_cancel(group: String, job_id: String) -> bool {
    let jobs = jobs().lock().unwrap_or_else(|e| e.into_inner());
    jobs.get(&group).is_some_and(|(id, control)| id.as_ref() == Some(&job_id) && control.cancel())
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all="camelCase")]
enum Phase { Checking, Waiting, Connecting, Downloading, Importing, Verifying, Installing }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all="camelCase")]
enum Source { Offline, ModelScope, GitHub, HuggingFace }
impl Model {
    fn routes(&self, offline: bool) -> Vec<Source> {
        if offline { return vec![Source::Offline]; }
        let upstream = if self.source.starts_with("https://huggingface.co/") { Source::HuggingFace } else { Source::GitHub };
        if self.regional.is_some() { vec![Source::ModelScope, upstream] } else { vec![upstream] }
    }
}
enum TransferError { Local(String), Remote(String) }
impl From<String> for TransferError { fn from(s: String) -> Self { Self::Local(s) } }
impl From<&str> for TransferError { fn from(s: &str) -> Self { Self::Local(s.into()) } }
#[derive(Serialize)]
struct Progress { phase: Phase, completed: u64, total: u64, source: Option<Source> }

struct Pending(Vec<PathBuf>);
impl Drop for Pending {
    fn drop(&mut self) { for path in &self.0 { let _ = fs::remove_file(path); } }
}

struct Operation<'a> { control: &'a Control, report: &'a dyn Fn(Progress), offline: bool }
impl Operation<'_> {
    fn emit(&self, phase: Phase, completed: u64, total: u64) {
        (self.report)(Progress { phase, completed, total, source:None });
    }

    fn leases(&self, dir: &Path, names: &[String]) -> Result<Vec<File>, String> {
        let mut sorted: Vec<_> = names.iter().collect();
        sorted.sort_unstable();
        sorted.dedup();
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(false);
        #[cfg(windows)] { use std::os::windows::fs::OpenOptionsExt; options.share_mode(0); }
        let mut leases = Vec::new();
        #[cfg(windows)]
        let mut waiting = false;
        // Acquire shared weights in a stable order. Independent groups never contend.
        for name in sorted {
            let path = dir.join(format!(".{name}.install.lock"));
            loop {
                self.control.check()?;
                match options.open(&path) {
                    Ok(file) => { leases.push(file); break; }
                    #[cfg(windows)]
                    Err(e) if matches!(e.raw_os_error(), Some(32 | 33)) => {
                        if !waiting { self.emit(Phase::Waiting, 0, 0); waiting = true; }
                        std::thread::sleep(Duration::from_millis(100));
                    }
                    Err(_) => return Err("无法写入模型目录。请将便携包解压到可写文件夹。".into()),
                }
            }
        }
        Ok(leases)
    }

    fn install(&self, loc: &Locations, cat: &Catalog, group: &str,
        mut fetch: impl FnMut(&Model, &Path, Source, &mut dyn FnMut(u64)) -> Result<(), TransferError>,
    ) -> Result<(), String> {
        let names = cat.groups.get(group).ok_or("Unknown model group")?;
        self.emit(Phase::Checking, 0, 0);
        fs::create_dir_all(&loc.store).map_err(|_| "无法写入模型目录。请将便携包解压到可写文件夹。")?;
        let _leases = self.leases(&loc.store, names)?;
        let mut missing = Vec::new();
        for name in names {
            let model = cat.models.iter().find(|m| &m.file == name).ok_or("Invalid model catalog")?;
            if !valid(&loc.active(model), model, self.control)? { missing.push(model); }
        }
        let total = missing.iter().map(|m| m.bytes).sum();
        let mut completed = 0;
        let mut pending = Pending(Vec::new());
        let mut moves = Vec::new();
        for model in missing {
            self.control.check()?;
            let temp = loc.store.join(format!(".{}.install.part", model.file));
            pending.0.push(temp.clone());
            let routes = model.routes(self.offline);
            for (index, &source) in routes.iter().enumerate() {
                self.control.check()?;
                let report = |phase, bytes| (self.report)(Progress {phase, completed:completed + bytes, total, source:Some(source)});
                report(if self.offline { Phase::Importing } else { Phase::Connecting }, 0);
                let phase = if self.offline { Phase::Importing } else { Phase::Downloading };
                let mut last = None;
                let result = fetch(model, &temp, source, &mut |bytes| {
                    let now = Instant::now();
                    if last.map_or(true, |t| now.duration_since(t) >= Duration::from_millis(120)) || bytes == model.bytes {
                        report(phase, bytes);
                        last = Some(now);
                    }
                });
                self.control.check()?;
                let failure = match result {
                    Err(TransferError::Local(reason)) => return Err(reason),
                    Err(TransferError::Remote(reason)) => reason,
                    Ok(()) => {
                        let received = fs::metadata(&temp).map_err(|e| e.to_string())?.len().min(model.bytes);
                        report(Phase::Verifying, received);
                        if valid(&temp, model, self.control)? { break; }
                        format!("{} 大小或 SHA-256 校验失败，请重试或选择正确的离线文件夹。", model.file)
                    }
                };
                if index + 1 == routes.len() { return Err(failure); }
            }
            File::options().write(true).open(&temp).and_then(|f| f.sync_all()).map_err(|e| e.to_string())?;
            moves.push((temp, loc.store.join(&model.file)));
            completed += model.bytes;
        }
        self.control.begin_commit()?;
        self.emit(Phase::Installing, completed, total);
        for (temp, dest) in moves {
            fs::rename(temp, dest).map_err(|_| "无法启用模型，请检查磁盘空间和写入权限后重试。")?;
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn model_install(webview: tauri::Webview, group: String, folder: Option<PathBuf>,
    job_id: Option<String>, on_progress: Option<JavaScriptChannelId>,
) -> Result<BTreeMap<String, Feature>, String> {
    let (registration, control) = Registration::start(&group, job_id)?;
    let channel = on_progress.map(|id| id.channel_on(webview));
    tauri::async_runtime::spawn_blocking(move || {
        let _registration = registration;
        let loc = Locations::current()?;
        let report = |p| { if let Some(ch) = &channel { let _ = ch.send(p); } };
        let operation = Operation { control: &control, report: &report, offline: folder.is_some() };
        operation.install(&loc, catalog(), &group, |model, temp, source, progress| match &folder {
            Some(dir) => transfer::import(dir, model, temp, &control, progress).map_err(Into::into),
            None => {
                let url = match source {
                    Source::ModelScope => model.regional.as_deref().ok_or("Missing regional URL")?,
                    _ => &model.source,
                };
                transfer::download(url, model, temp, &control, progress)
            }
        })?;
        Ok(status(&loc, catalog()))
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn install(loc: &Locations, cat: &Catalog, group: &str, mut fetch: impl FnMut(&Model, &Path) -> Result<(), String>) -> Result<(), String> {
        let control = Control::default();
        let operation = Operation { control: &control, report: &|_| {}, offline: true };
        operation.install(loc, cat, group, |m, p, _, _| fetch(m, p).map_err(Into::into))
    }
    #[test]
    fn offline_import_accepts_legacy_placement_and_repairs_a_bad_copy() {
        let root = std::env::temp_dir().join(format!("spk-model-import-{}", std::process::id()));
        let locations = Locations { app: root.join("app"), store: root.join("app/Models") };
        let model = Model { file: "base.onnx".into(), path: "host/engine/inference/base.onnx".into(),
            source: String::new(), regional:None, bytes: 3, sha256: format!("{:x}", Sha256::digest(b"abc")) };
        let catalog = Catalog { models: vec![model], groups: BTreeMap::from([("subject".into(), vec!["base.onnx".into()])]) };
        let old = root.join("old");
        let original = old.join(&catalog.models[0].path);
        fs::create_dir_all(original.parent().unwrap()).unwrap();
        fs::write(&original, b"abc").unwrap();
        fs::create_dir_all(&locations.store).unwrap();
        fs::write(locations.store.join("base.onnx"), b"bad").unwrap();
        assert!(!status(&locations, &catalog)["subject"].ready);
        install(&locations, &catalog, "subject", |m,p| transfer::import(&old,m,p,&Control::default(),&mut |_| {})).unwrap();
        assert!(status(&locations, &catalog)["subject"].ready);
        assert_eq!(fs::read(original).unwrap(), b"abc");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn interrupted_group_is_retryable_and_does_not_replace_valid_models() {
        let root=std::env::temp_dir().join(format!("spk-models-{}",std::process::id()));
        let loc=Locations{app:root.join("app"),store:root.join("store")};
        let make=|s:&str| Model{file:s.into(),path:s.into(),source:String::new(),regional:None,bytes:1,sha256:format!("{:x}",Sha256::digest(s.as_bytes()))};
        let cat=Catalog{models:vec![make("a"),make("b")],groups:BTreeMap::from([("pair".into(),vec!["a".into(),"b".into()]),("first".into(),vec!["a".into()])])};
        let copy=|m:&Model,p:&Path| fs::write(p,&m.file).map_err(|e|e.to_string());
        let write_bad=|m:&Model,p:&Path| fs::write(p,if m.file=="b" {"x"} else {"a"}).map_err(|e|e.to_string());
        assert!(install(&loc,&cat,"pair",write_bad).is_err());
        assert!(!loc.store.join("a").exists() && !loc.store.join(".b.install.part").exists());
        install(&loc,&cat,"first",copy).unwrap();
        assert_eq!(status(&loc,&cat)["pair"].missing_bytes,1);
        assert!(install(&loc,&cat,"pair",|_,p| {fs::write(p,b"").unwrap(); Err("interrupted".into())}).is_err());
        assert!(status(&loc,&cat)["first"].ready);
        install(&loc,&cat,"pair",|m,p| {assert_eq!(m.file,"b");copy(m,p)}).unwrap();
        assert!(status(&loc,&cat)["pair"].ready);
        assert!(install(&loc,&cat,"pair",|_,_|panic!("already installed")).is_ok());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn concurrent_groups_can_finish_or_cancel_while_a_shared_weight_is_busy() {
        use std::sync::mpsc::channel;
        let root = std::env::temp_dir().join(format!("spk-model-parallel-{}", std::process::id()));
        let loc = Locations { app: root.join("app"), store: root.join("Models") };
        let model = |file: &str| Model { file:file.into(), path:file.into(), source:String::new(),regional:None,
            bytes:1, sha256:format!("{:x}",Sha256::digest(file.as_bytes())) };
        let cat = Catalog { models:vec![model("a"),model("b"),model("c")], groups:BTreeMap::from([
            ("subject".into(),vec!["a".into()]), ("person".into(),vec!["a".into(),"b".into()]),
            ("depth".into(),vec!["c".into()]),
        ]) };
        let (entered, start) = channel();
        let (finish, release) = channel();
        let cancel = Control::default();
        let (waiting, waiter) = channel();
        let timeout = Duration::from_secs(8);
        let (location, catalog) = (&loc, &cat);
        std::thread::scope(|scope| {
            let subject = scope.spawn(move || install(location, catalog, "subject", |m,p| {
                entered.send(()).unwrap();
                release.recv_timeout(timeout).unwrap();
                fs::write(p,&m.file).map_err(|e|e.to_string())
            }));
            start.recv_timeout(timeout).unwrap();
            let person = scope.spawn(|| {
                let report = |v: Progress| { if v.phase == Phase::Waiting { waiting.send(()).unwrap(); } };
                Operation {control:&cancel, report:&report, offline:false}
                    .install(location, catalog, "person", |_,_,_,_| panic!("shared weight in use"))
            });
            waiter.recv_timeout(timeout).unwrap();
            install(location, catalog, "depth", |m,p| fs::write(p,&m.file).map_err(|e|e.to_string())).unwrap();
            assert!(cancel.cancel());
            assert_eq!(person.join().unwrap(), Err(CANCELLED.into()));
            finish.send(()).unwrap();
            subject.join().unwrap().unwrap();
        });
        install(&loc, &cat, "person", |m,p| {
            assert_eq!(m.file, "b", "reuse the already verified subject weight");
            fs::write(p,&m.file).map_err(|e|e.to_string())
        }).unwrap();
        assert!(status(&loc,&cat).values().all(|f|f.ready));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cancelled_import_removes_partial_files_and_reports_real_bytes() {
        let root = std::env::temp_dir().join(format!("spk-model-cancel-{}", std::process::id()));
        let loc = Locations { app: root.join("app"), store: root.join("Models") };
        let folder = root.join("offline");
        fs::create_dir_all(&folder).unwrap();
        let content = vec![17;524288];
        fs::write(folder.join("test.onnx"), &content).unwrap();
        let m = Model { file:"test.onnx".into(), path:"test.onnx".into(), source:String::new(),regional:None,
            bytes:content.len() as u64, sha256:format!("{:x}",Sha256::digest(&content)) };
        let cat = Catalog {models:vec![m],groups:BTreeMap::from([("test".into(),vec!["test.onnx".into()])])};
        let control = Control::default();
        let report = |p: Progress| {
            if p.phase == Phase::Importing && p.completed > 0 {
                assert!(p.completed < p.total);
                assert!(control.cancel());
            }
        };
        let op = Operation {control:&control,report:&report,offline:true};
        assert_eq!(op.install(&loc,&cat,"test",|m,p,_,bytes| transfer::import(&folder,m,p,&control,bytes).map_err(Into::into)), Err(CANCELLED.into()));
        assert!(!loc.store.join("test.onnx").exists());
        assert!(!loc.store.join(".test.onnx.install.part").exists());
        assert!(!status(&loc,&cat)["test"].ready);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn alternate_sources_verify_the_same_bytes_and_only_retry_remote_failures() {
        let root = std::env::temp_dir().join(format!("spk-model-sources-{}",std::process::id()));
        let model = Model { file:"weight".into(), path:"weight".into(), source:"https://huggingface.co/test".into(),
            regional:Some("https://modelscope.cn/test".into()), bytes:3, sha256:format!("{:x}",Sha256::digest(b"abc")) };
        let cat = Catalog {models:vec![model], groups:BTreeMap::from([("test".into(),vec!["weight".into()])])};
        for mode in ["connection","hash","cancel","disk"] {
            let loc = Locations {app:root.clone(),store:root.join(mode)};
            let control = Control::default();
            let op = Operation {control:&control,report:&|_| {},offline:false};
            let mut attempts=Vec::new();
            let result=op.install(&loc,&cat,"test",|_,p,source,_| {
                attempts.push(source);
                if source==Source::ModelScope {
                    match mode {
                        "connection" => return Err(TransferError::Remote("connection".into())),
                        "hash" => return fs::write(p,b"bad").map_err(|e|e.to_string().into()),
                        "cancel" => {control.cancel(); return Err(TransferError::Remote("network".into()));}
                        _ => return Err(TransferError::Local("disk".into())),
                    }
                }
                fs::write(p,b"abc").map_err(|e|e.to_string().into())
            });
            if mode=="connection" || mode=="hash" {
                result.unwrap();
                assert_eq!(attempts, [Source::ModelScope,Source::HuggingFace]);
                assert!(status(&loc,&cat)["test"].ready);
            } else {
                assert!(result.is_err());
                assert_eq!(attempts,[Source::ModelScope]);
                assert!(!loc.store.join("weight").exists());
            }
        }
        fs::remove_dir_all(root).unwrap();
    }
}
