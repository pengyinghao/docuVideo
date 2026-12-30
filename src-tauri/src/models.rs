use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;

use crate::error::AppError;

// ---------------------------------------------------------------------------
// Core domain enums
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MaterialStatus {
    Candidate,
    Queued,
    Crawling,
    WaitingUpload,
    Ready,
    Used,
    Discarded,
    Failed,
}

impl MaterialStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Candidate => "candidate",
            Self::Queued => "queued",
            Self::Crawling => "crawling",
            Self::WaitingUpload => "waiting_upload",
            Self::Ready => "ready",
            Self::Used => "used",
            Self::Discarded => "discarded",
            Self::Failed => "failed",
        }
    }
}

impl fmt::Display for MaterialStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for MaterialStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "candidate" => Ok(Self::Candidate),
            "queued" => Ok(Self::Queued),
            "crawling" => Ok(Self::Crawling),
            "waiting_upload" | "waiting-upload" => Ok(Self::WaitingUpload),
            "ready" => Ok(Self::Ready),
            "used" => Ok(Self::Used),
            "discarded" => Ok(Self::Discarded),
            "failed" => Ok(Self::Failed),
            other => Err(AppError::validation(format!(
                "Unknown material status: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MaterialRole {
    Reference,
    #[default]
    Source,
}

impl MaterialRole {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Reference => "reference",
            Self::Source => "source",
        }
    }
}

impl fmt::Display for MaterialRole {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for MaterialRole {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "reference" => Ok(Self::Reference),
            "source" => Ok(Self::Source),
            other => Err(AppError::validation(format!(
                "Unknown material role: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RightsStatus {
    Unknown,
    Cc,
    Authorized,
    Restricted,
}

impl RightsStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Unknown => "unknown",
            Self::Cc => "cc",
            Self::Authorized => "authorized",
            Self::Restricted => "restricted",
        }
    }
}

impl FromStr for RightsStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "unknown" => Ok(Self::Unknown),
            "cc" => Ok(Self::Cc),
            "authorized" => Ok(Self::Authorized),
            "restricted" => Ok(Self::Restricted),
            other => Err(AppError::validation(format!(
                "Unknown rights status: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskKind {
    Crawl,
    Analyze,
    Suggest,
    Prune,
    Script,
    Voice,
    Subtitle,
    Render,
    Export,
}

impl TaskKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Crawl => "crawl",
            Self::Analyze => "analyze",
            Self::Suggest => "suggest",
            Self::Prune => "prune",
            Self::Script => "script",
            Self::Voice => "voice",
            Self::Subtitle => "subtitle",
            Self::Render => "render",
            Self::Export => "export",
        }
    }
}

impl FromStr for TaskKind {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "crawl" => Ok(Self::Crawl),
            "analyze" => Ok(Self::Analyze),
            "suggest" => Ok(Self::Suggest),
            "prune" => Ok(Self::Prune),
            "script" => Ok(Self::Script),
            "voice" => Ok(Self::Voice),
            "subtitle" => Ok(Self::Subtitle),
            "render" => Ok(Self::Render),
            "export" => Ok(Self::Export),
            other => Err(AppError::validation(format!("Unknown task kind: {other}"))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Queued,
    Running,
    Paused,
    Completed,
    Failed,
    Cancelled,
}

impl TaskStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::Paused => "paused",
            Self::Completed => "completed",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }
}

impl fmt::Display for TaskStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for TaskStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "queued" => Ok(Self::Queued),
            "running" => Ok(Self::Running),
            "paused" => Ok(Self::Paused),
            "completed" => Ok(Self::Completed),
            "failed" => Ok(Self::Failed),
            "cancelled" => Ok(Self::Cancelled),
            other => Err(AppError::validation(format!(
                "Unknown task status: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReasonType {
    Keep,
    Filler,
    Repeat,
    NoInfo,
    Slow,
}

impl ReasonType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Keep => "keep",
            Self::Filler => "filler",
            Self::Repeat => "repeat",
            Self::NoInfo => "no_info",
            Self::Slow => "slow",
        }
    }
}

impl FromStr for ReasonType {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "keep" => Ok(Self::Keep),
            "filler" => Ok(Self::Filler),
            "repeat" => Ok(Self::Repeat),
            "no_info" | "noInfo" => Ok(Self::NoInfo),
            "slow" => Ok(Self::Slow),
            other => Err(AppError::validation(format!(
                "Unknown reason type: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SegmentStatus {
    Keep,
    Delete,
}

impl SegmentStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Keep => "keep",
            Self::Delete => "delete",
        }
    }
}

impl fmt::Display for SegmentStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for SegmentStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "keep" => Ok(Self::Keep),
            "delete" => Ok(Self::Delete),
            other => Err(AppError::validation(format!(
                "Unknown segment status: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EpisodeStatus {
    Crawling,
    Exported,
    Published,
    Pending,
}

impl EpisodeStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Crawling => "crawling",
            Self::Exported => "exported",
            Self::Published => "published",
            Self::Pending => "pending",
        }
    }
}

impl FromStr for EpisodeStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "crawling" => Ok(Self::Crawling),
            "exported" => Ok(Self::Exported),
            "published" => Ok(Self::Published),
            "pending" => Ok(Self::Pending),
            other => Err(AppError::validation(format!(
                "Unknown episode status: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PublishStatus {
    Draft,
    Ready,
    Exported,
    Published,
}

impl PublishStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Ready => "ready",
            Self::Exported => "exported",
            Self::Published => "published",
        }
    }
}

impl FromStr for PublishStatus {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "draft" => Ok(Self::Draft),
            "ready" => Ok(Self::Ready),
            "exported" => Ok(Self::Exported),
            "published" => Ok(Self::Published),
            other => Err(AppError::validation(format!(
                "Unknown publish status: {other}"
            ))),
        }
    }
}

