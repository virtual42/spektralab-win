use super::{Control, Model, TransferError};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::io::AsyncReadExt;

const CHUNK: usize = 128 * 1024;

pub(super) fn copy_checked(
    mut input: impl Read, mut output: impl Write, control: &Control, mut progress: impl FnMut(u64),
) -> Result<u64, String> {
    let mut buffer = vec![0; CHUNK];
    let mut bytes = 0;
    loop {
        control.check()?;
        let count = match input.read(&mut buffer) {
            Ok(0) => return Ok(bytes),
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e.to_string()),
        };
        output.write_all(&buffer[..count]).map_err(|e| e.to_string())?;
        bytes += count as u64;
        progress(bytes);
    }
}

pub(super) fn import(
    folder: &Path, model: &Model, temp: &Path, control: &Control, progress: &mut dyn FnMut(u64),
) -> Result<(), String> {
    let source = [folder.join(&model.file), folder.join(&model.path), folder.join("Models").join(&model.file)]
        .into_iter().find(|p| p.is_file()).ok_or_else(|| format!("所选文件夹缺少 {}。", model.file))?;
    let input = File::open(source).map_err(|e| e.to_string())?;
    if input.metadata().map_err(|e| e.to_string())?.len() != model.bytes {
        return Err(format!("{} 文件大小不符。", model.file));
    }
    let out = File::create(temp).map_err(|e| e.to_string())?;
    copy_checked(input.take(model.bytes + 1), out, control, progress)?;
    Ok(())
}

fn failure(code: Option<i32>, http: &str) -> String {
    let reason = match code {
        Some(5 | 6) => "无法解析模型源或代理地址，请检查 DNS、网络或代理设置".to_owned(),
        Some(7) => "无法连接模型源，请检查网络或代理设置".to_owned(),
        Some(22) => match http.trim().parse::<u16>() {
            Ok(n @ 400..=599) => format!("模型源返回 HTTP {n}"),
            _ => "模型源返回 HTTP 错误".to_owned(),
        },
        Some(28) => "连接或传输超时，请检查网络后重试".to_owned(),
        Some(35 | 60) => "无法建立受信任的 HTTPS 连接，请检查系统时间、证书或代理设置".to_owned(),
        Some(63) => "模型源返回的数据超过清单大小".to_owned(),
        _ => format!("传输中断（curl {}）", code.map_or_else(|| "未知".into(), |c| c.to_string())),
    };
    format!("{reason}。也可以选择离线导入。")
}

pub(super) fn download(
    url: &str, model: &Model, temp: &Path, control: &Control, progress: &mut dyn FnMut(u64),
) -> Result<(), TransferError> {
    let curl = PathBuf::from(std::env::var_os("SystemRoot").ok_or("Windows system directory unavailable")?)
        .join("System32/curl.exe");
    let mut command = tokio::process::Command::new(curl);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    command.args(["--disable", "--fail", "--silent", "--location", "--proto", "=https",
        "--proto-redir", "=https", "--connect-timeout", "20", "--max-time", "1800",
        "--speed-limit", "1", "--speed-time", "60", "--max-filesize", &model.bytes.to_string(),
        "--write-out", "%{stderr}%{http_code}"]).arg(url)
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut out = File::create(temp).map_err(|e| e.to_string())?;
    tauri::async_runtime::block_on(async {
        let mut child = command.spawn().map_err(|_| "系统下载工具不可用，请从离线文件夹安装。")?;
        let mut stdout = child.stdout.take().ok_or("无法读取模型下载数据。")?;
        let mut buf = vec![0; CHUNK];
        let mut bytes = 0;
        // Keep cancellation responsive even while DNS or TLS has produced no body.
        let result: Result<(), String> = async {
            loop {
                control.check()?;
                let count = tokio::select! {
                    n = stdout.read(&mut buf) => n.map_err(|e| e.to_string())?,
                    _ = tokio::time::sleep(Duration::from_millis(100)) => continue,
                };
                if count == 0 { return Ok(()); }
                bytes += count as u64;
                if bytes > model.bytes { return Err("下载超过清单中的文件大小。".into()); }
                out.write_all(&buf[..count]).map_err(|_| "无法写入模型，请检查磁盘空间或写入权限。")?;
                progress(bytes);
            }
        }.await;
        if let Err(e) = result {
            let _ = child.kill().await;
            return Err(e.into());
        }
        let exit = child.wait().await.map_err(|e| e.to_string())?;
        if exit.success() { return Ok(()); }
        let mut http = String::new();
        if let Some(err) = child.stderr.take() {
            let _ = err.take(32).read_to_string(&mut http).await;
        }
        Err(TransferError::Remote(failure(exit.code(), &http)))
    })
}
