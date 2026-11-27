use std::{io::Write, path::{Path,PathBuf}, process::{Command,Stdio}};
use serde_json::Value;

// ExifTool interprets named fields. TIFF directory entries also describe the
// storage type and byte length of private tags for which there is no decoder.
fn tiff_directory_tags(path:&Path)->Vec<(String,Value)> {
    use std::{collections::HashSet,fs::File,io::{Read,Seek,SeekFrom}};
    let mut tags=Vec::new();
    let Ok(mut f)=File::open(path)else{return tags};
    let mut header=[0u8;8];
    if f.read_exact(&mut header).is_err(){return tags;}
    let mut base=0u64;
    if header[..2]==[0xff,0xd8]{
        if f.seek(SeekFrom::Start(2)).is_err(){return tags;}
        loop{
            let mut marker=[0;4];
            if f.read_exact(&mut marker).is_err()||marker[0]!=255||matches!(marker[1],0xda|0xd9){return tags;}
            let length=u16::from_be_bytes([marker[2],marker[3]]);
            if length<2{return tags;}
            let Ok(start)=f.stream_position() else{return tags};
            if marker[1]==0xe1&&length>=16{
                let mut sig=[0;6];
                if f.read_exact(&mut sig).is_ok()&&&sig==b"Exif\0\0"{
                    base=start+6;if f.read_exact(&mut header).is_err(){return tags;}break;
                }
            }
            if f.seek(SeekFrom::Start(start+u64::from(length)-2)).is_err(){return tags;}
        }
    }
    let little=header[..2]==*b"II";
    if !little&&header[..2]!=*b"MM"{return tags;}
    let u16_at=|b:&[u8]|if little{u16::from_le_bytes([b[0],b[1]])}else{u16::from_be_bytes([b[0],b[1]])};
    let u32_at=|b:&[u8]|if little{u32::from_le_bytes([b[0],b[1],b[2],b[3]])}else{u32::from_be_bytes([b[0],b[1],b[2],b[3]])};
    if u16_at(&header[2..])!=42{return tags;}
    let types=[("",0u64),("BYTE",1),("ASCII",1),("SHORT",2),("LONG",4),("RATIONAL",8),("SBYTE",1),
        ("UNDEFINED",1),("SSHORT",2),("SLONG",4),("SRATIONAL",8),("FLOAT",4),("DOUBLE",8),("IFD",4)];
    let mut seen=HashSet::new();let mut dirs=vec![("IFD0".to_owned(),u32_at(&header[4..]))];
    while let Some((group,offset))=dirs.pop(){
        if offset==0||!seen.insert(offset)||seen.len()>128{continue;}
        let mut count=[0;2];
        if f.seek(SeekFrom::Start(base+u64::from(offset))).is_err()||f.read_exact(&mut count).is_err(){continue;}
        let n=u16_at(&count);if n>8192{continue;}
        for _ in 0..n{
            let mut e=[0;12];if f.read_exact(&mut e).is_err(){break;}
            let id=u16_at(&e);let kind=u16_at(&e[2..]);let items=u32_at(&e[4..]);let ptr=u32_at(&e[8..]);
            if items==1&&(kind==4||kind==13){
                if let Some(name)=match id{0x8769=>Some("ExifIFD"),0x8825=>Some("GPS"),0xa005=>Some("InteropIFD"),0x014a=>Some("SubIFD"),_=>None}{dirs.push((name.to_owned(),ptr));}
            }
            if let Some(&(label,size))=types.get(usize::from(kind)).filter(|x|x.1>0){
                let bytes=size*u64::from(items);let tag=format!("0x{id:04x}");
                tags.push((format!("TIFF · {group}:{tag}"),serde_json::json!({"id":tag,"desc":tag,"val":format!("{label} × {items} · {bytes} B")})));
            }
        }
        let mut next=[0;4];if f.read_exact(&mut next).is_ok(){dirs.push((format!("IFD@{:x}",u32_at(&next)),u32_at(&next)));}
    }
    tags
}
fn inspect(path: &Path) -> Result<Value, String> {
    let photo = crate::library::resolve_variant(path)?;
    if !photo.is_absolute() || !crate::files::is_image(&photo) || !photo.is_file() {
        return Err("请选择可读取的原片。".into());
    }
    let app = std::env::current_exe().map_err(|e|e.to_string())?;
    let folder = app.parent().ok_or("找不到程序目录")?.join("tools/metadata");
    let mut reader = Command::new(folder.join("exiftool.exe"));
    #[cfg(windows)] {
        use std::os::windows::process::CommandExt;
        reader.creation_flags(0x08000000);
    }
    reader.current_dir(folder).env("LC_ALL","C").env("LANG","C")
        .args(["-config", "", "-charset", "filename=utf8", "-j", "-G1:4", "-a", "-U",
            "-struct", "-H", "-l", "-n", "-t", "-api", "LargeFileSupport=1", "-api", "WindowsLongPath=1", "-@", "-"])
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child=reader.spawn().map_err(|_|"无法启动随程序提供的元数据读取器。")?;
    let sidecar=photo.with_extension("xmp");
    let sent=(||->std::io::Result<()>{
        let mut input=child.stdin.take().unwrap();
        for item in [&photo,&sidecar]{
            if item==&sidecar&&!sidecar.is_file(){continue;}
            writeln!(input,"{}",item.to_string_lossy())?;
        }
        Ok(())
    })();
    let output=child.wait_with_output().map_err(|e|e.to_string())?;
    sent.map_err(|_|"无法向读取器传递文件名。")?;
    let mut tables: Value = serde_json::from_slice(&output.stdout).map_err(|_|"无法读取此文件的元数据。".to_string())?;
    if !tables.is_array() { return Err("元数据格式无效。".into()); }
    if let Some(first)=tables.get_mut(0).and_then(Value::as_object_mut){first.extend(tiff_directory_tags(&photo));}
    Ok(tables)
}

#[tauri::command]
pub async fn photo_information(path: PathBuf) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move ||inspect(&path)).await.map_err(|e|e.to_string())?
}
