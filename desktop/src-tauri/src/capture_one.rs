//! Capture One schema mapping follows SpektraLab_library f4aced84 (MIT).
//! See licenses/SpektraLab_library-MIT.txt. Read only stable snapshot copies.
use std::{collections::HashMap,fs,io::Read,path::{Path,PathBuf}};
use serde_json::{json,Value};
use crate::sqlite_read::Reader;

fn field(v:&Value,key:&str)->String{v[key].as_str().map(str::to_owned).unwrap_or_default()}
fn number(v:&Value,key:&str)->i64{v[key].as_i64().unwrap_or(0)}
fn locate(path:&Path)->Result<PathBuf,String>{
    if path.is_file()&&path.extension().and_then(|s|s.to_str()).is_some_and(|s|s.eq_ignore_ascii_case("cocatalogdb")){return Ok(path.to_path_buf())}
    let entries=fs::read_dir(path).map_err(|e|e.to_string())?;
    let dbs=entries.filter_map(Result::ok).map(|e|e.path()).filter(|p|p.extension().and_then(|s|s.to_str()).is_some_and(|s|s.eq_ignore_ascii_case("cocatalogdb"))).collect::<Vec<_>>();
    if dbs.len()!=1{return Err("Choose a folder containing exactly one .cocatalogdb".into())}Ok(dbs[0].clone())
}
fn fingerprint(path:&Path)->Result<(u64,std::time::SystemTime,[u8;100]),String>{
    let mut f=fs::File::open(path).map_err(|e|e.to_string())?;let md=f.metadata().map_err(|e|e.to_string())?;
    let mut head=[0u8;100];f.read_exact(&mut head).map_err(|e|e.to_string())?;
    if &head[..16]!=b"SQLite format 3\0"{return Err("Not a SQLite catalogue".into())}
    Ok((md.len(),md.modified().map_err(|e|e.to_string())?,head))
}
fn busy(path:&Path)->bool{["-journal","-wal"].iter().any(|s|fs::metadata(format!("{}{s}",path.to_string_lossy())).is_ok_and(|m|m.len()>0))}
fn columns(db:&Reader,table:&str,wanted:&[&str],required:&[&str])->Result<Vec<Value>,String>{
    let schema=db.query(&format!("PRAGMA table_info({table})"))?;
    if schema.is_empty(){if required.is_empty(){return Ok(vec![])}return Err(format!("Unsupported Capture One schema: missing {table}"))}
    let names=schema.iter().map(|v|field(v,"name")).collect::<Vec<_>>();
    for c in required{if !names.iter().any(|n|n==c){return Err(format!("Unsupported Capture One schema: missing {table}.{c}"))}}
    let select=wanted.iter().map(|c|if names.iter().any(|n|n==c){if *c=="ZEXP_DATE"{"strftime('%Y-%m-%dT%H:%M:%S',ZEXP_DATE,'unixepoch') AS ZEXP_DATE".to_owned()}else{(*c).to_owned()}}else{format!("NULL AS {c}")}).collect::<Vec<_>>().join(",");
    db.query(&format!("SELECT {select} FROM {table}"))
}
pub fn read(path:&Path,scratch:&Path)->Result<Value,String>{
    if !path.is_absolute(){return Err("Choose an absolute Capture One path".into())}
    let database=locate(path)?;
    if busy(&database){return Err("Capture One is writing or has uncheckpointed changes; close it and retry".into())}
    fs::create_dir_all(scratch).map_err(|e|e.to_string())?;
    let stamp=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos();
    let copy=scratch.join(format!("c1-{}-{stamp}.sqlite",std::process::id()));
    let before=fingerprint(&database)?;
    let mut input=fs::File::open(&database).map_err(|e|e.to_string())?;
    let mut output=fs::OpenOptions::new().write(true).create_new(true).open(&copy).map_err(|e|e.to_string())?;
    std::io::copy(&mut input,&mut output).map_err(|e|e.to_string())?;drop(output);
    struct Snapshot(PathBuf);impl Drop for Snapshot{fn drop(&mut self){let _=fs::remove_file(&self.0);}}
    let _snapshot=Snapshot(copy.clone());
    if before!=fingerprint(&database)?||busy(&database){return Err("Capture One catalogue changed during copying; retry after closing Capture One".into())}
    let db=Reader::open(&copy)?;
    if db.query("PRAGMA quick_check")?.first().and_then(|r|r.as_object()).and_then(|o|o.values().next()).and_then(Value::as_str)!=Some("ok"){return Err("Capture One snapshot failed its integrity check".into())}
    let identity=columns(&db,"ZDOCUMENTCONTENT",&["ZDOCUMENTUUID"],&["ZDOCUMENTUUID"])?;
    let uuid=identity.first().map(|v|field(v,"ZDOCUMENTUUID")).filter(|s|!s.is_empty()).ok_or("Missing Capture One document identity")?;
    let entities=columns(&db,"ZENTITIES",&["Z_ENT","ZNAME"],&["Z_ENT","ZNAME"])?;
    let entities=entities.iter().map(|r|(number(r,"Z_ENT"),field(r,"ZNAME"))).collect::<HashMap<_,_>>();
    let locations=columns(&db,"ZPATHLOCATION",&["Z_PK","ZMACROOT","ZWINROOT","ZISRELATIVE","ZRELATIVEPATH"],&["Z_PK","ZISRELATIVE","ZRELATIVEPATH"])?;
    let mut folders=HashMap::new();
    let package=database.parent().ok_or("Missing catalogue folder")?;
    for row in &locations{
        let win=field(row,"ZWINROOT");
        let base=if number(row,"ZISRELATIVE")!=0{package.to_path_buf()}else if !win.is_empty(){PathBuf::from(win)}else{PathBuf::from(field(row,"ZMACROOT"))};
        let relative=field(row,"ZRELATIVEPATH").replace('\\',"/");
        folders.insert(number(row,"Z_PK"),base.join(relative.trim_start_matches('/')));
    }
    let images=columns(&db,"ZIMAGE",&["Z_PK","ZIMAGEUUID","ZIMAGEFILENAME","ZDISPLAYNAME","ZIMAGELOCATION","ZISTRASHED","ZWIDTH","ZHEIGHT","ZFILE_SIZE","ZCAMERA_MAKE","ZCAMERA_MODEL","ZCAMERA_LENS","ZISO","ZEXP_DATE"],&["Z_PK","ZIMAGEUUID","ZIMAGEFILENAME","ZIMAGELOCATION"])?;
    let variants=columns(&db,"ZVARIANT",&["Z_PK","ZVARIANTUUID","ZIMAGE","ZINDEX","ZCOMBINEDSETTINGS","ZADJUSTMENTLAYER"],&["Z_PK","ZVARIANTUUID","ZIMAGE","ZINDEX","ZCOMBINEDSETTINGS"])?;
    let mut by_image=HashMap::<i64,Vec<&Value>>::new();
    for v in &variants{by_image.entry(number(v,"ZIMAGE")).or_default().push(v);}
    let metadata=columns(&db,"ZVARIANTMETADATA",&["ZLAYER","ZBASIC_RATING","ZCOLOR_TAG_INDEX","ZCONTENT_KEYWORDS"],&["ZLAYER","ZBASIC_RATING"])?;
    let metadata=metadata.iter().map(|r|(number(r,"ZLAYER"),r)).collect::<HashMap<_,_>>();
    let collections=columns(&db,"ZCOLLECTION",&["Z_PK","Z_ENT","ZNAME","ZPARENT","ZSMARTCRITERIA"],&["Z_PK","Z_ENT","ZNAME","ZPARENT"])?;
    let membership=columns(&db,"ZIMAGEINCOLLECTION",&["ZCOLLECTION","ZIMAGE"],&["ZCOLLECTION","ZIMAGE"])?;
    let mut assets=Vec::new();
    for image in images{
        if number(&image,"ZISTRASHED")!=0{continue}
        let Some(folder)=folders.get(&number(&image,"ZIMAGELOCATION"))else{continue};
        let source=folder.join(field(&image,"ZIMAGEFILENAME"));if !crate::files::is_image(&source){continue}
        let mut children=by_image.remove(&number(&image,"Z_PK")).unwrap_or_default();children.sort_by_key(|v|number(v,"ZINDEX"));
        if children.is_empty(){children.push(&Value::Null)}
        for (index,variant) in children.iter().enumerate(){
            let layer=variant["ZCOMBINEDSETTINGS"].as_i64().unwrap_or_else(||number(variant,"ZADJUSTMENTLAYER"));
            let meta=metadata.get(&layer).copied().unwrap_or(&Value::Null);
            let keywords=field(meta,"ZCONTENT_KEYWORDS").split([';',',']).map(str::trim).filter(|s|!s.is_empty()).map(str::to_owned).collect::<Vec<_>>();
            assets.push(json!({"source":source,"imageKey":number(&image,"Z_PK"),"imageUuid":image["ZIMAGEUUID"],"variantUuid":variant["ZVARIANTUUID"],"variantIndex":index,
                "name":image["ZIMAGEFILENAME"],"size":image["ZFILE_SIZE"],"rating":number(meta,"ZBASIC_RATING").clamp(0,5),"colorIndex":number(meta,"ZCOLOR_TAG_INDEX"),"keywords":keywords,
                "metadata":{"make":image["ZCAMERA_MAKE"],"model":image["ZCAMERA_MODEL"],"lens":image["ZCAMERA_LENS"],"iso":image["ZISO"],"datetime_original":image["ZEXP_DATE"]}}));
        }
    }
    let nodes=collections.iter().filter_map(|r|{
        let entity=entities.get(&number(r,"Z_ENT"))?;
        let kind=match entity.as_str(){"ProjectCollection"=>"project","VirtualFolderCollection"=>"group","AlbumCollection"=>"album","SmartCollection"=>"smart_album",_=>return None};
        Some(json!({"key":r["Z_PK"],"parent":r["ZPARENT"],"name":r["ZNAME"],"kind":kind,"criteria":r["ZSMARTCRITERIA"],
            "images":membership.iter().filter(|m|m["ZCOLLECTION"]==r["Z_PK"]).map(|m|m["ZIMAGE"].clone()).collect::<Vec<_>>()}))
    }).collect::<Vec<_>>();
    Ok(json!({"uuid":uuid,"database":database,"assets":assets,"nodes":nodes}))
}

