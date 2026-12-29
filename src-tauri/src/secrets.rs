use std::collections::HashMap;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::{Database, APP_IDENTIFIER};
use crate::error::{AppError, AppResult};
use crate::time_util::now_iso8601;

const HEX_PREFIX: &str = "dvhex:";

/// Public metadata returned to the frontend. Plaintext secret values are NEVER exposed via IPC.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SecretInfo {
    pub key: String,
    pub exists: bool,
    pub masked_value: Option<String>,
    pub updated_at: Option<String>,
}

/// Abstract backend for OS keychain storage so tests can inject an in-memory fake.
pub trait SecretBackend: Send + Sync {
    fn set(&self, service: &str, key: &str, value: &str) -> AppResult<()>;
    fn get(&self, service: &str, key: &str) -> AppResult<Option<String>>;
    fn delete(&self, service: &str, key: &str) -> AppResult<()>;
}

/// In-memory secret backend used in unit/integration tests without touching the host Keychain.
#[derive(Clone, Default)]
pub struct InMemorySecretBackend {
    store: Arc<Mutex<HashMap<(String, String), String>>>,
}

impl InMemorySecretBackend {
    pub fn new() -> Self {
        Self::default()
    }
}

impl SecretBackend for InMemorySecretBackend {
    fn set(&self, service: &str, key: &str, value: &str) -> AppResult<()> {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| AppError::internal("Secret store mutex poisoned"))?;
        guard.insert((service.to_string(), key.to_string()), value.to_string());
        Ok(())
    }

    fn get(&self, service: &str, key: &str) -> AppResult<Option<String>> {
        let guard = self
            .store
            .lock()
            .map_err(|_| AppError::internal("Secret store mutex poisoned"))?;
        Ok(guard.get(&(service.to_string(), key.to_string())).cloned())
    }

    fn delete(&self, service: &str, key: &str) -> AppResult<()> {
        let mut guard = self
            .store
            .lock()
            .map_err(|_| AppError::internal("Secret store mutex poisoned"))?;
        guard.remove(&(service.to_string(), key.to_string()));
        Ok(())
    }
}

/// macOS Keychain backend using `/usr/bin/security -i` over stdin so secret values
/// are never placed into process command-line arguments (`argv`).
/// Hex-encodes values (`dvhex:...`) to safely round-trip Unicode, quotes, and newlines.
///
/// NOTE (需核实): For App Store / hardened sandbox distribution, evaluate migrating
/// from `/usr/bin/security` CLI to native `security-framework` / Keychain Services APIs.
#[cfg(target_os = "macos")]
pub struct MacOsKeychainBackend;

#[cfg(target_os = "macos")]
impl SecretBackend for MacOsKeychainBackend {
    fn set(&self, service: &str, key: &str, value: &str) -> AppResult<()> {
        let encoded = encode_secret_hex(value);
        let cmd_line = format!(
            "add-generic-password -U -s \"{service}\" -a \"{key}\" -w \"{encoded}\"\n"
        );
        let output = run_security_interactive(&cmd_line)?;
        if !output.status.success() {
            return Err(AppError::internal(format!(
                "macOS Keychain write failed (exit {:?})",
                output.status.code()
            )));
        }
        Ok(())
    }

    fn get(&self, service: &str, key: &str) -> AppResult<Option<String>> {
        let output = Command::new("/usr/bin/security")
            .args(["find-generic-password", "-s", service, "-a", key, "-w"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| AppError::internal(format!("Failed to invoke security CLI: {e}")))?;

        if !output.status.success() {
            // Exit code 44 = errSecItemNotFound
            if output.status.code() == Some(44) {
                return Ok(None);
            }
            return Err(AppError::internal(format!(
                "macOS Keychain read failed (exit {:?})",
                output.status.code()
            )));
        }

        let raw = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if raw.is_empty() {
            return Ok(None);
        }
        Ok(Some(decode_secret_hex_or_raw(&raw)))
    }

    fn delete(&self, service: &str, key: &str) -> AppResult<()> {
        let output = Command::new("/usr/bin/security")
            .args(["delete-generic-password", "-s", service, "-a", key])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| AppError::internal(format!("Failed to invoke security CLI: {e}")))?;

        if !output.status.success() && output.status.code() != Some(44) {
            return Err(AppError::internal(format!(
                "macOS Keychain delete failed (exit {:?})",
                output.status.code()
            )));
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
fn run_security_interactive(stdin_script: &str) -> AppResult<std::process::Output> {
    let mut child = Command::new("/usr/bin/security")
        .arg("-i")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| AppError::internal(format!("Failed to spawn security CLI: {e}")))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(stdin_script.as_bytes())
            .map_err(|e| AppError::internal(format!("Failed to write to security stdin: {e}")))?;
    }

    child
        .wait_with_output()
        .map_err(|e| AppError::internal(format!("Failed waiting for security CLI: {e}")))
}

#[cfg(not(target_os = "macos"))]
pub struct UnsupportedSecretBackend;

#[cfg(not(target_os = "macos"))]
impl SecretBackend for UnsupportedSecretBackend {
    fn set(&self, _service: &str, _key: &str, _value: &str) -> AppResult<()> {
        Err(AppError::not_implemented(
            "OS keychain integration is currently implemented for macOS only",
        ))
    }

