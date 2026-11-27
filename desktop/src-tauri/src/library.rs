//! Application-owned catalogue manifests. Originals are read-only references;
//! copying is explicit and variants are small recipes, never duplicate RAWs.
use crate::files::{self, SidecarStore};
use serde_json::{json, Value};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

const LIMIT: u64 = 64 * 1024 * 1024;
fn stamp() -> u128 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos() }
fn id() -> String { format!("{}-{}", std::process::id(), stamp()) }
fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key].as_str().filter(|s| !s.is_empty() && s.len() < 32768 && !s.contains('\0')).ok_or_else(|| format!("Missing or invalid {key}"))
}
fn key(path: &Path) -> String {
    let s = path.to_string_lossy().replace('\\', "/");
    if cfg!(windows) { s.to_lowercase() } else { s }
}
fn package(path: &Path) -> Result<(), String> {
    if !path.is_absolute() || !matches!(path.extension().and_then(|s| s.to_str()), Some("spkcatalog" | "spksession")) {
        return Err("Choose an absolute .spkcatalog or .spksession folder".into());
    }
    Ok(())
}
fn read_json(path: &Path, limit: u64) -> Result<Value, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    if file.metadata().map_err(|e| e.to_string())?.len() > limit { return Err("Document exceeds size limit".into()); }
    let mut bytes = Vec::new(); file.take(limit + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > limit { return Err("Document exceeds size limit".into()); }
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}
pub fn read(path: &Path) -> Result<Value, String> {
    package(path)?;
    let v = read_json(&path.join("library.json"), LIMIT)?;
    if v["schemaVersion"] != 1 || !v["assets"].is_array() || !v["nodes"].is_array() || !v["folders"].is_array() || !v["imports"].is_array() {
        return Err("Unsupported or damaged catalogue; the original document was kept".into());
    }
    for a in v["assets"].as_array().unwrap() {
        if !a.is_object() || text(a,"id").is_err() || text(a,"path").is_err() || text(a,"source").is_err()
            || !a["metadata"].is_object() || !a["keywords"].is_array() { return Err("Damaged asset record; catalogue was kept".into()); }
    }
    for n in v["nodes"].as_array().unwrap() {
        if !n.is_object() || text(n,"id").is_err() || !n["assets"].is_array() { return Err("Damaged collection record; catalogue was kept".into()); }
    }
    Ok(v)
}
fn save(path: &Path, document: &mut Value) -> Result<(), String> {
    document["revision"] = json!(document["revision"].as_u64().unwrap_or(0) + 1);
    let bytes = serde_json::to_vec_pretty(document).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > LIMIT { return Err("Catalogue exceeds 64 MB".into()); }
    files::write_atomic(&path.join("library.json"), &bytes)
}
pub fn resolve_variant(path: &Path) -> Result<PathBuf, String> {
    if path.extension().and_then(|s| s.to_str()) != Some("spkvariant") { return Ok(path.to_path_buf()); }
    let v = read_json(path, 65536)?;
    if v["version"] != 1 || v["kind"] != "spektralab-variant" { return Err("Unsupported variant recipe".into()); }
    let source = PathBuf::from(text(&v, "source")?);
    if !source.is_absolute() || !files::is_image(&source) || source.extension().and_then(|s| s.to_str()) == Some("spkvariant") { return Err("Invalid variant source".into()); }
    Ok(source)
}
fn asset(path: &Path, import: &str) -> Result<Value, String> {
    let e = files::entry(path).ok_or("Cannot inspect photograph")?;
    Ok(json!({"id":id(),"path":e.path,"source":e.path,"name":e.name,"size":e.size,"mtime_ms":e.mtime_ms,
        "rating":0,"color":"none","keywords":[],"favorite":false,"importId":import,"importedAt":stamp().to_string(),"metadata":{}}))
}
fn copy_unique(source: &Path, target: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(target).map_err(|e| e.to_string())?;
    let filename = source.file_name().ok_or("Invalid source filename")?.to_string_lossy();
    let mut destination = target.join(filename.as_ref());
    if destination.exists() {
        let stem = source.file_stem().unwrap_or_default().to_string_lossy();
        let ext = source.extension().unwrap_or_default().to_string_lossy();
        destination = target.join(format!("{stem}-{}.{}", id(), ext));
    }
    // create_new never replaces an unrelated original, including a collision during import.
    let mut input = fs::File::open(source).map_err(|e| e.to_string())?;
    let mut output = fs::OpenOptions::new().write(true).create_new(true).open(&destination).map_err(|e| e.to_string())?;
    std::io::copy(&mut input, &mut output).and_then(|_| output.sync_all()).map_err(|e| e.to_string())?;
    Ok(destination)
}
fn find_asset<'a>(doc: &'a mut Value, asset_id: &str) -> Result<&'a mut Value, String> {
    doc["assets"].as_array_mut().ok_or("Missing assets")?.iter_mut().find(|a| a["id"] == asset_id).ok_or_else(|| "Unknown photograph".into())
}
fn add_files(doc: &mut Value, paths: &[String], copy_to: Option<&Path>, import_id: &str, folder_id: Option<&str>, dedup: bool) -> Result<usize, String> {
    let mut known = std::collections::HashSet::new();
    let mut hashes = std::collections::HashSet::new();
    for a in doc["assets"].as_array().unwrap() {
        for field in ["source", "importSource"] { if let Some(p) = a[field].as_str() { known.insert(key(Path::new(p))); } }
        if dedup {
            if let Some(h) = a["sha256"].as_str() { hashes.insert(h.to_owned()); }
            else if let Some(p) = a["source"].as_str() { if let Ok(h) = content_hash(Path::new(p)) { hashes.insert(h); } }
        }
    }
    let mut added = 0;
    for entry in files::expand(paths) {
        let original = PathBuf::from(&entry.path);
        if !files::is_image(&original) || !known.insert(key(&original)) { continue; }
        if original.extension().is_some_and(|e|e.eq_ignore_ascii_case("spkvariant")){return Err("Import the original photograph and create variants within this library".into());}
        let hash = if dedup { let h = content_hash(&original)?; if !hashes.insert(h.clone()) { continue; } Some(h) } else { None };
        let source = if let Some(target) = copy_to { copy_unique(&original, target)? } else { original.clone() };
        let mut a = asset(&source, import_id)?;
        a["importSource"] = json!(original);
        if let Some(h) = hash { a["sha256"] = json!(h); }
        if let Some(folder) = folder_id { a["folderId"] = json!(folder); }
        doc["assets"].as_array_mut().unwrap().push(a); added += 1;
    }
    Ok(added)
}

