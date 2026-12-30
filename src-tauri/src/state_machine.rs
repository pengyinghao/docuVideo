use crate::error::{AppError, AppResult};
use crate::models::{MaterialStatus, SegmentStatus, TaskStatus};

/// Validates allowed material lifecycle transitions (aligned with docs/06 & docs/14).
///
/// Allowed transitions:
/// - candidate      -> queued | waiting_upload | discarded
/// - queued         -> crawling | waiting_upload | failed | discarded
/// - crawling       -> ready | waiting_upload | failed
/// - waiting_upload -> ready | queued | failed | discarded
/// - failed         -> queued | waiting_upload | discarded
/// - ready          -> used | discarded
/// - used           -> ready  (cannot be discarded while actively referenced!)
/// - discarded      -> (terminal)
pub fn validate_material_transition(from: MaterialStatus, to: MaterialStatus) -> AppResult<()> {
    if from == to {
        return Ok(());
    }

    let allowed = match from {
        MaterialStatus::Candidate => matches!(
            to,
            MaterialStatus::Queued | MaterialStatus::WaitingUpload | MaterialStatus::Discarded
        ),
        MaterialStatus::Queued => matches!(
            to,
            MaterialStatus::Crawling
                | MaterialStatus::WaitingUpload
                | MaterialStatus::Failed
                | MaterialStatus::Discarded
        ),
        MaterialStatus::Crawling => matches!(
            to,
            MaterialStatus::Ready | MaterialStatus::WaitingUpload | MaterialStatus::Failed
        ),
        MaterialStatus::WaitingUpload => matches!(
            to,
            MaterialStatus::Ready
                | MaterialStatus::Queued
                | MaterialStatus::Failed
                | MaterialStatus::Discarded
        ),
        MaterialStatus::Failed => matches!(
            to,
            MaterialStatus::Queued | MaterialStatus::WaitingUpload | MaterialStatus::Discarded
        ),
        MaterialStatus::Ready => matches!(to, MaterialStatus::Used | MaterialStatus::Discarded),
        MaterialStatus::Used => matches!(to, MaterialStatus::Ready),
        MaterialStatus::Discarded => false,
    };

    if allowed {
        Ok(())
    } else {
        Err(AppError::invalid_transition(
            "material",
            from.as_str(),
            to.as_str(),
        ))
    }
}

/// Validates allowed task lifecycle transitions (aligned with docs/14 & RV-04 single-slot scheduler).
///
/// Honest pause semantics: sidecar execution cannot pause in-place, so only `queued` tasks
/// can be paused (removed from dispatch). Running tasks must be cancelled and retried.
///
/// Allowed transitions:
/// - queued    -> running | paused | cancelled
/// - running   -> completed | failed | cancelled
/// - paused    -> queued | cancelled (resume MUST re-enter the queue, never bypass the scheduler)
/// - completed -> (terminal)
/// - failed    -> (terminal; retry spawns a new attempt record keeping history intact)
/// - cancelled -> (terminal; retry spawns a new attempt record)
pub fn validate_task_transition(from: TaskStatus, to: TaskStatus) -> AppResult<()> {
    if from == to {
        return Ok(());
    }

    let allowed = match from {
        TaskStatus::Queued => matches!(
            to,
            TaskStatus::Running | TaskStatus::Paused | TaskStatus::Cancelled
        ),
        TaskStatus::Running => matches!(
            to,
            TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled
        ),
        TaskStatus::Paused => matches!(to, TaskStatus::Queued | TaskStatus::Cancelled),
        TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled => false,
    };

    if allowed {
        Ok(())
    } else if from == TaskStatus::Running && to == TaskStatus::Paused {
        Err(AppError::new(
            crate::error::ErrorCode::InvalidTransition,
            "暂停仅适用于排队中任务；运行中任务暂不支持原地暂停，请先取消后重试",
        )
        .with_details(serde_json::json!({
            "entity": "task",
            "from": "running",
            "to": "paused",
            "policy": "pause_queued_only",
            "fixAction": "cancel_then_retry",
        })))
    } else {
        Err(AppError::invalid_transition(
            "task",
            from.as_str(),
            to.as_str(),
        ))
    }
}

/// Validates export callback terminal status values (RV-01).
pub fn validate_export_result_status(status: &str) -> AppResult<&'static str> {
    match status.trim() {
        "completed" => Ok("completed"),
        "failed" => Ok("failed"),
        "cancelled" => Ok("cancelled"),
        other => Err(AppError::validation(format!(
            "Invalid export result status '{other}' (allowed: completed, failed, cancelled)"
        ))),
    }
}

/// Validates whether a task in `status` can spawn a retry attempt.
pub fn validate_task_retryable(status: TaskStatus) -> AppResult<()> {
    if matches!(status, TaskStatus::Failed | TaskStatus::Cancelled) {
        Ok(())
    } else {
        Err(AppError::invalid_transition(
            "task_retry",
            status.as_str(),
            "queued",
        ))
    }
}

/// Validates workbench segment keep/delete status transitions.
pub fn validate_segment_transition(from: SegmentStatus, to: SegmentStatus) -> AppResult<()> {
    let allowed = matches!(
        (from, to),
        (SegmentStatus::Keep, SegmentStatus::Keep)
            | (SegmentStatus::Keep, SegmentStatus::Delete)
            | (SegmentStatus::Delete, SegmentStatus::Keep)
            | (SegmentStatus::Delete, SegmentStatus::Delete)
    );
    if allowed {
        Ok(())
    } else {
        Err(AppError::invalid_transition(
            "workbench_segment",
            from.as_str(),
            to.as_str(),
        ))
    }
}

/// Lightweight deterministic detector for common Chinese AI-cliché phrases.
pub fn detect_de_ai_flags(text: &str) -> Vec<String> {
    const CLICHES: &[&str] = &[
        "首先",
        "其次",
        "不仅如此",
        "值得一提的是",
        "总而言之",
        "综上所述",
        "毋庸置疑",
        "毫无疑问",
        "换句话说",
        "由此可见",
    ];

    CLICHES
        .iter()
        .filter(|phrase| text.contains(**phrase))
        .map(|s| (*s).to_string())
        .collect()
}

/// Counts non-whitespace Unicode scalar characters in a script line.
pub fn count_script_chars(text: &str) -> i32 {
    text.chars().filter(|c| !c.is_whitespace()).count() as i32
}
