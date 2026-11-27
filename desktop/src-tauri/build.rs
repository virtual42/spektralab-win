fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu")
    {
        // Newer MinGW GCC endfile specs look up default-manifest.o via -B.
        // Supply an empty archive there: Tauri's .rc owns RT_MANIFEST #1.
        // Leave the compiler's CRT startup/termination files in place.
        let dir = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("mingw-manifest");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("default-manifest.o"), b"!<arch>\n").unwrap();
        println!("cargo:rustc-link-arg-bin=spektralab=-B{}/", dir.display());
    }
    println!("cargo:rerun-if-changed=windows-app-manifest.xml");
    let windows = tauri_build::WindowsAttributes::new()
        .app_manifest(include_str!("windows-app-manifest.xml"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("build desktop resources");
}