// ---------------------------------------------------------------------------
// Core entities
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub group_name: String,
    pub avatar: String,
    pub is_favorite: bool,
    pub budget_used: f64,
    pub budget_limit: f64,
    #[serde(default)]
    pub style_version: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProjectInput {
    pub name: String,
    pub group_name: Option<String>,
    pub avatar: Option<String>,
    pub is_favorite: Option<bool>,
    pub budget_limit: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub subtitle: String,
    pub cover: String,
    pub style_version: String,
    pub episode_count: i64,
    pub published_count: i64,
    #[serde(default)]
    pub exported_count: i64,
    #[serde(default)]
    pub material_count: i64,
    pub latest_episode: String,
    #[serde(default)]
    pub latest_updated_at: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCategoryInput {
    pub project_id: String,
    pub name: String,
    pub subtitle: Option<String>,
    pub cover: Option<String>,
    pub style_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCategoryInput {
    pub category_id: String,
    pub name: Option<String>,
    pub subtitle: Option<String>,
    pub cover: Option<String>,
    pub style_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Episode {
    pub id: String,
    pub project_id: String,
    pub category_id: String,
    pub episode_number: i64,
    pub number_label: String,
    pub title: String,
    pub description: String,
    pub status: EpisodeStatus,
    pub duration: String,
    pub published_at: String,
    pub metric_label: String,
    pub metric_trend: String,
    pub sparkline: Vec<i32>,
    pub thumbnail: String,
    pub material_id: Option<String>,
    pub cover_path: String,
    pub publish_title: String,
    pub publish_tags: Vec<String>,
    pub ai_disclosure: bool,
    pub ai_disclosure_text: String,
    pub publish_status: PublishStatus,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateEpisodeInput {
    pub project_id: String,
    pub category_id: String,
    pub episode_number: Option<i64>,
    pub number_label: Option<String>,
    pub title: String,
    pub description: Option<String>,
    pub status: Option<EpisodeStatus>,
    pub duration: Option<String>,
    pub thumbnail: Option<String>,
    pub material_id: Option<String>,
    pub cover_path: Option<String>,
    pub publish_title: Option<String>,
    pub publish_tags: Option<Vec<String>>,
    pub ai_disclosure: Option<bool>,
    pub ai_disclosure_text: Option<String>,
    pub publish_status: Option<PublishStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEpisodeInput {
    pub episode_id: String,
    pub category_id: Option<String>,
    pub episode_number: Option<i64>,
    pub number_label: Option<String>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub status: Option<EpisodeStatus>,
    pub duration: Option<String>,
    pub published_at: Option<String>,
    pub thumbnail: Option<String>,
    pub material_id: Option<String>,
    pub cover_path: Option<String>,
    pub publish_title: Option<String>,
    pub publish_tags: Option<Vec<String>>,
    pub ai_disclosure: Option<bool>,
    pub ai_disclosure_text: Option<String>,
    pub publish_status: Option<PublishStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueEpisodesInput {
    pub project_id: Option<String>,
    pub category_id: Option<String>,
    pub episode_ids: Option<Vec<String>>,
    pub kind: Option<TaskKind>,
    pub stage: Option<String>,
    pub model_used: Option<String>,
    #[serde(default)]
    pub estimated_cost: Option<f64>,
    #[serde(default)]
    pub skip_blocked: Option<bool>,
}

/// Prerequisite check item returned by `preview_batch_queue` (docs/09).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchEpisodeCheck {
    pub episode_id: String,
    pub episode_label: String,
    pub title: String,
    pub material_id: Option<String>,
    pub material_status: Option<String>,
    pub ready: bool,
    pub block_code: Option<String>,
    pub block_reason: Option<String>,
    pub estimated_cost: f64,
    #[serde(default)]
    pub batch_item_id: Option<String>,
    #[serde(default)]
    pub current_stage: Option<String>,
    #[serde(default)]
    pub batch_status: Option<String>,
    #[serde(default)]
    pub approval_state: Option<String>,
    #[serde(default)]
    pub cache_key: Option<String>,
    #[serde(default)]
    pub cache_hit_available: bool,
}

/// Episode-level batch production stage (docs/09).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum BatchStage {
    #[serde(rename = "analyze")]
    Analyze,
    #[serde(rename = "awaiting-cut-approval")]
    AwaitingCutApproval,
    #[serde(rename = "script")]
    Script,
    #[serde(rename = "awaiting-script-approval")]
    AwaitingScriptApproval,
    #[serde(rename = "voice")]
    Voice,
    #[serde(rename = "subtitle")]
    Subtitle,
    #[serde(rename = "export")]
    Export,
    #[serde(rename = "done")]
    Done,
    #[serde(rename = "blocked")]
    Blocked,
    #[serde(rename = "failed")]
    Failed,
}

impl BatchStage {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Analyze => "analyze",
            Self::AwaitingCutApproval => "awaiting-cut-approval",
            Self::Script => "script",
            Self::AwaitingScriptApproval => "awaiting-script-approval",
            Self::Voice => "voice",
            Self::Subtitle => "subtitle",
            Self::Export => "export",
            Self::Done => "done",
            Self::Blocked => "blocked",
            Self::Failed => "failed",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s {
            "analyze" => Self::Analyze,
            "awaiting-cut-approval" => Self::AwaitingCutApproval,
            "script" => Self::Script,
            "awaiting-script-approval" => Self::AwaitingScriptApproval,
            "voice" => Self::Voice,
            "subtitle" => Self::Subtitle,
            "export" => Self::Export,
            "done" => Self::Done,
            "blocked" => Self::Blocked,
            "failed" => Self::Failed,
            _ => Self::Analyze,
        }
    }
}

/// Episode-level batch item execution status (docs/09).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BatchItemStatus {
    Queued,
    Running,
    AwaitingApproval,
    Paused,
    Skipped,
    Cancelled,
    Blocked,
    Failed,
    Completed,
}

impl BatchItemStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Running => "running",
            Self::AwaitingApproval => "awaiting_approval",
            Self::Paused => "paused",
            Self::Skipped => "skipped",
            Self::Cancelled => "cancelled",
            Self::Blocked => "blocked",
            Self::Failed => "failed",
            Self::Completed => "completed",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s {
            "queued" => Self::Queued,
            "running" => Self::Running,
            "awaiting_approval" => Self::AwaitingApproval,
            "paused" => Self::Paused,
            "skipped" => Self::Skipped,
            "cancelled" => Self::Cancelled,
            "blocked" => Self::Blocked,
            "failed" => Self::Failed,
            "completed" => Self::Completed,
            _ => Self::Queued,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchItem {
    pub id: String,
    pub batch_id: String,
    pub project_id: String,
    pub category_id: String,
    pub episode_id: String,
    #[serde(default)]
    pub episode_label: String,
    #[serde(default)]
    pub episode_title: String,
    pub material_id: Option<String>,
    pub current_stage: BatchStage,
    pub status: BatchItemStatus,
    pub last_task_id: Option<String>,
    pub cache_key: Option<String>,
    pub cache_hit: bool,
    pub error_message: Option<String>,
    pub cut_approved_at: Option<String>,
    pub script_approved_at: Option<String>,
    pub requires_script_approval: bool,
    pub estimated_cost: f64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchSummary {
    pub total: usize,
    pub queued: usize,
    pub running: usize,
    pub awaiting_cut_approval: usize,
    pub awaiting_script_approval: usize,
    pub paused: usize,
    pub skipped: usize,
    pub cancelled: usize,
    pub blocked: usize,
    pub failed: usize,
    pub completed: usize,
    pub cache_hits: usize,
    pub progress_pct: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Material {
    pub id: String,
    pub project_id: String,
    pub category_id: Option<String>,
    pub episode_id: Option<String>,
    pub source_url: String,
    pub title: String,
    pub duration_sec: f64,
    pub thumbnail: String,
    pub status: MaterialStatus,
    #[serde(default)]
    pub role: MaterialRole,
    pub progress: i32,
    pub error_message: Option<String>,
    pub rights_status: RightsStatus,
    pub fingerprint: Option<String>,
    #[serde(default)]
    pub raw_fingerprint: Option<String>,
    #[serde(default)]
    pub published_fingerprint: Option<String>,
    pub file_path: Option<String>,
    pub metadata: serde_json::Value,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddMaterialInput {
    pub project_id: String,
    pub category_id: Option<String>,
    pub episode_id: Option<String>,
    pub source_url: String,
    pub title: String,
    pub duration_sec: Option<f64>,
    pub thumbnail: Option<String>,
    pub status: Option<MaterialStatus>,
    #[serde(default)]
    pub role: Option<MaterialRole>,
    pub rights_status: Option<RightsStatus>,
    pub file_path: Option<String>,
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMaterialStatusInput {
    pub material_id: String,
    pub status: MaterialStatus,
    pub progress: Option<i32>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateMaterialMetadataInput {
    pub material_id: String,
    pub category_id: Option<String>,
    pub clear_category: Option<bool>,
    pub episode_id: Option<String>,
    pub clear_episode: Option<bool>,
    pub title: Option<String>,
    pub thumbnail: Option<String>,
    pub rights_status: Option<RightsStatus>,
    pub metadata: Option<serde_json::Value>,
}

fn default_segment_speed() -> f64 {
    1.0
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchSegment {
    pub id: String,
    pub project_id: String,
    pub material_id: String,
    pub idx: i32,
    pub timeline_order: i32,
    pub track: String,
    pub title: String,
    pub start_sec: f64,
    pub end_sec: f64,
    pub src_in_sec: f64,
    pub src_out_sec: f64,
    pub time_range: String,
    pub duration_sec: f64,
    #[serde(default = "default_segment_speed")]
    pub speed: f64,
    pub thumbnail: String,
    pub audio_src: String,
    pub scene_summary: String,
    pub reason_type: ReasonType,
    pub reason: String,
    pub confidence: i32,
    pub estimated_saved_sec: f64,
    pub ai_suggested_delete: bool,
    pub is_kept: bool,
    pub status: SegmentStatus,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentSnapshotInput {
    pub id: String,
    pub title: String,
    pub src_in_sec: f64,
    pub src_out_sec: f64,
    pub start_sec: f64,
    pub end_sec: f64,
    pub timeline_order: i32,
    pub track: String,
    #[serde(default = "default_segment_speed")]
    pub speed: f64,
    pub thumbnail: String,
    pub audio_src: String,
    pub scene_summary: String,
    pub reason_type: ReasonType,
    pub reason: String,
    pub confidence: i32,
    pub estimated_saved_sec: f64,
    pub ai_suggested_delete: bool,
    pub status: SegmentStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchSummary {
    pub material_id: String,
    pub segments: Vec<WorkbenchSegment>,
    pub original_duration_sec: f64,
    pub kept_duration_sec: f64,
    pub deleted_duration_sec: f64,
    pub ai_suggested_delete_count: usize,
    pub ai_suggested_saved_sec: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditSummary {
    pub material_id: String,
    pub original_duration_sec: f64,
    pub edited_duration_sec: f64,
    pub deleted_duration_sec: f64,
    pub total_segment_count: usize,
    pub kept_segment_count: usize,
    pub deleted_segment_count: usize,
    pub compression_ratio: f64,
    pub retention_ratio: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitSegmentResult {
    pub left: WorkbenchSegment,
    pub right: WorkbenchSegment,
    pub summary: WorkbenchSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EdlClip {
    pub segment_id: String,
    pub order: i32,
    pub track: String,
    pub title: String,
    pub src_in_sec: f64,
    pub src_out_sec: f64,
    pub duration_sec: f64,
    pub timeline_in_sec: f64,
    pub timeline_out_sec: f64,
    #[serde(default = "default_segment_speed")]
    pub speed: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EdlDocument {
    pub version: String,
    pub project_id: String,
    pub material_id: String,
    pub source_path: Option<String>,
    pub original_duration_sec: f64,
    pub edited_duration_sec: f64,
    pub deleted_duration_sec: f64,
    pub compression_ratio: f64,
    pub clips: Vec<EdlClip>,
    pub generated_at: String,
}

// ---------------------------------------------------------------------------
// Python Sidecar Internal Callback Payloads
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgressCallback {
    pub status: Option<TaskStatus>,
    pub stage: Option<String>,
    pub progress: i32,
    pub model_used: Option<String>,
    pub message: Option<String>,
    pub seq: Option<u64>,
    pub payload: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskCompleteCallback {
    pub stage: Option<String>,
    pub model_used: Option<String>,
    pub message: Option<String>,
    pub seq: Option<u64>,
    pub result_payload: Option<serde_json::Value>,
    #[serde(default)]
    pub actual_cost: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskFailCallback {
    pub error_code: String,
    pub error_message: String,
    pub stage: Option<String>,
    pub seq: Option<u64>,
    #[serde(default)]
    pub actual_cost: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialResultCallback {
    pub task_id: Option<String>,
    pub status: Option<MaterialStatus>,
    pub file_path: Option<String>,
    pub duration_sec: Option<f64>,
    pub fingerprint: Option<String>,
    pub raw_fingerprint: Option<String>,
    pub published_fingerprint: Option<String>,
    pub source_id: Option<String>,
    pub validator: Option<String>,
    pub error_message: Option<String>,
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResultCallback {
    pub task_id: Option<String>,
    pub status: String,
    pub package_path: Option<String>,
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptLine {
    pub id: String,
    pub segment_id: String,
    pub idx: i32,
    pub text: String,
    pub time_range: String,
    pub char_count: i32,
    pub target_sec: f64,
    pub originality_score: i32,
    pub de_ai_flags: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoicePreset {
    pub id: String,
    pub name: String,
    pub gender_label: String,
    pub style_tag: String,
    pub description: String,
    pub sample_text: String,
    pub source_model: String,
    pub is_builtin: bool,
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub rights_verified: bool,
    #[serde(default = "default_license_status")]
    pub license_status: String,
    pub params: serde_json::Value,
    pub created_at: String,
}

fn default_license_status() -> String {
    "unverified".to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TaskBudgetState {
    #[default]
    None,
    Reserved,
    Settled,
    Released,
}

impl TaskBudgetState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Reserved => "reserved",
            Self::Settled => "settled",
            Self::Released => "released",
        }
    }
}

impl FromStr for TaskBudgetState {
    type Err = AppError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "none" => Ok(Self::None),
            "reserved" => Ok(Self::Reserved),
            "settled" => Ok(Self::Settled),
            "released" => Ok(Self::Released),
            other => Err(AppError::validation(format!(
                "Unknown task budget state: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskRecord {
    pub id: String,
    pub project_id: String,
    pub material_id: Option<String>,
    pub kind: TaskKind,
    pub status: TaskStatus,
    pub stage: String,
    pub progress: i32,
    pub model_used: Option<String>,
    pub error_code: Option<String>,
    pub error_message: Option<String>,
    pub attempt: i32,
    pub idempotency_key: Option<String>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub payload: serde_json::Value,
    #[serde(default)]
    pub priority: i32,
    #[serde(default)]
    pub queue_seq: i64,
    #[serde(default)]
    pub reserved_budget: f64,
    #[serde(default)]
    pub actual_cost: f64,
    #[serde(default)]
    pub budget_state: TaskBudgetState,
    #[serde(default)]
    pub interrupted: bool,
    #[serde(default)]
    pub checkpoint: serde_json::Value,
    #[serde(default)]
    pub sidecar_task_id: Option<String>,
    #[serde(default)]
    pub last_callback_seq: i64,
    #[serde(default)]
    pub sidecar_cursor_seq: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTaskInput {
    pub project_id: String,
    pub material_id: Option<String>,
    pub kind: TaskKind,
    pub stage: Option<String>,
    pub model_used: Option<String>,
    pub idempotency_key: Option<String>,
    pub payload: Option<serde_json::Value>,
    #[serde(default)]
    pub priority: Option<i32>,
    #[serde(default)]
    pub estimated_cost: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetState {
    pub project_id: String,
    pub budget_limit: f64,
    pub budget_used: f64,
    pub budget_reserved: f64,
    pub budget_available: f64,
    pub episode_budget_limit: f64,
    pub monthly_budget_limit: f64,
    pub cloud_api_enabled: bool,
    pub active_reserved_task_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetSummary {
    pub month: String,
    pub currency: String,
    pub currency_note: String,
    pub episode_budget_limit: f64,
    pub monthly_budget_limit: f64,
    pub monthly_used: f64,
    pub monthly_reserved: f64,
    pub monthly_remaining: f64,
    pub active_reserved_task_count: usize,
    pub settled_task_count: usize,
    pub cloud_api_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoicePreviewResult {
    pub voice_id: String,
    pub audio_path: String,
    pub cached: bool,
    pub params: serde_json::Value,
    pub duration_sec: Option<f64>,
    pub model_version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueState {
    pub max_concurrency: usize,
    pub queue_limit: usize,
    pub running_count: usize,
    pub queued_count: usize,
    pub paused_count: usize,
    pub running_task_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupRecoveryReport {
    pub recovered_task_ids: Vec<String>,
    pub reconciled_budget_task_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PublishMetadataInput {
    pub title: Option<String>,
    pub tags: Option<Vec<String>>,
    pub cover_path: Option<String>,
    pub ai_disclosure: Option<bool>,
    pub ai_disclosure_text: Option<String>,
    pub publish_status: Option<PublishStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateExportMetadataInput {
    pub export_id: String,
    pub title: Option<String>,
    pub tags: Option<Vec<String>>,
    pub cover_path: Option<String>,
    pub ai_disclosure: Option<bool>,
    pub ai_disclosure_text: Option<String>,
    pub publish_status: Option<PublishStatus>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRecord {
    pub id: String,
    pub project_id: String,
    #[serde(default)]
    pub material_id: Option<String>,
    #[serde(default)]
    pub task_id: Option<String>,
    pub format: String,
    pub package_path: String,
    pub status: String,
    pub title: String,
    pub tags: Vec<String>,
    pub cover_path: String,
    pub ai_disclosure: bool,
    pub ai_disclosure_text: String,
    pub publish_status: PublishStatus,
    #[serde(default = "default_export_speed")]
    pub speed: f64,
    #[serde(default)]
    pub vertical: bool,
    #[serde(default)]
    pub bgm_path: Option<String>,
    #[serde(default = "default_bgm_volume")]
    pub bgm_volume: f64,
    #[serde(default)]
    pub bgm_fade_sec: f64,
    #[serde(default)]
    pub bgm_approved: bool,
    pub metadata: serde_json::Value,
    pub created_at: String,
}

fn default_export_speed() -> f64 {
    1.0
}

fn default_bgm_volume() -> f64 {
    0.15
}

/// Allowed FFmpeg video encoders for export (whitelist).
pub const ALLOWED_EXPORT_ENCODERS: [&str; 2] = ["libx264", "h264_videotoolbox"];

pub fn default_export_encoder() -> String {
    "libx264".to_string()
}

/// Allowed canonical YouTube crawl quality presets aligned with Python sidecar.
pub const ALLOWED_YT_QUALITIES: [&str; 4] = ["1080p", "4k", "720p", "best"];

/// Allowed x264 presets accepted by Python sidecar `media/ffmpeg.py`.
pub const ALLOWED_X264_PRESETS: [&str; 10] = [
    "ultrafast",
    "superfast",
    "veryfast",
    "faster",
    "fast",
    "medium",
    "slow",
    "slower",
    "veryslow",
    "placebo",
];

/// High-level export quality tiers mapped to `(x264_preset, crf)`.
pub const ALLOWED_EXPORT_QUALITY_PRESETS: [&str; 3] = ["fast", "balanced", "high"];

pub fn default_export_quality_preset() -> String {
    "balanced".to_string()
}

pub fn default_data_retention_days() -> u32 {
    30
}

/// Normalizes legacy Chinese display labels or aliases into canonical YouTube quality values
/// (`"1080p"` | `"4k"` | `"720p"` | `"best"`). Unknown/invalid inputs fall back to `"1080p"`.
pub fn normalize_yt_quality(raw: &str) -> String {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "1080p" | "4k" | "720p" | "best" => norm,
        _ if norm.contains("4k") || norm.contains("2160") => "4k".to_string(),
        _ if norm.contains("720") => "720p".to_string(),
        _ if norm.contains("1080") => "1080p".to_string(),
        _ if norm.contains("best") || raw.contains("最高") => "best".to_string(),
        _ => "1080p".to_string(),
    }
}

fn deserialize_yt_quality<'de, D>(deserializer: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = Option::<String>::deserialize(deserializer)?;
    Ok(normalize_yt_quality(raw.as_deref().unwrap_or("1080p")))
}

/// Maps a high-level export quality tier (`fast` / `balanced` / `high`) to
/// `(canonical_tier, x264_preset, crf)`.
pub fn resolve_export_quality_preset(
    raw: &str,
) -> crate::error::AppResult<(&'static str, &'static str, i64)> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "fast" => Ok(("fast", "veryfast", 23)),
        "balanced" | "" => Ok(("balanced", "fast", 20)),
        "high" => Ok(("high", "medium", 18)),
        other => Err(crate::error::AppError::new(
            crate::error::ErrorCode::ValidationError,
            format!(
                "不支持的导出质量档：'{other}'（仅允许 {}）",
                ALLOWED_EXPORT_QUALITY_PRESETS.join(" / ")
            ),
        )),
    }
}

pub fn validate_x264_preset(preset: &str) -> crate::error::AppResult<&str> {
    let trimmed = preset.trim();
    if ALLOWED_X264_PRESETS.contains(&trimmed) {
        Ok(trimmed)
    } else {
        Err(crate::error::AppError::new(
            crate::error::ErrorCode::BadRequest,
            format!(
                "不支持的 x264 preset：'{trimmed}'（仅允许 {}）",
                ALLOWED_X264_PRESETS.join(" / ")
            ),
        ))
    }
}

pub fn validate_crf(crf: i64) -> crate::error::AppResult<i64> {
    if (0..=51).contains(&crf) {
        Ok(crf)
    } else {
        Err(crate::error::AppError::new(
            crate::error::ErrorCode::BadRequest,
            format!("render.crf 必须在 0–51 之间（当前：{crf}）"),
        ))
    }
}

pub fn validate_export_encoder(encoder: &str) -> crate::error::AppResult<&str> {
    let trimmed = encoder.trim();
    if ALLOWED_EXPORT_ENCODERS.contains(&trimmed) {
        Ok(trimmed)
    } else {
        Err(crate::error::AppError::new(
            crate::error::ErrorCode::BadRequest,
            format!(
                "不支持的编码器 '{}'，仅支持：{}",
                trimmed,
                ALLOWED_EXPORT_ENCODERS.join(" / ")
            ),
        ))
    }
}

/// Advanced export options passed to `start_export_task` (ED-03).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExportOptionsInput {
    pub speed: Option<f64>,
    pub vertical: Option<bool>,
    #[serde(default)]
    pub full_fidelity: Option<bool>,
    #[serde(default)]
    pub plan_confirmed: Option<bool>,
    #[serde(default)]
    pub budget_approved: Option<bool>,
    #[serde(default)]
    pub quality_approved: Option<bool>,
    pub bgm_path: Option<String>,
    pub bgm_volume: Option<f64>,
    pub bgm_fade_sec: Option<f64>,
    pub bgm_approved: Option<bool>,
    pub timing: Option<String>,
    pub burn_subtitles: Option<bool>,
    pub source_volume: Option<f64>,
    pub narration_volume: Option<f64>,
    pub fade_sec: Option<f64>,
    pub loudness_norm: Option<bool>,
    pub bgm_ducking: Option<bool>,
    pub encoder: Option<String>,
    pub quality_preset: Option<String>,
    pub preset: Option<String>,
    pub crf: Option<i64>,
}

/// Compact match summary attached to candidates or returned inside `DUPLICATE_ASSET` errors
/// when a source video already exists in cross-project `creation_history`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreationHistoryMatch {
    pub history_id: String,
    pub source_kind: String,
    #[serde(default)]
    pub video_id: Option<String>,
    pub canonical_url: String,
    pub title: String,
    pub status: String,
    #[serde(default)]
    pub last_project_id: Option<String>,
    #[serde(default)]
    pub last_project_name: Option<String>,
    pub last_used_at: String,
    pub export_count: i64,
    #[serde(default)]
    pub last_export_path: Option<String>,
}

/// Persistent cross-project record of a source video that has been used, exported, or discarded.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CreationHistoryRecord {
    pub id: String,
    pub source_kind: String,
    #[serde(default)]
    pub video_id: Option<String>,
    pub canonical_url: String,
    pub title: String,
    pub duration_sec: f64,
    pub thumbnail: String,
    #[serde(default)]
    pub raw_fingerprint: Option<String>,
    #[serde(default)]
    pub published_fingerprint: Option<String>,
    #[serde(default)]
    pub first_project_id: Option<String>,
    #[serde(default)]
    pub first_project_name: Option<String>,
    #[serde(default)]
    pub last_project_id: Option<String>,
    #[serde(default)]
    pub last_project_name: Option<String>,
    #[serde(default)]
    pub last_episode_id: Option<String>,
    #[serde(default)]
    pub last_material_id: Option<String>,
    pub first_used_at: String,
    pub last_used_at: String,
    pub export_count: i64,
    #[serde(default)]
    pub last_export_id: Option<String>,
    #[serde(default)]
    pub last_export_path: Option<String>,
    pub status: String,
    #[serde(default)]
    pub notes: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Normalized YouTube candidate returned by `search_youtube_candidates` / `parse_youtube_url` /
/// `search_similar_youtube` (IN-03 & find-similar).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct YoutubeCandidate {
    pub id: String,
    pub title: Option<String>,
    pub duration_sec: Option<f64>,
    pub thumbnail: Option<String>,
    pub uploader: Option<String>,
    pub webpage_url: String,
    pub rights_status: String,
    #[serde(default)]
    pub license: Option<String>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    /// Similarity score in `[0, 100]` returned by `ingest.findSimilar` (heuristic caps at 50).
    #[serde(default)]
    pub similarity: Option<f64>,
    /// Human-readable reason explaining why this candidate matches the reference video.
    #[serde(default)]
    pub similarity_reason: Option<String>,
    /// Search queries that matched this candidate.
    #[serde(default)]
    pub matched_queries: Vec<String>,
    /// Zero-based index into `SimilarSearchResult.references` for the closest seed video.
    #[serde(default)]
    pub seed_index: Option<u32>,
    /// Per-candidate scoring method (`"vlm"` or `"heuristic"`).
    #[serde(default)]
    pub method: Option<String>,
    /// Per-candidate confidence (`"medium"` or `"low"`).
    #[serde(default)]
    pub confidence: Option<String>,
    /// Populated when this candidate already exists in `creation_history`.
    #[serde(default)]
    pub created_history: Option<CreationHistoryMatch>,
}

/// Reference video metadata returned alongside `search_similar_youtube` results.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SimilarSearchReference {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub thumbnail: Option<String>,
    #[serde(default)]
    pub frame_paths: Vec<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub metadata: serde_json::Value,
}

/// Result returned by `search_similar_youtube` via sidecar `ingest.findSimilar`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SimilarSearchResult {
    pub task_id: String,
    pub reference: SimilarSearchReference,
    #[serde(default)]
    pub references: Vec<SimilarSearchReference>,
    #[serde(default)]
    pub queries: Vec<String>,
    #[serde(default)]
    pub candidates: Vec<YoutubeCandidate>,
    pub method: String,
    #[serde(default)]
    pub used_fallback: bool,
    #[serde(default)]
    pub filtered_created_count: u32,
    #[serde(default)]
    pub excluded_short_count: u32,
    #[serde(default)]
    pub min_duration_sec: u32,
    #[serde(default)]
    pub excluded_ids: Vec<String>,
    #[serde(default)]
    pub hide_created_applied: bool,
    #[serde(default)]
    pub timings_ms: Option<serde_json::Value>,
    #[serde(default)]
    pub notes: Vec<String>,
    #[serde(default)]
    pub total_available_seeds: Option<u32>,
    #[serde(default)]
    pub used_seed_summary: Option<String>,
    #[serde(default)]
    pub skipped_seeds: Vec<serde_json::Value>,
}

/// Progress event payload emitted on `similar://progress` during `search_similar_youtube`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimilarSearchProgressEvent {
    pub task_id: String,
    pub stage: String,
    pub progress: i32,
    pub status: String,
    pub message: String,
}

/// Lifecycle status of a style profile (docs/04).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StyleProfileStatus {
    Draft,
    Published,
    Archived,
}

impl StyleProfileStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Published => "published",
            Self::Archived => "archived",
        }
    }

    pub fn from_str_lossy(s: &str) -> Self {
        match s {
            "published" => Self::Published,
            "archived" => Self::Archived,
            _ => Self::Draft,
        }
    }
}

/// Five-dimension manual review scores (each 1–5, equal weight) per docs/04.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StyleManualScores {
    #[serde(default)]
    pub pacing: Option<f64>,
    #[serde(default)]
    pub narration: Option<f64>,
    #[serde(default)]
    pub subtitle: Option<f64>,
    #[serde(default)]
    pub cover: Option<f64>,
    #[serde(default)]
    pub editing: Option<f64>,
}

/// Publish gate evaluation derived directly from manual scores and sample requirements (docs/04).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StylePublishEligibility {
    pub can_publish: bool,
    pub average_score: Option<f64>,
    pub min_score: Option<f64>,
    pub completed_dimensions: usize,
    pub sample_count: i64,
    pub min_samples_required: i64,
    pub sample_duration_warnings: Vec<String>,
    pub blockers: Vec<String>,
}

/// Evaluates whether a style profile meets docs/04 publish thresholds:
/// - All 5 manual dimensions scored in [1, 5]
/// - Average >= 4.0 and every dimension >= 3.0
/// - At least 3 reference samples
/// - Each reference sample with known duration is within 30–90 seconds
pub fn evaluate_style_publish_eligibility(
    manual_scores: &StyleManualScores,
    features: &serde_json::Value,
    sample_count: i64,
    source_videos_len: usize,
) -> StylePublishEligibility {
    let dims: [(&str, Option<f64>); 5] = [
        ("节奏", manual_scores.pacing),
        ("口播", manual_scores.narration),
        ("字幕", manual_scores.subtitle),
        ("封面", manual_scores.cover),
        ("剪辑习惯", manual_scores.editing),
    ];

    let mut blockers = Vec::new();
    let mut valid_scores = Vec::with_capacity(5);
    let mut missing_dims = Vec::new();
    let mut invalid_dims = Vec::new();

    for (label, val) in dims {
        match val {
            Some(v) if v.is_finite() && (1.0..=5.0).contains(&v) => valid_scores.push(v),
            Some(_) => invalid_dims.push(label),
            None => missing_dims.push(label),
        }
    }

    if !invalid_dims.is_empty() {
        blockers.push(format!(
            "以下维度评分超出 1–5 分范围：{}",
            invalid_dims.join("、")
        ));
    }
    if !missing_dims.is_empty() {
        blockers.push(format!(
            "请完成全部 5 个维度人工评分（待补齐：{}）",
            missing_dims.join("、")
        ));
    }

    let (average_score, min_score) = if valid_scores.len() == 5 {
        let sum: f64 = valid_scores.iter().sum();
        let avg = ((sum / 5.0) * 100.0).round() / 100.0;
        let min = valid_scores
            .iter()
            .copied()
            .fold(f64::INFINITY, f64::min);
        if avg < 4.0 - 1e-6 {
            blockers.push(format!("人工复核均分需 ≥ 4.0（当前 {avg:.2}）"));
        }
        if min < 3.0 - 1e-6 {
            blockers.push(format!("任意维度评分需 ≥ 3（当前最低 {min:.1}）"));
        }
        (Some(avg), Some(min))
    } else if !valid_scores.is_empty() {
        let min = valid_scores
            .iter()
            .copied()
            .fold(f64::INFINITY, f64::min);
        (None, Some(min))
    } else {
        (None, None)
    };

    let effective_sample_count = if sample_count > 0 {
        sample_count
    } else {
        features
            .get("styleDimensions")
            .and_then(|d| d.get("sampleCount"))
            .and_then(|v| v.as_i64())
            .unwrap_or(source_videos_len as i64)
    };
    const MIN_SAMPLES: i64 = 3;
    if effective_sample_count < MIN_SAMPLES {
        blockers.push(format!(
            "参考样本数量不足：至少需 {MIN_SAMPLES} 个样本（当前 {effective_sample_count} 个）"
        ));
    }

    let mut sample_duration_warnings = Vec::new();
    if let Some(videos) = features.get("videos").and_then(|v| v.as_array()) {
        for (idx, v) in videos.iter().enumerate() {
            if let Some(dur) = v.get("durationSec").and_then(|d| d.as_f64()) {
                if dur.is_finite() && dur > 0.0 && (dur < 30.0 || dur > 90.0) {
                    let msg = format!(
                        "样本 #{} 时长 {:.1}s 不在建议范围 30–90s 内",
                        idx + 1,
                        dur
                    );
                    sample_duration_warnings.push(msg.clone());
                    blockers.push(msg);
                }
            }
        }
    }

    StylePublishEligibility {
        can_publish: blockers.is_empty(),
        average_score,
        min_score,
        completed_dimensions: valid_scores.len(),
        sample_count: effective_sample_count,
        min_samples_required: MIN_SAMPLES,
        sample_duration_warnings,
        blockers,
    }
}

/// Persisted style training profile produced by sidecar `pipeline.style` (NEW-03 & docs/04).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleProfile {
    pub id: String,
    pub project_id: String,
    pub version: i64,
    pub status: StyleProfileStatus,
    pub scores: serde_json::Value,
    #[serde(default)]
    pub manual_scores: StyleManualScores,
    #[serde(default)]
    pub reviewer: String,
    #[serde(default)]
    pub review_notes: String,
    #[serde(default)]
    pub reviewed_at: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub sample_count: i64,
    pub features: serde_json::Value,
    pub confidence: f64,
    pub engine: String,
    pub notes: Vec<String>,
    #[serde(default)]
    pub fallback_codes: Vec<String>,
    #[serde(default)]
    pub source_videos: Vec<String>,
    pub publish_eligibility: StylePublishEligibility,
    pub created_at: String,
}

/// Progress event payload emitted on `style://progress` during `run_style_training`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleProgressEvent {
    pub project_id: String,
    pub task_id: String,
    pub stage: String,
    pub progress: i32,
    pub status: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryCrawlResult {
    pub material: Material,
    pub task: TaskRecord,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPlaceholderResult {
    pub export: ExportRecord,
    pub planned_files: Vec<String>,
    pub original_duration_sec: f64,
    pub kept_duration_sec: f64,
    pub is_placeholder: bool,
    pub note: String,
}

// ---------------------------------------------------------------------------
// Settings & Local Model Registry
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LocalModelConfig {
    pub id: String,
    pub name: String,
    pub role: String,
    pub framework: String,
    pub quantization: String,
    pub size_gb: f64,
    pub memory_gb: f64,
    pub status: String,
    pub purpose: String,
}

fn default_yt_quality() -> String {
    "1080p".to_string()
}

fn default_true() -> bool {
    true
}

fn default_export_resolution() -> String {
    "1920x1080".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub local_inference_url: String,
    pub local_service_port: u16,
    pub models: Vec<LocalModelConfig>,
    pub cloud_api_enabled: bool,
    #[serde(default)]
    pub cloud_api_base_url: Option<String>,
    #[serde(default)]
    pub cloud_api_model: Option<String>,
    pub default_voice_preset_id: String,
    pub default_voice_speed: f64,
    pub default_pause_level: i32,
    pub default_emotion_level: i32,
    pub output_dir: String,
    pub cache_dir: String,
    #[serde(default)]
    pub models_root: Option<String>,
    #[serde(default)]
    pub whisper_model_path: Option<String>,
    #[serde(default)]
    pub piper_model_path: Option<String>,
    pub sidecar_binary_path: Option<String>,
    pub ffmpeg_binary_path: Option<String>,
    pub max_heavy_concurrency: usize,
    #[serde(default = "default_yt_quality", deserialize_with = "deserialize_yt_quality")]
    pub yt_quality: String,
    #[serde(default = "default_true")]
    pub yt_manual_fallback: bool,
    #[serde(default = "default_export_resolution")]
    pub export_resolution: String,
    pub rights_gate_enabled: bool,
    pub episode_budget_limit: f64,
    pub monthly_budget_limit: f64,
    #[serde(default = "default_export_speed")]
    pub export_speed: f64,
    #[serde(default)]
    pub export_vertical: bool,
    #[serde(default)]
    pub export_burn_subtitles: bool,
    #[serde(default)]
    pub full_fidelity: bool,
    #[serde(default)]
    pub bgm_path: Option<String>,
    #[serde(default = "default_bgm_volume")]
    pub bgm_volume: f64,
    #[serde(default)]
    pub bgm_fade_sec: f64,
    #[serde(default)]
    pub bgm_approved: bool,
    #[serde(default = "default_true")]
    pub export_loudness_norm: bool,
    #[serde(default = "default_true")]
    pub export_bgm_ducking: bool,
    #[serde(default = "default_export_encoder")]
    pub export_encoder: String,
    #[serde(default = "default_export_quality_preset")]
    pub export_quality_preset: String,
    #[serde(default = "default_data_retention_days")]
    pub data_retention_days: u32,
    #[serde(default)]
    pub active_vlm_model_id: Option<String>,
    #[serde(default)]
    pub active_llm_model_id: Option<String>,
    #[serde(default)]
    pub active_asr_model_id: Option<String>,
    #[serde(default = "default_true")]
    pub show_codex_quota: bool,
    #[serde(default = "default_true")]
    pub show_gemini_quota: bool,
    #[serde(default = "default_true")]
    pub hide_created_videos: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            local_inference_url: "http://127.0.0.1:8766".to_string(),
            local_service_port: 8765,
            models: vec![
                LocalModelConfig {
                    id: "qwen3-vl-2b".to_string(),
                    name: "Qwen3-VL 2B Instruct".to_string(),
                    role: "VLM".to_string(),
                    framework: "Ollama".to_string(),
                    quantization: "Q4_K_M".to_string(),
                    size_gb: 1.9,
                    memory_gb: 3.2,
                    status: "missing".to_string(),
                    purpose: "纯画面关键帧理解、画面简述与无效片段识别".to_string(),
                },
                LocalModelConfig {
                    id: "qwen3-1.7b".to_string(),
                    name: "Qwen3 1.7B".to_string(),
                    role: "LLM".to_string(),
                    framework: "Ollama".to_string(),
                    quantization: "Q8_0".to_string(),
                    size_gb: 1.8,
                    memory_gb: 2.8,
                    status: "missing".to_string(),
                    purpose: "基于画面简述原创撰写中文解说稿与去 AI 味润色".to_string(),
                },
                LocalModelConfig {
                    id: "faster-whisper-small".to_string(),
                    name: "Faster-Whisper Small".to_string(),
                    role: "ASR".to_string(),
                    framework: "CTranslate2".to_string(),
                    quantization: "INT8".to_string(),
                    size_gb: 0.5,
                    memory_gb: 1.2,
                    status: "missing".to_string(),
                    purpose: "生成配音音轨时间轴校准与字幕同步误差检测".to_string(),
                },
                LocalModelConfig {
                    id: "piper-huayan".to_string(),
                    name: "Piper Huayan (zh_CN-medium)".to_string(),
                    role: "TTS".to_string(),
                    framework: "ONNX".to_string(),
                    quantization: "FP32".to_string(),
                    size_gb: 0.1,
                    memory_gb: 0.4,
                    status: "missing".to_string(),
                    purpose: "本地现成真人声线合成（支持预置槽位，不做声音克隆；授权待核）".to_string(),
                },
            ],
            cloud_api_enabled: false,
            cloud_api_base_url: None,
            cloud_api_model: None,
            default_voice_preset_id: "voice-docu-male".to_string(),
            default_voice_speed: 1.0,
            default_pause_level: 55,
            default_emotion_level: 60,
            output_dir: "~/Movies/docuVideo/exports".to_string(),
            cache_dir: "~/Library/Caches/com.docuvideo.desktop".to_string(),
            models_root: None,
            whisper_model_path: None,
            piper_model_path: None,
            sidecar_binary_path: None,
            ffmpeg_binary_path: None,
            max_heavy_concurrency: 1,
            yt_quality: "1080p".to_string(),
            yt_manual_fallback: true,
            export_resolution: "1920x1080".to_string(),
            rights_gate_enabled: true,
            episode_budget_limit: 1.5,
            monthly_budget_limit: 50.0,
            export_speed: 1.0,
            export_vertical: false,
            export_burn_subtitles: false,
            full_fidelity: false,
            bgm_path: None,
            bgm_volume: 0.15,
            bgm_fade_sec: 0.0,
            bgm_approved: false,
            export_loudness_norm: true,
            export_bgm_ducking: true,
            export_encoder: default_export_encoder(),
            export_quality_preset: default_export_quality_preset(),
            data_retention_days: default_data_retention_days(),
            active_vlm_model_id: None,
            active_llm_model_id: None,
            active_asr_model_id: None,
            show_codex_quota: true,
            show_gemini_quota: true,
            hide_created_videos: true,
        }
    }
}

// ---------------------------------------------------------------------------
// App & Device diagnostics
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub product_name: String,
    pub version: String,
    pub identifier: String,
    pub data_dir: String,
    pub db_path: String,
    pub schema_version: i64,
    pub os: String,
    pub arch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub os: String,
    pub os_version: String,
    pub arch: String,
    pub is_apple_silicon: bool,
    pub cpu_brand: String,
    pub total_memory_bytes: u64,
    pub total_memory_gb: f64,
    pub recommended_concurrency: usize,
    pub configured_ffmpeg_path: Option<String>,
}

// ---------------------------------------------------------------------------
// Local Creator Profile & Aggregated Creation Stats (v9)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatorProfile {
    pub id: String,
    pub nickname: String,
    pub role_title: String,
    pub bio: String,
    pub avatar: String,
    pub location: String,
    pub default_landing_page: String,
    pub timezone: String,
    pub joined_days: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCreatorProfileInput {
    pub nickname: Option<String>,
    pub role_title: Option<String>,
    pub bio: Option<String>,
    pub avatar: Option<String>,
    pub location: Option<String>,
    pub default_landing_page: Option<String>,
    pub timezone: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyCreationStat {
    pub date: String,
    pub label: String,
    pub tasks_count: i64,
    pub exports_count: i64,
    pub materials_count: i64,
    pub episodes_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreationStatsSummary {
    pub total_projects: i64,
    pub total_categories: i64,
    pub total_episodes: i64,
    pub total_exported: i64,
    pub total_published: i64,
    pub total_materials: i64,
    pub total_tasks: i64,
    pub weekly: Vec<DailyCreationStat>,
}

// ---------------------------------------------------------------------------
// Script Candidate Preview (AI 辅助润色 / 文案候选)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptCandidateItem {
    pub text: String,
    #[serde(default)]
    pub de_ai_hits: Vec<serde_json::Value>,
    #[serde(default)]
    pub needs_review: bool,
    #[serde(default)]
    pub timing: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptCandidatesResult {
    pub segment_id: String,
    pub script_id: Option<String>,
    pub candidates: Vec<ScriptCandidateItem>,
    pub stub: bool,
    pub model_version: String,
    #[serde(default)]
    pub inference_source: Option<String>,
    #[serde(default)]
    pub routed_from: Option<String>,
    #[serde(default)]
    pub fallback_error: Option<serde_json::Value>,
    #[serde(default)]
    pub cloud_usage: Option<serde_json::Value>,
}

// ---------------------------------------------------------------------------
// Real Export Quality Check Report
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportQualityReport {
    pub material_id: String,
    pub script_count: i64,
    pub originality_score: Option<f64>,
    pub originality_checked: bool,
    pub de_ai_hit_count: i64,
    pub naturalness_score: Option<f64>,
    pub naturalness_status: Option<String>,
    pub naturalness_checked_count: i64,
    pub naturalness_total_segments: i64,
    pub subtitle_sync_max_error_ms: Option<f64>,
    pub subtitle_sync_cross_segment: Option<bool>,
    pub subtitle_sync_overlap: Option<bool>,
    pub subtitle_sync_checked: bool,
    pub subtitle_anchored_count: Option<i64>,
    pub subtitle_fallback_count: Option<i64>,
    pub notes: Vec<String>,
}

// ---------------------------------------------------------------------------
// WKWebView Audio Waveform Fallback (`media.peaks`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPeaksResult {
    pub material_id: String,
    pub path: String,
    pub buckets: usize,
    pub peaks: Vec<f64>,
    pub duration_sec: f64,
    pub cached: bool,
}

// ---------------------------------------------------------------------------
// Deletion & History Cleanup Results
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MaterialRelatedCounts {
    pub material_id: String,
    pub segments_count: usize,
    pub scripts_count: usize,
    pub tasks_count: usize,
    pub active_tasks_count: usize,
    pub exports_count: usize,
    pub episodes_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeleteMaterialResult {
    pub material_id: String,
    pub title: String,
    pub deleted_segments_count: usize,
    pub deleted_scripts_count: usize,
    pub cancelled_tasks_count: usize,
    pub unlinked_exports_count: usize,
    pub unlinked_episodes_count: usize,
    pub deleted_files: Vec<String>,
    pub skipped_files: Vec<String>,
    pub freed_bytes: u64,
    pub removed_thumb_files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeleteTaskResult {
    pub task_id: String,
    pub status: String,
    pub deleted_events_count: usize,
    pub released_reserved_budget: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ClearTaskHistoryResult {
    pub deleted_count: usize,
    pub deleted_events_count: usize,
    pub skipped_budget_settled_count: usize,
}

/// Resolved progressive stream URL for previewing a YouTube candidate (via sidecar `POST /preview`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CandidatePreviewResult {
    pub video_id: String,
    pub stream_url: String,
    #[serde(default)]
    pub proxy_url: Option<String>,
    #[serde(default)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub format_id: Option<String>,
    #[serde(default)]
    pub height: Option<u32>,
    #[serde(default)]
    pub ext: Option<String>,
}

/// Summary of idempotent reconciliation of legacy `<data_dir>/imports/references/` entries.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LegacyRefReconcileReport {
    pub rewritten_profiles_count: usize,
    pub deduplicated_refs_count: usize,
    pub created_materials_count: usize,
    pub deleted_duplicate_files: Vec<String>,
    pub skipped_missing_count: usize,
}
