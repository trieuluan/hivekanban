fn main() {
    // sqlx::migrate! embeds the directory at compile time. Track additions
    // as well as edits, even when no Rust source in this crate changed.
    println!("cargo:rerun-if-changed=migrations");
}
