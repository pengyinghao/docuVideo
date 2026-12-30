use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Stable machine-readable error codes returned across Tauri IPC, internal callbacks, and services.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    InvalidTransition,
    NotFound,
    ValidationError,
    Conflict,
    DbError,
    MigrationError,
    ModelMissing,
    MemoryInsufficient,
    InferenceUnavailable,
    SidecarNotFound,
    SidecarUnavailable,
    Unauthorized,
    RightsBlocked,
    VoiceUnverified,
    QualityBlocked,
    BudgetBlocked,
    DuplicateAsset,
    ReferenceOnlyMaterial,
    NoRealSeedVideo,
    BadRequest,
    PathForbidden,
    YtdlpNotFound,
    InvalidMedia,
    ProcessFailed,
    ProcessTimeout,
    IngestNetwork,
    IngestRateLimited,
    IngestUnavailable,
    IngestFailed,
    NotImplemented,
    IoError,
    InternalError,
}

#[derive(Debug, Error, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[error("[{code:?}] {message}")]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

pub type AppResult<T> = Result<T, AppError>;

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: None,
        }
    }

    pub fn with_details(mut self, details: serde_json::Value) -> Self {
        self.details = Some(details);
        self
    }

    pub fn invalid_transition(entity: &str, from: &str, to: &str) -> Self {
        Self::new(
            ErrorCode::InvalidTransition,
            format!("Invalid {entity} status transition: {from} -> {to}"),
        )
        .with_details(serde_json::json!({
            "entity": entity,
            "from": from,
            "to": to,
        }))
    }

    pub fn not_found(entity: &str, id: &str) -> Self {
        Self::new(ErrorCode::NotFound, format!("{entity} not found: {id}"))
    }

    pub fn validation(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::ValidationError, message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Conflict, message)
    }

    pub fn db(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::DbError, message)
    }

    pub fn migration(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::MigrationError, message)
    }

    pub fn sidecar_not_found(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::SidecarNotFound, message)
    }

    pub fn sidecar_unavailable(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::SidecarUnavailable, message)
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::Unauthorized, message)
    }

    pub fn rights_blocked(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::RightsBlocked, message)
    }

    pub fn voice_unverified(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::VoiceUnverified, message)
    }

    pub fn quality_blocked(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::QualityBlocked, message)
    }

    pub fn inference_unavailable(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InferenceUnavailable, message)
    }

    pub fn duplicate_asset(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::DuplicateAsset, message)
    }

    pub fn reference_only_material(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::ReferenceOnlyMaterial, message)
    }

    pub fn budget_blocked(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::BudgetBlocked, message)
    }

    pub fn not_implemented(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::NotImplemented, message)
    }

    pub fn model_missing(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::ModelMissing, message)
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::IoError, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InternalError, message)
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        match err {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::new(ErrorCode::NotFound, "Requested record not found")
            }
            other => AppError::db(other.to_string()),
        }
    }
}

impl From<serde_json::Error> for AppError {
    fn from(err: serde_json::Error) -> Self {
        AppError::validation(format!("JSON serialization error: {err}"))
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        AppError::io(err.to_string())
    }
}
