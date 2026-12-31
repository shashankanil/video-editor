fn main() {
    println!("cargo:rerun-if-changed=../ui");
    // The speech engine asks which macOS it is on, and the answer is in a library of clang's that Rust leaves out.
    if std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "macos") {
        let out = std::process::Command::new("clang").arg("--print-runtime-dir").output().expect("clang is needed to build this");
        println!("cargo:rustc-link-arg={}/libclang_rt.osx.a", String::from_utf8_lossy(&out.stdout).trim());
    }
    #[cfg(feature = "desktop")]
    tauri_build::build();
}
