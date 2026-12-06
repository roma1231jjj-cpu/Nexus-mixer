//! Preset shelf: named full-mixer snapshots stored as JSON files in
//! Documents/Nexus-Mixer/Presets. The file format is the same `full-preset`
//! JSON the UI exports/imports by hand, so a shelf entry can be sent to a
//! file and back without any conversion.

use serde::Serialize;
use std::fs;
use std::path::PathBuf;

#[derive(Serialize, Clone, PartialEq, Debug)]
pub struct ShelfEntry {
    /// File stem (without .json) used by load/rename/delete.
    pub stem: String,
    pub name: String,
    pub note: String,
    pub saved_at: String,
}

/// Library folder shown in the UI and used for every shelf operation.
pub fn presets_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("NEXUS_PRESETS_DIR") {
        return PathBuf::from(dir);
    }
    let home = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .unwrap_or_default();
    home.join("Documents")
        .join("Nexus-Mixer")
        .join("Presets")
}

fn is_reserved_windows_name(stem: &str) -> bool {
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
    ) || {
        let upper = stem.to_ascii_uppercase();
        (1..=9).any(|n| upper == format!("COM{n}") || upper == format!("LPT{n}"))
    }
}

/// Filename-safe slug of a display name: printable, single dashes, no
/// Windows-reserved device names, capped at 60 chars.
pub fn slugify(name: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = true;
    for ch in name.chars() {
        let keep = ch.is_alphanumeric() || ch == ' ' || ch == '-' || ch == '_' || ch == '.';
        if !keep {
            if !last_dash {
                slug.push('-');
                last_dash = true;
            }
            continue;
        }
        if ch == ' ' {
            if !last_dash {
                slug.push('-');
                last_dash = true;
            }
            continue;
        }
        slug.push(ch);
        last_dash = false;
    }
    let slug = slug.trim_matches('-').to_string();
    let slug: String = slug.chars().take(60).collect();
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() || is_reserved_windows_name(&slug) {
        return "preset".to_string();
    }
    slug
}

fn read_entry(path: &std::path::Path, stem: &str) -> Option<ShelfEntry> {
    let raw = fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&raw).ok()?;
    Some(ShelfEntry {
        stem: stem.to_string(),
        name: value
            .get("name")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(stem)
            .to_string(),
        note: value
            .get("note")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_string(),
        saved_at: value
            .get("savedAt")
            .and_then(serde_json::Value::as_str)
            .unwrap_or_default()
            .to_string(),
    })
}

/// Every shelf preset, sorted by name (case-insensitive). Broken files are
/// skipped, never fatal.
pub fn list(dir: &std::path::Path) -> Vec<ShelfEntry> {
    let mut entries = Vec::new();
    let Ok(read) = fs::read_dir(dir) else {
        return entries;
    };
    for file in read.flatten() {
        let path = file.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Some(entry) = read_entry(&path, stem) {
            entries.push(entry);
        }
    }
    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    entries
}

/// Validate that the payload is a JSON object before it reaches the disk.
fn validated(value: &str) -> Result<serde_json::Value, String> {
    let value: serde_json::Value =
        serde_json::from_str(value).map_err(|e| format!("пресет не JSON: {e}"))?;
    if !value.is_object() {
        return Err("пресет должен быть JSON-объектом".to_string());
    }
    Ok(value)
}

/// Write (or overwrite) a shelf entry. Returns the file stem.
pub fn save(dir: &std::path::Path, name: &str, payload: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("пустое имя пресета".to_string());
    }
    validated(payload)?;
    fs::create_dir_all(dir).map_err(|e| format!("не создать папку полки: {e}"))?;
    let stem = slugify(name);
    let path = dir.join(format!("{stem}.json"));
    fs::write(&path, payload).map_err(|e| format!("не записать пресет: {e}"))?;
    Ok(stem)
}

fn stem_is_safe(stem: &str) -> Result<(), String> {
    let ok = !stem.is_empty()
        && stem.len() <= 80
        && stem
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' '))
        && !stem.starts_with('.')
        && !is_reserved_windows_name(stem);
    if ok {
        Ok(())
    } else {
        Err("недопустимое имя файла пресета".to_string())
    }
}

