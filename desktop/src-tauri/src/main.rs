// Prevents an additional console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
fn launch_through_short_name() -> Option<i32> {
    const RELAUNCHED: &str = "SPEKTRALAB_SHORT_PATH_LAUNCH";
    if std::env::var_os(RELAUNCHED).is_some() {
        std::env::remove_var(RELAUNCHED);
        return None;
    }
    let original = std::env::current_exe().ok()?;
    let alias = spektralab_lib::files::compatible_program_path(original.clone());
    if alias == original { return None; }
    let status = std::process::Command::new(alias)
        .args(std::env::args_os().skip(1))
        .env(RELAUNCHED, "1")
        .status().ok()?;
    Some(status.code().unwrap_or(1))
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--agent-files") {
        std::process::exit(spektralab_lib::agent_files::serve());
    }
    #[cfg(windows)]
    if let Some(code) = launch_through_short_name() { std::process::exit(code); }
    #[cfg(windows)]
    if tauri::webview_version().map_or(true, |v| v.trim().is_empty()) {
        #[link(name="user32")]
        extern "system" { fn MessageBoxW(hwnd:usize, text:*const u16, title:*const u16, flags:u32) -> i32; }
        let text: Vec<u16> = "SpektraLab 需要 Microsoft Edge WebView2 Runtime (x64)。请从 Microsoft 安装 Evergreen Runtime 后重开。\n\nInstall the Microsoft Edge WebView2 Evergreen Runtime (x64), then restart SpektraLab.\nhttps://developer.microsoft.com/microsoft-edge/webview2/\0".encode_utf16().collect();
        let title: Vec<u16> = "SpektraLab · WebView2\0".encode_utf16().collect();
        unsafe { MessageBoxW(0,text.as_ptr(),title.as_ptr(),0x10); }
        std::process::exit(2);
    }
    spektralab_lib::run()
}
