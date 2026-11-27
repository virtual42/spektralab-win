//! Counts known app-owned categories. Cleanup accepts a category, never a path.
use std::{fs,path::Path};
use serde_json::{json,Value};
fn plain(md:&fs::Metadata)->bool {
    if md.file_type().is_symlink(){return false}
    #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if md.file_attributes()&0x400!=0{return false}}
    true
}
fn usage(path:&Path)->Result<(u64,u64),String>{
    let mut pending=vec![(path.to_path_buf(),0)];let mut bytes=0;let mut count=0;
    while let Some((p,depth))=pending.pop(){
        if depth>64{return Err("Storage tree exceeds depth limit".into())}
        let md=match fs::symlink_metadata(&p){Ok(m)=>m,Err(e)if e.kind()==std::io::ErrorKind::NotFound=>continue,Err(e)=>return Err(e.to_string())};
        if !plain(&md){continue}
        if md.is_file(){bytes+=md.len();count+=1;if count>1000000{return Err("Storage tree exceeds file limit".into())}}
        else if md.is_dir(){for e in fs::read_dir(&p).map_err(|e|e.to_string())?{pending.push((e.map_err(|e|e.to_string())?.path(),depth+1));}}
    }Ok((bytes,count))
}
pub fn status(root:&Path,catalog:Option<&Path>)->Result<Value,String>{
    let mut rows=Vec::new();
    for (key,name,folder,clearable) in [("edits","照片编辑","Sidecars",false),("history","编辑历史","History",true),("watermarks","水印素材","Watermarks",false),("snapshots","外部目录临时副本","LibrarySnapshots",true),("presets","调色预设","Looks",false)]{
        let (bytes,files)=usage(&root.join(folder))?;rows.push(json!({"key":key,"name":name,"bytes":bytes,"files":files,"clearable":clearable}));
    }
    if let Some(path)=catalog{
        crate::library::read(path)?;
        for (key,name,folders) in [("originals","当前图库内原件",vec!["Originals","Capture","Selects","Trash"]),("output","当前图库导出",vec!["Output"]),("variants","当前图库变体",vec!["Variants"])]{
            let mut bytes=0;let mut files=0;for folder in folders{let (b,f)=usage(&path.join(folder))?;bytes+=b;files+=f;}
            rows.push(json!({"key":key,"name":name,"bytes":bytes,"files":files,"clearable":false}));
        }
    }Ok(json!(rows))
}
pub fn clear(root:&Path,category:&str)->Result<u64,String>{
    let folder=match category{"history"=>"History","snapshots"=>"LibrarySnapshots",_=>return Err("This category cannot be cleared".into())};
    let path=root.join(folder);
    let md=match fs::symlink_metadata(&path){Ok(md)=>md,Err(e)if e.kind()==std::io::ErrorKind::NotFound=>return Ok(0),Err(e)=>return Err(e.to_string())};
    if !plain(&md)||!md.is_dir(){return Err("Storage category is not an app-owned plain directory".into())}
    let mut removed=0;
    for entry in fs::read_dir(&path).map_err(|e|e.to_string())?{
        let e=entry.map_err(|e|e.to_string())?;let name=e.file_name().to_string_lossy().into_owned();let md=fs::symlink_metadata(e.path()).map_err(|e|e.to_string())?;
        let owned=if category=="history"{name.len()==69&&name.ends_with(".json")&&name.as_bytes()[..64].iter().all(|b|b.is_ascii_hexdigit())}
            else{name.starts_with("c1-")&&name.ends_with(".sqlite")&&name[3..name.len()-7].bytes().all(|b|b.is_ascii_digit()||b==b'-')};
        if owned&&md.is_file()&&plain(&md){fs::remove_file(e.path()).map_err(|e|e.to_string())?;removed+=md.len();}
    }Ok(removed)
}
#[cfg(test)]mod tests{
    use super::*;
    #[test]fn cleanup_only_removes_owned_history_files(){
        let root=std::env::temp_dir().join(format!("spk-storage-{}",std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(root.join("History")).unwrap();fs::create_dir_all(root.join("Sidecars")).unwrap();
        fs::write(root.join("History").join(format!("{}.json","a".repeat(64))),b"history").unwrap();
        fs::write(root.join("History/keep.json"),b"keep").unwrap();fs::write(root.join("Sidecars/edit.json"),b"edit").unwrap();
        assert!(clear(&root,"edits").is_err());assert_eq!(clear(&root,"history").unwrap(),7);
        assert_eq!(fs::read(root.join("History/keep.json")).unwrap(),b"keep");assert_eq!(fs::read(root.join("Sidecars/edit.json")).unwrap(),b"edit");
        let rows=status(&root,None).unwrap();assert_eq!(rows[0]["bytes"],4);assert_eq!(rows[1]["bytes"],4);
    }
}