/// The raw JSON of one shelf entry, for the UI validator.
pub fn load(dir: &std::path::Path, stem: &str) -> Result<String, String> {
    stem_is_safe(stem)?;
    let payload = fs::read_to_string(dir.join(format!("{stem}.json")))
        .map_err(|e| format!("пресет не найден: {e}"))?;
    validated(&payload)?;
    Ok(payload)
}

/// Rename: the display name inside the JSON is rewritten and the file itself
/// moves to the slug of the new name.
pub fn rename(dir: &std::path::Path, from: &str, to: &str) -> Result<(), String> {
    stem_is_safe(from)?;
    let to = to.trim();
    if to.is_empty() {
        return Err("пустое имя пресета".to_string());
    }
    let payload = load(dir, from)?;
    let mut value = validated(&payload)?;
    value["name"] = serde_json::Value::String(to.to_string());
    let next_stem = slugify(to);
    let next_path = dir.join(format!("{next_stem}.json"));
    if next_path != dir.join(format!("{from}.json")) {
        if next_path.exists() {
            return Err("пресет с таким именем уже есть".to_string());
        }
        fs::remove_file(dir.join(format!("{from}.json")))
            .map_err(|e| format!("не убрать старый файл: {e}"))?;
    }
    fs::write(&next_path, serde_json::to_string_pretty(&value).unwrap_or(payload))
        .map_err(|e| format!("не записать пресет: {e}"))?;
    Ok(())
}

pub fn delete(dir: &std::path::Path, stem: &str) -> Result<(), String> {
    stem_is_safe(stem)?;
    fs::remove_file(dir.join(format!("{stem}.json"))).map_err(|e| format!("не удалить: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "nexus-shelf-{tag}-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    const PAYLOAD: &str = r#"{"app":"nexus-mixer","kind":"full-preset","version":1,"name":"Мой микс","savedAt":"2026-12-06T00:00:00Z","note":"тёплый эфир","state":{}}"#;

    #[test]
    fn slug_keeps_readable_names_and_drops_junk() {
        assert_eq!(slugify("Мой микс #1"), "Мой-микс-1");
        assert_eq!(slugify("  ///  "), "preset");
        assert_eq!(slugify("CON"), "preset");
        assert_eq!(slugify("a/b\\c:d*e?"), "a-b-c-d-e");
    }

    #[test]
    fn save_list_load_roundtrip() {
        let dir = TempDir::new("roundtrip");
        let stem = save(&dir.0, "Мой микс", PAYLOAD).unwrap();
        assert_eq!(stem, "Мой-микс");
        let entries = list(&dir.0);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "Мой микс");
        assert_eq!(entries[0].note, "тёплый эфир");
        let loaded = load(&dir.0, &stem).unwrap();
        assert!(loaded.contains("full-preset"));
    }

    #[test]
    fn rename_moves_the_file_and_rewrites_the_name() {
        let dir = TempDir::new("rename");
        let stem = save(&dir.0, "Старое имя", PAYLOAD).unwrap();
        rename(&dir.0, &stem, "Новое имя").unwrap();
        let entries = list(&dir.0);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].stem, "Новое-имя");
        assert_eq!(entries[0].name, "Новое имя");
        assert!(load(&dir.0, &stem).is_err());
    }

    #[test]
    fn rename_onto_existing_name_is_rejected() {
        let dir = TempDir::new("clash");
        let a = save(&dir.0, "Один", PAYLOAD).unwrap();
        save(&dir.0, "Два", PAYLOAD).unwrap();
        assert!(rename(&dir.0, &a, "Два").is_err());
        assert!(load(&dir.0, &a).is_ok());
    }

    #[test]
    fn delete_removes_exactly_one_entry() {
        let dir = TempDir::new("delete");
        let stem = save(&dir.0, "Временный", PAYLOAD).unwrap();
        save(&dir.0, "Остаётся", &PAYLOAD.replace("Мой микс", "Остаётся")).unwrap();
        delete(&dir.0, &stem).unwrap();
        let entries = list(&dir.0);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "Остаётся");
    }

    #[test]
    fn path_traversal_and_garbage_are_rejected() {
        let dir = TempDir::new("traversal");
        assert!(load(&dir.0, "..\\evil").is_err());
        assert!(load(&dir.0, ".hidden").is_err());
        assert!(save(&dir.0, "ok", "not json at all").is_err());
        assert!(save(&dir.0, "   ", PAYLOAD).is_err());
        assert!(list(&dir.0).is_empty());
    }
}
