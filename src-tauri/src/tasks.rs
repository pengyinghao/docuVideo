use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::Emitter;

use crate::error::AppResult;
use crate::models::{
    BudgetState, CreateTaskInput, QueueState, StartupRecoveryReport, TaskCompleteCallback,
    TaskFailCallback, TaskProgressCallback, TaskRecord, TaskStatus,
};
use crate::repo::Repository;
use crate::time_util::now_iso8601;

/// Tauri event channel name for incremental task progress updates pushed to the frontend.
pub const EVENT_TASK_PROGRESS: &str = "task://progress";
/// Local single-machine default concurrency slot limit (docs/11).
pub const DEFAULT_MAX_CONCURRENCY: usize = 1;
/// Default maximum number of waiting `queued` tasks allowed in the local queue.
pub const DEFAULT_QUEUE_LIMIT: usize = 50;
/// Minimum interval between persisted/emitted non-terminal progress updates for the same task.
pub const PROGRESS_THROTTLE_INTERVAL: Duration = Duration::from_millis(150);
/// Progress delta threshold that may bypass throttling after a short cooldown.
pub const PROGRESS_THROTTLE_FORCE_DELTA: i32 = 10;
/// Minimum cooldown even when progress jumps rapidly by >= `PROGRESS_THROTTLE_FORCE_DELTA`.
pub const PROGRESS_THROTTLE_MIN_COOLDOWN: Duration = Duration::from_millis(50);

struct ProgressThrottleState {
    last_persisted_at: Instant,
    last_progress: i32,
    last_stage: String,
    last_status: TaskStatus,
    last_record: TaskRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgressEvent {
    pub task_id: String,
    pub seq: u64,
    pub stage: String,
    pub status: TaskStatus,
    pub progress: i32,
    pub message: Option<String>,
    pub timestamp: String,
}

/// Event emission abstraction so progress updates work both via `tauri::AppHandle` and in unit tests.
pub trait ProgressEmitter: Send + Sync {
    fn emit_progress(&self, event: &TaskProgressEvent) -> AppResult<()>;
}

/// Tauri-backed progress emitter sending `task://progress` events to desktop windows.
pub struct TauriProgressEmitter {
    app: tauri::AppHandle,
}

impl TauriProgressEmitter {
    pub fn new(app: tauri::AppHandle) -> Self {
        Self { app }
    }
}

impl ProgressEmitter for TauriProgressEmitter {
    fn emit_progress(&self, event: &TaskProgressEvent) -> AppResult<()> {
        self.app
            .emit(EVENT_TASK_PROGRESS, event)
            .map_err(|e| crate::error::AppError::internal(format!("Failed to emit event: {e}")))
    }
}

/// In-memory emitter used in unit/integration tests and headless mode.
#[derive(Clone, Default)]
pub struct RecordingEmitter {
    events: Arc<Mutex<Vec<TaskProgressEvent>>>,
}

impl RecordingEmitter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn snapshot(&self) -> Vec<TaskProgressEvent> {
        self.events
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }
}

impl ProgressEmitter for RecordingEmitter {
    fn emit_progress(&self, event: &TaskProgressEvent) -> AppResult<()> {
        if let Ok(mut guard) = self.events.lock() {
            guard.push(event.clone());
        }
        Ok(())
    }
}

/// Manages task records in SQLite (sole writer) and emits `task://progress` events.
/// Heavy execution & scheduling are driven by the Python sidecar, which reports updates back to Rust.
#[derive(Clone)]
pub struct TaskService {
    repo: Repository,
    seq: Arc<AtomicU64>,
    emitter: Arc<dyn ProgressEmitter>,
    max_concurrency: usize,
    queue_limit: usize,
    progress_throttle: Arc<Mutex<HashMap<String, ProgressThrottleState>>>,
}

