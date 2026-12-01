//! Rewrites the generated files (TypeScript bindings and JSON Schemas) from the Rust types.
//!
//! cargo run -p blink-core --example codegen

use std::path::Path;

fn main() -> std::io::Result<()> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    for (path, contents) in blink_core::generated_files() {
        let target = root.join(&path);
        if std::fs::read_to_string(&target).ok().as_deref() == Some(contents.as_str()) {
            continue;
        }
        if let Some(dir) = target.parent() {
            std::fs::create_dir_all(dir)?;
        }
        std::fs::write(&target, contents)?;
        println!("wrote {path}");
    }
    Ok(())
}