/// Both GUI and CLI use this operation boundary, under the same workspace lease.
pub fn call(root: &Path, sidecars: &SidecarStore, request: &Value) -> Result<Value, String> {
    let op = text(request, "op")?;
    if op == "recent" { return Ok(files::read_store(&root.join("Library/recent.json"))?.unwrap_or(json!([]))); }
    let path = PathBuf::from(text(request, "path")?); package(&path)?;
    if op == "create" {
        if path.exists() { return Err("Destination already exists; nothing was replaced".into()); }
        fs::create_dir(&path).map_err(|e| e.to_string())?;
        let session = path.extension().and_then(|s| s.to_str()) == Some("spksession");
        for dir in if session { vec!["Capture", "Selects", "Output", "Trash", "Variants"] } else { vec!["Originals", "Output", "Variants"] } {
            fs::create_dir(path.join(dir)).map_err(|e| e.to_string())?;
        }
        let folders = if session { ["Capture", "Selects", "Output", "Trash"].iter().map(|n| json!({"id":n,"name":n,"path":path.join(n),"managed":true})).collect::<Vec<_>>() } else { vec![] };
        let mut doc = json!({"schemaVersion":1,"id":id(),"name":path.file_stem().unwrap_or_default().to_string_lossy(),"kind":if session {"session"}else{"catalog"},"revision":0,"assets":[],"nodes":[],"folders":folders,"imports":[],"tables":[]});
        save(&path, &mut doc)?;
    }
    let mut doc = read(&path)?;
    let mut changed = false;
    match op {
        "create" | "open" | "get" => {},
        "import" => {
            let paths: Vec<String> = serde_json::from_value(request["files"].clone()).map_err(|e| e.to_string())?;
            let mode = request["mode"].as_str().unwrap_or("reference");
            if !matches!(mode, "reference" | "copy") { return Err("Import mode must be reference or copy".into()); }
            let target = path.join(if doc["kind"] == "session" { "Capture" } else { "Originals" });
            let import_id = id();
            let folder_id = (doc["kind"] == "session" && mode == "copy").then_some("Capture");
            let added = add_files(&mut doc, &paths, (mode == "copy").then_some(target.as_path()), &import_id, folder_id, request["dedupContent"].as_bool().unwrap_or(false))?;
            doc["imports"].as_array_mut().unwrap().push(json!({"id":import_id,"time":stamp().to_string(),"mode":mode,"count":added}));
            changed = true;
        },
        "folder_add" => {
            let folder = PathBuf::from(text(request, "folder")?);
            if !folder.is_absolute() || !folder.is_dir() { return Err("Choose an existing absolute folder".into()); }
            if !doc["folders"].as_array().unwrap().iter().any(|f| f["path"].as_str().is_some_and(|p| key(Path::new(p)) == key(&folder))) {
                doc["folders"].as_array_mut().unwrap().push(json!({"id":id(),"name":folder.file_name().unwrap_or_default().to_string_lossy(),"path":folder})); changed = true;
            }
        },
        "sync" => {
            let folders = doc["folders"].as_array().unwrap().clone();
            let import_id = id(); let mut count = 0;
            for f in folders {
                let folder = PathBuf::from(text(&f, "path")?);
                if folder.is_dir() { count += add_files(&mut doc, &[folder.to_string_lossy().into_owned()], None, &import_id, f["id"].as_str(), false)?; }
            }
            if count > 0 { doc["imports"].as_array_mut().unwrap().push(json!({"id":import_id,"time":stamp().to_string(),"mode":"sync","count":count})); }
            // Missing assets stay in the catalogue and keep their edits; reconnecting never removes files.
            changed = true;
        },
        "capture_one_session" => {
            let source=PathBuf::from(text(request,"source")?);
            let files=crate::capture_one::session_files(&source)?;
            let import_id=id();let target=path.join(if doc["kind"]=="session"{"Capture"}else{"Originals"});
            let copy=request["mode"]=="copy";
            let count=add_files(&mut doc,&files,copy.then_some(target.as_path()),&import_id,None,false)?;
            doc["imports"].as_array_mut().unwrap().push(json!({"id":import_id,"time":stamp().to_string(),"mode":"Capture One session","count":count}));
            let mut linked=doc["captureOneSources"].as_array().cloned().unwrap_or_default();linked.retain(|s|s["source"]!=json!(source));
            linked.push(json!({"uuid":format!("session-{:x}",Sha256::digest(key(&source))),"source":source,"kind":"session","mode":if copy{"copy"}else{"reference"}}));doc["captureOneSources"]=json!(linked);changed=true;
        },
        "capture_one" => {
            let source = PathBuf::from(text(request,"source")?);
            let mirror = crate::capture_one::read(&source,&root.join("LibrarySnapshots"))?;
            let uuid = text(&mirror,"uuid")?;
            let copy = request["mode"] == "copy";
            let mut sources = HashMap::<String,PathBuf>::new();
            fs::create_dir_all(path.join("Variants")).map_err(|e|e.to_string())?;
            let import_id = id();
            let mut image_ids = HashMap::<i64,Vec<String>>::new();
            for item in mirror["assets"].as_array().ok_or("Invalid Capture One mirror")? {
                let image_uuid = text(item,"imageUuid")?;
                let variant_key = item["variantUuid"].as_str().unwrap_or(image_uuid);
                let asset_id = format!("c1-{:x}",Sha256::digest(format!("{uuid}/{variant_key}")));
                image_ids.entry(item["imageKey"].as_i64().unwrap_or(0)).or_default().push(asset_id.clone());
                let existing = doc["assets"].as_array().unwrap().iter().find(|a|a["id"] == asset_id).cloned();
                let original = PathBuf::from(text(item,"source")?);
                let local = if copy {
                    if let Some(p) = existing.as_ref().and_then(|a|a["source"].as_str()).filter(|p|Path::new(p).starts_with(path.join("Originals"))&&Path::new(p).is_file()) { PathBuf::from(p) }
                    else if let Some(p) = sources.get(image_uuid) { p.clone() }
                    else if original.is_file() { let p=copy_unique(&original,&path.join("Originals"))?;sources.insert(image_uuid.to_owned(),p.clone());p }
                    else { original.clone() }
                } else { original.clone() };
                let name = text(item,"name")?;
                let recipe = path.join("Variants").join(format!("{asset_id}.{}.spkvariant",original.extension().unwrap_or_default().to_string_lossy()));
                let value=json!({"version":1,"kind":"spektralab-variant","source":local,"id":asset_id});
                if recipe.exists() {
                    let previous=read_json(&recipe,65536)?;
                    if previous["version"]!=1||previous["kind"]!="spektralab-variant"||previous["id"]!=asset_id{return Err("An unrelated file occupies the Capture One variant path".into());}
                    if previous!=value{files::write_atomic(&recipe,&serde_json::to_vec(&value).unwrap())?;}
                }else{files::write_atomic(&recipe,&serde_json::to_vec(&value).unwrap())?;}
                let colors=["none","red","orange","yellow","green","blue","purple","pink"];
                let color=colors.get(item["colorIndex"].as_u64().unwrap_or(0) as usize).unwrap_or(&"none");
                let incoming=json!({"rating":item["rating"],"color":color,"keywords":item["keywords"]});
                let md=fs::metadata(&local).ok();
                let mut a=existing.unwrap_or_else(||json!({"id":asset_id,"path":recipe,"source":local,"name":name,"size":md.as_ref().map(|m|m.len()).unwrap_or(0),"mtime_ms":0,"metadata":{},"favorite":false,"keywords":[],"rating":0,"color":"none","importId":import_id,"importedAt":stamp().to_string(),"captureOne":{}}));
                for field in ["rating","color","keywords"] {
                    if a["captureOne"]["metadata"].is_null() || a[field] == a["captureOne"]["metadata"][field] { a[field]=incoming[field].clone(); }
                }
                a["source"]=json!(local);a["metadata"]=item["metadata"].clone();
                a["captureOne"]=json!({"catalog":uuid,"image":image_uuid,"variant":variant_key,"path":original,"metadata":incoming});
                a["variantOf"]=json!(format!("c1-image-{image_uuid}"));
                if item["variantIndex"].as_u64().unwrap_or(0)>0 { a["name"]=json!(format!("{name} · C1 V{}",item["variantIndex"].as_u64().unwrap()+1)); }
                let assets=doc["assets"].as_array_mut().unwrap();
                if let Some(old)=assets.iter_mut().find(|a|a["id"] == asset_id) { *old=a; } else { assets.push(a); }
            }
            let prefix=format!("c1-{:x}",Sha256::digest(uuid));
            let incoming_nodes=mirror["nodes"].as_array().ok_or("Invalid Capture One collections")?;
            let keys=incoming_nodes.iter().filter_map(|n|n["key"].as_i64()).collect::<Vec<_>>();
            for n in incoming_nodes {
                let node_id=format!("{prefix}-{}",n["key"]);
                let parent=n["parent"].as_i64().filter(|p|keys.contains(p)).map(|p|format!("{prefix}-{p}"));
                let mut assets=Vec::new();for i in n["images"].as_array().unwrap(){if let Some(ids)=i.as_i64().and_then(|k|image_ids.get(&k)){assets.extend(ids.iter().cloned());}}
                let smart=n["kind"]=="smart_album";
                let value=json!({"id":node_id,"name":if smart {format!("{}（智能规则未执行）",text(n,"name")?)}else{text(n,"name")?.to_owned()},"parent":parent,"kind":if smart {"album"}else{n["kind"].as_str().unwrap_or("group")},"assets":assets,"favorite":false,"captureOne":uuid,"smartCriteria":n["criteria"]});
                let nodes=doc["nodes"].as_array_mut().unwrap();
                if let Some(old)=nodes.iter_mut().find(|n|n["id"]==node_id){let favorite=old["favorite"].clone();*old=value;old["favorite"]=favorite;}else{nodes.push(value);}
            }
            let mut linked=doc["captureOneSources"].as_array().cloned().unwrap_or_default();
            linked.retain(|s|s["uuid"]!=uuid);linked.push(json!({"uuid":uuid,"source":source,"mode":if copy {"copy"}else{"reference"}}));doc["captureOneSources"]=json!(linked);
            doc["imports"].as_array_mut().unwrap().push(json!({"id":import_id,"time":stamp().to_string(),"mode":"Capture One","count":mirror["assets"].as_array().unwrap().len()}));changed=true;
        },
        "table_save" => {
            let table=request["table"].clone();
            text(&table,"id")?;text(&table,"name")?;
            for key in ["width","height"]{if !table[key].as_f64().is_some_and(|v|v.is_finite()&&v>=10.0&&v<=5000.0){return Err("Invalid sheet size".into())}}
            let background=text(&table,"background")?;
            if background.len()!=7||!background.starts_with('#')||!background[1..].bytes().all(|b|b.is_ascii_hexdigit()){return Err("Invalid sheet background".into())}
            let placements=table["placements"].as_array().ok_or("Missing sheet placements")?;
            if placements.len()>200{return Err("A sheet can contain up to 200 prints".into())}
            for p in placements {
                text(p,"id")?;
                if !doc["assets"].as_array().unwrap().iter().any(|a|a["id"]==p["asset"]){return Err("Sheet references an unknown photograph".into())}
                for k in ["x","y","width","height","angle"] {
                    if !p[k].as_f64().is_some_and(|v|v.is_finite()&&v.abs()<=100000.0&&(!["width","height"].contains(&k)||v>0.0)){return Err("Invalid print placement".into())}
                }
            }
            let mut tables=doc["tables"].as_array().cloned().unwrap_or_default();
            if let Some(old)=tables.iter_mut().find(|t|t["id"]==table["id"]){*old=table}else{tables.push(table)}
            doc["tables"]=json!(tables);changed=true;
        },
        "asset_update" => {
            let asset_id = text(request, "id")?;
            let a = find_asset(&mut doc, asset_id)?;
            let patch = request["patch"].as_object().ok_or("Missing metadata patch")?;
            for (k, v) in patch {
                let valid = match k.as_str() {
                    "rating" => v.as_u64().is_some_and(|n| n <= 5),
                    "color" => v.as_str().is_some_and(|s| ["none", "red", "orange", "yellow", "green", "blue", "purple", "pink"].contains(&s)),
                    "favorite" => v.is_boolean(),
                    "name" => v.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 256),
                    "keywords" => v.as_array().is_some_and(|a| a.len() <= 256 && a.iter().all(|k| k.as_str().is_some_and(|s| !s.is_empty() && s.len() <= 256))),
                    "metadata" => v.is_object() && serde_json::to_vec(v).unwrap_or_default().len() <= 65536,
                    _ => false,
                };
                if !valid { return Err(format!("Invalid asset field: {k}")); }
                a[k] = v.clone();
            }
            changed = true;
        },
        "variant" => {
            let parent = find_asset(&mut doc, text(request, "id")?)?.clone();
            let source = resolve_variant(Path::new(text(&parent, "path")?))?;
            let parent_edit = sidecars.load(Path::new(text(&parent, "path")?))?;
            let variant_id = id();
            let ext = source.extension().unwrap_or_default().to_string_lossy();
            let stem = source.file_stem().unwrap_or_default().to_string_lossy();
            let recipe = path.join("Variants").join(format!("{stem}-V{variant_id}.{ext}.spkvariant"));
            let value = json!({"version":1,"kind":"spektralab-variant","source":source,"id":variant_id});
            fs::create_dir_all(path.join("Variants")).map_err(|e|e.to_string())?;
            let mut file = fs::OpenOptions::new().create_new(true).write(true).open(&recipe).map_err(|e|e.to_string())?;
            file.write_all(&serde_json::to_vec(&value).unwrap()).and_then(|_|file.sync_all()).map_err(|e|e.to_string())?;
            if let Some(mut sidecar) = parent_edit {
                if let Some(o) = sidecar.as_object_mut() { o.remove("_spkRevision"); o.remove("source"); }
                sidecars.save(&recipe, &sidecar)?;
            }
            let mut variant = parent.clone();
            variant["id"] = json!(variant_id); variant["path"] = json!(recipe); variant["source"] = json!(source);
            variant["variantOf"] = parent.get("variantOf").unwrap_or(&parent["id"]).clone();
            variant["name"] = json!(request["name"].as_str().unwrap_or("新变体"));
            doc["assets"].as_array_mut().unwrap().push(variant); changed = true;
        },
        "node_add" => {
            let kind = text(request, "kind")?;
            if !["project", "group", "album"].contains(&kind) { return Err("Unknown collection kind".into()); }
            let parent = request["parent"].as_str();
            if let Some(p) = parent { if !doc["nodes"].as_array().unwrap().iter().any(|n| n["id"] == p && n["kind"] != "album") { return Err("Invalid collection parent".into()); } }
            doc["nodes"].as_array_mut().unwrap().push(json!({"id":id(),"name":text(request,"name")?,"kind":kind,"parent":parent,"assets":[],"favorite":false})); changed = true;
        },
        "node_update" => {
            let node_id = text(request, "id")?;
            let assets = doc["assets"].as_array().unwrap().iter().map(|a| a["id"].clone()).collect::<Vec<_>>();
            let node = doc["nodes"].as_array_mut().unwrap().iter_mut().find(|n| n["id"] == node_id).ok_or("Unknown collection")?;
            if let Some(name) = request["name"].as_str() { if name.is_empty() || name.len() > 256 { return Err("Invalid collection name".into()); } node["name"] = json!(name); }
            if let Some(f) = request["favorite"].as_bool() { node["favorite"] = json!(f); }
            if let Some(ids) = request["assets"].as_array() {
                if node["kind"] != "album" || ids.iter().any(|id| !assets.contains(id)) { return Err("Invalid album membership".into()); }
                node["assets"] = json!(ids);
            }
            changed = true;
        },
        "asset_remove" => {
            let asset_id = text(request,"id")?;
            doc["assets"].as_array_mut().unwrap().retain(|a| a["id"] != asset_id);
            for n in doc["nodes"].as_array_mut().unwrap() { if let Some(a) = n["assets"].as_array_mut() { a.retain(|id| id != asset_id); } }
            changed = true; // Remove only the catalogue reference. Source/recipe/history files remain intact.
        },
        "relink" => {
            let old = find_asset(&mut doc, text(request,"id")?)?.clone();
            let source = PathBuf::from(text(request,"source")?);
            if !source.is_absolute() || !source.is_file() || !files::is_image(&source) || source.extension().and_then(|s|s.to_str()) == Some("spkvariant") { return Err("Choose an existing original photograph".into()); }
            let old_source = text(&old,"source")?.to_owned();
            // Validate every destination before any recipe or edit is changed.
            for a in doc["assets"].as_array().unwrap().iter().filter(|a|a["source"]==old_source){
                let old_path=PathBuf::from(text(a,"path")?);
                if old_path.extension().is_some_and(|e|e.eq_ignore_ascii_case("spkvariant")){
                    if old_path.parent()!=Some(path.join("Variants").as_path()){return Err("Relink only managed library variants".into());}
                    let recipe=read_json(&old_path,65536)?;
                    if recipe["version"]!=1||recipe["kind"]!="spektralab-variant"||recipe["id"]!=a["id"]{return Err("Variant identity mismatch".into());}
                }else if key(&old_path)!=key(&source)&&sidecars.path_for(&source).exists(){return Err("The replacement already has edits; choose a different file".into());}
            }
            // Roll back every edited recipe and newly copied sidecar/history if
            // any later write fails, including the final catalogue manifest.
            let mut backups:Vec<(PathBuf,Option<Vec<u8>>)>=Vec::new();
            let mut remember=|p:&Path|->Result<(),String>{
                if backups.iter().any(|(old,_)|old==p){return Ok(());}
                let bytes=if p.exists(){Some(fs::read(p).map_err(|e|e.to_string())?)}else{None};
                backups.push((p.to_path_buf(),bytes));Ok(())
            };
            let result=(||->Result<(),String>{
                for a in doc["assets"].as_array_mut().unwrap().iter_mut().filter(|a|a["source"]==old_source){
                    let old_path=PathBuf::from(text(a,"path")?);
                    if old_path.extension().is_some_and(|e|e.eq_ignore_ascii_case("spkvariant")){
                        let mut recipe=read_json(&old_path,65536)?;recipe["source"]=json!(source);
                        remember(&old_path)?;files::write_atomic(&old_path,&serde_json::to_vec(&recipe).unwrap())?;
                    }else if key(&old_path)!=key(&source){
                        if let Some(mut sc)=sidecars.load(&old_path)?{
                            if let Some(o)=sc.as_object_mut(){o.remove("source");o.remove("_spkRevision");}
                            remember(&sidecars.path_for(&source))?;sidecars.save(&source,&sc)?;
                            let history_path=|p:&Path|root.join("History").join(format!("{:x}.json",Sha256::digest(key(p).as_bytes())));
                            let previous=history_path(&old_path);let next=history_path(&source);
                            if previous.is_file()&&!next.exists(){let bytes=fs::read(previous).map_err(|e|e.to_string())?;remember(&next)?;files::write_atomic(&next,&bytes)?;}
                        }
                        a["path"]=json!(source);
                    }
                    a["source"]=json!(source);if let Ok(md)=fs::metadata(&source){a["size"]=json!(md.len());}
                }
                remember(&path.join("library.json"))?;save(&path,&mut doc)
            })();
            if let Err(error)=result{
                let mut failures=Vec::new();
                for (p,bytes) in backups.into_iter().rev(){
                    let restored=if let Some(bytes)=bytes{files::write_atomic(&p,&bytes)}else if p.exists(){fs::remove_file(&p).map_err(|e|e.to_string())}else{Ok(())};
                    if let Err(e)=restored{failures.push(e);}
                }
                return Err(if failures.is_empty(){error}else{format!("{error}; rollback requires attention: {}",failures.join("; "))});
            }

            changed = false; // committed with the relink transaction above
        },
        _ => return Err(format!("Unknown library operation: {op}")),
    }
    if changed { save(&path, &mut doc)?; }
    if matches!(op, "create" | "open") {
        let recent_path = root.join("Library/recent.json");
        let mut recent = files::read_store(&recent_path)?.unwrap_or(json!([]));
        let list = recent.as_array_mut().ok_or("Invalid recent libraries")?;
        list.retain(|p| p.as_str().is_none_or(|p| key(Path::new(p)) != key(&path)));
        list.insert(0,json!(path)); list.truncate(12);
        files::write_atomic(&recent_path,&serde_json::to_vec(&recent).unwrap())?;
    }
    for a in doc["assets"].as_array_mut().unwrap() {
        a["offline"] = json!(!Path::new(text(a,"source")?).is_file());
    }
    Ok(json!({"path":path,"document":doc}))
}