pub fn session_files(path:&Path)->Result<Vec<String>,String>{
    let folder=if path.is_file(){path.parent().ok_or("Session has no parent folder")?}else{path};
    let has_db=fs::read_dir(folder).map_err(|e|e.to_string())?.filter_map(Result::ok).any(|e|e.path().extension().and_then(|s|s.to_str()).is_some_and(|s|s.eq_ignore_ascii_case("cosessiondb")));
    if !folder.is_absolute()||!has_db{return Err("Choose a folder containing a .cosessiondb".into())}
    let mut pending=vec![folder.to_path_buf()];let mut out=Vec::new();
    while let Some(dir)=pending.pop(){
        for e in fs::read_dir(dir).map_err(|e|e.to_string())?{
            let e=e.map_err(|e|e.to_string())?;let md=fs::symlink_metadata(e.path()).map_err(|e|e.to_string())?;
            if md.file_type().is_symlink(){continue}
            #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if md.file_attributes()&0x400!=0{continue}}
            if md.is_dir(){if !["captureone","trash"].contains(&e.file_name().to_string_lossy().to_lowercase().as_str()){pending.push(e.path())}}
            else if md.is_file()&&crate::files::is_image(&e.path()){out.push(e.path().to_string_lossy().into_owned());}
        }
    }Ok(out)
}