    fn get(&self, _service: &str, _key: &str) -> AppResult<Option<String>> {
        Err(AppError::not_implemented(
            "OS keychain integration is currently implemented for macOS only",
        ))
    }

    fn delete(&self, _service: &str, _key: &str) -> AppResult<()> {
        Err(AppError::not_implemented(
            "OS keychain integration is currently implemented for macOS only",
        ))
    }
}

pub fn default_secret_backend() -> Arc<dyn SecretBackend> {
    #[cfg(target_os = "macos")]
    {
        Arc::new(MacOsKeychainBackend)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Arc::new(UnsupportedSecretBackend)
    }
}

/// Manages OS Keychain secrets and records metadata-only references (`secret_refs`) in SQLite.
/// Plaintext secret values are never logged and never written to SQLite.
#[derive(Clone)]
pub struct SecretService {
    db: Database,
    backend: Arc<dyn SecretBackend>,
    service_name: String,
}

impl SecretService {
    pub fn new(db: Database, backend: Arc<dyn SecretBackend>) -> Self {
        Self::with_service_name(db, backend, APP_IDENTIFIER)
    }

    pub fn with_service_name(
        db: Database,
        backend: Arc<dyn SecretBackend>,
        service_name: impl Into<String>,
    ) -> Self {
        Self {
            db,
            backend,
            service_name: service_name.into(),
        }
    }

    pub fn set_secret(&self, key: &str, value: &str) -> AppResult<SecretInfo> {
        let clean_key = validate_secret_key(key)?;
        if value.trim().is_empty() {
            return Err(AppError::validation("Secret value cannot be empty"));
        }

        // Write secret strictly to OS keychain backend (never SQLite, never logs).
        self.backend.set(&self.service_name, clean_key, value)?;

        let masked = mask_secret(value);
        let now = now_iso8601();
        let conn = self.db.lock()?;
        conn.execute(
            "INSERT INTO secret_refs (key, service, masked_preview, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(key) DO UPDATE SET
               service = excluded.service,
               masked_preview = excluded.masked_preview,
               updated_at = excluded.updated_at",
            params![clean_key, self.service_name, masked, now],
        )?;

        Ok(SecretInfo {
            key: clean_key.to_string(),
            exists: true,
            masked_value: Some(masked),
            updated_at: Some(now),
        })
    }