pub fn content_hash(path: &Path) -> Result<String,String> {
    let mut f = fs::File::open(path).map_err(|e|e.to_string())?;
    let mut hash = Sha256::new(); let mut buffer = [0u8;65536];
    loop { let n = f.read(&mut buffer).map_err(|e|e.to_string())?; if n == 0 { break; } hash.update(&buffer[..n]); }
    Ok(format!("{:x}",hash.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (PathBuf, SidecarStore, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("spk-library-test-{}",id()));
        fs::create_dir_all(&root).unwrap();
        let original = root.join("synthetic.png"); fs::write(&original,b"synthetic fixture only").unwrap();
        let store = SidecarStore { dir: root.join("Sidecars") };
        let catalog = root.join("test.spkcatalog");
        call(&root,&store,&json!({"op":"create","path":catalog})).unwrap();
        (root,store,catalog,original)
    }
    #[test]
    fn variants_keep_originals_and_edits_independent() {
        let (root,store,catalog,original)=fixture();
        let hash = content_hash(&original).unwrap();
        store.save(&original,&json!({"adjustments":{"exposure":1}})).unwrap();
        let imported=call(&root,&store,&json!({"op":"import","path":catalog,"files":[original]})).unwrap();
        let id=&imported["document"]["assets"][0]["id"];
        let reply=call(&root,&store,&json!({"op":"variant","path":catalog,"id":id,"name":"Alternative"})).unwrap();
        let variant=PathBuf::from(reply["document"]["assets"][1]["path"].as_str().unwrap());
        assert_eq!(resolve_variant(&variant).unwrap(),original);
        assert_eq!(store.load(&variant).unwrap().unwrap()["adjustments"]["exposure"],1);
        store.save(&variant,&json!({"adjustments":{"exposure":2}})).unwrap();
        assert_eq!(store.load(&original).unwrap().unwrap()["adjustments"]["exposure"],1);
        assert_eq!(content_hash(&original).unwrap(),hash);
        let id=reply["document"]["assets"][1]["id"].clone();
        call(&root,&store,&json!({"op":"asset_remove","path":catalog,"id":id})).unwrap();
        assert!(original.is_file() && variant.is_file());
    }
    #[test]
    fn corrupt_parent_edit_leaves_catalog_and_variants_untouched() {
        let (root, store, catalog, original) = fixture();
        let imported = call(&root, &store, &json!({"op":"import","path":catalog,"files":[original]})).unwrap();
        let asset_id = &imported["document"]["assets"][0]["id"];
        let manifest = fs::read(catalog.join("library.json")).unwrap();
        fs::create_dir_all(&store.dir).unwrap();
        let damaged = b"{\"params\":";
        let edit = store.path_for(&original);
        fs::write(&edit, damaged).unwrap();

        let result = call(&root, &store, &json!({"op":"variant","path":catalog,"id":asset_id}));
        assert!(result.is_err());
        assert_eq!(fs::read(edit).unwrap(), damaged);
        assert_eq!(fs::read(catalog.join("library.json")).unwrap(), manifest);
        assert!(fs::read_dir(catalog.join("Variants")).unwrap().next().is_none());
    }
    #[test]
    fn relink_keeps_variant_identity_and_refuses_existing_edits() {
        let (root,store,catalog,original)=fixture();
        store.save(&original,&json!({"adjustments":{"exposure":1}})).unwrap();
        let imported=call(&root,&store,&json!({"op":"import","path":catalog,"files":[original]})).unwrap();
        let id=imported["document"]["assets"][0]["id"].clone();
        let reply=call(&root,&store,&json!({"op":"variant","path":catalog,"id":id,"name":"Alternative"})).unwrap();
        let variant=PathBuf::from(reply["document"]["assets"][1]["path"].as_str().unwrap());
        store.save(&variant,&json!({"adjustments":{"exposure":2}})).unwrap();
        let variant_id=reply["document"]["assets"][1]["id"].clone();
        let replacement=root.join("replacement.png");fs::copy(&original,&replacement).unwrap();
        store.save(&replacement,&json!({"adjustments":{"exposure":3}})).unwrap();
        let manifest=fs::read(catalog.join("library.json")).unwrap();let recipe=fs::read(&variant).unwrap();
        assert!(call(&root,&store,&json!({"op":"relink","path":catalog,"id":id,"source":replacement})).is_err());
        assert_eq!(fs::read(catalog.join("library.json")).unwrap(),manifest);assert_eq!(fs::read(&variant).unwrap(),recipe);
        assert_eq!(store.load(&replacement).unwrap().unwrap()["adjustments"]["exposure"],3);
        let relocated=root.join("relocated.png");fs::copy(&original,&relocated).unwrap();
        let result=call(&root,&store,&json!({"op":"relink","path":catalog,"id":id,"source":relocated})).unwrap();
        assert_eq!(result["document"]["assets"][0]["id"],id);assert_eq!(result["document"]["assets"][1]["id"],variant_id);
        assert_eq!(resolve_variant(&variant).unwrap(),relocated);
        assert_eq!(store.load(&relocated).unwrap().unwrap()["adjustments"]["exposure"],1);
        assert_eq!(store.load(&variant).unwrap().unwrap()["adjustments"]["exposure"],2);
        assert_eq!(store.load(&original).unwrap().unwrap()["adjustments"]["exposure"],1);assert!(original.is_file());
    }
    #[test]
    fn import_deduplicates_and_copy_never_overwrites() {
        let (root,store,catalog,original)=fixture();
        fs::write(catalog.join("Originals/synthetic.png"),b"existing unrelated file").unwrap();
        let first=call(&root,&store,&json!({"op":"import","path":catalog,"files":[original],"mode":"copy","dedupContent":true})).unwrap();
        assert_eq!(first["document"]["assets"].as_array().unwrap().len(),1);
        let copied=PathBuf::from(first["document"]["assets"][0]["path"].as_str().unwrap());
        assert_ne!(copied,original);
        assert_eq!(content_hash(&copied).unwrap(),content_hash(&original).unwrap());
        assert_eq!(fs::read(catalog.join("Originals/synthetic.png")).unwrap(),b"existing unrelated file");
        let duplicate=root.join("different-name.png");fs::copy(&original,&duplicate).unwrap();
        let again=call(&root,&store,&json!({"op":"import","path":catalog,"files":[original,duplicate],"dedupContent":true})).unwrap();
        assert_eq!(again["document"]["assets"].as_array().unwrap().len(),1);
    }
    #[test]
    fn unknown_versions_and_invalid_mutations_preserve_manifest() {
        let (root,store,catalog,_)=fixture();
        let original=fs::read(catalog.join("library.json")).unwrap();
        assert!(call(&root,&store,&json!({"op":"node_add","path":catalog,"name":"bad","kind":"album","parent":"missing"})).is_err());
        assert_eq!(fs::read(catalog.join("library.json")).unwrap(),original);
        let mut future:Value=serde_json::from_slice(&original).unwrap();future["schemaVersion"]=json!(10);
        fs::write(catalog.join("library.json"),serde_json::to_vec(&future).unwrap()).unwrap();
        assert!(call(&root,&store,&json!({"op":"open","path":catalog})).is_err());
        assert!(call(&root,&store,&json!({"op":"create","path":catalog})).is_err());
        assert_eq!(read_json(&catalog.join("library.json"),LIMIT).unwrap(),future);
    }
    #[test]
    fn linked_folder_sync_preserves_offline_assets_and_session_structure() {
        let (root,store,_,original)=fixture();
        let session=root.join("test.spksession");
        call(&root,&store,&json!({"op":"create","path":session})).unwrap();
        for d in ["Capture","Selects","Output","Trash"] { assert!(session.join(d).is_dir()); }
        let linked=root.join("linked");fs::create_dir(&linked).unwrap();fs::copy(&original,linked.join("photo.png")).unwrap();
        call(&root,&store,&json!({"op":"folder_add","path":session,"folder":linked})).unwrap();
        let synced=call(&root,&store,&json!({"op":"sync","path":session})).unwrap();
        assert_eq!(synced["document"]["assets"].as_array().unwrap().len(),1);
        // Rename only this test-owned fixture to simulate unplugging its volume.
        fs::rename(&linked,root.join("offline-fixture")).unwrap();
        let missing=call(&root,&store,&json!({"op":"sync","path":session})).unwrap();
        assert_eq!(missing["document"]["assets"].as_array().unwrap().len(),1);
        assert_eq!(missing["document"]["assets"][0]["offline"],true);
    }
}