#[cfg(all(test,windows))]
mod tests {
    use super::*;
    #[test]
    fn reads_synthetic_windows_catalogue_without_touching_source_and_refuses_hot_journal(){
        let stamp=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let root=std::env::temp_dir().join(format!("spk-c1-fixture-{stamp}"));fs::create_dir_all(&root).unwrap();
        let source=root.join("synthetic.cocatalogdb");
        {
            let db=Reader::create_fixture(&source).unwrap();
            for sql in [
                "CREATE TABLE ZDOCUMENTCONTENT(ZDOCUMENTUUID TEXT)","INSERT INTO ZDOCUMENTCONTENT VALUES('synthetic-document')",
                "CREATE TABLE ZENTITIES(Z_ENT INTEGER,ZNAME TEXT)","INSERT INTO ZENTITIES VALUES(1,'AlbumCollection')",
                "CREATE TABLE ZPATHLOCATION(Z_PK INTEGER,ZMACROOT TEXT,ZWINROOT TEXT,ZISRELATIVE INTEGER,ZRELATIVEPATH TEXT)","INSERT INTO ZPATHLOCATION VALUES(1,'','',1,'Originals')",
                "CREATE TABLE ZIMAGE(Z_PK INTEGER,ZIMAGEUUID TEXT,ZIMAGEFILENAME TEXT,ZIMAGELOCATION INTEGER,ZISTRASHED INTEGER,ZCAMERA_MODEL TEXT)","INSERT INTO ZIMAGE VALUES(1,'synthetic-image','test.NEF',1,0,'Synthetic camera')",
                "CREATE TABLE ZVARIANT(Z_PK INTEGER,ZVARIANTUUID TEXT,ZIMAGE INTEGER,ZINDEX INTEGER,ZCOMBINEDSETTINGS INTEGER)","INSERT INTO ZVARIANT VALUES(1,'synthetic-variant',1,127,1)",
                "CREATE TABLE ZVARIANTMETADATA(ZLAYER INTEGER,ZBASIC_RATING INTEGER,ZCOLOR_TAG_INDEX INTEGER,ZCONTENT_KEYWORDS TEXT)","INSERT INTO ZVARIANTMETADATA VALUES(1,4,3,'fixture;colour')",
                "CREATE TABLE ZCOLLECTION(Z_PK INTEGER,Z_ENT INTEGER,ZNAME TEXT,ZPARENT INTEGER)","INSERT INTO ZCOLLECTION VALUES(1,1,'Test album',NULL)",
                "CREATE TABLE ZIMAGEINCOLLECTION(ZCOLLECTION INTEGER,ZIMAGE INTEGER)","INSERT INTO ZIMAGEINCOLLECTION VALUES(1,1)",
            ]{db.query(sql).unwrap();}
        }
        let original=fs::read(&source).unwrap();
        let result=read(&source,&root.join("scratch")).unwrap();
        assert_eq!(PathBuf::from(result["assets"][0]["source"].as_str().unwrap()),root.join("Originals").join("test.NEF"));
        assert_eq!(result["assets"][0]["rating"],4);
        assert_eq!(result["assets"][0]["metadata"]["model"],"Synthetic camera");
        assert_eq!(result["nodes"][0]["images"],json!([1]));
        assert_eq!(fs::read(&source).unwrap(),original);
        assert_eq!(fs::read_dir(root.join("scratch")).unwrap().count(),0);
        fs::write(root.join("synthetic.cocatalogdb-journal"),b"active transaction").unwrap();
        assert!(read(&source,&root.join("scratch")).unwrap_err().contains("Capture One"));
        assert_eq!(fs::read(&source).unwrap(),original);
    }
}