    /// Returns masked presence metadata for the frontend (never returns plaintext secret!).
    pub fn get_secret_info(&self, key: &str) -> AppResult<SecretInfo> {
        let clean_key = validate_secret_key(key)?;
        let row: Option<(String, String)> = {
            let conn = self.db.lock()?;
            conn.query_row(
                "SELECT masked_preview, updated_at FROM secret_refs WHERE key = ?1",
                params![clean_key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?
        };

        // Cross-check presence against backend without returning plaintext.
        match self.backend.get(&self.service_name, clean_key)? {
            Some(val) => {
                let masked = row
                    .as_ref()
                    .map(|(m, _)| m.clone())
                    .filter(|m| !m.is_empty())
                    .unwrap_or_else(|| mask_secret(&val));
                Ok(SecretInfo {
                    key: clean_key.to_string(),
                    exists: true,
                    masked_value: Some(masked),
                    updated_at: row.map(|(_, ts)| ts),
                })
            }
            None => Ok(SecretInfo {
                key: clean_key.to_string(),
                exists: false,
                masked_value: None,
                updated_at: None,
            }),
        }
    }

    /// Deletes a secret from both the OS keychain backend and the SQLite metadata reference table.
    pub fn delete_secret(&self, key: &str) -> AppResult<()> {
        let clean_key = validate_secret_key(key)?;
        self.backend.delete(&self.service_name, clean_key)?;
        let conn = self.db.lock()?;
        conn.execute("DELETE FROM secret_refs WHERE key = ?1", params![clean_key])?;
        Ok(())
    }

    /// Lists known secret metadata entries from SQLite (never returns plaintext values).
    pub fn list_secret_keys(&self) -> AppResult<Vec<SecretInfo>> {
        let conn = self.db.lock()?;
        let mut stmt = conn.prepare(
            "SELECT key, masked_preview, updated_at FROM secret_refs ORDER BY key ASC",
        )?;
        let mut out = Vec::new();
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?;
        for row in rows {
            let (key, masked, updated_at) = row?;
            out.push(SecretInfo {
                key,
                exists: true,
                masked_value: if masked.is_empty() {
                    None
                } else {
                    Some(masked)
                },
                updated_at: Some(updated_at),
            });
        }
        Ok(out)
    }

    /// Rust-internal helper for passing credentials to outbound requests or supervised sidecar env.
    /// Intentionally NOT exposed as a Tauri command so plaintext never crosses into the WebView.
    pub fn get_secret_plaintext_internal(&self, key: &str) -> AppResult<Option<String>> {
        let clean_key = validate_secret_key(key)?;
        self.backend.get(&self.service_name, clean_key)
    }
}

pub fn validate_secret_key(key: &str) -> AppResult<&str> {
    let trimmed = key.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err(AppError::validation(
            "Secret key must be between 1 and 128 characters",
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.')
    {
        return Err(AppError::validation(
            "Secret key may only contain ASCII letters, digits, '_', '-', and '.'",
        ));
    }
    Ok(trimmed)
}

/// Masks a secret value so only minimal prefix/suffix hints are shown in UI.
pub fn mask_secret(value: &str) -> String {
    let chars: Vec<char> = value.chars().collect();
    if chars.len() <= 6 {
        return "****".to_string();
    }
    if chars.len() <= 10 {
        let head: String = chars[..2].iter().collect();
        let tail: String = chars[chars.len() - 2..].iter().collect();
        return format!("{head}****{tail}");
    }
    let head: String = chars[..3].iter().collect();
    let tail: String = chars[chars.len() - 4..].iter().collect();
    format!("{head}****{tail}")
}

#[cfg(any(target_os = "macos", test))]
fn encode_secret_hex(value: &str) -> String {
    let mut hex = String::with_capacity(HEX_PREFIX.len() + value.len() * 2);
    hex.push_str(HEX_PREFIX);
    for byte in value.as_bytes() {
        hex.push_str(&format!("{byte:02x}"));
    }
    hex
}

#[cfg(any(target_os = "macos", test))]
fn decode_secret_hex_or_raw(raw: &str) -> String {
    let Some(hex_part) = raw.strip_prefix(HEX_PREFIX) else {
        return raw.to_string();
    };
    if hex_part.len() % 2 != 0 {
        return raw.to_string();
    }
    let mut bytes = Vec::with_capacity(hex_part.len() / 2);
    for chunk in hex_part.as_bytes().as_chunks::<2>().0 {
        let Ok(pair) = std::str::from_utf8(chunk) else {
            return raw.to_string();
        };
        let Ok(b) = u8::from_str_radix(pair, 16) else {
            return raw.to_string();
        };
        bytes.push(b);
    }
    String::from_utf8(bytes).unwrap_or_else(|_| raw.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mask_secret_and_hex_roundtrip() {
        assert_eq!(mask_secret("1234"), "****");
        assert_eq!(mask_secret("123456"), "****");
        assert_eq!(mask_secret("abcdefgh"), "ab****gh");
        assert_eq!(mask_secret("sk-1234567890abcd"), "sk-****abcd");

        let complex = "sk-proj-\"quote\"\nline2-中文🔑";
        let encoded = encode_secret_hex(complex);
        assert!(encoded.starts_with(HEX_PREFIX));
        assert!(!encoded.contains('\n'));
        assert!(!encoded.contains('"'));
        assert_eq!(decode_secret_hex_or_raw(&encoded), complex);
    }
}
