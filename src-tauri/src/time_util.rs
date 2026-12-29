use std::time::{SystemTime, UNIX_EPOCH};

/// Returns the current UTC timestamp in ISO-8601 / RFC3339 format (e.g. `2026-12-29T13:30:00Z`).
pub fn now_iso8601() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    format_unix_seconds_utc(secs)
}

/// Converts Unix timestamp (seconds) into UTC RFC3339 string using Howard Hinnant's civil algorithm.
pub fn format_unix_seconds_utc(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hour = rem / 3600;
    let minute = (rem % 3600) / 60;
    let second = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{minute:02}:{second:02}Z")
}

/// Formats seconds as `MM:SS` (or `HH:MM:SS` if >= 1 hour).
pub fn format_mmss(total_sec: f64) -> String {
    let rounded = total_sec.max(0.0).round() as u64;
    let hours = rounded / 3600;
    let mins = (rounded % 3600) / 60;
    let secs = rounded % 60;
    if hours > 0 {
        format!("{hours:02}:{mins:02}:{secs:02}")
    } else {
        format!("{mins:02}:{secs:02}")
    }
}

/// Converts a civil UTC date `(year, month, day)` to Unix days since 1970-01-01.
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = m as u64;
    let d = d as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe as i64 - 719_468
}

/// Parses `YYYY-MM-DD...` prefix from an ISO-8601 string and returns days since epoch.
fn parse_iso_day(iso: &str) -> Option<i64> {
    let date = iso.get(..10)?;
    let mut parts = date.split('-');
    let y: i64 = parts.next()?.parse().ok()?;
    let m: u32 = parts.next()?.parse().ok()?;
    let d: u32 = parts.next()?.parse().ok()?;
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    Some(days_from_civil(y, m, d))
}

/// Returns inclusive day count since `created_at` (minimum 1 day).
pub fn days_since_iso8601(created_at: &str) -> i64 {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let today_day = now_secs.div_euclid(86_400);
    match parse_iso_day(created_at) {
        Some(start_day) => (today_day - start_day + 1).max(1),
        None => 1,
    }
}

/// Returns the last `n` UTC dates in ascending order as `YYYY-MM-DD`.
pub fn last_n_utc_dates(n: usize) -> Vec<String> {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let today_day = now_secs.div_euclid(86_400);
    let mut out = Vec::with_capacity(n);
    for offset in (0..n).rev() {
        let day_secs = (today_day - offset as i64) * 86_400;
        let iso = format_unix_seconds_utc(day_secs);
        out.push(iso[..10].to_string());
    }
    out
}
