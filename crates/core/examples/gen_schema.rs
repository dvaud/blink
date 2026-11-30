//! Rewrites the JSON Schemas in `schema/` from the Rust types.
//!
//! cargo run -p blink-core --example gen_schema

use std::path::Path;

fn main() -> std::io::Result<()> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../schema");
    std::fs::create_dir_all(&dir)?;
    for (name, json) in blink_core::schemas() {
        std::fs::write(dir.join(name), json)?;
        println!("wrote schema/{name}");
    }
    Ok(())
}