impl TaskService {
    pub fn new(repo: Repository, emitter: Arc<dyn ProgressEmitter>) -> Self {
        Self {
            repo,
            seq: Arc::new(AtomicU64::new(0)),
            emitter,
            max_concurrency: DEFAULT_MAX_CONCURRENCY,
            queue_limit: DEFAULT_QUEUE_LIMIT,
            progress_throttle: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn with_limits(mut self, max_concurrency: usize, queue_limit: usize) -> Self {
        self.max_concurrency = max_concurrency.max(1);
        self.queue_limit = queue_limit.max(1);
        self
    }

    pub fn repo(&self) -> &Repository {
        &self.repo
    }

    pub fn effective_max_concurrency(&self) -> usize {
        self.repo
            .get_settings()
            .map(|s| s.max_heavy_concurrency.max(1))
            .unwrap_or(self.max_concurrency)
            .min(self.max_concurrency.max(1))
    }

    /// Creates a new `queued` task in SQLite (enforcing queue cap and budget reservation)
    /// and emits the initial `task://progress` event.
    pub fn enqueue(&self, input: CreateTaskInput) -> AppResult<TaskRecord> {
        let task = self
            .repo
            .create_task_with_queue_limit(input, Some(self.queue_limit))?;
        self.emit_event(&task.id, &task.stage, task.status, task.progress, None)?;
        Ok(task)
    }

    /// Attempts to start the highest-priority oldest queued task if a local slot is free.
    /// Returns `Ok(None)` when the single-slot scheduler is already occupied or the queue is empty.
    pub fn dispatch_next(&self) -> AppResult<Option<TaskRecord>> {
        let limit = self.effective_max_concurrency();
        let next = self.repo.dispatch_next_queued_task(limit)?;
        if let Some(ref task) = next {
            self.emit_event(
                &task.id,
                &task.stage,
                task.status,
                task.progress,
                Some("已获得单机调度槽位，开始执行".to_string()),
            )?;
        }
        Ok(next)
    }

    /// Recovers interrupted `running` tasks back to `queued` on startup and reconciles
    /// orphaned budget reservations on terminal tasks.
    pub fn recover_on_startup(&self) -> AppResult<StartupRecoveryReport> {
        let report = self.repo.recover_interrupted_tasks()?;
        for tid in &report.recovered_task_ids {
            if let Ok(task) = self.repo.get_task(tid) {
                let _ = self.emit_event(
                    &task.id,
                    &task.stage,
                    task.status,
                    task.progress,
                    Some("应用重启，已标记中断并从检查点重新入队".to_string()),
                );
            }
        }
        Ok(report)
    }

    pub fn get_budget_state(&self, project_id: &str) -> AppResult<BudgetState> {
        self.repo.get_budget_state(project_id)
    }

    pub fn get_queue_state(&self) -> AppResult<QueueState> {
        self.repo
            .get_queue_state(self.effective_max_concurrency(), self.queue_limit)
    }

    pub fn pause(&self, task_id: &str) -> AppResult<TaskRecord> {
        let task = self.repo.pause_task(task_id)?;
        self.emit_event(
            &task.id,
            &task.stage,
            task.status,
            task.progress,
            Some("任务已暂停".to_string()),
        )?;
        Ok(task)
    }

    pub fn resume(&self, task_id: &str) -> AppResult<TaskRecord> {
        let task = self.repo.resume_task(task_id)?;
        self.emit_event(
            &task.id,
            &task.stage,
            task.status,
            task.progress,
            Some("任务已重新加入队列，等待单槽调度".to_string()),
        )?;
        Ok(task)
    }

    pub fn cancel(&self, task_id: &str) -> AppResult<TaskRecord> {
        let task = self.repo.cancel_task(task_id)?;
        self.emit_event(
            &task.id,
            &task.stage,
            task.status,
            task.progress,
            Some("任务已取消".to_string()),
        )?;
        Ok(task)
    }

    pub fn retry(&self, task_id: &str) -> AppResult<TaskRecord> {
        let new_task = self
            .repo
            .retry_task_with_queue_limit(task_id, Some(self.queue_limit))?;
        self.emit_event(
            &new_task.id,
            &new_task.stage,
            new_task.status,
            new_task.progress,
            Some(format!("已创建第 {} 次重试任务", new_task.attempt)),
        )?;
        Ok(new_task)
    }

    /// Applies an incremental progress callback reported by the Python sidecar.
    /// Deduplicates callbacks with persisted `(task_id, seq)` keys (RV-01 / D05).
    /// Non-terminal progress updates without stage/status changes are throttled to protect
    /// SQLite write throughput and frontend IPC; stage changes, terminal states, and errors
    /// always persist and emit immediately.
    pub fn apply_progress_callback(
        &self,
        task_id: &str,
        cb: TaskProgressCallback,
    ) -> AppResult<TaskRecord> {
        let effective_seq = cb.seq.or_else(|| {
            cb.payload
                .as_ref()
                .and_then(|p| p.get("seq"))
                .and_then(|v| v.as_u64())
        });
        let is_explicit_terminal = matches!(
            cb.status,
            Some(TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled)
        );
        let can_throttle = !is_explicit_terminal
            && cb.progress < 100
            && cb.payload.is_none()
            && cb.model_used.is_none();

        if can_throttle {
            if let Ok(guard) = self.progress_throttle.lock() {
                if let Some(entry) = guard.get(task_id) {
                    let same_status = cb.status.map(|s| s == entry.last_status).unwrap_or(true);
                    let same_stage = cb
                        .stage
                        .as_deref()
                        .map(|s| s.is_empty() || s == entry.last_stage)
                        .unwrap_or(true);
                    let elapsed = entry.last_persisted_at.elapsed();
                    let delta = (cb.progress - entry.last_progress).abs();
                    let should_flush = !same_status
                        || !same_stage
                        || elapsed >= PROGRESS_THROTTLE_INTERVAL
                        || (delta >= PROGRESS_THROTTLE_FORCE_DELTA
                            && elapsed >= PROGRESS_THROTTLE_MIN_COOLDOWN);
                    if !should_flush {
                        return Ok(entry.last_record.clone());
                    }
                }
            }
        }

        if !self
            .repo
            .record_callback_event_if_new(task_id, effective_seq, "progress")?
        {
            return self.repo.get_task(task_id);
        }

        let existing = self.repo.get_task(task_id)?;
        let next_status = cb.status.unwrap_or(existing.status);
        // Ignore late non-terminal progress callbacks once task is already terminal.
        if matches!(
            existing.status,
            TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled
        ) {
            if let Ok(mut guard) = self.progress_throttle.lock() {
                guard.remove(task_id);
            }
            return Ok(existing);
        }
        let updated = if next_status == TaskStatus::Cancelled {
            self.repo.transition_task_status_with_cost(
                task_id,
                TaskStatus::Cancelled,
                cb.stage.as_deref(),
                Some(cb.progress),
                Some("CANCELLED".to_string()),
                cb.message.clone(),
                None,
            )?
        } else {
            self.repo.update_task_progress(
                task_id,
                next_status,
                cb.stage.as_deref(),
                Some(cb.progress),
                cb.model_used.as_deref(),
                cb.payload,
            )?
        };
        if let Some(seq_val) = effective_seq {
            let _ = self.repo.update_task_sidecar_cursor(task_id, seq_val);
        }
        if matches!(
            updated.status,
            TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled
        ) {
            if let Ok(mut guard) = self.progress_throttle.lock() {
                guard.remove(task_id);
            }
        } else if let Ok(mut guard) = self.progress_throttle.lock() {
            guard.insert(
                task_id.to_string(),
                ProgressThrottleState {
                    last_persisted_at: Instant::now(),
                    last_progress: updated.progress,
                    last_stage: updated.stage.clone(),
                    last_status: updated.status,
                    last_record: updated.clone(),
                },
            );
        }
        self.emit_event(
            &updated.id,
            &updated.stage,
            updated.status,
            updated.progress,
            cb.message,
        )?;
        Ok(updated)
    }

    /// Marks a task as `completed` (100%) upon Python sidecar completion callback
    /// and idempotently settles any reserved budget.
    pub fn apply_complete_callback(
        &self,
        task_id: &str,
        cb: TaskCompleteCallback,
    ) -> AppResult<TaskRecord> {
        if let Ok(mut guard) = self.progress_throttle.lock() {
            guard.remove(task_id);
        }
        if !self
            .repo
            .record_callback_event_if_new(task_id, cb.seq, "complete")?
        {
            return self.repo.get_task(task_id);
        }
        let existing = self.repo.get_task(task_id)?;
        if existing.status == TaskStatus::Completed {
            return Ok(existing);
        }
        let updated = self.repo.update_task_progress_with_cost(
            task_id,
            TaskStatus::Completed,
            cb.stage.as_deref(),
            Some(100),
            cb.model_used.as_deref(),
            cb.result_payload,
            cb.actual_cost,
        )?;
        if let Some(seq_val) = cb.seq {
            let _ = self.repo.update_task_sidecar_cursor(task_id, seq_val);
        }
        self.emit_event(
            &updated.id,
            &updated.stage,
            updated.status,
            updated.progress,
            cb.message.or_else(|| Some("任务执行完成".to_string())),
        )?;
        Ok(updated)
    }

    /// Marks a task as `failed` with structured error_code/error_message upon Python sidecar failure callback
    /// and idempotently releases any unused reserved budget.
    pub fn apply_fail_callback(
        &self,
        task_id: &str,
        cb: TaskFailCallback,
    ) -> AppResult<TaskRecord> {
        if let Ok(mut guard) = self.progress_throttle.lock() {
            guard.remove(task_id);
        }
        if !self
            .repo
            .record_callback_event_if_new(task_id, cb.seq, "fail")?
        {
            return self.repo.get_task(task_id);
        }
        let existing = self.repo.get_task(task_id)?;
        if matches!(existing.status, TaskStatus::Failed | TaskStatus::Cancelled) {
            return Ok(existing);
        }
        let updated = self.repo.transition_task_status_with_cost(
            task_id,
            TaskStatus::Failed,
            cb.stage.as_deref(),
            None,
            Some(cb.error_code),
            Some(cb.error_message.clone()),
            cb.actual_cost,
        )?;
        if let Some(seq_val) = cb.seq {
            let _ = self.repo.update_task_sidecar_cursor(task_id, seq_val);
        }
        self.emit_event(
            &updated.id,
            &updated.stage,
            updated.status,
            updated.progress,
            Some(cb.error_message),
        )?;
        Ok(updated)
    }

    pub fn emit_event(
        &self,
        task_id: &str,
        stage: &str,
        status: TaskStatus,
        progress: i32,
        message: Option<String>,
    ) -> AppResult<()> {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        let event = TaskProgressEvent {
            task_id: task_id.to_string(),
            seq,
            stage: stage.to_string(),
            status,
            progress,
            message,
            timestamp: now_iso8601(),
        };
        self.emitter.emit_progress(&event)
    }
}
