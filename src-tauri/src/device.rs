use std::process::Command;

use crate::models::DeviceInfo;

/// Probes host OS, CPU architecture, and unified/system memory.
/// Media toolchain probing (ffmpeg/ffprobe/yt-dlp/Python/MLX) belongs to the Python sidecar;
/// Rust only reflects the optional `ffmpeg_binary_path` setting if configured.
pub fn detect_device_info(configured_ffmpeg_path: Option<String>) -> DeviceInfo {
    let os = std::env::consts::OS.to_string();
    let arch = std::env::consts::ARCH.to_string();
    let is_apple_silicon = os == "macos" && arch == "aarch64";

    let os_version = detect_os_version(&os).unwrap_or_else(|| "unknown".to_string());
    let cpu_brand = detect_cpu_brand(&os).unwrap_or_else(|| {
        if is_apple_silicon {
            "Apple Silicon (arm64)".to_string()
        } else {
            format!("{os}/{arch}")
        }
    });
    let total_memory_bytes = detect_memory_bytes(&os).unwrap_or(16 * 1024 * 1024 * 1024);
    let total_memory_gb =
        ((total_memory_bytes as f64 / (1024.0 * 1024.0 * 1024.0)) * 10.0).round() / 10.0;

    DeviceInfo {
        os,
        os_version,
        arch,
        is_apple_silicon,
        cpu_brand,
        total_memory_bytes,
        total_memory_gb,
        recommended_concurrency: 1,
        configured_ffmpeg_path,
    }
}

fn detect_os_version(os: &str) -> Option<String> {
    if os == "macos" {
        let out = Command::new("sw_vers").arg("-productVersion").output().ok()?;
        if out.status.success() {
            let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !v.is_empty() {
                return Some(format!("macOS {v}"));
            }
        }
    }
    None
}

fn detect_cpu_brand(os: &str) -> Option<String> {
    if os == "macos" {
        let out = Command::new("sysctl")
            .args(["-n", "machdep.cpu.brand_string"])
            .output()
            .ok()?;
        if out.status.success() {
            let brand = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !brand.is_empty() {
                return Some(brand);
            }
        }
    }
    None
}

fn detect_memory_bytes(os: &str) -> Option<u64> {
    if os == "macos" {
        let out = Command::new("sysctl").args(["-n", "hw.memsize"]).output().ok()?;
        if out.status.success() {
            return String::from_utf8_lossy(&out.stdout).trim().parse::<u64>().ok();
        }
    }
    None
}
