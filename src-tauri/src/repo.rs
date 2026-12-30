use std::str::FromStr;

use rusqlite::{params, OptionalExtension, Row, TransactionBehavior};
use uuid::Uuid;

use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::models::{
    evaluate_style_publish_eligibility, AddMaterialInput, AppSettings, BatchEpisodeCheck,
    BatchItem, BatchItemStatus, BatchStage, BatchSummary, BudgetState, Category,
    CreateCategoryInput, CreateEpisodeInput, CreateProjectInput, CreateTaskInput,
    CreationHistoryMatch, CreationHistoryRecord, EditSummary, Episode, EpisodeStatus,
    ExportPlaceholderResult, ExportRecord, ExportResultCallback, Material, MaterialResultCallback,
    MaterialStatus, MaterialRole, Project, PublishMetadataInput, PublishStatus, QueueEpisodesInput, QueueState,
    ReasonType, RetryCrawlResult, RightsStatus, ScriptLine, SegmentStatus, SegmentSnapshotInput,
    SplitSegmentResult, StartupRecoveryReport, StyleManualScores, StyleProfile,
    StyleProfileStatus, TaskBudgetState, TaskKind, TaskRecord, TaskStatus, UpdateCategoryInput,
    UpdateEpisodeInput, UpdateExportMetadataInput, UpdateMaterialMetadataInput,
    UpdateMaterialStatusInput, VoicePreset, WorkbenchSegment, WorkbenchSummary,
};
use crate::state_machine::{
    count_script_chars, detect_de_ai_flags, validate_export_result_status,
    validate_material_transition, validate_segment_transition, validate_task_retryable,
    validate_task_transition,
};
use crate::time_util::{format_mmss, now_iso8601};

pub const REFERENCE_ONLY_ERROR_MSG: &str = "上传的参考视频仅用于风格训练与相似推荐，不能进入剪辑工作台；请使用从 YouTube 发现并抓取的素材池视频";

const APP_SETTINGS_KEY: &str = "app_settings";
const TASK_SELECT_COLS: &str = "id, project_id, material_id, kind, status, stage, progress, model_used, error_code, error_message, attempt, idempotency_key, started_at, finished_at, payload_json, created_at, updated_at, priority, queue_seq, reserved_budget, actual_cost, budget_state, interrupted, checkpoint_json, sidecar_task_id, last_callback_seq, sidecar_cursor_seq";
const MATERIAL_SELECT_COLS: &str = "id, project_id, category_id, episode_id, source_url, title, duration_sec, thumbnail, status, progress, error_message, rights_status, fingerprint, raw_fingerprint, published_fingerprint, file_path, metadata_json, created_at, updated_at, role";
const EXPORT_SELECT_COLS: &str = "id, project_id, material_id, task_id, format, package_path, status, title, tags_json, cover_path, ai_disclosure, ai_disclosure_text, publish_status, speed, vertical, bgm_path, bgm_volume, bgm_fade_sec, bgm_approved, metadata_json, created_at";
const STYLE_PROFILE_SELECT_COLS: &str = "id, project_id, version, scores_json, features_json, confidence, engine, notes_json, fallback_codes_json, source_videos_json, created_at, status, manual_scores_json, reviewer, review_notes, reviewed_at, published_at, sample_count";
const BATCH_ITEM_SELECT_COLS: &str = "b.id, b.batch_id, b.project_id, b.category_id, b.episode_id, COALESCE(e.number_label, ''), COALESCE(e.title, ''), b.material_id, b.current_stage, b.status, b.last_task_id, b.cache_key, b.cache_hit, b.error_message, b.cut_approved_at, b.script_approved_at, b.requires_script_approval, b.estimated_cost, b.created_at, b.updated_at";

/// Repository wrapping all SQLite CRUD operations and state-machine invariants.
#[derive(Clone)]
pub struct Repository {
    db: Database,
}

impl Repository {
    pub fn new(db: Database) -> Self {
        Self { db }
    }

    pub fn db(&self) -> &Database {
        &self.db
    }

    // -----------------------------------------------------------------------
    // Projects
    // -----------------------------------------------------------------------

    pub fn list_projects(&self) -> AppResult<Vec<Project>> {
        let conn = self.db.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, group_name, avatar, is_favorite, budget_used, budget_limit, style_version, created_at, updated_at
             FROM projects
             ORDER BY is_favorite DESC, created_at ASC",
        )?;
        let rows = stmt.query_map([], map_project)?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn get_project(&self, project_id: &str) -> AppResult<Project> {
        let conn = self.db.lock()?;
        conn.query_row(
            "SELECT id, name, group_name, avatar, is_favorite, budget_used, budget_limit, style_version, created_at, updated_at
             FROM projects WHERE id = ?1",
            params![project_id],
            map_project,
        )
        .optional()?
        .ok_or_else(|| AppError::not_found("project", project_id))
    }

    pub fn create_project(&self, input: CreateProjectInput) -> AppResult<Project> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(AppError::validation("Project name cannot be empty"));
        }
        let budget_limit = input.budget_limit.unwrap_or(1.5);
        if budget_limit < 0.0 {
            return Err(AppError::validation("Budget limit cannot be negative"));
        }

        let id = format!("proj-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let is_favorite = input.is_favorite.unwrap_or(false);
        let group_name = input
            .group_name
            .unwrap_or_else(|| if is_favorite { "favorite" } else { "recent" }.to_string());
        let avatar = input
            .avatar
            .unwrap_or_else(|| "/images/cat-docu.webp".to_string());
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "INSERT INTO projects
             (id, name, group_name, avatar, is_favorite, budget_used, budget_limit, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 0.0, ?6, ?7, ?8)",
            params![
                id,
                name,
                group_name,
                avatar,
                if is_favorite { 1_i32 } else { 0_i32 },
                budget_limit,
                now,
                now
            ],
        )?;

        Ok(Project {
            id,
            name: name.to_string(),
            group_name,
            avatar,
            is_favorite,
            budget_used: 0.0,
            budget_limit,
            style_version: 0,
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn toggle_project_favorite(&self, project_id: &str) -> AppResult<Project> {
        let project = self.get_project(project_id)?;
        let next_fav = !project.is_favorite;
        let next_group = if next_fav { "favorite" } else { "recent" };
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE projects SET is_favorite = ?1, group_name = ?2, updated_at = ?3 WHERE id = ?4",
            params![
                if next_fav { 1_i32 } else { 0_i32 },
                next_group,
                now_iso8601(),
                project_id
            ],
        )?;
        drop(conn);
        self.get_project(project_id)
    }

    // -----------------------------------------------------------------------
    // Categories
    // -----------------------------------------------------------------------

    pub fn list_categories(&self, project_id: Option<&str>) -> AppResult<Vec<Category>> {
        let conn = self.db.lock()?;
        let base_sql = "SELECT
                c.id,
                c.project_id,
                c.name,
                c.subtitle,
                c.cover,
                c.style_version,
                COALESCE((SELECT COUNT(*) FROM episodes e WHERE e.category_id = c.id), 0) AS episode_count,
                COALESCE((SELECT COUNT(*) FROM episodes e WHERE e.category_id = c.id AND e.status = 'published'), 0) AS published_count,
                COALESCE((SELECT COUNT(*) FROM episodes e WHERE e.category_id = c.id AND e.status IN ('exported', 'published')), 0) AS exported_count,
                COALESCE((SELECT COUNT(*) FROM materials m WHERE m.category_id = c.id AND m.status != 'discarded'), 0) AS material_count,
                COALESCE(
                    (SELECT e.number_label FROM episodes e WHERE e.category_id = c.id ORDER BY e.episode_number DESC, e.created_at DESC LIMIT 1),
                    '暂无'
                ) AS latest_episode,
                COALESCE(
                    (SELECT MAX(e.updated_at) FROM episodes e WHERE e.category_id = c.id),
                    c.updated_at
                ) AS latest_updated_at,
                c.created_at,
                c.updated_at
            FROM categories c";
        let mut items = Vec::new();
        if let Some(pid) = project_id {
            let sql = format!("{base_sql} WHERE c.project_id = ?1 ORDER BY c.created_at ASC");
            let mut stmt = conn.prepare(&sql)?;
            for row in stmt.query_map(params![pid], map_category)? {
                items.push(row?);
            }
        } else {
            let sql = format!("{base_sql} ORDER BY c.created_at ASC");
            let mut stmt = conn.prepare(&sql)?;
            for row in stmt.query_map([], map_category)? {
                items.push(row?);
            }
        }
        Ok(items)
    }

    pub fn get_category(&self, category_id: &str) -> AppResult<Category> {
        let conn = self.db.lock()?;
        conn.query_row(
            "SELECT
                c.id,
                c.project_id,
                c.name,
                c.subtitle,
                c.cover,
                c.style_version,
                COALESCE((SELECT COUNT(*) FROM episodes e WHERE e.category_id = c.id), 0) AS episode_count,
                COALESCE((SELECT COUNT(*) FROM episodes e WHERE e.category_id = c.id AND e.status = 'published'), 0) AS published_count,
                COALESCE((SELECT COUNT(*) FROM episodes e WHERE e.category_id = c.id AND e.status IN ('exported', 'published')), 0) AS exported_count,
                COALESCE((SELECT COUNT(*) FROM materials m WHERE m.category_id = c.id AND m.status != 'discarded'), 0) AS material_count,
                COALESCE(
                    (SELECT e.number_label FROM episodes e WHERE e.category_id = c.id ORDER BY e.episode_number DESC, e.created_at DESC LIMIT 1),
                    '暂无'
                ) AS latest_episode,
                COALESCE(
                    (SELECT MAX(e.updated_at) FROM episodes e WHERE e.category_id = c.id),
                    c.updated_at
                ) AS latest_updated_at,
                c.created_at,
                c.updated_at
             FROM categories c WHERE c.id = ?1",
            params![category_id],
            map_category,
        )
        .optional()?
        .ok_or_else(|| AppError::not_found("category", category_id))
    }

    pub fn create_category(&self, input: CreateCategoryInput) -> AppResult<Category> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err(AppError::validation("分类名称不能为空"));
        }
        let _ = self.get_project(&input.project_id)?;

        let id = format!("cat-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let subtitle = input
            .subtitle
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "原创二创 · 深度解说".to_string());
        let cover = input
            .cover
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/images/cat-docu.webp".to_string());
        let style_version = input
            .style_version
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "v1.0".to_string());
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "INSERT INTO categories
             (id, project_id, name, subtitle, cover, style_version, episode_count, published_count, latest_episode, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, 0, '暂无', ?7, ?8)",
            params![id, input.project_id, name, subtitle, cover, style_version, now, now],
        )?;
        drop(conn);

        self.get_category(&id)
    }

    pub fn update_category(&self, input: UpdateCategoryInput) -> AppResult<Category> {
        let existing = self.get_category(&input.category_id)?;
        let name = match input.name {
            Some(ref n) => {
                let trimmed = n.trim();
                if trimmed.is_empty() {
                    return Err(AppError::validation("分类名称不能为空"));
                }
                trimmed.to_string()
            }
            None => existing.name,
        };
        let subtitle = input.subtitle.unwrap_or(existing.subtitle);
        let cover = input.cover.unwrap_or(existing.cover);
        let style_version = input.style_version.unwrap_or(existing.style_version);
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE categories
             SET name = ?1, subtitle = ?2, cover = ?3, style_version = ?4, updated_at = ?5
             WHERE id = ?6",
            params![name, subtitle, cover, style_version, now, input.category_id],
        )?;
        drop(conn);

        self.get_category(&input.category_id)
    }

    /// Deletes a category only if no episodes or materials still reference it.
    pub fn delete_category(&self, category_id: &str) -> AppResult<()> {
        let existing = self.get_category(category_id)?;
        let conn = self.db.lock()?;
        let episode_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM episodes WHERE category_id = ?1",
            params![category_id],
            |row| row.get(0),
        )?;
        let material_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM materials WHERE category_id = ?1",
            params![category_id],
            |row| row.get(0),
        )?;
        if episode_count > 0 || material_count > 0 {
            return Err(AppError::conflict(format!(
                "分类「{}」下仍有 {} 集视频和 {} 条素材，请先移动或清理后再删除",
                existing.name, episode_count, material_count
            )));
        }

        conn.execute("DELETE FROM categories WHERE id = ?1", params![category_id])?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Episodes
    // -----------------------------------------------------------------------

    pub fn list_episodes(
        &self,
        category_id: Option<&str>,
        project_id: Option<&str>,
    ) -> AppResult<Vec<Episode>> {
        let conn = self.db.lock()?;
        let mut items = Vec::new();
        match (category_id, project_id) {
            (Some(cid), Some(pid)) => {
                let mut stmt = conn.prepare(
                    "SELECT id, project_id, category_id, episode_number, number_label, title, description, status, duration, published_at, metric_label, metric_trend, sparkline_json, thumbnail, material_id, cover_path, publish_title, publish_tags_json, ai_disclosure, ai_disclosure_text, publish_status, created_at, updated_at
                     FROM episodes WHERE category_id = ?1 AND project_id = ?2 ORDER BY episode_number DESC, created_at DESC",
                )?;
                for row in stmt.query_map(params![cid, pid], map_episode)? {
                    items.push(row??);
                }
            }
            (Some(cid), None) => {
                let mut stmt = conn.prepare(
                    "SELECT id, project_id, category_id, episode_number, number_label, title, description, status, duration, published_at, metric_label, metric_trend, sparkline_json, thumbnail, material_id, cover_path, publish_title, publish_tags_json, ai_disclosure, ai_disclosure_text, publish_status, created_at, updated_at
                     FROM episodes WHERE category_id = ?1 ORDER BY episode_number DESC, created_at DESC",
                )?;
                for row in stmt.query_map(params![cid], map_episode)? {
                    items.push(row??);
                }
            }
            (None, Some(pid)) => {
                let mut stmt = conn.prepare(
                    "SELECT id, project_id, category_id, episode_number, number_label, title, description, status, duration, published_at, metric_label, metric_trend, sparkline_json, thumbnail, material_id, cover_path, publish_title, publish_tags_json, ai_disclosure, ai_disclosure_text, publish_status, created_at, updated_at
                     FROM episodes WHERE project_id = ?1 ORDER BY episode_number DESC, created_at DESC",
                )?;
                for row in stmt.query_map(params![pid], map_episode)? {
                    items.push(row??);
                }
            }
            (None, None) => {
                let mut stmt = conn.prepare(
                    "SELECT id, project_id, category_id, episode_number, number_label, title, description, status, duration, published_at, metric_label, metric_trend, sparkline_json, thumbnail, material_id, cover_path, publish_title, publish_tags_json, ai_disclosure, ai_disclosure_text, publish_status, created_at, updated_at
                     FROM episodes ORDER BY episode_number DESC, created_at DESC",
                )?;
                for row in stmt.query_map([], map_episode)? {
                    items.push(row??);
                }
            }
        }
        Ok(items)
    }

    pub fn get_episode(&self, episode_id: &str) -> AppResult<Episode> {
        let conn = self.db.lock()?;
        conn.query_row(
            "SELECT id, project_id, category_id, episode_number, number_label, title, description, status, duration, published_at, metric_label, metric_trend, sparkline_json, thumbnail, material_id, cover_path, publish_title, publish_tags_json, ai_disclosure, ai_disclosure_text, publish_status, created_at, updated_at
             FROM episodes WHERE id = ?1",
            params![episode_id],
            map_episode,
        )
        .optional()?
        .transpose()?
        .ok_or_else(|| AppError::not_found("episode", episode_id))
    }

    pub fn create_episode(&self, input: CreateEpisodeInput) -> AppResult<Episode> {
        let title = input.title.trim();
        if title.is_empty() {
            return Err(AppError::validation("集数标题不能为空"));
        }
        let category = self.get_category(&input.category_id)?;
        if category.project_id != input.project_id {
            return Err(AppError::validation("所选分类不属于当前项目"));
        }
        if let Some(ref mid) = input.material_id {
            let mat = self.get_material(mid)?;
            if mat.project_id != input.project_id {
                return Err(AppError::validation("关联素材不属于当前项目"));
            }
        }

        let conn = self.db.lock()?;
        let max_num: i64 = conn.query_row(
            "SELECT COALESCE(MAX(episode_number), 0) FROM episodes WHERE category_id = ?1",
            params![input.category_id],
            |row| row.get(0),
        )?;
        let episode_number = input
            .episode_number
            .unwrap_or_else(|| max_num.max(category.episode_count) + 1);
        let number_label = input
            .number_label
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("第{episode_number}集"));
        let status = input.status.unwrap_or(EpisodeStatus::Pending);
        let publish_status = input.publish_status.unwrap_or(PublishStatus::Draft);
        let description = input
            .description
            .unwrap_or_else(|| format!("{}：新建待制作视频集数", category.name));
        let duration = input.duration.unwrap_or_else(|| "12:00".to_string());
        let thumbnail = input.thumbnail.unwrap_or_else(|| category.cover.clone());
        let cover_path = input.cover_path.unwrap_or_else(|| thumbnail.clone());
        let publish_title = input
            .publish_title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| title.to_string());
        let publish_tags = input.publish_tags.unwrap_or_default();
        let publish_tags_json = serde_json::to_string(&publish_tags)?;
        let ai_disclosure = input.ai_disclosure.unwrap_or(true);
        let ai_disclosure_text = input
            .ai_disclosure_text
            .unwrap_or_else(|| "本视频包含 AI 辅助生成的解说配音与文案".to_string());
        let id = format!("ep-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let now = now_iso8601();

        conn.execute(
            "INSERT INTO episodes
             (id, project_id, category_id, episode_number, number_label, title, description, status, duration, published_at, metric_label, metric_trend, sparkline_json, thumbnail, material_id, cover_path, publish_title, publish_tags_json, ai_disclosure, ai_disclosure_text, publish_status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, '--', '--', 'flat', '[20,22,24,24,25,26,26]', ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18)",
            params![
                id,
                input.project_id,
                input.category_id,
                episode_number,
                number_label,
                title,
                description,
                status.as_str(),
                duration,
                thumbnail,
                input.material_id,
                cover_path,
                publish_title,
                publish_tags_json,
                if ai_disclosure { 1_i32 } else { 0_i32 },
                ai_disclosure_text,
                publish_status.as_str(),
                now
            ],
        )?;
        sync_category_stats_conn(&conn, &input.category_id, &now, Some(&number_label))?;
        drop(conn);

        self.get_episode(&id)
    }

    pub fn update_episode(&self, input: UpdateEpisodeInput) -> AppResult<Episode> {
        let existing = self.get_episode(&input.episode_id)?;
        let target_category_id = input
            .category_id
            .clone()
            .unwrap_or_else(|| existing.category_id.clone());

        if target_category_id != existing.category_id {
            let target_cat = self.get_category(&target_category_id)?;
            if target_cat.project_id != existing.project_id {
                return Err(AppError::validation("不能将集数移动到其他项目的分类中"));
            }
        }
        if let Some(ref mid) = input.material_id {
            let mat = self.get_material(mid)?;
            if mat.project_id != existing.project_id {
                return Err(AppError::validation("关联素材不属于当前项目"));
            }
        }

        let title = match input.title {
            Some(ref t) => {
                let trimmed = t.trim();
                if trimmed.is_empty() {
                    return Err(AppError::validation("集数标题不能为空"));
                }
                trimmed.to_string()
            }
            None => existing.title,
        };
        let episode_number = input.episode_number.unwrap_or(existing.episode_number);
        let number_label = input.number_label.unwrap_or(existing.number_label);
        let description = input.description.unwrap_or(existing.description);
        let status = input.status.unwrap_or(existing.status);
        let duration = input.duration.unwrap_or(existing.duration);
        let published_at = input.published_at.unwrap_or(existing.published_at);
        let thumbnail = input.thumbnail.unwrap_or(existing.thumbnail);
        let material_id = input.material_id.or(existing.material_id);
        let cover_path = input.cover_path.unwrap_or(existing.cover_path);
        let publish_title = input.publish_title.unwrap_or(existing.publish_title);
        let publish_tags = input.publish_tags.unwrap_or(existing.publish_tags);
        let publish_tags_json = serde_json::to_string(&publish_tags)?;
        let ai_disclosure = input.ai_disclosure.unwrap_or(existing.ai_disclosure);
        let ai_disclosure_text = input.ai_disclosure_text.unwrap_or(existing.ai_disclosure_text);
        let publish_status = input.publish_status.unwrap_or(existing.publish_status);
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE episodes
             SET category_id = ?1, episode_number = ?2, number_label = ?3, title = ?4, description = ?5,
                 status = ?6, duration = ?7, published_at = ?8, thumbnail = ?9, material_id = ?10,
                 cover_path = ?11, publish_title = ?12, publish_tags_json = ?13, ai_disclosure = ?14,
                 ai_disclosure_text = ?15, publish_status = ?16, updated_at = ?17
             WHERE id = ?18",
            params![
                target_category_id,
                episode_number,
                number_label,
                title,
                description,
                status.as_str(),
                duration,
                published_at,
                thumbnail,
                material_id,
                cover_path,
                publish_title,
                publish_tags_json,
                if ai_disclosure { 1_i32 } else { 0_i32 },
                ai_disclosure_text,
                publish_status.as_str(),
                now,
                input.episode_id
            ],
        )?;
        sync_category_stats_conn(&conn, &existing.category_id, &now, None)?;
        if target_category_id != existing.category_id {
            sync_category_stats_conn(&conn, &target_category_id, &now, None)?;
        }
        drop(conn);

        self.get_episode(&input.episode_id)
    }

    pub fn delete_episode(&self, episode_id: &str) -> AppResult<()> {
        let existing = self.get_episode(episode_id)?;
        let now = now_iso8601();
        let conn = self.db.lock()?;
        conn.execute("DELETE FROM episodes WHERE id = ?1", params![episode_id])?;
        sync_category_stats_conn(&conn, &existing.category_id, &now, None)?;
        Ok(())
    }

    /// Previews prerequisite readiness for each selected episode before batch queueing (docs/09).
    pub fn preview_batch_queue(
        &self,
        input: &QueueEpisodesInput,
    ) -> AppResult<Vec<BatchEpisodeCheck>> {
        let targets = self.resolve_batch_episodes(input)?;
        let kind = input.kind.unwrap_or(TaskKind::Analyze);
        let est_cost = input.estimated_cost.unwrap_or(0.0).max(0.0);
        let needs_material = matches!(
            kind,
            TaskKind::Analyze
                | TaskKind::Suggest
                | TaskKind::Prune
                | TaskKind::Script
                | TaskKind::Voice
                | TaskKind::Subtitle
                | TaskKind::Render
                | TaskKind::Export
        );
        let needs_file_path = matches!(
            kind,
            TaskKind::Analyze | TaskKind::Suggest | TaskKind::Prune | TaskKind::Render | TaskKind::Export
        );

        let mut checks = Vec::with_capacity(targets.len());
        for ep in targets {
            let mut material_status: Option<String> = None;
            let mut block_code: Option<String> = None;
            let mut block_reason: Option<String> = None;

            if needs_material {
                match ep.material_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    None => {
                        block_code = Some("MISSING_MATERIAL".to_string());
                        block_reason = Some("尚未关联素材，请先在素材中心关联或导入视频".to_string());
                    }
                    Some(mid) => match self.get_material(mid) {
                        Err(_) => {
                            block_code = Some("MATERIAL_NOT_FOUND".to_string());
                            block_reason = Some(format!("关联素材不存在：{mid}"));
                        }
                        Ok(mat) => {
                            material_status = Some(mat.status.as_str().to_string());
                            if mat.role == MaterialRole::Reference {
                                block_code = Some("REFERENCE_ONLY_MATERIAL".to_string());
                                block_reason = Some(REFERENCE_ONLY_ERROR_MSG.to_string());
                            } else if !matches!(mat.status, MaterialStatus::Ready | MaterialStatus::Used) {
                                block_code = Some("MATERIAL_NOT_READY".to_string());
                                block_reason = Some(format!(
                                    "素材状态为 {}，需为 ready/used 才能批量执行",
                                    mat.status.as_str()
                                ));
                            } else if needs_file_path
                                && mat
                                    .file_path
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .is_none()
                            {
                                block_code = Some("MISSING_FILE_PATH".to_string());
                                block_reason = Some("素材缺少本地视频文件路径，请先下载或导入本地文件".to_string());
                            }
                        }
                    },
                }
            }

            let latest_batch = self.get_latest_batch_item_for_episode(&ep.id).ok().flatten();
            let model_label = self
                .resolve_model_label_for_kind(kind)
                .map(|(n, _)| n)
                .unwrap_or_default();
            let cache_key = if kind == TaskKind::Analyze {
                ep.material_id
                    .as_deref()
                    .and_then(|mid| self.get_material(mid).ok())
                    .map(|mat| compute_material_cache_key(kind, &model_label, &mat, "interval=1.0"))
            } else {
                None
            };
            let cache_hit_available = cache_key
                .as_deref()
                .and_then(|ck| {
                    self.find_reusable_analyzed_material(&ep.project_id, ck, ep.material_id.as_deref())
                        .ok()
                        .flatten()
                })
                .is_some();
            let approval_state = latest_batch.as_ref().map(|item| {
                if item.current_stage == BatchStage::AwaitingCutApproval {
                    "awaiting_cut".to_string()
                } else if item.current_stage == BatchStage::AwaitingScriptApproval {
                    "awaiting_script".to_string()
                } else if item.script_approved_at.is_some() {
                    "script_approved".to_string()
                } else if item.cut_approved_at.is_some() {
                    "cut_approved".to_string()
                } else {
                    "none".to_string()
                }
            });

            checks.push(BatchEpisodeCheck {
                episode_id: ep.id,
                episode_label: ep.number_label,
                title: ep.title,
                material_id: ep.material_id,
                material_status,
                ready: block_code.is_none(),
                block_code,
                block_reason,
                estimated_cost: est_cost,
                batch_item_id: latest_batch.as_ref().map(|b| b.id.clone()),
                current_stage: latest_batch
                    .as_ref()
                    .map(|b| b.current_stage.as_str().to_string()),
                batch_status: latest_batch
                    .as_ref()
                    .map(|b| b.status.as_str().to_string()),
                approval_state,
                cache_key,
                cache_hit_available,
            });
        }
        Ok(checks)
    }

    fn resolve_batch_episodes(&self, input: &QueueEpisodesInput) -> AppResult<Vec<Episode>> {
        let targets: Vec<Episode> = if let Some(ref ids) = input.episode_ids {
            if ids.is_empty() {
                return Err(AppError::validation("请选择至少一集加入批量队列"));
            }
            let mut list = Vec::with_capacity(ids.len());
            for id in ids {
                let ep = self.get_episode(id)?;
                if let Some(ref pid) = input.project_id {
                    if &ep.project_id != pid {
                        return Err(AppError::validation("存在跨项目集数，无法批量入队"));
                    }
                }
                list.push(ep);
            }
            list
        } else if let Some(ref cid) = input.category_id {
            let cat = self.get_category(cid)?;
            if let Some(ref pid) = input.project_id {
                if &cat.project_id != pid {
                    return Err(AppError::validation("分类不属于当前项目"));
                }
            }
            let list = self.list_episodes(Some(cid), Some(&cat.project_id))?;
            if list.is_empty() {
                return Err(AppError::validation("该分类下暂无可入队的集数"));
            }
            list
        } else {
            return Err(AppError::validation("请提供 categoryId 或 episodeIds"));
        };

        // Ensure all targets belong to the same project
        let first_project = targets[0].project_id.clone();
        if targets.iter().any(|ep| ep.project_id != first_project) {
            return Err(AppError::validation("批量入队仅支持同一项目下的集数"));
        }
        Ok(targets)
    }

    fn resolve_model_label_for_kind(&self, kind: TaskKind) -> Option<(String, Option<f64>)> {
        let settings = self.get_settings().ok()?;
        let role = match kind {
            TaskKind::Analyze | TaskKind::Suggest | TaskKind::Prune => "VLM",
            TaskKind::Script => "LLM",
            TaskKind::Subtitle => "ASR",
            TaskKind::Voice => "TTS",
            TaskKind::Crawl | TaskKind::Render | TaskKind::Export => return None,
        };
        let active_id = match role {
            "VLM" => settings.active_vlm_model_id.as_deref(),
            "LLM" => settings.active_llm_model_id.as_deref(),
            "ASR" => settings.active_asr_model_id.as_deref(),
            _ => None,
        };
        let picked = active_id
            .and_then(|aid| settings.models.iter().find(|m| m.id == aid))
            .or_else(|| {
                settings
                    .models
                    .iter()
                    .find(|m| m.role.eq_ignore_ascii_case(role) && m.status == "ready")
            })
            .or_else(|| {
                settings
                    .models
                    .iter()
                    .find(|m| m.role.eq_ignore_ascii_case(role))
            })?;
        Some((picked.name.clone(), Some(picked.memory_gb)))
    }

    /// Creates one queued task per eligible episode (by `category_id` or explicit `episode_ids`).
    /// Validates material readiness per docs/09 and reserves estimated budget atomically.
    pub fn queue_episodes(&self, input: QueueEpisodesInput) -> AppResult<Vec<TaskRecord>> {
        let targets = self.resolve_batch_episodes(&input)?;
        let checks = self.preview_batch_queue(&input)?;
        let skip_blocked = input.skip_blocked.unwrap_or(false);

        let blocked: Vec<&BatchEpisodeCheck> = checks.iter().filter(|c| !c.ready).collect();
        if !blocked.is_empty() && !skip_blocked {
            let summary = blocked
                .iter()
                .map(|c| {
                    format!(
                        "{}：{}",
                        c.episode_label,
                        c.block_reason.as_deref().unwrap_or("前置条件不满足")
                    )
                })
                .collect::<Vec<_>>()
                .join("；");
            return Err(AppError::validation(format!(
                "批量入队被前置校验阻断（{} 集未就绪）：{summary}",
                blocked.len()
            ))
            .with_details(serde_json::json!({
                "blocked": blocked,
            })));
        }

        let ready_ids: std::collections::HashSet<&str> = checks
            .iter()
            .filter(|c| c.ready)
            .map(|c| c.episode_id.as_str())
            .collect();
        let eligible: Vec<Episode> = targets
            .into_iter()
            .filter(|ep| ready_ids.contains(ep.id.as_str()))
            .collect();
        if eligible.is_empty() {
            return Err(AppError::validation("所选集数均未满足批量入队前置条件（缺少就绪素材）")
                .with_details(serde_json::json!({
                    "blocked": blocked,
                })));
        }

        let kind = input.kind.unwrap_or(TaskKind::Analyze);
        let stage = input.stage.unwrap_or_else(|| match kind {
            TaskKind::Crawl => "抓取画面".to_string(),
            TaskKind::Analyze => "画面分析".to_string(),
            TaskKind::Suggest | TaskKind::Prune => "删减建议".to_string(),
            TaskKind::Script => "文案".to_string(),
            TaskKind::Voice => "配音".to_string(),
            TaskKind::Subtitle => "字幕对齐".to_string(),
            TaskKind::Render | TaskKind::Export => "渲染导出".to_string(),
        });
        let resolved_model = self.resolve_model_label_for_kind(kind);
        let model_used = input
            .model_used
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| resolved_model.as_ref().map(|(name, _)| name.clone()));
        let memory_gb = resolved_model.and_then(|(_, mem)| mem);

        let batch_id = format!("batch-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let mut created = Vec::with_capacity(eligible.len());
        for ep in eligible {
            let cat_name = self
                .get_category(&ep.category_id)
                .map(|c| c.name)
                .unwrap_or_else(|_| ep.category_id.clone());
            let batch_item_id = format!("bi-{}", &Uuid::new_v4().simple().to_string()[..8]);
            let model_key = model_used.as_deref().unwrap_or("");
            let mat_opt = ep
                .material_id
                .as_deref()
                .and_then(|mid| self.get_material(mid).ok());
            let cache_key = if kind == TaskKind::Analyze {
                mat_opt
                    .as_ref()
                    .map(|mat| compute_material_cache_key(kind, model_key, mat, "interval=1.0"))
            } else {
                mat_opt.as_ref().map(|mat| {
                    compute_material_cache_key(
                        kind,
                        model_key,
                        mat,
                        &format!("ep={}", ep.id),
                    )
                })
            };

            // Conservative cross-episode cache reuse ONLY for Analyze (visual segments):
            // Never skip human cut approval, and never auto-reuse whole scripts across episodes (docs/09).
            let mut reused_analyze = false;
            if kind == TaskKind::Analyze {
                if let (Some(ck), Some(target_mat_id)) =
                    (cache_key.as_deref(), ep.material_id.as_deref())
                {
                    if let Ok(Some(src_mat_id)) =
                        self.find_reusable_analyzed_material(&ep.project_id, ck, Some(target_mat_id))
                    {
                        if src_mat_id == target_mat_id
                            || self
                                .clone_segments_for_cache_reuse(&src_mat_id, target_mat_id)
                                .is_ok()
                        {
                            reused_analyze = true;
                        }
                    }
                }
            }

            let now = now_iso8601();
            if reused_analyze {
                let conn = self.db.lock()?;
                conn.execute(
                    "INSERT INTO batch_items
                     (id, batch_id, project_id, category_id, episode_id, material_id, current_stage, status,
                      last_task_id, cache_key, cache_hit, error_message, cut_approved_at, script_approved_at,
                      requires_script_approval, estimated_cost, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'awaiting-cut-approval', 'awaiting_approval',
                             NULL, ?7, 1, NULL, NULL, NULL, 1, ?8, ?9, ?9)",
                    params![
                        batch_item_id,
                        batch_id,
                        ep.project_id,
                        ep.category_id,
                        ep.id,
                        ep.material_id,
                        cache_key,
                        input.estimated_cost.unwrap_or(0.0).max(0.0),
                        now,
                    ],
                )?;
                continue;
            }

            let mut payload = serde_json::json!({
                "batch": true,
                "batchId": batch_id,
                "batchItemId": batch_item_id,
                "episodeId": ep.id,
                "materialId": ep.material_id,
                "episodeLabel": ep.number_label,
                "episodeTitle": ep.title,
                "categoryId": ep.category_id,
                "projectLabel": cat_name,
                "thumbnail": ep.thumbnail,
                "requiresApproval": true,
                "failedOnlyRetry": true,
            });
            if let Some(ref ck) = cache_key {
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("cacheKey".to_string(), serde_json::json!(ck));
                }
            }
            if let Some(mem) = memory_gb {
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("memoryGb".to_string(), serde_json::json!(mem));
                }
            }
            let task = self.create_task(CreateTaskInput {
                project_id: ep.project_id.clone(),
                material_id: ep.material_id.clone(),
                kind,
                stage: Some(stage.clone()),
                model_used: model_used.clone(),
                idempotency_key: Some(format!(
                    "batch:{}:{}:{}",
                    ep.id,
                    kind.as_str(),
                    Uuid::new_v4().simple()
                )),
                payload: Some(payload),
                priority: Some(20),
                estimated_cost: input.estimated_cost,
            })?;
            if let Some(ref ck) = cache_key {
                let _ = self.set_task_cache_key(&task.id, ck);
            }
            let init_stage = match kind {
                TaskKind::Script => BatchStage::Script,
                TaskKind::Voice => BatchStage::Voice,
                TaskKind::Subtitle => BatchStage::Subtitle,
                TaskKind::Render | TaskKind::Export => BatchStage::Export,
                _ => BatchStage::Analyze,
            };
            {
                let conn = self.db.lock()?;
                conn.execute(
                    "INSERT INTO batch_items
                     (id, batch_id, project_id, category_id, episode_id, material_id, current_stage, status,
                      last_task_id, cache_key, cache_hit, error_message, cut_approved_at, script_approved_at,
                      requires_script_approval, estimated_cost, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'queued',
                             ?8, ?9, 0, NULL, NULL, NULL, 1, ?10, ?11, ?11)",
                    params![
                        batch_item_id,
                        batch_id,
                        ep.project_id,
                        ep.category_id,
                        ep.id,
                        ep.material_id,
                        init_stage.as_str(),
                        task.id,
                        cache_key,
                        input.estimated_cost.unwrap_or(0.0).max(0.0),
                        now,
                    ],
                )?;
            }
            created.push(task);
        }

        Ok(created)
    }

    // -----------------------------------------------------------------------
    // Batch Item Orchestration & Cross-Episode Cache Helpers (docs/09)
    // -----------------------------------------------------------------------

    pub fn list_batch_items(
        &self,
        project_id: Option<&str>,
        category_id: Option<&str>,
        batch_id: Option<&str>,
    ) -> AppResult<Vec<BatchItem>> {
        let conn = self.db.lock()?;
        let mut clauses = Vec::new();
        let mut values: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(pid) = project_id.filter(|s| !s.trim().is_empty()) {
            clauses.push(format!("b.project_id = ?{}", values.len() + 1));
            values.push(rusqlite::types::Value::Text(pid.to_string()));
        }
        if let Some(cid) = category_id.filter(|s| !s.trim().is_empty()) {
            clauses.push(format!("b.category_id = ?{}", values.len() + 1));
            values.push(rusqlite::types::Value::Text(cid.to_string()));
        }
        if let Some(bid) = batch_id.filter(|s| !s.trim().is_empty()) {
            clauses.push(format!("b.batch_id = ?{}", values.len() + 1));
            values.push(rusqlite::types::Value::Text(bid.to_string()));
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT {BATCH_ITEM_SELECT_COLS}
             FROM batch_items b
             LEFT JOIN episodes e ON e.id = b.episode_id
             {where_sql}
             ORDER BY b.updated_at DESC, b.created_at DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut items = Vec::new();
        for row in stmt.query_map(rusqlite::params_from_iter(values), map_batch_item)? {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn get_batch_item(&self, batch_item_id: &str) -> AppResult<BatchItem> {
        let conn = self.db.lock()?;
        let sql = format!(
            "SELECT {BATCH_ITEM_SELECT_COLS}
             FROM batch_items b
             LEFT JOIN episodes e ON e.id = b.episode_id
             WHERE b.id = ?1"
        );
        conn.query_row(&sql, params![batch_item_id], map_batch_item)
            .optional()?
            .ok_or_else(|| AppError::not_found("batch_item", batch_item_id))
    }

    pub fn get_latest_batch_item_for_episode(&self, episode_id: &str) -> AppResult<Option<BatchItem>> {
        let conn = self.db.lock()?;
        let sql = format!(
            "SELECT {BATCH_ITEM_SELECT_COLS}
             FROM batch_items b
             LEFT JOIN episodes e ON e.id = b.episode_id
             WHERE b.episode_id = ?1
             ORDER BY b.created_at DESC, b.updated_at DESC
             LIMIT 1"
        );
        let row = conn
            .query_row(&sql, params![episode_id], map_batch_item)
            .optional()?;
        Ok(row)
    }

    pub fn get_batch_item_by_task(&self, task_id: &str) -> AppResult<Option<BatchItem>> {
        let conn = self.db.lock()?;
        let sql = format!(
            "SELECT {BATCH_ITEM_SELECT_COLS}
             FROM batch_items b
             LEFT JOIN episodes e ON e.id = b.episode_id
             WHERE b.last_task_id = ?1
             ORDER BY b.updated_at DESC
             LIMIT 1"
        );
        let row = conn
            .query_row(&sql, params![task_id], map_batch_item)
            .optional()?;
        Ok(row)
    }

    pub fn resolve_batch_item(
        &self,
        batch_item_id: Option<&str>,
        episode_id: Option<&str>,
    ) -> AppResult<BatchItem> {
        if let Some(bid) = batch_item_id.map(str::trim).filter(|s| !s.is_empty()) {
            return self.get_batch_item(bid);
        }
        if let Some(eid) = episode_id.map(str::trim).filter(|s| !s.is_empty()) {
            return self
                .get_latest_batch_item_for_episode(eid)?
                .ok_or_else(|| AppError::not_found("batch_item_for_episode", eid));
        }
        Err(AppError::validation("请提供 batchItemId 或 episodeId"))
    }

    pub fn get_batch_summary(
        &self,
        project_id: Option<&str>,
        category_id: Option<&str>,
        batch_id: Option<&str>,
    ) -> AppResult<BatchSummary> {
        let items = self.list_batch_items(project_id, category_id, batch_id)?;
        let total = items.len();
        let mut summary = BatchSummary {
            total,
            queued: 0,
            running: 0,
            awaiting_cut_approval: 0,
            awaiting_script_approval: 0,
            paused: 0,
            skipped: 0,
            cancelled: 0,
            blocked: 0,
            failed: 0,
            completed: 0,
            cache_hits: 0,
            progress_pct: 0,
        };
        let mut weighted_sum = 0.0_f64;
        for item in &items {
            if item.cache_hit {
                summary.cache_hits += 1;
            }
            match item.status {
                BatchItemStatus::Queued => summary.queued += 1,
                BatchItemStatus::Running => summary.running += 1,
                BatchItemStatus::AwaitingApproval => {
                    if item.current_stage == BatchStage::AwaitingScriptApproval {
                        summary.awaiting_script_approval += 1;
                    } else {
                        summary.awaiting_cut_approval += 1;
                    }
                }
                BatchItemStatus::Paused => summary.paused += 1,
                BatchItemStatus::Skipped => summary.skipped += 1,
                BatchItemStatus::Cancelled => summary.cancelled += 1,
                BatchItemStatus::Blocked => summary.blocked += 1,
                BatchItemStatus::Failed => summary.failed += 1,
                BatchItemStatus::Completed => summary.completed += 1,
            }
            let stage_weight = match item.current_stage {
                BatchStage::Analyze => 0.1,
                BatchStage::AwaitingCutApproval => 0.25,
                BatchStage::Script => 0.4,
                BatchStage::AwaitingScriptApproval => 0.55,
                BatchStage::Voice => 0.7,
                BatchStage::Subtitle => 0.85,
                BatchStage::Export => 0.92,
                BatchStage::Done => 1.0,
                BatchStage::Blocked | BatchStage::Failed => 0.0,
            };
            if matches!(item.status, BatchItemStatus::Completed | BatchItemStatus::Skipped) {
                weighted_sum += 1.0;
            } else if !matches!(
                item.status,
                BatchItemStatus::Cancelled | BatchItemStatus::Failed | BatchItemStatus::Blocked
            ) {
                weighted_sum += stage_weight;
            }
        }
        if total > 0 {
            summary.progress_pct = ((weighted_sum / total as f64) * 100.0).round().clamp(0.0, 100.0) as i32;
        }
        Ok(summary)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_batch_item_state(
        &self,
        batch_item_id: &str,
        current_stage: BatchStage,
        status: BatchItemStatus,
        last_task_id: Option<Option<&str>>,
        error_message: Option<Option<&str>>,
        cut_approved_at: Option<&str>,
        script_approved_at: Option<&str>,
    ) -> AppResult<BatchItem> {
        let now = now_iso8601();
        {
            let conn = self.db.lock()?;
            conn.execute(
                "UPDATE batch_items
                 SET current_stage = ?1,
                     status = ?2,
                     last_task_id = CASE WHEN ?3 THEN ?4 ELSE last_task_id END,
                     error_message = CASE WHEN ?5 THEN ?6 ELSE error_message END,
                     cut_approved_at = COALESCE(?7, cut_approved_at),
                     script_approved_at = COALESCE(?8, script_approved_at),
                     updated_at = ?9
                 WHERE id = ?10",
                params![
                    current_stage.as_str(),
                    status.as_str(),
                    last_task_id.is_some(),
                    last_task_id.flatten(),
                    error_message.is_some(),
                    error_message.flatten(),
                    cut_approved_at,
                    script_approved_at,
                    now,
                    batch_item_id,
                ],
            )?;
        }
        self.get_batch_item(batch_item_id)
    }

    pub fn set_batch_item_cache_hit(&self, batch_item_id: &str, cache_key: Option<&str>) -> AppResult<()> {
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE batch_items
             SET cache_hit = 1,
                 cache_key = COALESCE(?1, cache_key),
                 updated_at = ?2
             WHERE id = ?3",
            params![cache_key, now_iso8601(), batch_item_id],
        )?;
        Ok(())
    }

    pub fn sync_batch_item_running_for_task(&self, task_id: &str) -> AppResult<()> {
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE batch_items
             SET status = 'running', updated_at = ?1
             WHERE last_task_id = ?2 AND status = 'queued'",
            params![now_iso8601(), task_id],
        )?;
        Ok(())
    }

    pub fn mark_batch_item_failed_for_task(
        &self,
        task_id: &str,
        error_message: &str,
        cancelled: bool,
    ) -> AppResult<Option<BatchItem>> {
        let Some(item) = self.get_batch_item_by_task(task_id)? else {
            return Ok(None);
        };
        if matches!(
            item.status,
            BatchItemStatus::Skipped | BatchItemStatus::Cancelled | BatchItemStatus::Completed
        ) {
            return Ok(Some(item));
        }
        let next_status = if cancelled {
            BatchItemStatus::Cancelled
        } else {
            BatchItemStatus::Failed
        };
        let updated = self.update_batch_item_state(
            &item.id,
            item.current_stage,
            next_status,
            None,
            Some(Some(error_message)),
            None,
            None,
        )?;
        Ok(Some(updated))
    }

    pub fn find_reusable_analyzed_material(
        &self,
        project_id: &str,
        cache_key: &str,
        target_material_id: Option<&str>,
    ) -> AppResult<Option<String>> {
        let conn = self.db.lock()?;
        // First check if target material itself already has segments from a completed analyze task with same cache key
        if let Some(target_mid) = target_material_id {
            let own_ok: Option<i64> = conn
                .query_row(
                    "SELECT 1 FROM tasks t
                     JOIN workbench_segments s ON s.material_id = t.material_id
                     WHERE t.project_id = ?1 AND t.kind = 'analyze' AND t.status = 'completed'
                       AND t.cache_key = ?2 AND t.material_id = ?3
                     LIMIT 1",
                    params![project_id, cache_key, target_mid],
                    |r| r.get(0),
                )
                .optional()?;
            if own_ok.is_some() {
                return Ok(Some(target_mid.to_string()));
            }
        }
        // Otherwise look for any completed analyze task in the same project with identical cache_key and non-empty segments
        let other_mid: Option<String> = conn
            .query_row(
                "SELECT t.material_id FROM tasks t
                 WHERE t.project_id = ?1 AND t.kind = 'analyze' AND t.status = 'completed'
                   AND t.cache_key = ?2 AND t.material_id IS NOT NULL
                   AND EXISTS (SELECT 1 FROM workbench_segments s WHERE s.material_id = t.material_id)
                 ORDER BY t.finished_at DESC, t.updated_at DESC
                 LIMIT 1",
                params![project_id, cache_key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(other_mid)
    }

    pub fn clone_segments_for_cache_reuse(
        &self,
        src_material_id: &str,
        dst_material_id: &str,
    ) -> AppResult<usize> {
        let dst_mat = self.ensure_material_is_source(dst_material_id)?;
        let src_segs = self.list_workbench_segments(src_material_id)?;
        if src_segs.is_empty() {
            return Err(AppError::validation("源缓存素材没有可复用的分段"));
        }
        let now = now_iso8601();
        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "DELETE FROM workbench_segments WHERE material_id = ?1",
            params![dst_material_id],
        )?;
        for seg in &src_segs {
            let new_id = format!("seg-{}", &Uuid::new_v4().simple().to_string()[..8]);
            // Always reset status to 'keep' so human approval gate is NEVER bypassed (docs/09)
            tx.execute(
                "INSERT INTO workbench_segments
                 (id, project_id, material_id, idx, timeline_order, track, title,
                  start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src,
                  scene_summary, reason_type, reason, confidence, estimated_saved_sec,
                  ai_suggested_delete, status, speed, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7,
                         ?8, ?9, ?10, ?11, ?12, '',
                         ?13, ?14, ?15, ?16, ?17,
                         ?18, 'keep', 1.0, ?19, ?19)",
                params![
                    new_id,
                    dst_mat.project_id,
                    dst_material_id,
                    seg.idx,
                    seg.timeline_order,
                    seg.track,
                    seg.title,
                    seg.start_sec,
                    seg.end_sec,
                    seg.src_in_sec,
                    seg.src_out_sec,
                    seg.thumbnail,
                    seg.scene_summary,
                    seg.reason_type.as_str(),
                    seg.reason,
                    seg.confidence,
                    seg.estimated_saved_sec,
                    if seg.ai_suggested_delete { 1 } else { 0 },
                    now,
                ],
            )?;
        }
        tx.commit()?;
        Ok(src_segs.len())
    }

    pub fn find_reusable_voice_audio(
        &self,
        project_id: &str,
        cache_key: &str,
    ) -> AppResult<Option<String>> {
        let conn = self.db.lock()?;
        let payload_str: Option<String> = conn
            .query_row(
                "SELECT checkpoint_json FROM tasks
                 WHERE project_id = ?1 AND kind = 'voice' AND status = 'completed'
                   AND cache_key = ?2
                 ORDER BY finished_at DESC, updated_at DESC
                 LIMIT 1",
                params![project_id, cache_key],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(raw) = payload_str {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                let res = val.get("result").unwrap_or(&val);
                if let Some(path) = res.get("path").and_then(|v| v.as_str()) {
                    if std::path::Path::new(path).is_file() {
                        return Ok(Some(path.to_string()));
                    }
                }
            }
        }
        Ok(None)
    }

    pub fn enqueue_batch_script_stage(
        &self,
        item: &BatchItem,
        remaining_segment_ids: Vec<String>,
        current_segment_id: &str,
    ) -> AppResult<TaskRecord> {
        let seg = self.get_workbench_segment(current_segment_id)?;
        let _ = self.ensure_material_is_source(&seg.material_id)?;
        let model_label = self.resolve_model_label_for_kind(TaskKind::Script).map(|(n, _)| n);
        let style_ver = self
            .get_latest_published_style_profile(&item.project_id)
            .ok()
            .flatten()
            .map(|p| p.version)
            .unwrap_or(0);
        // Script cache key is scoped to episode + material + segment so whole scripts are NEVER reused across episodes
        let ck = fnv1a_128_hex(&format!(
            "script|{}|{}|{}|{}|style={}",
            item.episode_id,
            item.material_id.as_deref().unwrap_or(""),
            seg.id,
            model_label.as_deref().unwrap_or(""),
            style_ver
        ));
        let existing_draft = self
            .list_scripts(&seg.material_id)?
            .into_iter()
            .find(|s| s.segment_id == seg.id)
            .map(|s| s.text)
            .unwrap_or_default();
        let available = (seg.src_out_sec - seg.src_in_sec).max(0.5);
        let task = self.create_task(CreateTaskInput {
            project_id: item.project_id.clone(),
            material_id: item.material_id.clone(),
            kind: TaskKind::Script,
            stage: Some("批量文案".to_string()),
            model_used: model_label,
            idempotency_key: Some(format!("batch-script:{}:{}:{}", item.id, seg.id, Uuid::new_v4().simple())),
            payload: Some(serde_json::json!({
                "batch": true,
                "batchId": item.batch_id,
                "batchItemId": item.id,
                "episodeId": item.episode_id,
                "episodeLabel": item.episode_label,
                "projectLabel": item.category_id,
                "segmentId": seg.id,
                "segment": {
                    "id": seg.id,
                    "title": seg.title,
                    "status": seg.status.as_str(),
                    "sceneSummary": seg.scene_summary,
                    "srcIn": seg.src_in_sec,
                    "srcOut": seg.src_out_sec,
                    "availableSec": available,
                },
                "draft": existing_draft,
                "remainingSegmentIds": remaining_segment_ids,
                "requiresApproval": item.requires_script_approval,
                "failedOnlyRetry": true,
                "cacheKey": ck,
            })),
            priority: Some(25),
            estimated_cost: None,
        })?;
        let _ = self.set_task_cache_key(&task.id, &ck);
        self.update_batch_item_state(
            &item.id,
            BatchStage::Script,
            BatchItemStatus::Queued,
            Some(Some(&task.id)),
            Some(None),
            None,
            None,
        )?;
        Ok(task)
    }

    pub fn enqueue_batch_voice_stage(
        &self,
        item: &BatchItem,
        remaining_segment_ids: Vec<String>,
        current_segment_id: &str,
    ) -> AppResult<Option<TaskRecord>> {
        let seg = self.get_workbench_segment(current_segment_id)?;
        let _ = self.ensure_material_is_source(&seg.material_id)?;
        let settings = self.get_settings()?;
        let text = self
            .list_scripts(&seg.material_id)?
            .into_iter()
            .find(|s| s.segment_id == seg.id)
            .map(|s| s.text)
            .unwrap_or_default();
        if text.trim().is_empty() {
            return Err(AppError::validation(format!(
                "分段「{}」暂无解说文案，无法进入配音阶段",
                seg.title
            )));
        }
        let voice_id = settings.default_voice_preset_id.clone();
        let ck = fnv1a_128_hex(&format!(
            "voice|{}|{}|{}|{}",
            voice_id,
            settings.default_voice_speed,
            settings.default_pause_level,
            text.trim()
        ));
        // Reuse existing voice audio file on disk if identical voice params + text already generated
        if let Ok(Some(cached_audio)) = self.find_reusable_voice_audio(&item.project_id, &ck) {
            self.update_segment_audio_src(&seg.id, &cached_audio)?;
            let _ = self.set_batch_item_cache_hit(&item.id, Some(&ck));
            if let Some((next_id, rest)) = remaining_segment_ids.split_first() {
                return self.enqueue_batch_voice_stage(item, rest.to_vec(), next_id);
            }
            return Ok(None);
        }
        let task = self.create_task(CreateTaskInput {
            project_id: item.project_id.clone(),
            material_id: item.material_id.clone(),
            kind: TaskKind::Voice,
            stage: Some("批量配音".to_string()),
            model_used: Some(voice_id.clone()),
            idempotency_key: Some(format!("batch-voice:{}:{}:{}", item.id, seg.id, Uuid::new_v4().simple())),
            payload: Some(serde_json::json!({
                "batch": true,
                "batchId": item.batch_id,
                "batchItemId": item.id,
                "episodeId": item.episode_id,
                "episodeLabel": item.episode_label,
                "projectLabel": item.category_id,
                "segmentId": seg.id,
                "text": text,
                "voiceId": voice_id,
                "remainingSegmentIds": remaining_segment_ids,
                "failedOnlyRetry": true,
                "cacheKey": ck,
            })),
            priority: Some(25),
            estimated_cost: None,
        })?;
        let _ = self.set_task_cache_key(&task.id, &ck);
        self.update_batch_item_state(
            &item.id,
            BatchStage::Voice,
            BatchItemStatus::Queued,
            Some(Some(&task.id)),
            Some(None),
            None,
            None,
        )?;
        Ok(Some(task))
    }

    pub fn enqueue_batch_subtitle_stage(&self, item: &BatchItem) -> AppResult<TaskRecord> {
        let mat_id = item
            .material_id
            .as_deref()
            .ok_or_else(|| AppError::validation("批量项缺少 materialId，无法生成字幕"))?;
        let _ = self.ensure_material_is_source(mat_id)?;
        let segs = self.list_workbench_segments(mat_id)?;
        let scripts = self.list_scripts(mat_id)?;
        let mut script_by_seg = std::collections::HashMap::new();
        for s in scripts {
            script_by_seg.entry(s.segment_id).or_insert(s.text);
        }
        let mut sub_segments = Vec::new();
        for seg in segs.iter().filter(|s| s.is_kept && s.status == SegmentStatus::Keep) {
            let text = script_by_seg.get(&seg.id).cloned().unwrap_or_default();
            if text.trim().is_empty() {
                continue;
            }
            sub_segments.push(serde_json::json!({
                "id": seg.id,
                "text": text,
                "srcIn": seg.src_in_sec,
                "srcOut": seg.src_out_sec,
                "audioPath": seg.audio_src,
            }));
        }
        let ck = fnv1a_128_hex(&format!(
            "subtitle|{}|{}",
            mat_id,
            serde_json::to_string(&sub_segments).unwrap_or_default()
        ));
        let task = self.create_task(CreateTaskInput {
            project_id: item.project_id.clone(),
            material_id: Some(mat_id.to_string()),
            kind: TaskKind::Subtitle,
            stage: Some("批量字幕对齐".to_string()),
            model_used: Some("ASR 强制对齐".to_string()),
            idempotency_key: Some(format!("batch-subtitle:{}:{}", item.id, Uuid::new_v4().simple())),
            payload: Some(serde_json::json!({
                "batch": true,
                "batchId": item.batch_id,
                "batchItemId": item.id,
                "episodeId": item.episode_id,
                "episodeLabel": item.episode_label,
                "projectLabel": item.category_id,
                "segments": sub_segments,
                "failedOnlyRetry": true,
                "cacheKey": ck,
            })),
            priority: Some(25),
            estimated_cost: None,
        })?;
        let _ = self.set_task_cache_key(&task.id, &ck);
        self.update_batch_item_state(
            &item.id,
            BatchStage::Subtitle,
            BatchItemStatus::Queued,
            Some(Some(&task.id)),
            Some(None),
            None,
            None,
        )?;
        Ok(task)
    }

    pub fn approve_batch_cut_plan(
        &self,
        batch_item_id: Option<&str>,
        episode_id: Option<&str>,
    ) -> AppResult<BatchItem> {
        let item = self.resolve_batch_item(batch_item_id, episode_id)?;
        if item.current_stage != BatchStage::AwaitingCutApproval
            || item.status != BatchItemStatus::AwaitingApproval
        {
            return Err(AppError::invalid_transition(
                "batch_item_cut_approval",
                item.current_stage.as_str(),
                BatchStage::Script.as_str(),
            ));
        }
        let mat_id = item
            .material_id
            .as_deref()
            .ok_or_else(|| AppError::validation("批量项缺少关联素材"))?;
        let kept_ids: Vec<String> = self
            .list_workbench_segments(mat_id)?
            .into_iter()
            .filter(|s| s.is_kept && s.status == SegmentStatus::Keep)
            .map(|s| s.id)
            .collect();
        let Some((first_seg_id, rest)) = kept_ids.split_first() else {
            return Err(AppError::validation("当前没有保留的片段，请至少保留 1 个片段后再审批删减方案"));
        };
        let now = now_iso8601();
        self.update_batch_item_state(
            &item.id,
            BatchStage::Script,
            BatchItemStatus::Queued,
            None,
            Some(None),
            Some(&now),
            None,
        )?;
        self.enqueue_batch_script_stage(&item, rest.to_vec(), first_seg_id)?;
        self.get_batch_item(&item.id)
    }

    pub fn approve_batch_script(
        &self,
        batch_item_id: Option<&str>,
        episode_id: Option<&str>,
    ) -> AppResult<BatchItem> {
        let item = self.resolve_batch_item(batch_item_id, episode_id)?;
        if item.current_stage != BatchStage::AwaitingScriptApproval
            || item.status != BatchItemStatus::AwaitingApproval
        {
            return Err(AppError::invalid_transition(
                "batch_item_script_approval",
                item.current_stage.as_str(),
                BatchStage::Voice.as_str(),
            ));
        }
        let mat_id = item
            .material_id
            .as_deref()
            .ok_or_else(|| AppError::validation("批量项缺少关联素材"))?;
        let kept_ids: Vec<String> = self
            .list_workbench_segments(mat_id)?
            .into_iter()
            .filter(|s| s.is_kept && s.status == SegmentStatus::Keep)
            .map(|s| s.id)
            .collect();
        let Some((first_seg_id, rest)) = kept_ids.split_first() else {
            return Err(AppError::validation("当前没有保留的片段，无法进入配音阶段"));
        };
        let now = now_iso8601();
        self.update_batch_item_state(
            &item.id,
            BatchStage::Voice,
            BatchItemStatus::Queued,
            None,
            Some(None),
            None,
            Some(&now),
        )?;
        if self
            .enqueue_batch_voice_stage(&item, rest.to_vec(), first_seg_id)?
            .is_none()
        {
            // All voice segments hit cache — advance straight to subtitle stage.
            self.enqueue_batch_subtitle_stage(&item)?;
        }
        self.get_batch_item(&item.id)
    }

    pub fn continue_batch_episode(
        &self,
        batch_item_id: Option<&str>,
        episode_id: Option<&str>,
    ) -> AppResult<BatchItem> {
        let item = self.resolve_batch_item(batch_item_id, episode_id)?;
        match (item.current_stage, item.status) {
            (BatchStage::AwaitingCutApproval, BatchItemStatus::AwaitingApproval) => {
                Err(AppError::validation("请先通过「确认删减方案」显式审批当前删减计划"))
            }
            (BatchStage::AwaitingScriptApproval, BatchItemStatus::AwaitingApproval) => {
                Err(AppError::validation("请先通过「确认文案」显式审批当前解说稿"))
            }
            (_, BatchItemStatus::Paused) => {
                if let Some(ref tid) = item.last_task_id {
                    let _ = self.resume_task(tid)?;
                }
                self.update_batch_item_state(
                    &item.id,
                    item.current_stage,
                    BatchItemStatus::Queued,
                    None,
                    Some(None),
                    None,
                    None,
                )
            }
            _ => Ok(item),
        }
    }

    pub fn pause_batch_item(&self, batch_item_id: &str) -> AppResult<BatchItem> {
        let item = self.get_batch_item(batch_item_id)?;
        if let Some(ref tid) = item.last_task_id {
            let task = self.get_task(tid)?;
            if task.status == TaskStatus::Queued {
                let _ = self.pause_task(tid)?;
                return self.update_batch_item_state(
                    &item.id,
                    item.current_stage,
                    BatchItemStatus::Paused,
                    None,
                    None,
                    None,
                    None,
                );
            } else if task.status == TaskStatus::Running {
                return Err(AppError::new(
                    crate::error::ErrorCode::InvalidTransition,
                    "运行中步骤暂不支持原地暂停，请先取消后重试",
                ));
            }
        }
        Err(AppError::invalid_transition(
            "batch_item",
            item.status.as_str(),
            "paused",
        ))
    }

    pub fn cancel_batch_item(&self, batch_item_id: &str) -> AppResult<BatchItem> {
        let item = self.get_batch_item(batch_item_id)?;
        if let Some(ref tid) = item.last_task_id {
            if let Ok(task) = self.get_task(tid) {
                if matches!(task.status, TaskStatus::Queued | TaskStatus::Paused | TaskStatus::Running) {
                    let _ = self.cancel_task(tid)?;
                }
            }
        }
        self.update_batch_item_state(
            &item.id,
            item.current_stage,
            BatchItemStatus::Cancelled,
            None,
            Some(Some("用户已取消该集批量任务")),
            None,
            None,
        )
    }

    pub fn skip_batch_item(&self, batch_item_id: &str) -> AppResult<BatchItem> {
        let item = self.get_batch_item(batch_item_id)?;
        if let Some(ref tid) = item.last_task_id {
            if let Ok(task) = self.get_task(tid) {
                if matches!(task.status, TaskStatus::Queued | TaskStatus::Paused | TaskStatus::Running) {
                    let _ = self.cancel_task(tid)?;
                }
            }
        }
        self.update_batch_item_state(
            &item.id,
            item.current_stage,
            BatchItemStatus::Skipped,
            None,
            Some(Some("用户已跳过该集")),
            None,
            None,
        )
    }

    pub fn retry_batch_item(&self, batch_item_id: &str) -> AppResult<BatchItem> {
        let item = self.get_batch_item(batch_item_id)?;
        if !matches!(
            item.status,
            BatchItemStatus::Failed | BatchItemStatus::Cancelled | BatchItemStatus::Blocked
        ) {
            return Err(AppError::invalid_transition(
                "batch_item_retry",
                item.status.as_str(),
                "queued",
            ));
        }
        if let Some(ref tid) = item.last_task_id {
            let task = self.get_task(tid)?;
            if matches!(task.status, TaskStatus::Failed | TaskStatus::Cancelled) {
                let new_task = self.retry_task(tid)?;
                return self.update_batch_item_state(
                    &item.id,
                    item.current_stage,
                    BatchItemStatus::Queued,
                    Some(Some(&new_task.id)),
                    Some(None),
                    None,
                    None,
                );
            }
        }
        // Fallback: if blocked before export task existed, let caller re-try subtitle->export
        if (item.current_stage == BatchStage::Subtitle || item.current_stage == BatchStage::Blocked)
            && item.script_approved_at.is_some()
        {
            let task = self.enqueue_batch_subtitle_stage(&item)?;
            return self.update_batch_item_state(
                &item.id,
                BatchStage::Subtitle,
                BatchItemStatus::Queued,
                Some(Some(&task.id)),
                Some(None),
                None,
                None,
            );
        }
        Err(AppError::validation("没有可重试的失败步骤"))
    }

    // -----------------------------------------------------------------------
    // Materials
    // -----------------------------------------------------------------------

    pub fn list_materials(
        &self,
        project_id: Option<&str>,
        status: Option<MaterialStatus>,
    ) -> AppResult<Vec<Material>> {
        self.list_materials_filtered(project_id, status, None)
    }

    pub fn list_materials_filtered(
        &self,
        project_id: Option<&str>,
        status: Option<MaterialStatus>,
        role: Option<MaterialRole>,
    ) -> AppResult<Vec<Material>> {
        let conn = self.db.lock()?;
        let mut clauses: Vec<String> = Vec::new();
        let mut bind: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(pid) = project_id {
            clauses.push(format!("project_id = ?{}", bind.len() + 1));
            bind.push(rusqlite::types::Value::Text(pid.to_string()));
        }
        if let Some(st) = status {
            clauses.push(format!("status = ?{}", bind.len() + 1));
            bind.push(rusqlite::types::Value::Text(st.as_str().to_string()));
        }
        if let Some(r) = role {
            clauses.push(format!("role = ?{}", bind.len() + 1));
            bind.push(rusqlite::types::Value::Text(r.as_str().to_string()));
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", clauses.join(" AND "))
        };
        let sql = format!(
            "SELECT {MATERIAL_SELECT_COLS} FROM materials {where_sql} ORDER BY created_at DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut items = Vec::new();
        for row in stmt.query_map(rusqlite::params_from_iter(bind), map_material)? {
            items.push(row??);
        }
        Ok(items)
    }

    pub fn ensure_source_role(mat: &Material) -> AppResult<()> {
        if mat.role == MaterialRole::Reference {
            return Err(AppError::reference_only_material(REFERENCE_ONLY_ERROR_MSG));
        }
        Ok(())
    }

    pub fn ensure_material_is_source(&self, material_id: &str) -> AppResult<Material> {
        let mat = self.get_material(material_id)?;
        Self::ensure_source_role(&mat)?;
        Ok(mat)
    }

    /// Idempotently enforces `materials.role` invariants at startup and cleans up any
    /// workbench segments/scripts/creation_history mistakenly attached to reference videos.
    pub fn normalize_material_roles_idempotent(&self) -> AppResult<usize> {
        let conn = self.db.lock()?;
        let updated_roles = conn.execute(
            "UPDATE materials
             SET role = 'reference'
             WHERE role != 'reference'
               AND (
                    id = 'mat-batie-27'
                    OR file_path LIKE '/demo/%'
                    OR file_path LIKE '%/imports/references/%'
                    OR source_url LIKE 'local://%'
                    OR TRIM(COALESCE(source_url, '')) = ''
                    OR json_extract(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END, '$.isDemo') = 1
                    OR (
                         LOWER(TRIM(COALESCE(source_url, ''))) NOT LIKE 'http://%'
                         AND LOWER(TRIM(COALESCE(source_url, ''))) NOT LIKE 'https://%'
                         AND (
                             json_extract(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END, '$.source')
                                 IN ('seed-upload', 'local-seed-upload', 'local-manual-upload', 'style-reference', 'manual-upload')
                             OR json_extract(CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END, '$.evidenceRef')
                                 IN ('local-seed-upload', 'local-manual-upload')
                         )
                    )
               )",
            [],
        )?;
        conn.execute(
            "DELETE FROM scripts
             WHERE segment_id IN (
                 SELECT ws.id
                 FROM workbench_segments ws
                 INNER JOIN materials m ON m.id = ws.material_id
                 WHERE m.role = 'reference'
             )",
            [],
        )?;
        conn.execute(
            "DELETE FROM workbench_segments
             WHERE material_id IN (SELECT id FROM materials WHERE role = 'reference')",
            [],
        )?;
        conn.execute(
            "DELETE FROM creation_history
             WHERE last_material_id IN (SELECT id FROM materials WHERE role = 'reference')",
            [],
        )?;
        let reset_used = conn.execute(
            "UPDATE materials
             SET status = 'ready'
             WHERE role = 'reference' AND status = 'used'",
            [],
        )?;
        Ok(updated_roles + reset_used)
    }

    pub fn get_material_related_counts(
        &self,
        material_id: &str,
    ) -> AppResult<crate::models::MaterialRelatedCounts> {
        let _ = self.get_material(material_id)?;
        let conn = self.db.lock()?;
        let segments_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM workbench_segments WHERE material_id = ?1",
            params![material_id],
            |row| row.get(0),
        )?;
        let scripts_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM scripts WHERE segment_id IN (SELECT id FROM workbench_segments WHERE material_id = ?1)",
            params![material_id],
            |row| row.get(0),
        )?;
        let tasks_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tasks WHERE material_id = ?1",
            params![material_id],
            |row| row.get(0),
        )?;
        let active_tasks_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tasks WHERE material_id = ?1 AND status IN ('queued', 'running', 'paused')",
            params![material_id],
            |row| row.get(0),
        )?;
        let exports_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM exports WHERE material_id = ?1",
            params![material_id],
            |row| row.get(0),
        )?;
        let episodes_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM episodes WHERE material_id = ?1",
            params![material_id],
            |row| row.get(0),
        )?;
        Ok(crate::models::MaterialRelatedCounts {
            material_id: material_id.to_string(),
            segments_count: segments_count as usize,
            scripts_count: scripts_count as usize,
            tasks_count: tasks_count as usize,
            active_tasks_count: active_tasks_count as usize,
            exports_count: exports_count as usize,
            episodes_count: episodes_count as usize,
        })
    }

    pub fn list_active_task_ids_for_material(&self, material_id: &str) -> AppResult<Vec<String>> {
        let conn = self.db.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id FROM tasks WHERE material_id = ?1 AND status IN ('queued', 'running', 'paused')",
        )?;
        let rows = stmt.query_map(params![material_id], |row| row.get::<_, String>(0))?;
        let mut ids = Vec::new();
        for r in rows {
            ids.push(r?);
        }
        Ok(ids)
    }

    pub fn is_file_path_referenced_by_other_material(
        &self,
        excluded_material_id: &str,
        file_path: &str,
    ) -> AppResult<bool> {
        let conn = self.db.lock()?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM materials WHERE id != ?1 AND file_path = ?2",
            params![excluded_material_id, file_path],
            |row| row.get(0),
        )?;
        Ok(count > 0)
    }

    /// Deletes a material row across ALL statuses inside an immediate transaction.
    /// - Rejects when `exports` references the material and `force == false` (`Conflict`, details.reason = "has_exports").
    /// - When `force == true`, preserves export records & exported files while unlinking `exports.material_id = NULL`
    ///   and annotating `exports.metadata` with `materialDeleted: true` and `deletedMaterialTitle`.
    /// - Deletes associated `workbench_segments` and `scripts` (via FK cascade).
    /// - Unlinks `episodes.material_id`, `batch_items.material_id`, `tasks.material_id` (via FK ON DELETE SET NULL).
    /// - Leaves `creation_history` intact so user creation history is not erased unexpectedly.
    /// - Releases `raw_fingerprint` / `published_fingerprint` automatically with the material row.
    pub fn delete_material_record(
        &self,
        material_id: &str,
        force: bool,
    ) -> AppResult<(Material, crate::models::DeleteMaterialResult)> {
        let mat = self.get_material(material_id)?;
        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let exports_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM exports WHERE material_id = ?1",
            params![material_id],
            |row| row.get(0),
        )?;
        if exports_count > 0 && !force {
            return Err(AppError::conflict(format!(
                "素材「{}」已关联 {exports_count} 条导出记录，请确认保留导出记录并解除关联后再删除",
                mat.title
            ))
            .with_details(serde_json::json!({
                "reason": "has_exports",
                "exportCount": exports_count,
                "materialId": material_id,
            })));
        }

        let active_tasks: i64 = tx.query_row(
            "SELECT COUNT(*) FROM tasks WHERE material_id = ?1 AND status = 'running'",
            params![material_id],
            |row| row.get(0),
        )?;
        if active_tasks > 0 {
            return Err(AppError::conflict(format!(
                "素材「{}」仍有 {active_tasks} 个运行中任务，请先取消后再删除",
                mat.title
            ))
            .with_details(serde_json::json!({
                "reason": "has_running_tasks",
                "runningCount": active_tasks,
            })));
        }

        let segments_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM workbench_segments WHERE material_id = ?1",
            params![material_id],
            |row| row.get(0),
        )?;
        let scripts_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM scripts WHERE segment_id IN (SELECT id FROM workbench_segments WHERE material_id = ?1)",
            params![material_id],
            |row| row.get(0),
        )?;
        let episodes_count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM episodes WHERE material_id = ?1",
            params![material_id],
            |row| row.get(0),
        )?;

        if exports_count > 0 {
            let now = now_iso8601();
            let mut stmt = tx.prepare(
                "SELECT id, metadata_json FROM exports WHERE material_id = ?1",
            )?;
            let rows = stmt
                .query_map(params![material_id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            drop(stmt);
            for (exp_id, meta_str) in rows {
                let mut meta = serde_json::from_str::<serde_json::Value>(&meta_str)
                    .unwrap_or_else(|_| serde_json::json!({}));
                if let Some(obj) = meta.as_object_mut() {
                    obj.insert("materialDeleted".to_string(), serde_json::json!(true));
                    obj.insert("deletedMaterialTitle".to_string(), serde_json::json!(mat.title));
                    obj.insert("deletedAt".to_string(), serde_json::json!(now));
                }
                let updated_json = serde_json::to_string(&meta).unwrap_or_else(|_| "{}".to_string());
                tx.execute(
                    "UPDATE exports SET material_id = NULL, metadata_json = ?1 WHERE id = ?2",
                    params![updated_json, exp_id],
                )?;
            }
        }

        // Explicitly delete segments & scripts (also covered by FK cascade) and unlink episodes/batch_items.
        tx.execute(
            "DELETE FROM scripts WHERE segment_id IN (SELECT id FROM workbench_segments WHERE material_id = ?1)",
            params![material_id],
        )?;
        tx.execute(
            "DELETE FROM workbench_segments WHERE material_id = ?1",
            params![material_id],
        )?;
        tx.execute(
            "UPDATE episodes SET material_id = NULL, updated_at = ?1 WHERE material_id = ?2",
            params![now_iso8601(), material_id],
        )?;
        tx.execute(
            "UPDATE batch_items SET material_id = NULL, updated_at = ?1 WHERE material_id = ?2",
            params![now_iso8601(), material_id],
        )?;
        tx.execute("DELETE FROM materials WHERE id = ?1", params![material_id])?;
        tx.commit()?;

        let summary = crate::models::DeleteMaterialResult {
            material_id: mat.id.clone(),
            title: mat.title.clone(),
            deleted_segments_count: segments_count as usize,
            deleted_scripts_count: scripts_count as usize,
            cancelled_tasks_count: 0,
            unlinked_exports_count: exports_count as usize,
            unlinked_episodes_count: episodes_count as usize,
            deleted_files: Vec::new(),
            skipped_files: Vec::new(),
            freed_bytes: 0,
            removed_thumb_files: 0,
        };
        Ok((mat, summary))
    }

    /// Deletes a single task record when it is in a terminal or paused state
    /// (`completed`, `failed`, `cancelled`, `paused`). Running/queued tasks must be cancelled first.
    /// Removes associated `task_callback_events`; preserves `exports`, `materials`, and `creation_history`.
    pub fn delete_task(&self, task_id: &str) -> AppResult<crate::models::DeleteTaskResult> {
        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let row: Option<(String, f64, String)> = tx
            .query_row(
                "SELECT status, reserved_budget, budget_state FROM tasks WHERE id = ?1",
                params![task_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((status_str, reserved_budget, budget_state)) = row else {
            return Err(AppError::not_found("task", task_id));
        };
        if !matches!(
            status_str.as_str(),
            "completed" | "failed" | "cancelled" | "paused"
        ) {
            return Err(AppError::conflict(
                "运行中或排队中的任务不可直接删除，请先取消后再删除",
            )
            .with_details(serde_json::json!({
                "reason": "task_active",
                "status": status_str,
                "taskId": task_id,
            })));
        }

        let released_reserved_budget = if budget_state == "reserved" && reserved_budget > 0.0 {
            reserved_budget
        } else {
            0.0
        };
        let deleted_events_count = tx.execute(
            "DELETE FROM task_callback_events WHERE task_id = ?1",
            params![task_id],
        )?;
        tx.execute("DELETE FROM tasks WHERE id = ?1", params![task_id])?;
        tx.commit()?;

        Ok(crate::models::DeleteTaskResult {
            task_id: task_id.to_string(),
            status: status_str,
            deleted_events_count,
            released_reserved_budget,
        })
    }

    /// Clears terminal task history records (`completed` / `failed` / `cancelled` / `all_terminal`).
    /// Never deletes `running`, `queued`, or `paused` tasks. Protects current-month
    /// `budget_state = 'settled'` tasks so monthly budget totals stay accurate.
    /// Does not touch `exports`, `materials`, or `creation_history`.
    pub fn clear_task_history(
        &self,
        project_id: Option<&str>,
        status: Option<&str>,
        before_days: Option<u32>,
    ) -> AppResult<crate::models::ClearTaskHistoryResult> {
        let filter_status = status
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("all_terminal")
            .to_ascii_lowercase();
        let allowed_statuses: &[&str] = match filter_status.as_str() {
            "completed" => &["completed"],
            "failed" => &["failed"],
            "cancelled" => &["cancelled"],
            "all_terminal" | "all" => &["completed", "failed", "cancelled"],
            other => {
                return Err(AppError::new(
                    crate::error::ErrorCode::BadRequest,
                    format!(
                        "不支持的任务清理状态筛选：'{other}'（可选：completed / failed / cancelled / all_terminal）"
                    ),
                ));
            }
        };

        let cutoff_iso: Option<String> = before_days.and_then(|days| {
            if days == 0 {
                return None;
            }
            let now_secs = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs() as i64)
                .unwrap_or(0);
            let cutoff_secs = now_secs.saturating_sub((days as i64) * 86_400);
            Some(crate::time_util::format_unix_seconds_utc(cutoff_secs))
        });
        let now_iso = now_iso8601();
        let current_month_prefix = now_iso.get(..7).unwrap_or("9999-12").to_string();

        let placeholders = allowed_statuses
            .iter()
            .enumerate()
            .map(|(i, _)| format!("?{}", i + 1))
            .collect::<Vec<_>>()
            .join(", ");

        let mut where_sql = format!("status IN ({placeholders})");
        let mut params_vec: Vec<rusqlite::types::Value> = allowed_statuses
            .iter()
            .map(|s| rusqlite::types::Value::Text((*s).to_string()))
            .collect();
        if let Some(pid) = project_id.map(str::trim).filter(|s| !s.is_empty()) {
            params_vec.push(rusqlite::types::Value::Text(pid.to_string()));
            where_sql.push_str(&format!(" AND project_id = ?{}", params_vec.len()));
        }
        if let Some(cutoff) = cutoff_iso {
            params_vec.push(rusqlite::types::Value::Text(cutoff));
            where_sql.push_str(&format!(
                " AND COALESCE(finished_at, updated_at) < ?{}",
                params_vec.len()
            ));
        }

        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let skipped_sql = format!(
            "SELECT COUNT(*) FROM tasks WHERE {where_sql} AND budget_state = 'settled' AND created_at >= ?{}",
            params_vec.len() + 1
        );
        let mut skipped_params = params_vec.clone();
        skipped_params.push(rusqlite::types::Value::Text(current_month_prefix.clone()));
        let skipped_budget_settled_count: i64 = tx.query_row(
            &skipped_sql,
            rusqlite::params_from_iter(skipped_params.iter()),
            |row| row.get(0),
        )?;

        let delete_filter_sql = format!(
            "{where_sql} AND NOT (budget_state = 'settled' AND created_at >= ?{})",
            params_vec.len() + 1
        );
        let mut delete_params = params_vec;
        delete_params.push(rusqlite::types::Value::Text(current_month_prefix));

        let events_sql = format!(
            "DELETE FROM task_callback_events WHERE task_id IN (SELECT id FROM tasks WHERE {delete_filter_sql})"
        );
        let deleted_events_count = tx.execute(
            &events_sql,
            rusqlite::params_from_iter(delete_params.iter()),
        )?;

        let tasks_sql = format!("DELETE FROM tasks WHERE {delete_filter_sql}");
        let deleted_count = tx.execute(
            &tasks_sql,
            rusqlite::params_from_iter(delete_params.iter()),
        )?;

        tx.commit()?;
        Ok(crate::models::ClearTaskHistoryResult {
            deleted_count,
            deleted_events_count,
            skipped_budget_settled_count: skipped_budget_settled_count as usize,
        })
    }

    pub fn get_material(&self, material_id: &str) -> AppResult<Material> {
        let conn = self.db.lock()?;
        let sql = format!("SELECT {MATERIAL_SELECT_COLS} FROM materials WHERE id = ?1");
        conn.query_row(&sql, params![material_id], map_material)
            .optional()?
            .transpose()?
            .ok_or_else(|| AppError::not_found("material", material_id))
    }

    pub fn add_material_to_pool(&self, input: AddMaterialInput) -> AppResult<Material> {
        self.add_material_to_pool_with_options(input, false)
    }

    /// Adds a material to the pool after checking cross-project `creation_history`.
    /// When `force` is `false` and the source already exists in `creation_history`,
    /// returns `DUPLICATE_ASSET` with `details.reason = "creation_history"` and `details.history`.
    pub fn add_material_to_pool_with_options(
        &self,
        input: AddMaterialInput,
        force: bool,
    ) -> AppResult<Material> {
        let title = input.title.trim();
        if title.is_empty() {
            return Err(AppError::validation("Material title cannot be empty"));
        }
        // Verify project exists and optional links belong to same project
        let _ = self.get_project(&input.project_id)?;
        if let Some(ref cid) = input.category_id {
            let cat = self.get_category(cid)?;
            if cat.project_id != input.project_id {
                return Err(AppError::validation("所选分类不属于当前项目"));
            }
        }
        if let Some(ref eid) = input.episode_id {
            let ep = self.get_episode(eid)?;
            if ep.project_id != input.project_id {
                return Err(AppError::validation("所选集数不属于当前项目"));
            }
        }

        if !force {
            if let Some(hit) = self.find_creation_history_for_source(
                &input.source_url,
                input.file_path.as_deref(),
                None,
            )? {
                let proj_label = hit
                    .last_project_name
                    .as_deref()
                    .or(hit.last_project_id.as_deref())
                    .unwrap_or("未知项目");
                let export_part = hit
                    .last_export_path
                    .as_deref()
                    .map(|p| format!("，最近导出：{p}"))
                    .unwrap_or_default();
                let msg = format!(
                    "该视频已做过（项目：{proj_label}，最近使用：{}，状态：{}，地址：{}{}）",
                    hit.last_used_at, hit.status, hit.canonical_url, export_part
                );
                return Err(AppError::duplicate_asset(msg).with_details(serde_json::json!({
                    "reason": "creation_history",
                    "history": hit,
                })));
            }
        }

        let id = format!("mat-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let status = input.status.unwrap_or(MaterialStatus::Queued);
        let role = input.role.unwrap_or_else(|| {
            infer_material_role(&input.source_url, input.file_path.as_deref())
        });
        let rights_status = input.rights_status.unwrap_or(RightsStatus::Unknown);
        let duration_sec = input.duration_sec.unwrap_or(0.0).max(0.0);
        let thumbnail = input.thumbnail.unwrap_or_default();
        let metadata = input
            .metadata
            .unwrap_or_else(|| serde_json::json!({ "videoOnly": true }));
        let metadata_json = serde_json::to_string(&metadata)?;
        let progress = if status == MaterialStatus::Ready { 100 } else { 0 };
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "INSERT INTO materials
             (id, project_id, category_id, episode_id, source_url, title, duration_sec, thumbnail, status, role, progress, error_message, rights_status, fingerprint, file_path, metadata_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL, ?12, NULL, ?13, ?14, ?15, ?16)",
            params![
                id,
                input.project_id,
                input.category_id,
                input.episode_id,
                input.source_url,
                title,
                duration_sec,
                thumbnail,
                status.as_str(),
                role.as_str(),
                progress,
                rights_status.as_str(),
                input.file_path,
                metadata_json,
                now,
                now
            ],
        )?;
        drop(conn);

        self.get_material(&id)
    }

    /// Updates material metadata and collection/episode assignment with project isolation checks.
    pub fn update_material_metadata(
        &self,
        input: UpdateMaterialMetadataInput,
    ) -> AppResult<Material> {
        let existing = self.get_material(&input.material_id)?;

        let next_category_id = if input.clear_category.unwrap_or(false) {
            None
        } else if let Some(ref cid) = input.category_id {
            let cat = self.get_category(cid)?;
            if cat.project_id != existing.project_id {
                return Err(AppError::validation("不能将素材归属到其他项目的分类"));
            }
            Some(cid.clone())
        } else {
            existing.category_id.clone()
        };

        let next_episode_id = if input.clear_episode.unwrap_or(false) {
            None
        } else if let Some(ref eid) = input.episode_id {
            let ep = self.get_episode(eid)?;
            if ep.project_id != existing.project_id {
                return Err(AppError::validation("不能将素材归属到其他项目的集数"));
            }
            Some(eid.clone())
        } else {
            existing.episode_id.clone()
        };

        let title = match input.title {
            Some(ref t) => {
                let trimmed = t.trim();
                if trimmed.is_empty() {
                    return Err(AppError::validation("素材标题不能为空"));
                }
                trimmed.to_string()
            }
            None => existing.title,
        };
        let thumbnail = input.thumbnail.unwrap_or(existing.thumbnail);
        let rights_status = input.rights_status.unwrap_or(existing.rights_status);
        let mut merged_meta = match input.metadata {
            Some(patch) => merge_json_objects(existing.metadata, patch),
            None => existing.metadata,
        };
        // Keep metadata.collection synced when category_id changes explicitly
        if let Some(ref cid) = next_category_id {
            if let Ok(cat) = self.get_category(cid) {
                if let Some(obj) = merged_meta.as_object_mut() {
                    obj.insert(
                        "collection".to_string(),
                        serde_json::Value::String(cat.name),
                    );
                }
            }
        } else if input.clear_category.unwrap_or(false) {
            if let Some(obj) = merged_meta.as_object_mut() {
                obj.remove("collection");
            }
        }
        let meta_json = serde_json::to_string(&merged_meta)?;
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE materials
             SET category_id = ?1, episode_id = ?2, title = ?3, thumbnail = ?4, rights_status = ?5, metadata_json = ?6, updated_at = ?7
             WHERE id = ?8",
            params![
                next_category_id,
                next_episode_id,
                title,
                thumbnail,
                rights_status.as_str(),
                meta_json,
                now,
                input.material_id
            ],
        )?;
        drop(conn);

        self.get_material(&input.material_id)
    }

    pub fn update_material_status(&self, input: UpdateMaterialStatusInput) -> AppResult<Material> {
        let existing = self.get_material(&input.material_id)?;
        if existing.role == MaterialRole::Reference && input.status == MaterialStatus::Used {
            return Err(AppError::reference_only_material(REFERENCE_ONLY_ERROR_MSG));
        }
        validate_material_transition(existing.status, input.status)?;

        let progress = input.progress.unwrap_or(match input.status {
            MaterialStatus::Ready | MaterialStatus::Used => 100,
            MaterialStatus::Queued | MaterialStatus::Candidate | MaterialStatus::WaitingUpload => 0,
            _ => existing.progress,
        });
        if !(0..=100).contains(&progress) {
            return Err(AppError::validation("Progress must be between 0 and 100"));
        }

        let error_message = match input.status {
            MaterialStatus::Failed | MaterialStatus::WaitingUpload => {
                input.error_message.or(existing.error_message)
            }
            _ => None,
        };
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE materials
             SET status = ?1, progress = ?2, error_message = ?3, updated_at = ?4
             WHERE id = ?5",
            params![
                input.status.as_str(),
                progress,
                error_message,
                now,
                input.material_id
            ],
        )?;
        if existing.role != MaterialRole::Reference
            && matches!(input.status, MaterialStatus::Used | MaterialStatus::Discarded)
        {
            let _ = crate::creation_history::upsert_history_conn(
                &conn,
                crate::creation_history::UpsertHistoryArgs {
                    source_url: &existing.source_url,
                    file_path: existing.file_path.as_deref(),
                    title: &existing.title,
                    duration_sec: existing.duration_sec,
                    thumbnail: &existing.thumbnail,
                    raw_fingerprint: existing.raw_fingerprint.as_deref(),
                    published_fingerprint: existing
                        .published_fingerprint
                        .as_deref()
                        .or(existing.fingerprint.as_deref()),
                    project_id: Some(&existing.project_id),
                    episode_id: existing.episode_id.as_deref(),
                    material_id: Some(&existing.id),
                    used_at: &now,
                    status: if input.status == MaterialStatus::Discarded {
                        "discarded"
                    } else {
                        "used"
                    },
                    export_id: None,
                    export_path: None,
                    increment_export: false,
                    notes: None,
                },
            );
        }
        drop(conn);

        self.get_material(&input.material_id)
    }

    /// Updates material media fields (file_path, duration_sec, raw/published fingerprints, status, metadata)
    /// when Python sidecar finishes crawling/probing a local media file.
    /// Enforces task ownership (when `task_id` is supplied), resume validator checks, and project-level deduplication.
    pub fn apply_material_result(
        &self,
        material_id: &str,
        cb: MaterialResultCallback,
    ) -> AppResult<Material> {
        let existing = self.get_material(material_id)?;

        // Validate optional task ownership if supplied by callback.
        if let Some(ref tid) = cb.task_id {
            let task = self.get_task(tid)?;
            if task.project_id != existing.project_id {
                return Err(AppError::validation(
                    "Material callback task belongs to a different project",
                ));
            }
            if let Some(ref task_mat_id) = task.material_id {
                if task_mat_id != material_id {
                    return Err(AppError::validation(
                        "Material callback task is bound to a different material",
                    ));
                }
            }
        }

        // Validate resume identity validator if both existing and callback specify one.
        if let Some(ref cb_source_id) = cb.source_id {
            if let Some(existing_source_id) = existing
                .metadata
                .get("sourceId")
                .and_then(|v| v.as_str())
            {
                if existing_source_id != cb_source_id {
                    return Err(AppError::conflict(format!(
                        "Material resume sourceId mismatch: expected '{existing_source_id}', got '{cb_source_id}'"
                    )));
                }
            }
        }
        if let Some(ref cb_validator) = cb.validator {
            if let Some(existing_validator) = existing
                .metadata
                .get("resumeIdentity")
                .and_then(|v| v.get("validator"))
                .and_then(|v| v.as_str())
            {
                if existing_validator != cb_validator {
                    return Err(AppError::conflict(
                        "Material resume validator changed; restart download from zero",
                    ));
                }
            }
        }

        let next_status = cb.status.unwrap_or(existing.status);
        validate_material_transition(existing.status, next_status)?;

        let duration_sec = cb
            .duration_sec
            .map(|d| d.max(0.0))
            .unwrap_or(existing.duration_sec);
        let file_path = cb.file_path.or(existing.file_path);

        // Published fingerprint is canonical for `materials.fingerprint` and project-level dedup.
        let published_fp = cb
            .published_fingerprint
            .or(cb.fingerprint)
            .or(existing.published_fingerprint)
            .or(existing.fingerprint);
        let raw_fp = cb.raw_fingerprint.or(existing.raw_fingerprint);

        // Enforce project-level deduplication on published/raw fingerprints (excluding self).
        if let Some(ref pfp) = published_fp {
            let conn = self.db.lock()?;
            let dup: Option<String> = conn
                .query_row(
                    "SELECT id FROM materials
                     WHERE project_id = ?1 AND id != ?2
                       AND (published_fingerprint = ?3 OR fingerprint = ?3)
                     LIMIT 1",
                    params![existing.project_id, material_id, pfp],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(dup_id) = dup {
                return Err(AppError::duplicate_asset(format!(
                    "Duplicate published fingerprint matches existing material '{dup_id}'"
                )));
            }
        }

        let progress = match next_status {
            MaterialStatus::Ready | MaterialStatus::Used => 100,
            _ => existing.progress,
        };
        let error_message = match next_status {
            MaterialStatus::Failed | MaterialStatus::WaitingUpload => {
                cb.error_message.or(existing.error_message)
            }
            _ => None,
        };
        let mut merged_meta = match cb.metadata {
            Some(new_meta) => merge_json_objects(existing.metadata, new_meta),
            None => existing.metadata,
        };
        if let Some(obj) = merged_meta.as_object_mut() {
            if let Some(ref rfp) = raw_fp {
                obj.insert(
                    "rawFingerprint".to_string(),
                    serde_json::Value::String(rfp.clone()),
                );
            }
            if let Some(ref pfp) = published_fp {
                obj.insert(
                    "publishedFingerprint".to_string(),
                    serde_json::Value::String(pfp.clone()),
                );
            }
            if let Some(ref sid) = cb.source_id {
                obj.insert(
                    "sourceId".to_string(),
                    serde_json::Value::String(sid.clone()),
                );
            }
        }
        let meta_json = serde_json::to_string(&merged_meta)?;
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE materials
             SET status = ?1, progress = ?2, duration_sec = ?3, file_path = ?4,
                 fingerprint = ?5, raw_fingerprint = ?6, published_fingerprint = ?7,
                 error_message = ?8, metadata_json = ?9, updated_at = ?10
             WHERE id = ?11",
            params![
                next_status.as_str(),
                progress,
                duration_sec,
                file_path,
                published_fp,
                raw_fp,
                published_fp,
                error_message,
                meta_json,
                now,
                material_id
            ],
        )?;
        drop(conn);

        self.get_material(material_id)
    }

    /// Returns known source IDs and published/raw fingerprints for project-level ingest deduplication.
    pub fn list_project_dedup_sets(
        &self,
        project_id: &str,
        exclude_material_id: Option<&str>,
    ) -> AppResult<(Vec<String>, Vec<String>)> {
        let conn = self.db.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, fingerprint, raw_fingerprint, published_fingerprint, metadata_json
             FROM materials
             WHERE project_id = ?1 AND status != 'discarded'",
        )?;
        let mut source_ids = Vec::new();
        let mut fingerprints = Vec::new();
        let rows = stmt.query_map(params![project_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?;
        for r in rows {
            let (id, fp, rfp, pfp, meta_str) = r?;
            if exclude_material_id == Some(id.as_str()) {
                continue;
            }
            for candidate in [fp, rfp, pfp].into_iter().flatten() {
                if !candidate.is_empty() && !fingerprints.contains(&candidate) {
                    fingerprints.push(candidate);
                }
            }
            if let Ok(meta) = serde_json::from_str::<serde_json::Value>(&meta_str) {
                if let Some(sid) = meta.get("sourceId").and_then(|v| v.as_str()) {
                    if !sid.is_empty() && !source_ids.contains(&sid.to_string()) {
                        source_ids.push(sid.to_string());
                    }
                }
            }
        }
        Ok((source_ids, fingerprints))
    }

    /// Stub crawl retry: validates material can re-enter `queued`, resets error, and enqueues a `crawl` task.
    pub fn retry_crawl(&self, material_id: &str) -> AppResult<RetryCrawlResult> {
        let material = self.get_material(material_id)?;
        if !matches!(
            material.status,
            MaterialStatus::Failed | MaterialStatus::WaitingUpload
        ) {
            return Err(AppError::invalid_transition(
                "material_retry_crawl",
                material.status.as_str(),
                MaterialStatus::Queued.as_str(),
            ));
        }

        let updated = self.update_material_status(UpdateMaterialStatusInput {
            material_id: material_id.to_string(),
            status: MaterialStatus::Queued,
            progress: Some(0),
            error_message: None,
        })?;

        let task = self.create_task(CreateTaskInput {
            project_id: updated.project_id.clone(),
            material_id: Some(updated.id.clone()),
            kind: TaskKind::Crawl,
            stage: Some("抓取画面（待执行桩）".to_string()),
            model_used: Some("yt-dlp 仅视频流".to_string()),
            idempotency_key: Some(format!("crawl:{}:{}", updated.id, Uuid::new_v4().simple())),
            payload: Some(serde_json::json!({
                "sourceUrl": updated.source_url,
                "videoOnly": true,
                "stub": true
            })),
            priority: Some(50),
            estimated_cost: None,
        })?;

        Ok(RetryCrawlResult {
            material: updated,
            task,
        })
    }

    // -----------------------------------------------------------------------
    // Workbench Segments & Dynamic EDL Editing
    // -----------------------------------------------------------------------

    pub fn list_workbench_segments(&self, material_id: &str) -> AppResult<Vec<WorkbenchSegment>> {
        if let Ok(mat) = self.get_material(material_id) {
            if mat.role == MaterialRole::Reference {
                return Ok(Vec::new());
            }
        }
        let conn = self.db.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, project_id, material_id, idx, timeline_order, track, title, start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src, scene_summary, reason_type, reason, confidence, estimated_saved_sec, ai_suggested_delete, is_kept, status, created_at, updated_at, speed
             FROM workbench_segments
             WHERE material_id = ?1
             ORDER BY timeline_order ASC, idx ASC",
        )?;
        let mut items = Vec::new();
        for row in stmt.query_map(params![material_id], map_segment)? {
            items.push(row??);
        }
        Ok(items)
    }

    pub fn get_workbench_segment(&self, segment_id: &str) -> AppResult<WorkbenchSegment> {
        let conn = self.db.lock()?;
        conn.query_row(
            "SELECT id, project_id, material_id, idx, timeline_order, track, title, start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src, scene_summary, reason_type, reason, confidence, estimated_saved_sec, ai_suggested_delete, is_kept, status, created_at, updated_at, speed
             FROM workbench_segments
             WHERE id = ?1",
            params![segment_id],
            map_segment,
        )
        .optional()?
        .transpose()?
        .ok_or_else(|| AppError::not_found("workbench_segment", segment_id))
    }

    pub fn get_workbench_summary(&self, material_id: &str) -> AppResult<WorkbenchSummary> {
        let material = self.get_material(material_id)?;
        let segments = self.list_workbench_segments(material_id)?;
        Ok(build_workbench_summary(
            material_id,
            material.duration_sec,
            segments,
        ))
    }

    pub fn get_edit_summary(&self, material_id: &str) -> AppResult<EditSummary> {
        let material = self.get_material(material_id)?;
        let segments = self.list_workbench_segments(material_id)?;
        let full_fidelity = self.get_settings().map(|s| s.full_fidelity).unwrap_or(false);
        Ok(build_edit_summary_with_fidelity(
            material_id,
            material.duration_sec,
            &segments,
            full_fidelity,
        ))
    }

    pub fn set_segment_status(
        &self,
        segment_id: &str,
        status: SegmentStatus,
    ) -> AppResult<WorkbenchSummary> {
        let seg = self.get_workbench_segment(segment_id)?;
        let _ = self.ensure_material_is_source(&seg.material_id)?;
        validate_segment_transition(seg.status, status)?;
        let is_kept = if status == SegmentStatus::Keep { 1_i32 } else { 0_i32 };

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE workbench_segments SET status = ?1, is_kept = ?2, updated_at = ?3 WHERE id = ?4",
            params![status.as_str(), is_kept, now_iso8601(), segment_id],
        )?;
        drop(conn);

        self.get_workbench_summary(&seg.material_id)
    }

    pub fn delete_segment(&self, segment_id: &str) -> AppResult<WorkbenchSummary> {
        self.set_segment_status(segment_id, SegmentStatus::Delete)
    }

    pub fn restore_segment(&self, segment_id: &str) -> AppResult<WorkbenchSummary> {
        self.set_segment_status(segment_id, SegmentStatus::Keep)
    }

    /// Updates a segment's independent playback speed (`0.5..=2.0`, ED-03).
    pub fn update_segment_speed(&self, segment_id: &str, speed: f64) -> AppResult<WorkbenchSummary> {
        if !speed.is_finite() || !(0.5..=2.0).contains(&speed) {
            return Err(AppError::validation(format!(
                "片段倍速必须在 0.5–2.0 之间（当前：{speed}）"
            )));
        }
        let seg = self.get_workbench_segment(segment_id)?;
        let _ = self.ensure_material_is_source(&seg.material_id)?;
        let rounded = (speed * 100.0).round() / 100.0;
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE workbench_segments SET speed = ?1, updated_at = ?2 WHERE id = ?3",
            params![rounded, now_iso8601(), segment_id],
        )?;
        drop(conn);
        self.get_workbench_summary(&seg.material_id)
    }

    /// Trims a segment's active source in/out points (`src_in_sec`, `src_out_sec`).
    /// Validates finite bounds, `0 <= src_in < src_out <= material.duration_sec`, and non-overlap on same track.
    pub fn trim_segment(
        &self,
        segment_id: &str,
        src_in_sec: f64,
        src_out_sec: f64,
    ) -> AppResult<WorkbenchSummary> {
        if !src_in_sec.is_finite() || !src_out_sec.is_finite() {
            return Err(AppError::validation(
                "srcInSec and srcOutSec must be finite numbers",
            ));
        }
        if src_in_sec < 0.0 {
            return Err(AppError::validation(format!(
                "srcInSec must be >= 0.0, got {src_in_sec}"
            )));
        }
        if src_in_sec >= src_out_sec {
            return Err(AppError::validation(format!(
                "srcInSec ({src_in_sec}) must be strictly less than srcOutSec ({src_out_sec})"
            )));
        }

        let target = self.get_workbench_segment(segment_id)?;
        let material = self.ensure_material_is_source(&target.material_id)?;
        if material.duration_sec > 0.0 && src_out_sec > material.duration_sec + 1e-6 {
            return Err(AppError::validation(format!(
                "srcOutSec ({src_out_sec}) exceeds material duration ({})",
                material.duration_sec
            )));
        }

        // Check non-overlap against sibling segments on the same track
        let siblings = self.list_workbench_segments(&target.material_id)?;
        for other in &siblings {
            if other.id == target.id || other.track != target.track {
                continue;
            }
            if intervals_overlap(src_in_sec, src_out_sec, other.src_in_sec, other.src_out_sec) {
                return Err(AppError::validation(format!(
                    "Trim range [{src_in_sec:.3}, {src_out_sec:.3}) overlaps segment '{}' [{:.3}, {:.3})",
                    other.id, other.src_in_sec, other.src_out_sec
                )));
            }
        }

        let new_saved = if target.ai_suggested_delete {
            (src_out_sec - src_in_sec).max(0.0)
        } else {
            target.estimated_saved_sec
        };

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE workbench_segments
             SET src_in_sec = ?1, src_out_sec = ?2, estimated_saved_sec = ?3, updated_at = ?4
             WHERE id = ?5",
            params![src_in_sec, src_out_sec, new_saved, now_iso8601(), segment_id],
        )?;
        drop(conn);

        self.get_workbench_summary(&target.material_id)
    }

    /// Splits a segment into two adjacent segments at `at_sec` (`src_in_sec < at_sec < src_out_sec`).
    /// Atomically shifts downstream `timeline_order` / `idx` by +1 in a single transaction.
    pub fn split_segment(&self, segment_id: &str, at_sec: f64) -> AppResult<SplitSegmentResult> {
        if !at_sec.is_finite() {
            return Err(AppError::validation("Split point atSec must be finite"));
        }

        let seg = self.get_workbench_segment(segment_id)?;
        let _ = self.ensure_material_is_source(&seg.material_id)?;
        if !(seg.src_in_sec < at_sec && at_sec < seg.src_out_sec) {
            return Err(AppError::validation(format!(
                "Split point {at_sec} must be strictly within segment range ({:.3}, {:.3})",
                seg.src_in_sec, seg.src_out_sec
            )));
        }

        let right_id = format!("seg-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let left_title = format!("{} (1)", seg.title);
        let right_title = format!("{} (2)", seg.title);
        let left_saved = if seg.ai_suggested_delete {
            at_sec - seg.src_in_sec
        } else {
            0.0
        };
        let right_saved = if seg.ai_suggested_delete {
            seg.src_out_sec - at_sec
        } else {
            0.0
        };
        let now = now_iso8601();

        let mut conn = self.db.lock()?;
        let tx = conn.transaction()?;

        // Shift subsequent segments forward by 1 to make room for the new right half
        tx.execute(
            "UPDATE workbench_segments
             SET timeline_order = timeline_order + 1, idx = idx + 1, updated_at = ?1
             WHERE material_id = ?2 AND timeline_order > ?3",
            params![now, seg.material_id, seg.timeline_order],
        )?;

        // Shrink original row into the left half
        tx.execute(
            "UPDATE workbench_segments
             SET title = ?1, end_sec = ?2, src_out_sec = ?2, estimated_saved_sec = ?3, updated_at = ?4
             WHERE id = ?5",
            params![left_title, at_sec, left_saved, now, seg.id],
        )?;

        // Insert right half immediately after left half
        tx.execute(
            "INSERT INTO workbench_segments
             (id, project_id, material_id, idx, timeline_order, track, title, start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src, scene_summary, reason_type, reason, confidence, estimated_saved_sec, ai_suggested_delete, is_kept, status, created_at, updated_at, speed)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
            params![
                right_id,
                seg.project_id,
                seg.material_id,
                seg.idx + 1,
                seg.timeline_order + 1,
                seg.track,
                right_title,
                at_sec,
                seg.src_out_sec,
                seg.thumbnail,
                seg.audio_src,
                seg.scene_summary,
                seg.reason_type.as_str(),
                seg.reason,
                seg.confidence,
                right_saved,
                if seg.ai_suggested_delete { 1_i32 } else { 0_i32 },
                if seg.is_kept { 1_i32 } else { 0_i32 },
                seg.status.as_str(),
                now,
                now,
                seg.speed
            ],
        )?;

        tx.commit()?;
        drop(conn);

        let left = self.get_workbench_segment(&seg.id)?;
        let right = self.get_workbench_segment(&right_id)?;
        let summary = self.get_workbench_summary(&seg.material_id)?;

        Ok(SplitSegmentResult {
            left,
            right,
            summary,
        })
    }

    /// Reorders all segments of a material according to `ordered_ids`.
    /// Validates `ordered_ids` is a complete, duplicate-free permutation of that material's segments.
    pub fn reorder_segments(&self, ordered_ids: &[String]) -> AppResult<WorkbenchSummary> {
        if ordered_ids.is_empty() {
            return Err(AppError::validation("orderedIds cannot be empty"));
        }

        // Check for duplicate IDs
        let mut seen = std::collections::HashSet::with_capacity(ordered_ids.len());
        for id in ordered_ids {
            if !seen.insert(id.as_str()) {
                return Err(AppError::validation(format!(
                    "Duplicate segment id in orderedIds: {id}"
                )));
            }
        }

        let first = self.get_workbench_segment(&ordered_ids[0])?;
        let material_id = first.material_id.clone();
        let _ = self.ensure_material_is_source(&material_id)?;
        let existing = self.list_workbench_segments(&material_id)?;

        if existing.len() != ordered_ids.len() {
            return Err(AppError::validation(format!(
                "orderedIds length ({}) must match total segments ({}) for material '{}'",
                ordered_ids.len(),
                existing.len(),
                material_id
            )));
        }

        let existing_ids: std::collections::HashSet<&str> =
            existing.iter().map(|s| s.id.as_str()).collect();
        for id in ordered_ids {
            if !existing_ids.contains(id.as_str()) {
                return Err(AppError::validation(format!(
                    "Segment '{id}' does not belong to material '{material_id}'"
                )));
            }
        }

        let now = now_iso8601();
        let mut conn = self.db.lock()?;
        let tx = conn.transaction()?;
        for (pos, seg_id) in ordered_ids.iter().enumerate() {
            let order = (pos as i32) + 1;
            tx.execute(
                "UPDATE workbench_segments
                 SET timeline_order = ?1, idx = ?1, updated_at = ?2
                 WHERE id = ?3",
                params![order, now, seg_id],
            )?;
        }
        tx.commit()?;
        drop(conn);

        self.get_workbench_summary(&material_id)
    }

    pub fn adopt_all_deletion_suggestions(&self, material_id: &str) -> AppResult<WorkbenchSummary> {
        let _ = self.ensure_material_is_source(material_id)?;
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE workbench_segments
             SET status = 'delete', is_kept = 0, updated_at = ?1
             WHERE material_id = ?2 AND (ai_suggested_delete = 1 OR reason_type != 'keep')",
            params![now_iso8601(), material_id],
        )?;
        drop(conn);

        self.get_workbench_summary(material_id)
    }

    pub fn restore_all_segments(&self, material_id: &str) -> AppResult<WorkbenchSummary> {
        let _ = self.ensure_material_is_source(material_id)?;
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE workbench_segments
             SET status = 'keep', is_kept = 1, updated_at = ?1
             WHERE material_id = ?2",
            params![now_iso8601(), material_id],
        )?;
        drop(conn);

        self.get_workbench_summary(material_id)
    }

    /// Atomically restores a material's workbench segments from a snapshot (used for Undo/Redo).
    /// Preserves existing segment rows (and their foreign-keyed scripts) via UPDATE,
    /// deletes only rows absent from the snapshot, and inserts missing rows (e.g. redo of a split).
    pub fn restore_workbench_snapshot(
        &self,
        material_id: &str,
        segments: &[SegmentSnapshotInput],
    ) -> AppResult<WorkbenchSummary> {
        if segments.is_empty() {
            return Err(AppError::validation("Snapshot segments cannot be empty"));
        }

        let material = self.ensure_material_is_source(material_id)?;
        let mut seen = std::collections::HashSet::with_capacity(segments.len());
        for seg in segments {
            if !seen.insert(seg.id.as_str()) {
                return Err(AppError::validation(format!(
                    "Duplicate segment id in snapshot: {}",
                    seg.id
                )));
            }
            if !seg.src_in_sec.is_finite() || !seg.src_out_sec.is_finite() {
                return Err(AppError::validation(format!(
                    "Segment '{}' has non-finite trim bounds",
                    seg.id
                )));
            }
            if seg.src_in_sec < 0.0 || seg.src_in_sec >= seg.src_out_sec {
                return Err(AppError::validation(format!(
                    "Segment '{}' has invalid range [{}, {})",
                    seg.id, seg.src_in_sec, seg.src_out_sec
                )));
            }
            if material.duration_sec > 0.0 && seg.src_out_sec > material.duration_sec + 1e-6 {
                return Err(AppError::validation(format!(
                    "Segment '{}' srcOutSec ({}) exceeds material duration ({})",
                    seg.id, seg.src_out_sec, material.duration_sec
                )));
            }
        }

        // Check non-overlap on same track
        for i in 0..segments.len() {
            for j in (i + 1)..segments.len() {
                let a = &segments[i];
                let b = &segments[j];
                if a.track == b.track
                    && intervals_overlap(a.src_in_sec, a.src_out_sec, b.src_in_sec, b.src_out_sec)
                {
                    return Err(AppError::validation(format!(
                        "Snapshot segments '{}' and '{}' overlap on track '{}'",
                        a.id, b.id, a.track
                    )));
                }
            }
        }

        let existing = self.list_workbench_segments(material_id)?;
        let existing_ids: std::collections::HashSet<&str> =
            existing.iter().map(|s| s.id.as_str()).collect();
        let now = now_iso8601();

        let mut conn = self.db.lock()?;
        let tx = conn.transaction()?;

        // Delete rows no longer in snapshot
        for ex in &existing {
            if !seen.contains(ex.id.as_str()) {
                tx.execute(
                    "DELETE FROM workbench_segments WHERE id = ?1 AND material_id = ?2",
                    params![ex.id, material_id],
                )?;
            }
        }

        // Update existing or insert missing
        for (pos, seg) in segments.iter().enumerate() {
            let order = if seg.timeline_order > 0 {
                seg.timeline_order
            } else {
                (pos as i32) + 1
            };
            let is_kept = if seg.status == SegmentStatus::Keep {
                1_i32
            } else {
                0_i32
            };
            let clamped_speed = if seg.speed.is_finite() && (0.5..=2.0).contains(&seg.speed) {
                (seg.speed * 100.0).round() / 100.0
            } else {
                1.0
            };
            if existing_ids.contains(seg.id.as_str()) {
                tx.execute(
                    "UPDATE workbench_segments
                     SET idx = ?1, timeline_order = ?1, track = ?2, title = ?3, start_sec = ?4, end_sec = ?5,
                         src_in_sec = ?6, src_out_sec = ?7, thumbnail = ?8, audio_src = ?9, scene_summary = ?10,
                         reason_type = ?11, reason = ?12, confidence = ?13, estimated_saved_sec = ?14,
                         ai_suggested_delete = ?15, is_kept = ?16, status = ?17, updated_at = ?18, speed = ?19
                     WHERE id = ?20 AND material_id = ?21",
                    params![
                        order,
                        seg.track,
                        seg.title,
                        seg.start_sec,
                        seg.end_sec,
                        seg.src_in_sec,
                        seg.src_out_sec,
                        seg.thumbnail,
                        seg.audio_src,
                        seg.scene_summary,
                        seg.reason_type.as_str(),
                        seg.reason,
                        seg.confidence,
                        seg.estimated_saved_sec,
                        if seg.ai_suggested_delete { 1_i32 } else { 0_i32 },
                        is_kept,
                        seg.status.as_str(),
                        now,
                        clamped_speed,
                        seg.id,
                        material_id
                    ],
                )?;
            } else {
                tx.execute(
                    "INSERT INTO workbench_segments
                     (id, project_id, material_id, idx, timeline_order, track, title, start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src, scene_summary, reason_type, reason, confidence, estimated_saved_sec, ai_suggested_delete, is_kept, status, created_at, updated_at, speed)
                     VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23)",
                    params![
                        seg.id,
                        material.project_id,
                        material_id,
                        order,
                        seg.track,
                        seg.title,
                        seg.start_sec,
                        seg.end_sec,
                        seg.src_in_sec,
                        seg.src_out_sec,
                        seg.thumbnail,
                        seg.audio_src,
                        seg.scene_summary,
                        seg.reason_type.as_str(),
                        seg.reason,
                        seg.confidence,
                        seg.estimated_saved_sec,
                        if seg.ai_suggested_delete { 1_i32 } else { 0_i32 },
                        is_kept,
                        seg.status.as_str(),
                        now,
                        now,
                        clamped_speed
                    ],
                )?;
            }
        }

        tx.commit()?;
        drop(conn);

        self.get_workbench_summary(material_id)
    }

    // -----------------------------------------------------------------------
    // Scripts
    // -----------------------------------------------------------------------

    pub fn list_scripts(&self, material_id: &str) -> AppResult<Vec<ScriptLine>> {
        if let Ok(mat) = self.get_material(material_id) {
            if mat.role == MaterialRole::Reference {
                return Ok(Vec::new());
            }
        }
        let conn = self.db.lock()?;
        let mut stmt = conn.prepare(
            "SELECT s.id, s.segment_id, s.idx, s.text, s.time_range, s.char_count, s.target_sec, s.originality_score, s.de_ai_flags_json, s.created_at, s.updated_at
             FROM scripts s
             INNER JOIN workbench_segments seg ON seg.id = s.segment_id
             WHERE seg.material_id = ?1
             ORDER BY s.idx ASC",
        )?;
        let mut items = Vec::new();
        for row in stmt.query_map(params![material_id], map_script)? {
            items.push(row??);
        }
        Ok(items)
    }

    pub fn get_script(&self, script_id: &str) -> AppResult<ScriptLine> {
        let conn = self.db.lock()?;
        conn.query_row(
            "SELECT id, segment_id, idx, text, time_range, char_count, target_sec, originality_score, de_ai_flags_json, created_at, updated_at
             FROM scripts WHERE id = ?1",
            params![script_id],
            map_script,
        )
        .optional()?
        .transpose()?
        .ok_or_else(|| AppError::not_found("script", script_id))
    }

    pub fn update_script(&self, script_id: &str, text: &str) -> AppResult<ScriptLine> {
        let existing = self.get_script(script_id)?;
        let seg = self.get_workbench_segment(&existing.segment_id)?;
        let _ = self.ensure_material_is_source(&seg.material_id)?;
        let char_count = count_script_chars(text);
        let de_ai_flags = detect_de_ai_flags(text);
        let de_ai_flags_json = serde_json::to_string(&de_ai_flags)?;
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE scripts
             SET text = ?1, char_count = ?2, de_ai_flags_json = ?3, updated_at = ?4
             WHERE id = ?5",
            params![text, char_count, de_ai_flags_json, now, script_id],
        )?;
        drop(conn);

        self.get_script(script_id)
    }

    /// Updates the script attached to `segment_id`, or creates a new script row if missing
    /// (e.g. for a newly split segment).
    pub fn upsert_script_for_segment(&self, segment_id: &str, text: &str) -> AppResult<ScriptLine> {
        let seg = self.get_workbench_segment(segment_id)?;
        let _ = self.ensure_material_is_source(&seg.material_id)?;
        let existing_id: Option<String> = {
            let conn = self.db.lock()?;
            conn.query_row(
                "SELECT id FROM scripts WHERE segment_id = ?1 ORDER BY idx ASC LIMIT 1",
                params![segment_id],
                |row| row.get(0),
            )
            .optional()?
        };

        if let Some(script_id) = existing_id {
            return self.update_script(&script_id, text);
        }

        let id = format!("ws-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let char_count = count_script_chars(text);
        let de_ai_flags = detect_de_ai_flags(text);
        let de_ai_flags_json = serde_json::to_string(&de_ai_flags)?;
        let target_sec = (seg.src_out_sec - seg.src_in_sec).max(0.0);
        let time_range = format!(
            "{} - {}",
            format_mmss(seg.src_in_sec),
            format_mmss(seg.src_out_sec)
        );
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "INSERT INTO scripts
             (id, segment_id, idx, text, time_range, char_count, target_sec, originality_score, de_ai_flags_json, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 94, ?8, ?9, ?10)",
            params![
                id,
                segment_id,
                seg.timeline_order,
                text,
                time_range,
                char_count,
                target_sec,
                de_ai_flags_json,
                now,
                now
            ],
        )?;
        drop(conn);

        self.get_script(&id)
    }

    // -----------------------------------------------------------------------
    // Voice Presets (pre-built real-human open-source presets; NO voice cloning)
    // -----------------------------------------------------------------------

    pub fn list_voice_presets(&self) -> AppResult<Vec<VoicePreset>> {
        let conn = self.db.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, name, gender_label, style_tag, description, sample_text, source_model, is_builtin, available, rights_verified, license_status, params_json, created_at
             FROM voice_presets
             ORDER BY is_builtin DESC, created_at ASC, id ASC",
        )?;
        let mut items = Vec::new();
        for row in stmt.query_map([], map_voice_preset)? {
            items.push(row??);
        }
        Ok(items)
    }

    pub fn get_voice_preset(&self, voice_id: &str) -> AppResult<VoicePreset> {
        let conn = self.db.lock()?;
        conn.query_row(
            "SELECT id, name, gender_label, style_tag, description, sample_text, source_model, is_builtin, available, rights_verified, license_status, params_json, created_at
             FROM voice_presets WHERE id = ?1",
            params![voice_id],
            map_voice_preset,
        )
        .optional()?
        .transpose()?
        .ok_or_else(|| AppError::not_found("voice_preset", voice_id))
    }

    /// Updates local voice availability & license metadata from sidecar `GET /voices`.
    pub fn sync_voice_preset_status(
        &self,
        voice_id: &str,
        available: bool,
        rights_verified: bool,
        license_status: &str,
    ) -> AppResult<()> {
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE voice_presets
             SET available = ?1, rights_verified = ?2, license_status = ?3
             WHERE id = ?4",
            params![
                if available { 1_i32 } else { 0_i32 },
                if rights_verified { 1_i32 } else { 0_i32 },
                license_status,
                voice_id
            ],
        )?;
        Ok(())
    }

    /// Updates (or inserts on an unseeded/minimal database) local voice availability, license
    /// status, and optional model/description metadata from sidecar `GET /voices`.
    /// Preserves Huayan's license-review description on `voice-docu-male`.
    pub fn sync_voice_preset_metadata(
        &self,
        voice_id: &str,
        available: bool,
        rights_verified: bool,
        license_status: &str,
        source_model: Option<&str>,
        description: Option<&str>,
    ) -> AppResult<()> {
        self.upsert_voice_preset_metadata(
            voice_id,
            None,
            available,
            rights_verified,
            license_status,
            source_model,
            description,
        )
    }

    /// Upserts voice preset metadata so an unseeded minimal SQLite database can still sync all
    /// voice presets reported by sidecar `GET /voices`.
    #[allow(clippy::too_many_arguments)]
    pub fn upsert_voice_preset_metadata(
        &self,
        voice_id: &str,
        name: Option<&str>,
        available: bool,
        rights_verified: bool,
        license_status: &str,
        source_model: Option<&str>,
        description: Option<&str>,
    ) -> AppResult<()> {
        let now = now_iso8601();
        let avail_i = if available { 1_i32 } else { 0_i32 };
        let verified_i = if rights_verified { 1_i32 } else { 0_i32 };
        let model_val = source_model.map(str::trim).unwrap_or("");
        let desc_val = description.map(str::trim).unwrap_or("");
        let (default_name, default_model, default_desc, default_params) = match voice_id {
            "voice-docu-male" => (
                "纪录片沉稳男声",
                "Piper zh_CN-huayan-medium",
                "低频扎实、吐字克制，适合机械维修、自然探索与硬核深度解说。",
                r#"{"speed":1.0,"pitch":0.0,"pauseMs":300}"#,
            ),
            "voice-warm-female" => (
                "温暖治愈女声",
                "CosyVoice2-0.5B",
                "呼吸感自然、音色亲和，适合旅行风景、人文故事与慢节奏纪实。",
                r#"{"speed":0.95,"pitch":0.0,"pauseMs":350}"#,
            ),
            "voice-casual-host" => (
                "轻松解说男声",
                "F5-TTS",
                "语感松弛、口语自然，适合抖音长视频二创与趣味知识解说。",
                r#"{"speed":1.05,"pitch":0.0,"pauseMs":250}"#,
            ),
            "voice-news-anchor" => (
                "清晰新闻播报",
                "kokoro:zm_010",
                "断句精准、咬字清晰，适合工程盘点、工艺拆解与客观陈述段落（Kokoro Apache-2.0）。",
                r#"{"speed":1.0,"pitch":0.0,"pauseMs":220}"#,
            ),
            _ => (voice_id, "unknown", "", r#"{"speed":1.0,"pitch":0.0,"pauseMs":300}"#),
        };
        let insert_name = name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_name);
        let insert_model = if model_val.is_empty() {
            default_model
        } else {
            model_val
        };
        let insert_desc = if voice_id == "voice-docu-male" || desc_val.is_empty() {
            default_desc
        } else {
            desc_val
        };

        let conn = self.db.lock()?;
        if voice_id == "voice-docu-male" {
            conn.execute(
                "INSERT INTO voice_presets
                 (id, name, gender_label, style_tag, description, sample_text, source_model, is_builtin, available, rights_verified, license_status, params_json, created_at)
                 VALUES (?1, ?2, '', '', ?3, '', ?4, 1, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET
                     available = excluded.available,
                     rights_verified = excluded.rights_verified,
                     license_status = excluded.license_status,
                     source_model = COALESCE(NULLIF(?10, ''), voice_presets.source_model)",
                params![
                    voice_id,
                    insert_name,
                    insert_desc,
                    insert_model,
                    avail_i,
                    verified_i,
                    license_status,
                    default_params,
                    now,
                    model_val,
                ],
            )?;
        } else {
            conn.execute(
                "INSERT INTO voice_presets
                 (id, name, gender_label, style_tag, description, sample_text, source_model, is_builtin, available, rights_verified, license_status, params_json, created_at)
                 VALUES (?1, ?2, '', '', ?3, '', ?4, 1, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET
                     available = excluded.available,
                     rights_verified = excluded.rights_verified,
                     license_status = excluded.license_status,
                     source_model = COALESCE(NULLIF(?10, ''), voice_presets.source_model),
                     description = COALESCE(NULLIF(?11, ''), voice_presets.description)",
                params![
                    voice_id,
                    insert_name,
                    insert_desc,
                    insert_model,
                    avail_i,
                    verified_i,
                    license_status,
                    default_params,
                    now,
                    model_val,
                    desc_val,
                ],
            )?;
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Creator Profile & Real Aggregated Creation Stats (v9)
    // -----------------------------------------------------------------------

    pub fn get_creator_profile(&self) -> AppResult<crate::models::CreatorProfile> {
        let now = now_iso8601();
        let conn = self.db.lock()?;
        let row = conn
            .query_row(
                "SELECT id, nickname, role_title, bio, avatar, location, default_landing_page, timezone, created_at, updated_at
                 FROM creator_profile WHERE id = 'local'",
                [],
                |r| {
                    let created_at: String = r.get(8)?;
                    Ok(crate::models::CreatorProfile {
                        id: r.get(0)?,
                        nickname: r.get(1)?,
                        role_title: r.get(2)?,
                        bio: r.get(3)?,
                        avatar: r.get(4)?,
                        location: r.get(5)?,
                        default_landing_page: r.get(6)?,
                        timezone: r.get(7)?,
                        joined_days: crate::time_util::days_since_iso8601(&created_at),
                        created_at,
                        updated_at: r.get(9)?,
                    })
                },
            )
            .optional()?;
        if let Some(p) = row {
            return Ok(p);
        }
        let default_profile = crate::models::CreatorProfile {
            id: "local".to_string(),
            nickname: "本地创作者".to_string(),
            role_title: "纪录片二创创作者".to_string(),
            bio: "本地优先创作工作区，所有项目、素材与导出记录均保存在本机 SQLite。".to_string(),
            avatar: "/images/cat-docu.webp".to_string(),
            location: "本机工作区".to_string(),
            default_landing_page: "categories".to_string(),
            timezone: "Asia/Shanghai".to_string(),
            joined_days: 1,
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        conn.execute(
            "INSERT OR IGNORE INTO creator_profile
             (id, nickname, role_title, bio, avatar, location, default_landing_page, timezone, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                default_profile.id,
                default_profile.nickname,
                default_profile.role_title,
                default_profile.bio,
                default_profile.avatar,
                default_profile.location,
                default_profile.default_landing_page,
                default_profile.timezone,
                now,
                now
            ],
        )?;
        Ok(default_profile)
    }

    pub fn update_creator_profile(
        &self,
        input: crate::models::UpdateCreatorProfileInput,
    ) -> AppResult<crate::models::CreatorProfile> {
        let existing = self.get_creator_profile()?;
        let nickname = match input.nickname {
            Some(ref n) => {
                let t = n.trim();
                if t.is_empty() {
                    return Err(AppError::validation("创作者昵称不能为空"));
                }
                if t.chars().count() > 64 {
                    return Err(AppError::validation("创作者昵称长度不能超过 64 字符"));
                }
                t.to_string()
            }
            None => existing.nickname,
        };
        let role_title = input
            .role_title
            .map(|s| s.trim().chars().take(64).collect::<String>())
            .unwrap_or(existing.role_title);
        let bio = input
            .bio
            .map(|s| s.trim().chars().take(500).collect::<String>())
            .unwrap_or(existing.bio);
        let avatar = input
            .avatar
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(existing.avatar);
        let location = input
            .location
            .map(|s| s.trim().chars().take(64).collect::<String>())
            .unwrap_or(existing.location);
        let default_landing_page = match input.default_landing_page.as_deref().map(str::trim) {
            Some(p @ ("categories" | "assets" | "workbench" | "tasks")) => p.to_string(),
            Some("") | None => existing.default_landing_page,
            Some(other) => {
                return Err(AppError::validation(format!(
                    "不支持的默认落地页：'{other}'"
                )));
            }
        };
        let timezone = input
            .timezone
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or(existing.timezone);
        let now = now_iso8601();

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE creator_profile
             SET nickname = ?1, role_title = ?2, bio = ?3, avatar = ?4, location = ?5,
                 default_landing_page = ?6, timezone = ?7, updated_at = ?8
             WHERE id = 'local'",
            params![
                nickname,
                role_title,
                bio,
                avatar,
                location,
                default_landing_page,
                timezone,
                now
            ],
        )?;
        drop(conn);
        self.get_creator_profile()
    }

    pub fn get_creation_stats(
        &self,
        project_id: Option<&str>,
    ) -> AppResult<crate::models::CreationStatsSummary> {
        let conn = self.db.lock()?;
        let total_projects: i64 =
            conn.query_row("SELECT COUNT(*) FROM projects", [], |r| r.get(0))?;
        let (total_categories, total_episodes, total_exported, total_published, total_materials, total_tasks) =
            if let Some(pid) = project_id {
                (
                    conn.query_row(
                        "SELECT COUNT(*) FROM categories WHERE project_id = ?1",
                        params![pid],
                        |r| r.get(0),
                    )?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM episodes WHERE project_id = ?1",
                        params![pid],
                        |r| r.get(0),
                    )?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM exports WHERE project_id = ?1 AND status = 'completed'",
                        params![pid],
                        |r| r.get(0),
                    )?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM episodes WHERE project_id = ?1 AND status = 'published'",
                        params![pid],
                        |r| r.get(0),
                    )?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM materials WHERE project_id = ?1 AND status != 'discarded'",
                        params![pid],
                        |r| r.get(0),
                    )?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM tasks WHERE project_id = ?1",
                        params![pid],
                        |r| r.get(0),
                    )?,
                )
            } else {
                (
                    conn.query_row("SELECT COUNT(*) FROM categories", [], |r| r.get(0))?,
                    conn.query_row("SELECT COUNT(*) FROM episodes", [], |r| r.get(0))?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM exports WHERE status = 'completed'",
                        [],
                        |r| r.get(0),
                    )?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM episodes WHERE status = 'published'",
                        [],
                        |r| r.get(0),
                    )?,
                    conn.query_row(
                        "SELECT COUNT(*) FROM materials WHERE status != 'discarded'",
                        [],
                        |r| r.get(0),
                    )?,
                    conn.query_row("SELECT COUNT(*) FROM tasks", [], |r| r.get(0))?,
                )
            };

        let dates = crate::time_util::last_n_utc_dates(7);
        let mut weekly = Vec::with_capacity(dates.len());
        for date in dates {
            let prefix = format!("{date}%");
            let (tasks_count, exports_count, materials_count, episodes_count) =
                if let Some(pid) = project_id {
                    (
                        conn.query_row(
                            "SELECT COUNT(*) FROM tasks WHERE project_id = ?1 AND created_at LIKE ?2",
                            params![pid, prefix],
                            |r| r.get(0),
                        )?,
                        conn.query_row(
                            "SELECT COUNT(*) FROM exports WHERE project_id = ?1 AND created_at LIKE ?2",
                            params![pid, prefix],
                            |r| r.get(0),
                        )?,
                        conn.query_row(
                            "SELECT COUNT(*) FROM materials WHERE project_id = ?1 AND created_at LIKE ?2",
                            params![pid, prefix],
                            |r| r.get(0),
                        )?,
                        conn.query_row(
                            "SELECT COUNT(*) FROM episodes WHERE project_id = ?1 AND created_at LIKE ?2",
                            params![pid, prefix],
                            |r| r.get(0),
                        )?,
                    )
                } else {
                    (
                        conn.query_row(
                            "SELECT COUNT(*) FROM tasks WHERE created_at LIKE ?1",
                            params![prefix],
                            |r| r.get(0),
                        )?,
                        conn.query_row(
                            "SELECT COUNT(*) FROM exports WHERE created_at LIKE ?1",
                            params![prefix],
                            |r| r.get(0),
                        )?,
                        conn.query_row(
                            "SELECT COUNT(*) FROM materials WHERE created_at LIKE ?1",
                            params![prefix],
                            |r| r.get(0),
                        )?,
                        conn.query_row(
                            "SELECT COUNT(*) FROM episodes WHERE created_at LIKE ?1",
                            params![prefix],
                            |r| r.get(0),
                        )?,
                    )
                };
            let label = date.get(5..10).unwrap_or(&date).to_string(); // MM-DD
            weekly.push(crate::models::DailyCreationStat {
                date,
                label,
                tasks_count,
                exports_count,
                materials_count,
                episodes_count,
            });
        }

        Ok(crate::models::CreationStatsSummary {
            total_projects,
            total_categories,
            total_episodes,
            total_exported,
            total_published,
            total_materials,
            total_tasks,
            weekly,
        })
    }

    /// Aggregates real persisted export quality checks from `scripts`, `tasks` (voice/subtitle/export results),
    /// and `workbench_segments` without fabricating placeholder scores.
    pub fn get_export_quality_report(
        &self,
        material_id: &str,
    ) -> AppResult<crate::models::ExportQualityReport> {
        let scripts = self.list_scripts(material_id)?;
        let summary = self.get_workbench_summary(material_id)?;
        let kept_segments: Vec<_> = summary
            .segments
            .iter()
            .filter(|s| s.status == SegmentStatus::Keep)
            .collect();

        let script_count = scripts.len() as i64;
        let (originality_score, originality_checked) = if scripts.is_empty() {
            (None, false)
        } else {
            let sum: f64 = scripts.iter().map(|s| s.originality_score as f64).sum();
            let avg = (sum / scripts.len() as f64).round();
            (Some(avg), true)
        };
        let de_ai_hit_count: i64 = scripts.iter().map(|s| s.de_ai_flags.len() as i64).sum();

        let conn = self.db.lock()?;
        // Latest completed voice task naturalness scores (if any)
        let mut voice_scores: Vec<f64> = Vec::new();
        let mut naturalness_status: Option<String> = None;
        {
            let mut stmt = conn.prepare(
                "SELECT payload_json FROM tasks
                 WHERE material_id = ?1 AND kind = 'voice' AND status = 'completed'
                 ORDER BY updated_at DESC, rowid DESC LIMIT 50",
            )?;
            for row in stmt.query_map(params![material_id], |r| r.get::<_, String>(0))? {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&row?) {
                    let q = val.get("result").and_then(|r| r.get("quality")).or_else(|| val.get("quality"));
                    if let Some(qobj) = q {
                        if let Some(sc) = qobj.get("score").and_then(|v| v.as_f64()) {
                            voice_scores.push(sc);
                        }
                        if naturalness_status.is_none() {
                            naturalness_status = qobj
                                .get("status")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string());
                        }
                    }
                }
            }
        }
        let (naturalness_score, nat_checked_count) = if voice_scores.is_empty() {
            (None, 0)
        } else {
            let avg = voice_scores.iter().sum::<f64>() / voice_scores.len() as f64;
            (Some((avg * 10.0).round() / 10.0), voice_scores.len() as i64)
        };

        // Latest completed subtitle task sync review (if any)
        let sub_payload: Option<String> = conn
            .query_row(
                "SELECT payload_json FROM tasks
                 WHERE material_id = ?1 AND kind = 'subtitle' AND status = 'completed'
                 ORDER BY updated_at DESC, rowid DESC LIMIT 1",
                params![material_id],
                |r| r.get(0),
            )
            .optional()?;
        let mut max_err_ms: Option<f64> = None;
        let mut cross_seg: Option<bool> = None;
        let mut overlap: Option<bool> = None;
        let mut anchored: Option<i64> = None;
        let mut fallback: Option<i64> = None;
        if let Some(raw) = sub_payload {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                let res = val.get("result").unwrap_or(&val);
                if let Some(sync) = res.get("syncReview").or_else(|| res.get("subtitleSync")) {
                    max_err_ms = sync.get("maxErrorMs").and_then(|v| v.as_f64());
                    cross_seg = sync.get("crossSegment").and_then(|v| v.as_bool());
                    overlap = sync.get("overlap").and_then(|v| v.as_bool());
                }
                if let Some(fa) = res.get("forcedAlignment") {
                    anchored = fa.get("anchoredCueCount").and_then(|v| v.as_i64());
                    fallback = fa.get("fallbackCueCount").and_then(|v| v.as_i64());
                }
            }
        }
        let subtitle_sync_checked = max_err_ms.is_some();

        let mut notes = Vec::new();
        if !originality_checked {
            notes.push("尚未检测到已保存的解说文案，原创性待检测".to_string());
        }
        if naturalness_score.is_none() {
            notes.push("尚未执行配音自然度检测，可点击「执行检测」或在工作台重配后自动写入".to_string());
        }
        if !subtitle_sync_checked {
            notes.push("尚未执行 ASR 字幕强制对齐，同步误差待检测".to_string());
        }

        Ok(crate::models::ExportQualityReport {
            material_id: material_id.to_string(),
            script_count,
            originality_score,
            originality_checked,
            de_ai_hit_count,
            naturalness_score,
            naturalness_status,
            naturalness_checked_count: nat_checked_count,
            naturalness_total_segments: kept_segments.len() as i64,
            subtitle_sync_max_error_ms: max_err_ms,
            subtitle_sync_cross_segment: cross_seg,
            subtitle_sync_overlap: overlap,
            subtitle_sync_checked,
            subtitle_anchored_count: anchored,
            subtitle_fallback_count: fallback,
            notes,
        })
    }

    /// Replaces a material's workbench segments from a `pipeline.segment` analysis result.
    /// Per docs, all newly suggested segments start with status `keep` (human confirms deletion).
    pub fn apply_analysis_segments(
        &self,
        material_id: &str,
        suggested_segments: &[serde_json::Value],
    ) -> AppResult<WorkbenchSummary> {
        let material = self.ensure_material_is_source(material_id)?;
        if suggested_segments.is_empty() {
            return self.get_workbench_summary(material_id);
        }
        let now = now_iso8601();
        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "DELETE FROM workbench_segments WHERE material_id = ?1",
            params![material_id],
        )?;

        for (i, item) in suggested_segments.iter().enumerate() {
            let order = (i + 1) as i32;
            let seg_id = item
                .get("id")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("seg-{}", &Uuid::new_v4().simple().to_string()[..8]));
            let src_in = item
                .get("srcIn")
                .or_else(|| item.get("startSec"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                .max(0.0);
            let src_out = item
                .get("srcOut")
                .or_else(|| item.get("endSec"))
                .and_then(|v| v.as_f64())
                .unwrap_or(src_in + 1.0)
                .max(src_in + 0.1);
            let title = item
                .get("title")
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("分段 {order}"));
            let scene_summary = item
                .get("sceneSummary")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let raw_reason_type = item
                .get("reasonType")
                .and_then(|v| v.as_str())
                .unwrap_or("keep");
            let reason_type = ReasonType::from_str(raw_reason_type).unwrap_or(ReasonType::Keep);
            let reason = item
                .get("reason")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let raw_conf = item
                .get("confidence")
                .and_then(|v| v.as_f64())
                .unwrap_or(80.0);
            let confidence = if raw_conf <= 1.0 {
                (raw_conf * 100.0).round() as i32
            } else {
                raw_conf.round() as i32
            }
            .clamp(0, 100);
            let ai_suggested_delete = item
                .get("aiSuggestedDelete")
                .and_then(|v| v.as_bool())
                .unwrap_or(reason_type != ReasonType::Keep);
            let saved = if ai_suggested_delete {
                (src_out - src_in).max(0.0)
            } else {
                0.0
            };
            let thumbnail = item
                .get("thumbnail")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();

            // Always start as `keep` so deletion requires explicit human confirmation.
            tx.execute(
                "INSERT INTO workbench_segments
                 (id, project_id, material_id, idx, timeline_order, track, title, start_sec, end_sec, src_in_sec, src_out_sec, thumbnail, audio_src, scene_summary, reason_type, reason, confidence, estimated_saved_sec, ai_suggested_delete, is_kept, status, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?4, 'video', ?5, ?6, ?7, ?6, ?7, ?8, '', ?9, ?10, ?11, ?12, ?13, ?14, 1, 'keep', ?15, ?15)",
                params![
                    seg_id,
                    material.project_id,
                    material_id,
                    order,
                    title,
                    src_in,
                    src_out,
                    thumbnail,
                    scene_summary,
                    reason_type.as_str(),
                    reason,
                    confidence,
                    saved,
                    if ai_suggested_delete { 1_i32 } else { 0_i32 },
                    now
                ],
            )?;
        }

        tx.commit()?;
        drop(conn);
        self.get_workbench_summary(material_id)
    }

    pub fn update_segment_audio_src(&self, segment_id: &str, audio_src: &str) -> AppResult<WorkbenchSegment> {
        let seg = self.get_workbench_segment(segment_id)?;
        let _ = self.ensure_material_is_source(&seg.material_id)?;
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE workbench_segments SET audio_src = ?1, updated_at = ?2 WHERE id = ?3",
            params![audio_src, now_iso8601(), segment_id],
        )?;
        drop(conn);
        self.get_workbench_segment(segment_id)
    }

    pub fn update_segment_thumbnail(&self, segment_id: &str, thumbnail: &str) -> AppResult<WorkbenchSegment> {
        let seg = self.get_workbench_segment(segment_id)?;
        let _ = self.ensure_material_is_source(&seg.material_id)?;
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE workbench_segments SET thumbnail = ?1, updated_at = ?2 WHERE id = ?3",
            params![thumbnail, now_iso8601(), segment_id],
        )?;
        drop(conn);
        self.get_workbench_segment(segment_id)
    }

    // -----------------------------------------------------------------------
    // Settings
    // -----------------------------------------------------------------------

    pub fn get_settings(&self) -> AppResult<AppSettings> {
        let conn = self.db.lock()?;
        let raw: Option<String> = conn
            .query_row(
                "SELECT value_json FROM settings WHERE key = ?1",
                params![APP_SETTINGS_KEY],
                |row| row.get(0),
            )
            .optional()?;

        match raw {
            Some(json) => Ok(serde_json::from_str(&json)?),
            None => Ok(AppSettings::default()),
        }
    }

    pub fn update_settings(&self, mut settings: AppSettings) -> AppResult<AppSettings> {
        let url_trimmed = settings.local_inference_url.trim();
        if url_trimmed.is_empty() {
            return Err(AppError::validation(
                "localInferenceUrl cannot be empty",
            ));
        }
        validate_loopback_http_url(url_trimmed, "localInferenceUrl")?;
        if settings.local_service_port == 0 {
            return Err(AppError::validation(
                "localServicePort must be between 1 and 65535",
            ));
        }
        if settings.max_heavy_concurrency == 0 {
            return Err(AppError::validation(
                "maxHeavyConcurrency must be at least 1",
            ));
        }
        if settings.episode_budget_limit < 0.0 || settings.monthly_budget_limit < 0.0 {
            return Err(AppError::validation("Budget limits cannot be negative"));
        }
        if let Some(ref url) = settings.cloud_api_base_url {
            if !url.trim().is_empty() {
                crate::cloud_api::validate_cloud_api_url(url)?;
            }
        }
        if let Some(ref model) = settings.cloud_api_model {
            if !model.trim().is_empty() {
                crate::cloud_api::validate_cloud_api_model(model)?;
            }
        }
        validate_settings_path(&settings.output_dir, "outputDir", false)?;
        validate_settings_path(&settings.cache_dir, "cacheDir", false)?;
        if let Some(ref mr) = settings.models_root {
            if !mr.trim().is_empty() {
                validate_settings_path(mr, "modelsRoot", false)?;
            }
        }
        if let Some(ref wp) = settings.whisper_model_path {
            if !wp.trim().is_empty() {
                validate_settings_path(wp, "whisperModelPath", false)?;
            }
        }
        if let Some(ref pp) = settings.piper_model_path {
            if !pp.trim().is_empty() {
                validate_settings_path(pp, "piperModelPath", false)?;
            }
        }
        if let Some(ref sp) = settings.sidecar_binary_path {
            if !sp.trim().is_empty() {
                validate_settings_path(sp, "sidecarBinaryPath", false)?;
            }
        }
        if let Some(ref fp) = settings.ffmpeg_binary_path {
            if !fp.trim().is_empty() {
                validate_settings_path(fp, "ffmpegBinaryPath", true)?;
            }
        }
        crate::models::validate_export_encoder(&settings.export_encoder)?;
        let (canonical_quality_preset, _, _) =
            crate::models::resolve_export_quality_preset(&settings.export_quality_preset)?;
        settings.export_quality_preset = canonical_quality_preset.to_string();
        settings.yt_quality = crate::models::normalize_yt_quality(&settings.yt_quality);
        if settings.data_retention_days > crate::maintenance::MAX_DATA_RETENTION_DAYS {
            return Err(AppError::validation(format!(
                "dataRetentionDays must be between 0 and {}",
                crate::maintenance::MAX_DATA_RETENTION_DAYS
            )));
        }

        let json = serde_json::to_string(&settings)?;
        let now = now_iso8601();
        let conn = self.db.lock()?;
        conn.execute(
            "INSERT INTO settings (key, value_json, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            params![APP_SETTINGS_KEY, json, now],
        )?;
        Ok(settings)
    }

    // -----------------------------------------------------------------------
    // Tasks
    // -----------------------------------------------------------------------

    pub fn list_tasks(
        &self,
        project_id: Option<&str>,
        status: Option<TaskStatus>,
    ) -> AppResult<Vec<TaskRecord>> {
        let conn = self.db.lock()?;
        let mut items = Vec::new();
        match (project_id, status) {
            (Some(pid), Some(st)) => {
                let sql = format!(
                    "SELECT {TASK_SELECT_COLS} FROM tasks WHERE project_id = ?1 AND status = ?2 ORDER BY priority DESC, queue_seq ASC, created_at DESC"
                );
                let mut stmt = conn.prepare(&sql)?;
                for row in stmt.query_map(params![pid, st.as_str()], map_task)? {
                    items.push(row??);
                }
            }
            (Some(pid), None) => {
                let sql = format!(
                    "SELECT {TASK_SELECT_COLS} FROM tasks WHERE project_id = ?1 ORDER BY created_at DESC, queue_seq DESC"
                );
                let mut stmt = conn.prepare(&sql)?;
                for row in stmt.query_map(params![pid], map_task)? {
                    items.push(row??);
                }
            }
            (None, Some(st)) => {
                let sql = format!(
                    "SELECT {TASK_SELECT_COLS} FROM tasks WHERE status = ?1 ORDER BY priority DESC, queue_seq ASC, created_at DESC"
                );
                let mut stmt = conn.prepare(&sql)?;
                for row in stmt.query_map(params![st.as_str()], map_task)? {
                    items.push(row??);
                }
            }
            (None, None) => {
                let sql = format!(
                    "SELECT {TASK_SELECT_COLS} FROM tasks ORDER BY created_at DESC, queue_seq DESC"
                );
                let mut stmt = conn.prepare(&sql)?;
                for row in stmt.query_map([], map_task)? {
                    items.push(row??);
                }
            }
        }
        Ok(items)
    }

    pub fn get_task(&self, task_id: &str) -> AppResult<TaskRecord> {
        let conn = self.db.lock()?;
        let sql = format!("SELECT {TASK_SELECT_COLS} FROM tasks WHERE id = ?1");
        conn.query_row(&sql, params![task_id], map_task)
            .optional()?
            .transpose()?
            .ok_or_else(|| AppError::not_found("task", task_id))
    }

    pub fn create_task(&self, input: CreateTaskInput) -> AppResult<TaskRecord> {
        self.create_task_with_queue_limit(input, None)
    }

    /// Creates a queued task inside an IMMEDIATE transaction, enforcing optional queue cap
    /// and atomically reserving estimated budget (returning `BUDGET_BLOCKED` when over cap).
    pub fn create_task_with_queue_limit(
        &self,
        input: CreateTaskInput,
        queue_limit: Option<usize>,
    ) -> AppResult<TaskRecord> {
        let estimated_cost = input.estimated_cost.unwrap_or(0.0);
        if !estimated_cost.is_finite() || estimated_cost < 0.0 {
            return Err(AppError::validation(
                "estimatedCost must be a non-negative finite number",
            ));
        }
        let priority = input.priority.unwrap_or(50);
        let id = format!("task-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let stage = input.stage.unwrap_or_else(|| input.kind.as_str().to_string());
        let payload = input.payload.unwrap_or_else(|| serde_json::json!({}));
        let payload_json = serde_json::to_string(&payload)?;
        let now = now_iso8601();

        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        // Verify project exists and fetch current budget state inside the same transaction.
        let (budget_used, project_limit): (f64, f64) = tx
            .query_row(
                "SELECT budget_used, budget_limit FROM projects WHERE id = ?1",
                params![input.project_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or_else(|| AppError::not_found("project", &input.project_id))?;

        if let Some(limit) = queue_limit {
            let queued_count: i64 = tx.query_row(
                "SELECT COUNT(*) FROM tasks WHERE status = 'queued'",
                [],
                |row| row.get(0),
            )?;
            if queued_count as usize >= limit {
                return Err(AppError::conflict(format!(
                    "Task queue limit reached ({queued_count}/{limit})"
                ))
                .with_details(serde_json::json!({
                    "queuedCount": queued_count,
                    "queueLimit": limit,
                })));
            }
        }

        let budget_state = if estimated_cost > 0.0 {
            let effective_limit = resolve_effective_budget_limit_in_tx(&tx, project_limit);
            let reserved_total: f64 = tx.query_row(
                "SELECT COALESCE(SUM(reserved_budget), 0.0)
                 FROM tasks
                 WHERE project_id = ?1
                   AND budget_state = 'reserved'
                   AND status IN ('queued', 'running', 'paused')",
                params![input.project_id],
                |row| row.get(0),
            )?;
            let available = (effective_limit - (budget_used + reserved_total)).max(0.0);
            if budget_used + reserved_total + estimated_cost > effective_limit + 1e-9 {
                return Err(AppError::budget_blocked(format!(
                    "Budget exceeded: requested ${estimated_cost:.2}, available ${available:.2} (limit ${effective_limit:.2})"
                ))
                .with_details(serde_json::json!({
                    "projectId": input.project_id,
                    "budgetLimit": effective_limit,
                    "budgetUsed": budget_used,
                    "budgetReserved": reserved_total,
                    "budgetAvailable": available,
                    "requestedCost": estimated_cost,
                })));
            }
            TaskBudgetState::Reserved
        } else {
            TaskBudgetState::None
        };

        let next_seq: i64 = tx.query_row(
            "SELECT COALESCE(MAX(queue_seq), 0) + 1 FROM tasks",
            [],
            |row| row.get(0),
        )?;

        tx.execute(
            "INSERT INTO tasks
             (id, project_id, material_id, kind, status, stage, progress, model_used, error_code, error_message, attempt, idempotency_key, started_at, finished_at, payload_json, created_at, updated_at, priority, queue_seq, reserved_budget, actual_cost, budget_state, interrupted, checkpoint_json)
             VALUES (?1, ?2, ?3, ?4, 'queued', ?5, 0, ?6, NULL, NULL, 1, ?7, NULL, NULL, ?8, ?9, ?10, ?11, ?12, ?13, 0.0, ?14, 0, '{}')",
            params![
                id,
                input.project_id,
                input.material_id,
                input.kind.as_str(),
                stage,
                input.model_used,
                input.idempotency_key,
                payload_json,
                now,
                now,
                priority,
                next_seq,
                estimated_cost,
                budget_state.as_str(),
            ],
        )?;
        tx.commit()?;
        drop(conn);

        self.get_task(&id)
    }

    pub fn transition_task_status(
        &self,
        task_id: &str,
        next_status: TaskStatus,
        progress: Option<i32>,
        error_code: Option<String>,
        error_message: Option<String>,
    ) -> AppResult<TaskRecord> {
        self.transition_task_status_with_cost(
            task_id,
            next_status,
            None,
            progress,
            error_code,
            error_message,
            None,
        )
    }

    pub fn transition_task_status_with_stage(
        &self,
        task_id: &str,
        next_status: TaskStatus,
        stage: Option<&str>,
        progress: Option<i32>,
        error_code: Option<String>,
        error_message: Option<String>,
    ) -> AppResult<TaskRecord> {
        self.transition_task_status_with_cost(
            task_id,
            next_status,
            stage,
            progress,
            error_code,
            error_message,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn transition_task_status_with_cost(
        &self,
        task_id: &str,
        next_status: TaskStatus,
        stage: Option<&str>,
        progress: Option<i32>,
        error_code: Option<String>,
        error_message: Option<String>,
        actual_cost_override: Option<f64>,
    ) -> AppResult<TaskRecord> {
        let existing = self.get_task(task_id)?;
        validate_task_transition(existing.status, next_status)?;

        let new_progress = progress.unwrap_or(match next_status {
            TaskStatus::Completed => 100,
            _ => existing.progress,
        });
        if !(0..=100).contains(&new_progress) {
            return Err(AppError::validation("Task progress must be 0..=100"));
        }

        let new_stage = stage
            .map(|s| s.to_string())
            .unwrap_or_else(|| existing.stage.clone());
        let now = now_iso8601();
        let started_at = if next_status == TaskStatus::Running && existing.started_at.is_none() {
            Some(now.clone())
        } else {
            existing.started_at
        };
        let finished_at = if matches!(
            next_status,
            TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled
        ) {
            Some(now.clone())
        } else {
            existing.finished_at
        };

        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "UPDATE tasks
             SET status = ?1, stage = ?2, progress = ?3, error_code = ?4, error_message = ?5, started_at = ?6, finished_at = ?7, updated_at = ?8
             WHERE id = ?9",
            params![
                next_status.as_str(),
                new_stage,
                new_progress,
                error_code.or(existing.error_code),
                error_message.or(existing.error_message),
                started_at,
                finished_at,
                now,
                task_id
            ],
        )?;
        if next_status == TaskStatus::Paused {
            let ckpt = serde_json::json!({
                "pausedAt": now,
                "stage": new_stage,
                "progress": new_progress,
            });
            tx.execute(
                "UPDATE tasks SET checkpoint_json = ?1 WHERE id = ?2",
                params![serde_json::to_string(&ckpt)?, task_id],
            )?;
        }
        settle_or_release_budget_in_tx(&tx, task_id, next_status, actual_cost_override, &now)?;
        tx.commit()?;
        drop(conn);

        self.get_task(task_id)
    }

    /// Updates a task's status, stage, progress, model_used, and merged payload (invoked via Python callback).
    pub fn update_task_progress(
        &self,
        task_id: &str,
        next_status: TaskStatus,
        stage: Option<&str>,
        progress: Option<i32>,
        model_used: Option<&str>,
        extra_payload: Option<serde_json::Value>,
    ) -> AppResult<TaskRecord> {
        self.update_task_progress_with_cost(
            task_id,
            next_status,
            stage,
            progress,
            model_used,
            extra_payload,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_task_progress_with_cost(
        &self,
        task_id: &str,
        next_status: TaskStatus,
        stage: Option<&str>,
        progress: Option<i32>,
        model_used: Option<&str>,
        extra_payload: Option<serde_json::Value>,
        actual_cost_override: Option<f64>,
    ) -> AppResult<TaskRecord> {
        let existing = self.get_task(task_id)?;
        validate_task_transition(existing.status, next_status)?;

        let new_progress = progress.unwrap_or(match next_status {
            TaskStatus::Completed => 100,
            _ => existing.progress,
        });
        if !(0..=100).contains(&new_progress) {
            return Err(AppError::validation("Task progress must be 0..=100"));
        }

        let new_stage = stage
            .map(|s| s.to_string())
            .unwrap_or_else(|| existing.stage.clone());
        let new_model = model_used
            .map(|s| s.to_string())
            .or(existing.model_used.clone());
        let merged_payload = match extra_payload {
            Some(extra) => merge_json_objects(existing.payload, extra),
            None => existing.payload,
        };
        let payload_json = serde_json::to_string(&merged_payload)?;
        let now = now_iso8601();
        let started_at = if next_status == TaskStatus::Running && existing.started_at.is_none() {
            Some(now.clone())
        } else {
            existing.started_at
        };
        let finished_at = if matches!(
            next_status,
            TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled
        ) {
            Some(now.clone())
        } else {
            existing.finished_at
        };

        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "UPDATE tasks
             SET status = ?1, stage = ?2, progress = ?3, model_used = ?4, started_at = ?5, finished_at = ?6, payload_json = ?7, updated_at = ?8
             WHERE id = ?9",
            params![
                next_status.as_str(),
                new_stage,
                new_progress,
                new_model,
                started_at,
                finished_at,
                payload_json,
                now,
                task_id
            ],
        )?;
        settle_or_release_budget_in_tx(&tx, task_id, next_status, actual_cost_override, &now)?;
        tx.commit()?;
        drop(conn);

        self.get_task(task_id)
    }

    pub fn pause_task(&self, task_id: &str) -> AppResult<TaskRecord> {
        self.transition_task_status(task_id, TaskStatus::Paused, None, None, None)
    }

    pub fn resume_task(&self, task_id: &str) -> AppResult<TaskRecord> {
        // Resume MUST re-enter the `queued` state so the single-slot scheduler enforces concurrency (RV-04 / D06).
        self.transition_task_status(task_id, TaskStatus::Queued, None, None, None)
    }

    pub fn record_callback_event_if_new(
        &self,
        task_id: &str,
        seq: Option<u64>,
        event_kind: &str,
    ) -> AppResult<bool> {
        let Some(seq_val) = seq else {
            return Ok(true);
        };
        let seq_i64 = seq_val as i64;
        let conn = self.db.lock()?;
        let inserted = conn.execute(
            "INSERT OR IGNORE INTO task_callback_events (task_id, seq, event_kind, received_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![task_id, seq_i64, event_kind, now_iso8601()],
        )?;
        if inserted > 0 {
            conn.execute(
                "UPDATE tasks SET last_callback_seq = MAX(last_callback_seq, ?1) WHERE id = ?2",
                params![seq_i64, task_id],
            )?;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn set_task_sidecar_id(&self, task_id: &str, sidecar_task_id: &str) -> AppResult<()> {
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE tasks SET sidecar_task_id = ?1, updated_at = ?2 WHERE id = ?3",
            params![sidecar_task_id, now_iso8601(), task_id],
        )?;
        Ok(())
    }

    pub fn set_task_cache_key(&self, task_id: &str, cache_key: &str) -> AppResult<()> {
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE tasks SET cache_key = ?1, updated_at = ?2 WHERE id = ?3",
            params![cache_key, now_iso8601(), task_id],
        )?;
        Ok(())
    }

    pub fn update_task_sidecar_cursor(&self, task_id: &str, cursor_seq: u64) -> AppResult<()> {
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE tasks
             SET sidecar_cursor_seq = MAX(sidecar_cursor_seq, ?1), updated_at = ?2
             WHERE id = ?3",
            params![cursor_seq as i64, now_iso8601(), task_id],
        )?;
        Ok(())
    }

    pub fn cancel_task(&self, task_id: &str) -> AppResult<TaskRecord> {
        self.transition_task_status(task_id, TaskStatus::Cancelled, None, None, None)
    }

    /// Retrying a failed/cancelled task creates a fresh `queued` attempt record and keeps the old record intact (docs/14).
    /// If the previous task had a reserved budget amount, it is re-checked and reserved atomically.
    pub fn retry_task(&self, task_id: &str) -> AppResult<TaskRecord> {
        self.retry_task_with_queue_limit(task_id, None)
    }

    pub fn retry_task_with_queue_limit(
        &self,
        task_id: &str,
        queue_limit: Option<usize>,
    ) -> AppResult<TaskRecord> {
        let prev = self.get_task(task_id)?;
        validate_task_retryable(prev.status)?;

        let new_id = format!("task-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let next_attempt = prev.attempt + 1;
        let mut payload = prev.payload.clone();
        if let Some(obj) = payload.as_object_mut() {
            obj.insert(
                "retriedFromTaskId".to_string(),
                serde_json::Value::String(prev.id.clone()),
            );
        }
        let payload_json = serde_json::to_string(&payload)?;
        let now = now_iso8601();

        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        if let Some(limit) = queue_limit {
            let queued_count: i64 = tx.query_row(
                "SELECT COUNT(*) FROM tasks WHERE status = 'queued'",
                [],
                |row| row.get(0),
            )?;
            if queued_count as usize >= limit {
                return Err(AppError::conflict(format!(
                    "Task queue limit reached ({queued_count}/{limit})"
                ))
                .with_details(serde_json::json!({
                    "queuedCount": queued_count,
                    "queueLimit": limit,
                })));
            }
        }

        let budget_state = if prev.reserved_budget > 0.0 {
            let (budget_used, project_limit): (f64, f64) = tx.query_row(
                "SELECT budget_used, budget_limit FROM projects WHERE id = ?1",
                params![prev.project_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            let effective_limit = resolve_effective_budget_limit_in_tx(&tx, project_limit);
            let reserved_total: f64 = tx.query_row(
                "SELECT COALESCE(SUM(reserved_budget), 0.0)
                 FROM tasks
                 WHERE project_id = ?1
                   AND budget_state = 'reserved'
                   AND status IN ('queued', 'running', 'paused')",
                params![prev.project_id],
                |row| row.get(0),
            )?;
            let available = (effective_limit - (budget_used + reserved_total)).max(0.0);
            if budget_used + reserved_total + prev.reserved_budget > effective_limit + 1e-9 {
                return Err(AppError::budget_blocked(format!(
                    "Cannot retry task: budget exceeded (requested ${:.2}, available ${available:.2})",
                    prev.reserved_budget
                )));
            }
            TaskBudgetState::Reserved
        } else {
            TaskBudgetState::None
        };

        let next_seq: i64 = tx.query_row(
            "SELECT COALESCE(MAX(queue_seq), 0) + 1 FROM tasks",
            [],
            |row| row.get(0),
        )?;

        tx.execute(
            "INSERT INTO tasks
             (id, project_id, material_id, kind, status, stage, progress, model_used, error_code, error_message, attempt, idempotency_key, started_at, finished_at, payload_json, created_at, updated_at, priority, queue_seq, reserved_budget, actual_cost, budget_state, interrupted, checkpoint_json)
             VALUES (?1, ?2, ?3, ?4, 'queued', ?5, 0, ?6, NULL, NULL, ?7, ?8, NULL, NULL, ?9, ?10, ?11, ?12, ?13, ?14, 0.0, ?15, 0, '{}')",
            params![
                new_id,
                prev.project_id,
                prev.material_id,
                prev.kind.as_str(),
                prev.stage,
                prev.model_used,
                next_attempt,
                prev.idempotency_key,
                payload_json,
                now,
                now,
                prev.priority,
                next_seq,
                prev.reserved_budget,
                budget_state.as_str(),
            ],
        )?;
        tx.commit()?;
        drop(conn);

        self.get_task(&new_id)
    }

    /// Dispatches the highest-priority oldest `queued` task if active `running` count < `max_concurrency`.
    /// Uses an IMMEDIATE transaction so concurrent dispatch calls cannot exceed the slot limit.
    pub fn dispatch_next_queued_task(&self, max_concurrency: usize) -> AppResult<Option<TaskRecord>> {
        let slots = max_concurrency.max(1);
        let now = now_iso8601();

        let chosen_id: Option<String> = {
            let mut conn = self.db.lock()?;
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

            let running_count: i64 = tx.query_row(
                "SELECT COUNT(*) FROM tasks WHERE status = 'running'",
                [],
                |row| row.get(0),
            )?;
            if running_count as usize >= slots {
                return Ok(None);
            }

            let next_id: Option<String> = tx
                .query_row(
                    "SELECT id FROM tasks WHERE status = 'queued' ORDER BY priority DESC, queue_seq ASC LIMIT 1",
                    [],
                    |row| row.get(0),
                )
                .optional()?;

            if let Some(ref tid) = next_id {
                tx.execute(
                    "UPDATE tasks
                     SET status = 'running',
                         started_at = COALESCE(started_at, ?1),
                         updated_at = ?1
                     WHERE id = ?2",
                    params![now, tid],
                )?;
            }
            tx.commit()?;
            next_id
        };

        match chosen_id {
            Some(tid) => Ok(Some(self.get_task(&tid)?)),
            None => Ok(None),
        }
    }

    /// Recovers tasks left in `running` state across an unexpected app restart:
    /// marks `interrupted = 1`, records checkpoint metadata, and returns them to `queued`
    /// while preserving their budget reservations. Also reconciles any terminal tasks
    /// that still carry a `reserved` budget state.
    pub fn recover_interrupted_tasks(&self) -> AppResult<StartupRecoveryReport> {
        let now = now_iso8601();
        let mut recovered_task_ids = Vec::new();
        let mut reconciled_budget_task_ids = Vec::new();

        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let running_rows: Vec<(String, String, i32)> = {
            let mut stmt = tx.prepare(
                "SELECT id, stage, progress FROM tasks WHERE status = 'running' ORDER BY queue_seq ASC",
            )?;
            let mapped = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
            let mut rows = Vec::new();
            for r in mapped {
                rows.push(r?);
            }
            rows
        };

        for (tid, stage, progress) in running_rows {
            let ckpt = serde_json::json!({
                "recoveredAt": now,
                "reason": "app_restart",
                "previousStage": stage,
                "previousProgress": progress,
            });
            tx.execute(
                "UPDATE tasks
                 SET status = 'queued',
                     interrupted = 1,
                     error_code = 'INTERRUPTED',
                     error_message = '应用重启，已标记中断并从检查点重新入队',
                     checkpoint_json = ?1,
                     updated_at = ?2
                 WHERE id = ?3",
                params![serde_json::to_string(&ckpt)?, now, tid],
            )?;
            recovered_task_ids.push(tid);
        }

        // Reconcile orphaned budget reservations on already-terminal tasks.
        let orphaned_rows: Vec<(String, String)> = {
            let mut stmt = tx.prepare(
                "SELECT id, status FROM tasks
                 WHERE budget_state = 'reserved'
                   AND status IN ('completed', 'failed', 'cancelled')",
            )?;
            let mapped = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
            let mut rows = Vec::new();
            for r in mapped {
                rows.push(r?);
            }
            rows
        };

        for (tid, status_str) in orphaned_rows {
            if let Ok(st) = TaskStatus::from_str(&status_str) {
                if settle_or_release_budget_in_tx(&tx, &tid, st, None, &now)? {
                    reconciled_budget_task_ids.push(tid);
                }
            }
        }

        tx.commit()?;
        Ok(StartupRecoveryReport {
            recovered_task_ids,
            reconciled_budget_task_ids,
        })
    }

    /// Idempotently settles a task's reserved budget (used on completion). Returns `true` if state changed.
    pub fn settle_task_budget(
        &self,
        task_id: &str,
        actual_cost_override: Option<f64>,
    ) -> AppResult<bool> {
        let now = now_iso8601();
        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = settle_or_release_budget_in_tx(
            &tx,
            task_id,
            TaskStatus::Completed,
            actual_cost_override,
            &now,
        )?;
        tx.commit()?;
        Ok(changed)
    }

    /// Idempotently releases a task's reserved budget (used on failure/cancellation). Returns `true` if state changed.
    pub fn release_task_budget(
        &self,
        task_id: &str,
        incurred_cost_override: Option<f64>,
    ) -> AppResult<bool> {
        let now = now_iso8601();
        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = settle_or_release_budget_in_tx(
            &tx,
            task_id,
            TaskStatus::Cancelled,
            incurred_cost_override,
            &now,
        )?;
        tx.commit()?;
        Ok(changed)
    }

    /// Returns the authoritative budget snapshot for `project_id` (used, reserved, available, limits).
    pub fn get_budget_state(&self, project_id: &str) -> AppResult<BudgetState> {
        let proj = self.get_project(project_id)?;
        let settings = self.get_settings().unwrap_or_default();
        let conn = self.db.lock()?;
        let (reserved, active_count): (f64, i64) = conn.query_row(
            "SELECT COALESCE(SUM(reserved_budget), 0.0), COUNT(*)
             FROM tasks
             WHERE project_id = ?1
               AND budget_state = 'reserved'
               AND status IN ('queued', 'running', 'paused')",
            params![project_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let effective_limit = if settings.episode_budget_limit > 0.0 {
            proj.budget_limit.min(settings.episode_budget_limit)
        } else {
            proj.budget_limit
        };
        let available = (effective_limit - (proj.budget_used + reserved)).max(0.0);
        Ok(BudgetState {
            project_id: proj.id,
            budget_limit: effective_limit,
            budget_used: proj.budget_used,
            budget_reserved: reserved,
            budget_available: available,
            episode_budget_limit: settings.episode_budget_limit,
            monthly_budget_limit: settings.monthly_budget_limit,
            cloud_api_enabled: settings.cloud_api_enabled,
            active_reserved_task_count: active_count as usize,
        })
    }

    /// Aggregates real monthly cloud budget usage & reservations across all SQLite tasks
    /// (current `YYYY-MM` prefix in `created_at` / `updated_at`). No hardcoded placeholder numbers.
    pub fn get_budget_summary(&self) -> AppResult<crate::models::BudgetSummary> {
        let settings = self.get_settings().unwrap_or_default();
        let now = now_iso8601();
        let month = now.chars().take(7).collect::<String>(); // YYYY-MM
        let like_pattern = format!("{month}-%");

        let conn = self.db.lock()?;
        let (monthly_used, settled_count): (f64, i64) = conn.query_row(
            "SELECT COALESCE(SUM(actual_cost), 0.0),
                    COALESCE(SUM(CASE WHEN actual_cost > 0.0 OR budget_state = 'settled' THEN 1 ELSE 0 END), 0)
             FROM tasks
             WHERE (finished_at LIKE ?1 OR (finished_at IS NULL AND created_at LIKE ?1))",
            params![like_pattern],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;

        let (monthly_reserved, active_reserved_count): (f64, i64) = conn.query_row(
            "SELECT COALESCE(SUM(reserved_budget), 0.0), COUNT(*)
             FROM tasks
             WHERE budget_state = 'reserved'
               AND status IN ('queued', 'running', 'paused')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;

        let monthly_remaining =
            (settings.monthly_budget_limit - (monthly_used + monthly_reserved)).max(0.0);

        Ok(crate::models::BudgetSummary {
            month,
            currency: "USD".to_string(),
            currency_note: "估算美元（USD），基于本地 SQLite 任务实际成本与预留额汇总".to_string(),
            episode_budget_limit: settings.episode_budget_limit,
            monthly_budget_limit: settings.monthly_budget_limit,
            monthly_used: (monthly_used * 10_000.0).round() / 10_000.0,
            monthly_reserved: (monthly_reserved * 10_000.0).round() / 10_000.0,
            monthly_remaining: (monthly_remaining * 10_000.0).round() / 10_000.0,
            active_reserved_task_count: active_reserved_count as usize,
            settled_task_count: settled_count as usize,
            cloud_api_enabled: settings.cloud_api_enabled,
        })
    }

    // -----------------------------------------------------------------------
    // External CLI Agents (Codex / AGY) — NO tokens stored
    // -----------------------------------------------------------------------

    pub fn list_external_agents_raw(
        &self,
    ) -> AppResult<Vec<crate::external_agents::ExternalAgentRecord>> {
        let conn = self.db.lock()?;
        let mut stmt = conn.prepare(
            "SELECT id, enabled, executable_path, home_dir, model, extra_args_json,
                    detected_version, login_status, login_identity, last_checked_at,
                    last_message, updated_at
             FROM external_agents
             ORDER BY CASE id WHEN 'codex' THEN 0 WHEN 'agy' THEN 1 ELSE 2 END, id ASC",
        )?;
        let mut items = Vec::new();
        for row in stmt.query_map([], map_external_agent)? {
            items.push(row??);
        }
        Ok(items)
    }

    pub fn get_external_agent_raw(
        &self,
        agent_id: &str,
    ) -> AppResult<crate::external_agents::ExternalAgentRecord> {
        let conn = self.db.lock()?;
        conn.query_row(
            "SELECT id, enabled, executable_path, home_dir, model, extra_args_json,
                    detected_version, login_status, login_identity, last_checked_at,
                    last_message, updated_at
             FROM external_agents WHERE id = ?1",
            params![agent_id],
            map_external_agent,
        )
        .optional()?
        .transpose()?
        .ok_or_else(|| AppError::not_found("external_agent", agent_id))
    }

    pub fn update_external_agent_raw(
        &self,
        record: &crate::external_agents::ExternalAgentRecord,
    ) -> AppResult<crate::external_agents::ExternalAgentRecord> {
        let extra_json = serde_json::to_string(&record.extra_args)?;
        let now = now_iso8601();
        {
            let conn = self.db.lock()?;
            conn.execute(
                "INSERT INTO external_agents
                 (id, enabled, executable_path, home_dir, model, extra_args_json,
                  detected_version, login_status, login_identity, last_checked_at,
                  last_message, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                 ON CONFLICT(id) DO UPDATE SET
                   enabled = excluded.enabled,
                   executable_path = excluded.executable_path,
                   home_dir = excluded.home_dir,
                   model = excluded.model,
                   extra_args_json = excluded.extra_args_json,
                   updated_at = excluded.updated_at",
                params![
                    record.id,
                    if record.enabled { 1_i32 } else { 0_i32 },
                    record.executable_path,
                    record.home_dir,
                    record.model,
                    extra_json,
                    record.detected_version,
                    record.login_status,
                    record.login_identity,
                    record.last_checked_at,
                    record.last_message,
                    now,
                ],
            )?;
        }
        self.get_external_agent_raw(&record.id)
    }

    pub fn save_external_agent_check_result(
        &self,
        agent_id: &str,
        detected_version: Option<&str>,
        login_status: &str,
        login_identity: Option<&str>,
        checked_at: &str,
        last_message: Option<&str>,
    ) -> AppResult<crate::external_agents::ExternalAgentRecord> {
        let now = now_iso8601();
        {
            let conn = self.db.lock()?;
            conn.execute(
                "UPDATE external_agents
                 SET detected_version = ?1,
                     login_status = ?2,
                     login_identity = ?3,
                     last_checked_at = ?4,
                     last_message = ?5,
                     updated_at = ?6
                 WHERE id = ?7",
                params![
                    detected_version,
                    login_status,
                    login_identity,
                    checked_at,
                    last_message,
                    now,
                    agent_id,
                ],
            )?;
        }
        self.get_external_agent_raw(agent_id)
    }

    /// Returns the current single-slot scheduler queue summary.
    pub fn get_queue_state(
        &self,
        max_concurrency: usize,
        queue_limit: usize,
    ) -> AppResult<QueueState> {
        let conn = self.db.lock()?;
        let running_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tasks WHERE status = 'running'",
            [],
            |row| row.get(0),
        )?;
        let queued_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tasks WHERE status = 'queued'",
            [],
            |row| row.get(0),
        )?;
        let paused_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM tasks WHERE status = 'paused'",
            [],
            |row| row.get(0),
        )?;
        let running_task_id: Option<String> = conn
            .query_row(
                "SELECT id FROM tasks WHERE status = 'running' ORDER BY priority DESC, queue_seq ASC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        Ok(QueueState {
            max_concurrency: max_concurrency.max(1),
            queue_limit,
            running_count: running_count as usize,
            queued_count: queued_count as usize,
            paused_count: paused_count as usize,
            running_task_id,
        })
    }

    // -----------------------------------------------------------------------
    // Exports (Records & Python Sidecar Result Callback)
    // -----------------------------------------------------------------------

    pub fn list_exports(&self, project_id: Option<&str>) -> AppResult<Vec<ExportRecord>> {
        let conn = self.db.lock()?;
        let mut items = Vec::new();
        if let Some(pid) = project_id {
            let sql = format!(
                "SELECT {EXPORT_SELECT_COLS} FROM exports WHERE project_id = ?1 ORDER BY created_at DESC"
            );
            let mut stmt = conn.prepare(&sql)?;
            for row in stmt.query_map(params![pid], map_export)? {
                items.push(row??);
            }
        } else {
            let sql = format!(
                "SELECT {EXPORT_SELECT_COLS} FROM exports ORDER BY created_at DESC"
            );
            let mut stmt = conn.prepare(&sql)?;
            for row in stmt.query_map([], map_export)? {
                items.push(row??);
            }
        }
        Ok(items)
    }

    pub fn get_export(&self, export_id: &str) -> AppResult<ExportRecord> {
        let conn = self.db.lock()?;
        let sql = format!("SELECT {EXPORT_SELECT_COLS} FROM exports WHERE id = ?1");
        conn.query_row(&sql, params![export_id], map_export)
            .optional()?
            .transpose()?
            .ok_or_else(|| AppError::not_found("export", export_id))
    }

    /// Updates publish/cover metadata (title, tags, cover_path, AI disclosure, publish_status) on an export record.
    pub fn update_export_metadata(
        &self,
        input: UpdateExportMetadataInput,
    ) -> AppResult<ExportRecord> {
        let existing = self.get_export(&input.export_id)?;
        let title = input.title.unwrap_or(existing.title);
        let tags = input.tags.unwrap_or(existing.tags);
        let tags_json = serde_json::to_string(&tags)?;
        let cover_path = input.cover_path.unwrap_or(existing.cover_path);
        let ai_disclosure = input.ai_disclosure.unwrap_or(existing.ai_disclosure);
        let ai_disclosure_text = input
            .ai_disclosure_text
            .unwrap_or(existing.ai_disclosure_text);
        let publish_status = input.publish_status.unwrap_or(existing.publish_status);
        let merged_meta = merge_json_objects(
            existing.metadata,
            serde_json::json!({
                "title": title,
                "tags": tags,
                "coverPath": cover_path,
                "aiDisclosure": ai_disclosure,
                "aiDisclosureText": ai_disclosure_text,
                "publishStatus": publish_status.as_str(),
            }),
        );
        let meta_json = serde_json::to_string(&merged_meta)?;

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE exports
             SET title = ?1, tags_json = ?2, cover_path = ?3, ai_disclosure = ?4, ai_disclosure_text = ?5, publish_status = ?6, metadata_json = ?7
             WHERE id = ?8",
            params![
                title,
                tags_json,
                cover_path,
                if ai_disclosure { 1_i32 } else { 0_i32 },
                ai_disclosure_text,
                publish_status.as_str(),
                meta_json,
                input.export_id
            ],
        )?;
        drop(conn);

        self.get_export(&input.export_id)
    }

    /// Updates an export record with rendered artifact paths & metadata reported by Python sidecar.
    /// Strictly validates allowed terminal status values, task ownership, and artifact existence (RV-01/RV-02).
    pub fn apply_export_result(
        &self,
        export_id: &str,
        cb: ExportResultCallback,
    ) -> AppResult<ExportRecord> {
        let existing = self.get_export(export_id)?;
        let status = validate_export_result_status(&cb.status)?;

        // Verify export's material (when still present) belongs to the same project.
        let mat_opt = if let Some(ref mid) = existing.material_id {
            let mat = self.get_material(mid)?;
            if mat.project_id != existing.project_id {
                return Err(AppError::validation(
                    "Export material does not belong to export project",
                ));
            }
            Some(mat)
        } else {
            None
        };

        // Verify task ownership if export or callback references a task.
        if let Some(ref cb_tid) = cb.task_id {
            if let Some(ref bound_tid) = existing.task_id {
                if bound_tid != cb_tid {
                    return Err(AppError::validation(format!(
                        "Export '{export_id}' belongs to task '{bound_tid}', not '{cb_tid}'"
                    )));
                }
            }
            let task = self.get_task(cb_tid)?;
            if task.project_id != existing.project_id {
                return Err(AppError::validation(
                    "Export callback task belongs to a different project",
                ));
            }
        }

        let package_path = cb.package_path.unwrap_or(existing.package_path);
        if status == "completed" {
            let pkg = std::path::Path::new(&package_path);
            if !pkg.exists() {
                return Err(AppError::validation(format!(
                    "Completed export package path does not exist: {package_path}"
                )));
            }
            if pkg.is_dir() && !pkg.join("video.mp4").is_file() {
                return Err(AppError::validation(format!(
                    "Completed export package directory is missing video.mp4: {package_path}"
                )));
            }
        }

        let merged_meta = match cb.metadata {
            Some(new_meta) => merge_json_objects(existing.metadata, new_meta),
            None => existing.metadata,
        };
        let meta_json = serde_json::to_string(&merged_meta)?;

        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE exports SET status = ?1, package_path = ?2, metadata_json = ?3, task_id = COALESCE(task_id, ?4) WHERE id = ?5",
            params![status, package_path, meta_json, cb.task_id, export_id],
        )?;
        if status == "completed" {
            let is_placeholder = merged_meta
                .get("isPlaceholder")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if !is_placeholder {
                if let Some(ref mat) = mat_opt {
                    if mat.role != MaterialRole::Reference {
                    let now = now_iso8601();
                    let _ = crate::creation_history::upsert_history_conn(
                        &conn,
                        crate::creation_history::UpsertHistoryArgs {
                            source_url: &mat.source_url,
                            file_path: mat.file_path.as_deref(),
                            title: &mat.title,
                            duration_sec: mat.duration_sec,
                            thumbnail: &mat.thumbnail,
                            raw_fingerprint: mat.raw_fingerprint.as_deref(),
                            published_fingerprint: mat
                                .published_fingerprint
                                .as_deref()
                                .or(mat.fingerprint.as_deref()),
                            project_id: Some(&existing.project_id),
                            episode_id: mat.episode_id.as_deref(),
                            material_id: Some(&mat.id),
                            used_at: &now,
                            status: "exported",
                            export_id: Some(export_id),
                            export_path: Some(&package_path),
                            increment_export: true,
                            notes: None,
                        },
                    );
                    }
                }
            }
        }
        drop(conn);

        self.get_export(export_id)
    }

    pub fn bind_export_task(&self, export_id: &str, task_id: &str) -> AppResult<()> {
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE exports SET task_id = ?1 WHERE id = ?2",
            params![task_id, export_id],
        )?;
        Ok(())
    }

    /// Creates a real (non-placeholder) queued export record bound to a task.
    #[allow(clippy::too_many_arguments)]
    pub fn create_export_record(
        &self,
        project_id: &str,
        material_id: &str,
        task_id: Option<&str>,
        package_dir: &str,
        publish_meta: Option<PublishMetadataInput>,
        metadata: serde_json::Value,
    ) -> AppResult<ExportRecord> {
        let material = self.ensure_material_is_source(material_id)?;
        if material.project_id != project_id {
            return Err(AppError::validation(
                "Material does not belong to the specified project",
            ));
        }
        let pm = publish_meta.unwrap_or(PublishMetadataInput {
            title: None,
            tags: None,
            cover_path: None,
            ai_disclosure: None,
            ai_disclosure_text: None,
            publish_status: None,
        });
        let title = pm
            .title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| material.title.clone());
        let tags = pm.tags.unwrap_or_default();
        let tags_json = serde_json::to_string(&tags)?;
        let cover_path = pm.cover_path.unwrap_or_else(|| material.thumbnail.clone());
        let ai_disclosure = pm.ai_disclosure.unwrap_or(true);
        let ai_disclosure_text = pm
            .ai_disclosure_text
            .unwrap_or_else(|| "本视频包含 AI 辅助生成的解说配音与文案".to_string());
        let publish_status = pm.publish_status.unwrap_or(PublishStatus::Ready);

        let id = format!("exp-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let now = now_iso8601();
        let merged_meta = merge_json_objects(
            metadata,
            serde_json::json!({
                "isPlaceholder": false,
                "rightsStatus": material.rights_status.as_str(),
                "title": title,
                "tags": tags,
                "coverPath": cover_path,
                "aiDisclosure": ai_disclosure,
                "aiDisclosureText": ai_disclosure_text,
                "publishStatus": publish_status.as_str(),
            }),
        );
        let meta_json = serde_json::to_string(&merged_meta)?;

        let conn = self.db.lock()?;
        let speed = merged_meta
            .get("speed")
            .and_then(|v| v.as_f64())
            .unwrap_or(1.0);
        let vertical = merged_meta
            .get("vertical")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let bgm_path = merged_meta
            .get("bgmPath")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .filter(|s| !s.is_empty());
        let bgm_volume = merged_meta
            .get("bgmVolume")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.15);
        let bgm_fade_sec = merged_meta
            .get("bgmFadeSec")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let bgm_approved = merged_meta
            .get("bgmApproved")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        conn.execute(
            "INSERT INTO exports
             (id, project_id, material_id, task_id, format, package_path, status, title, tags_json, cover_path, ai_disclosure, ai_disclosure_text, publish_status, speed, vertical, bgm_path, bgm_volume, bgm_fade_sec, bgm_approved, metadata_json, created_at)
             VALUES (?1, ?2, ?3, ?4, 'mp4+srt+meta', ?5, 'queued', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
            params![
                id,
                project_id,
                material_id,
                task_id,
                package_dir,
                title,
                tags_json,
                cover_path,
                if ai_disclosure { 1_i32 } else { 0_i32 },
                ai_disclosure_text,
                publish_status.as_str(),
                speed,
                if vertical { 1_i32 } else { 0_i32 },
                bgm_path,
                bgm_volume,
                bgm_fade_sec,
                if bgm_approved { 1_i32 } else { 0_i32 },
                meta_json,
                now
            ],
        )?;
        drop(conn);
        self.get_export(&id)
    }

    pub fn create_export_placeholder(
        &self,
        project_id: &str,
        material_id: &str,
        output_dir: Option<&str>,
    ) -> AppResult<ExportPlaceholderResult> {
        self.create_export_placeholder_with_meta(project_id, material_id, output_dir, None)
    }

    pub fn create_export_placeholder_with_meta(
        &self,
        project_id: &str,
        material_id: &str,
        output_dir: Option<&str>,
        publish_meta: Option<PublishMetadataInput>,
    ) -> AppResult<ExportPlaceholderResult> {
        let project = self.get_project(project_id)?;
        let material = self.ensure_material_is_source(material_id)?;
        if material.project_id != project.id {
            return Err(AppError::validation(
                "Material does not belong to the specified project",
            ));
        }

        let settings = self.get_settings()?;
        if settings.rights_gate_enabled
            && matches!(
                material.rights_status,
                RightsStatus::Unknown | RightsStatus::Restricted
            )
        {
            return Err(AppError::rights_blocked(format!(
                "Export blocked by rights gate: material '{}' has rights status '{}'",
                material.title,
                material.rights_status.as_str()
            )));
        }

        let summary = self.get_workbench_summary(material_id)?;
        let base_dir = output_dir
            .map(|s| s.to_string())
            .unwrap_or_else(|| settings.output_dir.clone());
        let safe_project = sanitize_filename(&project.name);
        let safe_material = sanitize_filename(&material.title);
        let package_dir = format!("{}/{}-{}", base_dir.trim_end_matches('/'), safe_project, safe_material);
        let planned_files = vec![
            format!("{package_dir}/video.mp4"),
            format!("{package_dir}/zh-Hans.srt"),
            format!("{package_dir}/meta.json"),
        ];

        let pm = publish_meta.unwrap_or(PublishMetadataInput {
            title: None,
            tags: None,
            cover_path: None,
            ai_disclosure: None,
            ai_disclosure_text: None,
            publish_status: None,
        });
        let title = pm
            .title
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| material.title.clone());
        let tags = pm.tags.unwrap_or_default();
        let tags_json = serde_json::to_string(&tags)?;
        let cover_path = pm.cover_path.unwrap_or_else(|| material.thumbnail.clone());
        let ai_disclosure = pm.ai_disclosure.unwrap_or(true);
        let ai_disclosure_text = pm
            .ai_disclosure_text
            .unwrap_or_else(|| "本视频包含 AI 辅助生成的解说配音与文案".to_string());
        let publish_status = pm.publish_status.unwrap_or(PublishStatus::Ready);

        let id = format!("exp-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let now = now_iso8601();
        let meta = serde_json::json!({
            "isPlaceholder": true,
            "originalDurationSec": summary.original_duration_sec,
            "keptDurationSec": summary.kept_duration_sec,
            "deletedDurationSec": summary.deleted_duration_sec,
            "rightsStatus": material.rights_status.as_str(),
            "plannedFiles": planned_files,
            "title": title,
            "tags": tags,
            "coverPath": cover_path,
            "aiDisclosure": ai_disclosure,
            "aiDisclosureText": ai_disclosure_text,
            "publishStatus": publish_status.as_str(),
        });
        let meta_json = serde_json::to_string(&meta)?;

        let conn = self.db.lock()?;
        conn.execute(
            "INSERT INTO exports
             (id, project_id, material_id, format, package_path, status, title, tags_json, cover_path, ai_disclosure, ai_disclosure_text, publish_status, metadata_json, created_at)
             VALUES (?1, ?2, ?3, 'mp4+srt+meta', ?4, 'placeholder_queued', ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
            params![
                id,
                project_id,
                material_id,
                package_dir,
                title,
                tags_json,
                cover_path,
                if ai_disclosure { 1_i32 } else { 0_i32 },
                ai_disclosure_text,
                publish_status.as_str(),
                meta_json,
                now
            ],
        )?;
        drop(conn);

        let export = ExportRecord {
            id,
            project_id: project_id.to_string(),
            material_id: Some(material_id.to_string()),
            task_id: None,
            format: "mp4+srt+meta".to_string(),
            package_path: package_dir,
            status: "placeholder_queued".to_string(),
            title,
            tags,
            cover_path,
            ai_disclosure,
            ai_disclosure_text,
            publish_status,
            speed: 1.0,
            vertical: false,
            bgm_path: None,
            bgm_volume: 0.15,
            bgm_fade_sec: 0.0,
            bgm_approved: false,
            metadata: meta,
            created_at: now,
        };

        Ok(ExportPlaceholderResult {
            export,
            planned_files,
            original_duration_sec: summary.original_duration_sec,
            kept_duration_sec: summary.kept_duration_sec,
            is_placeholder: true,
            note: "当前为导出记录占位接口，实际 FFmpeg 渲染与封装由 Python sidecar 执行完成后回调写入。".to_string(),
        })
    }

    // -----------------------------------------------------------------------
    // Style Profiles (NEW-03 & docs/04 draft -> manual review -> publish)
    // -----------------------------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    pub fn save_style_profile(
        &self,
        project_id: &str,
        scores: serde_json::Value,
        features: serde_json::Value,
        confidence: f64,
        engine: &str,
        notes: Vec<String>,
        fallback_codes: Vec<String>,
        source_videos: Vec<String>,
    ) -> AppResult<StyleProfile> {
        let _ = self.get_project(project_id)?;
        let id = format!("style-{}", &Uuid::new_v4().simple().to_string()[..8]);
        let now = now_iso8601();
        let scores_json = serde_json::to_string(&scores)?;
        let features_json = serde_json::to_string(&features)?;
        let notes_json = serde_json::to_string(&notes)?;
        let fallback_json = serde_json::to_string(&fallback_codes)?;
        let source_json = serde_json::to_string(&source_videos)?;
        let sample_count = features
            .get("styleDimensions")
            .and_then(|d| d.get("sampleCount"))
            .and_then(|v| v.as_i64())
            .filter(|c| *c > 0)
            .unwrap_or(source_videos.len() as i64);
        let manual_scores = StyleManualScores::default();
        let manual_scores_json = serde_json::to_string(&manual_scores)?;

        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let max_ver: i64 = tx.query_row(
            "SELECT COALESCE(MAX(version), 0) FROM style_profiles WHERE project_id = ?1",
            params![project_id],
            |row| row.get(0),
        )?;
        let next_ver = max_ver + 1;

        // Auto-publish newly trained style profiles directly (no manual 5D review or draft queue).
        // Archive all previous profiles for this project so at most one active profile exists.
        tx.execute(
            "UPDATE style_profiles SET status = 'archived'
             WHERE project_id = ?1 AND status != 'archived'",
            params![project_id],
        )?;
        tx.execute(
            "INSERT INTO style_profiles
             (id, project_id, version, scores_json, features_json, confidence, engine, notes_json, fallback_codes_json, source_videos_json, created_at,
              status, manual_scores_json, reviewer, review_notes, reviewed_at, published_at, sample_count)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11,
                     'published', ?12, '', '', NULL, ?11, ?13)",
            params![
                id,
                project_id,
                next_ver,
                scores_json,
                features_json,
                confidence,
                engine,
                notes_json,
                fallback_json,
                source_json,
                now,
                manual_scores_json,
                sample_count,
            ],
        )?;
        tx.execute(
            "UPDATE projects SET style_version = ?1, updated_at = ?2 WHERE id = ?3",
            params![next_ver, now, project_id],
        )?;
        tx.commit()?;
        drop(conn);

        let publish_eligibility = evaluate_style_publish_eligibility(
            &manual_scores,
            &features,
            sample_count,
            source_videos.len(),
        );

        Ok(StyleProfile {
            id,
            project_id: project_id.to_string(),
            version: next_ver,
            status: StyleProfileStatus::Published,
            scores,
            manual_scores,
            reviewer: String::new(),
            review_notes: String::new(),
            reviewed_at: None,
            published_at: Some(now.clone()),
            sample_count,
            features,
            confidence,
            engine: engine.to_string(),
            notes,
            fallback_codes,
            source_videos,
            publish_eligibility,
            created_at: now,
        })
    }

    pub fn get_style_profile(&self, profile_id: &str) -> AppResult<StyleProfile> {
        let conn = self.db.lock()?;
        let sql = format!("SELECT {STYLE_PROFILE_SELECT_COLS} FROM style_profiles WHERE id = ?1");
        conn.query_row(&sql, params![profile_id], map_style_profile)
            .optional()?
            .ok_or_else(|| AppError::not_found("style_profile", profile_id))
    }

    pub fn save_style_profile_scores(
        &self,
        profile_id: &str,
        scores: StyleManualScores,
        reviewer: Option<&str>,
        notes: Option<&str>,
    ) -> AppResult<StyleProfile> {
        let existing = self.get_style_profile(profile_id)?;
        for (label, val) in [
            ("节奏", scores.pacing),
            ("口播", scores.narration),
            ("字幕", scores.subtitle),
            ("封面", scores.cover),
            ("剪辑习惯", scores.editing),
        ] {
            if let Some(v) = val {
                if !v.is_finite() || !(1.0..=5.0).contains(&v) {
                    return Err(AppError::validation(format!(
                        "维度「{label}」评分必须为 1–5 之间的数值（当前 {v}）"
                    )));
                }
            }
        }
        let manual_scores_json = serde_json::to_string(&scores)?;
        let reviewer_val = reviewer
            .map(str::trim)
            .unwrap_or(&existing.reviewer)
            .to_string();
        let notes_val = notes
            .map(str::trim)
            .unwrap_or(&existing.review_notes)
            .to_string();
        let now = now_iso8601();
        {
            let conn = self.db.lock()?;
            conn.execute(
                "UPDATE style_profiles
                 SET manual_scores_json = ?1,
                     reviewer = ?2,
                     review_notes = ?3,
                     reviewed_at = ?4
                 WHERE id = ?5",
                params![manual_scores_json, reviewer_val, notes_val, now, profile_id],
            )?;
        }
        self.get_style_profile(profile_id)
    }

    /// Idempotently ensures each project has no lingering `draft` style profiles and at most
    /// one `published` profile (promoting the latest version and archiving the rest).
    pub fn normalize_style_profiles_idempotent(&self) -> AppResult<usize> {
        let mut conn = self.db.lock()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let promoted = tx.execute(
            "UPDATE style_profiles
             SET status = 'published',
                 published_at = COALESCE(NULLIF(published_at, ''), created_at)
             WHERE status != 'published'
               AND NOT EXISTS (
                   SELECT 1
                   FROM style_profiles sp2
                   WHERE sp2.project_id = style_profiles.project_id
                     AND (
                         sp2.version > style_profiles.version
                         OR (sp2.version = style_profiles.version AND sp2.id > style_profiles.id)
                     )
               )",
            [],
        )?;
        let archived = tx.execute(
            "UPDATE style_profiles
             SET status = 'archived'
             WHERE status != 'archived'
               AND EXISTS (
                   SELECT 1
                   FROM style_profiles sp2
                   WHERE sp2.project_id = style_profiles.project_id
                     AND (
                         sp2.version > style_profiles.version
                         OR (sp2.version = style_profiles.version AND sp2.id > style_profiles.id)
                     )
               )",
            [],
        )?;
        let synced = tx.execute(
            "UPDATE projects
             SET style_version = COALESCE(
                 (
                     SELECT sp.version
                     FROM style_profiles sp
                     WHERE sp.project_id = projects.id
                       AND sp.status = 'published'
                     ORDER BY sp.version DESC
                     LIMIT 1
                 ),
                 0
             )
             WHERE EXISTS (
                 SELECT 1 FROM style_profiles sp WHERE sp.project_id = projects.id
             )
             AND style_version != COALESCE(
                 (
                     SELECT sp.version
                     FROM style_profiles sp
                     WHERE sp.project_id = projects.id
                       AND sp.status = 'published'
                     ORDER BY sp.version DESC
                     LIMIT 1
                 ),
                 0
             )",
            [],
        )?;
        tx.commit()?;
        Ok(promoted + archived + synced)
    }

    pub fn publish_style_profile(&self, profile_id: &str) -> AppResult<StyleProfile> {
        let profile = self.get_style_profile(profile_id)?;
        let now = now_iso8601();
        {
            let mut conn = self.db.lock()?;
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute(
                "UPDATE style_profiles SET status = 'archived'
                 WHERE project_id = ?1 AND status != 'archived' AND id != ?2",
                params![profile.project_id, profile.id],
            )?;
            tx.execute(
                "UPDATE style_profiles SET status = 'published', published_at = COALESCE(NULLIF(published_at, ''), ?1) WHERE id = ?2",
                params![now, profile.id],
            )?;
            tx.execute(
                "UPDATE projects SET style_version = ?1, updated_at = ?2 WHERE id = ?3",
                params![profile.version, now, profile.project_id],
            )?;
            tx.commit()?;
        }
        self.get_style_profile(profile_id)
    }

    pub fn archive_style_profile(&self, profile_id: &str) -> AppResult<StyleProfile> {
        let profile = self.get_style_profile(profile_id)?;
        let now = now_iso8601();
        {
            let mut conn = self.db.lock()?;
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute(
                "UPDATE style_profiles SET status = 'archived' WHERE id = ?1",
                params![profile.id],
            )?;
            if profile.status == StyleProfileStatus::Published {
                let fallback_ver: i64 = tx
                    .query_row(
                        "SELECT COALESCE(MAX(version), 0) FROM style_profiles
                         WHERE project_id = ?1 AND status = 'published'",
                        params![profile.project_id],
                        |row| row.get(0),
                    )
                    .unwrap_or(0);
                tx.execute(
                    "UPDATE projects SET style_version = ?1, updated_at = ?2 WHERE id = ?3",
                    params![fallback_ver, now, profile.project_id],
                )?;
            }
            tx.commit()?;
        }
        self.get_style_profile(profile_id)
    }

    pub fn rollback_style_profile(&self, profile_id: &str) -> AppResult<StyleProfile> {
        let profile = self.get_style_profile(profile_id)?;
        let now = now_iso8601();
        {
            let mut conn = self.db.lock()?;
            let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute(
                "UPDATE style_profiles SET status = 'archived'
                 WHERE project_id = ?1 AND status != 'archived' AND id != ?2",
                params![profile.project_id, profile.id],
            )?;
            tx.execute(
                "UPDATE style_profiles SET status = 'published', published_at = COALESCE(NULLIF(published_at, ''), ?1)
                 WHERE id = ?2",
                params![now, profile.id],
            )?;
            tx.execute(
                "UPDATE projects SET style_version = ?1, updated_at = ?2 WHERE id = ?3",
                params![profile.version, now, profile.project_id],
            )?;
            tx.commit()?;
        }
        self.get_style_profile(profile_id)
    }

    pub fn list_style_profiles(&self, project_id: &str) -> AppResult<Vec<StyleProfile>> {
        let conn = self.db.lock()?;
        let sql = format!(
            "SELECT {STYLE_PROFILE_SELECT_COLS} FROM style_profiles WHERE project_id = ?1 ORDER BY version DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut items = Vec::new();
        for row in stmt.query_map(params![project_id], map_style_profile)? {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn list_all_style_profiles(&self) -> AppResult<Vec<StyleProfile>> {
        let conn = self.db.lock()?;
        let sql = format!(
            "SELECT {STYLE_PROFILE_SELECT_COLS} FROM style_profiles ORDER BY project_id ASC, version DESC"
        );
        let mut stmt = conn.prepare(&sql)?;
        let mut items = Vec::new();
        for row in stmt.query_map([], map_style_profile)? {
            items.push(row?);
        }
        Ok(items)
    }

    pub fn update_style_profile_source_videos(
        &self,
        profile_id: &str,
        source_videos: &[String],
    ) -> AppResult<()> {
        let json = serde_json::to_string(source_videos)
            .map_err(|e| AppError::internal(format!("Failed to serialize source_videos: {e}")))?;
        let count = source_videos.len() as i64;
        let conn = self.db.lock()?;
        conn.execute(
            "UPDATE style_profiles SET source_videos_json = ?1, sample_count = ?2 WHERE id = ?3",
            params![json, count, profile_id],
        )?;
        Ok(())
    }

    /// Removes any matching paths from `style_profiles.source_videos_json` (optionally scoped to `project_id`),
    /// returning how many profile rows were updated.
    pub fn remove_paths_from_style_profiles(
        &self,
        project_id: Option<&str>,
        paths_to_remove: &[String],
    ) -> AppResult<usize> {
        let targets: std::collections::HashSet<String> = paths_to_remove
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if targets.is_empty() {
            return Ok(0);
        }
        let target_canons: std::collections::HashSet<String> = targets
            .iter()
            .filter_map(|p| std::fs::canonicalize(p).ok().map(|c| c.display().to_string()))
            .collect();

        let profiles = match project_id {
            Some(pid) => self.list_style_profiles(pid)?,
            None => self.list_all_style_profiles()?,
        };
        let mut updated = 0usize;
        for prof in profiles {
            let filtered: Vec<String> = prof
                .source_videos
                .iter()
                .filter(|raw| {
                    let trimmed = raw.trim();
                    if targets.contains(trimmed) {
                        return false;
                    }
                    if let Ok(canon) = std::fs::canonicalize(trimmed) {
                        if target_canons.contains(&canon.display().to_string()) {
                            return false;
                        }
                    }
                    true
                })
                .cloned()
                .collect();
            if filtered.len() != prof.source_videos.len() {
                self.update_style_profile_source_videos(&prof.id, &filtered)?;
                updated += 1;
            }
        }
        Ok(updated)
    }

    pub fn is_file_path_referenced_by_any_style_profile(
        &self,
        file_path: &str,
    ) -> AppResult<bool> {
        let target = file_path.trim();
        let target_canon = std::fs::canonicalize(target)
            .ok()
            .map(|c| c.display().to_string());
        for prof in self.list_all_style_profiles()? {
            for raw in prof.source_videos {
                let trimmed = raw.trim();
                if trimmed == target {
                    return Ok(true);
                }
                if let Some(ref tc) = target_canon {
                    if let Ok(canon) = std::fs::canonicalize(trimmed) {
                        if &canon.display().to_string() == tc {
                            return Ok(true);
                        }
                    }
                }
            }
        }
        Ok(false)
    }

    pub fn get_latest_style_profile(&self, project_id: &str) -> AppResult<Option<StyleProfile>> {
        let conn = self.db.lock()?;
        let sql = format!(
            "SELECT {STYLE_PROFILE_SELECT_COLS} FROM style_profiles WHERE project_id = ?1 ORDER BY version DESC LIMIT 1"
        );
        let row = conn
            .query_row(&sql, params![project_id], map_style_profile)
            .optional()?;
        Ok(row)
    }

    /// Returns the active (latest `published`) style profile for a project.
    /// Drafts and archived versions are strictly excluded from generation injection (docs/04).
    pub fn get_latest_published_style_profile(
        &self,
        project_id: &str,
    ) -> AppResult<Option<StyleProfile>> {
        let conn = self.db.lock()?;
        let sql = format!(
            "SELECT {STYLE_PROFILE_SELECT_COLS} FROM style_profiles
             WHERE project_id = ?1 AND status = 'published'
             ORDER BY version DESC LIMIT 1"
        );
        let row = conn
            .query_row(&sql, params![project_id], map_style_profile)
            .optional()?;
        Ok(row)
    }

    // -----------------------------------------------------------------------
    // Cross-project Creation History (migration v13)
    // -----------------------------------------------------------------------

    pub fn set_hide_created_videos(&self, enabled: bool) -> AppResult<AppSettings> {
        let mut settings = self.get_settings()?;
        settings.hide_created_videos = enabled;
        self.update_settings(settings)
    }

    pub fn list_creation_history(
        &self,
        search: Option<&str>,
        status: Option<&str>,
        project_id: Option<&str>,
        limit: Option<u32>,
    ) -> AppResult<Vec<CreationHistoryRecord>> {
        let conn = self.db.lock()?;
        let effective_limit = limit.unwrap_or(200).clamp(1, 500) as i64;
        let search_like = search
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{s}%"));
        let status_filter = status
            .map(str::trim)
            .filter(|s| matches!(*s, "used" | "exported" | "discarded"));
        let proj_filter = project_id.map(str::trim).filter(|s| !s.is_empty());

        let mut stmt = conn.prepare(
            "SELECT h.id, h.source_kind, h.video_id, h.canonical_url, h.title, h.duration_sec,
                    h.thumbnail, h.raw_fingerprint, h.published_fingerprint,
                    h.first_project_id, fp.name,
                    h.last_project_id, lp.name,
                    h.last_episode_id, h.last_material_id,
                    h.first_used_at, h.last_used_at, h.export_count,
                    h.last_export_id, h.last_export_path, h.status, h.notes,
                    h.created_at, h.updated_at
             FROM creation_history h
             LEFT JOIN projects fp ON fp.id = h.first_project_id
             LEFT JOIN projects lp ON lp.id = h.last_project_id
             WHERE (?1 IS NULL OR h.status = ?1)
               AND (?2 IS NULL OR h.last_project_id = ?2 OR h.first_project_id = ?2)
               AND (?3 IS NULL OR h.title LIKE ?3 OR h.canonical_url LIKE ?3 OR COALESCE(h.video_id, '') LIKE ?3 OR COALESCE(h.last_export_path, '') LIKE ?3)
             ORDER BY h.last_used_at DESC, h.updated_at DESC
             LIMIT ?4",
        )?;
        let rows = stmt.query_map(
            params![status_filter, proj_filter, search_like, effective_limit],
            |row| {
                Ok(CreationHistoryRecord {
                    id: row.get(0)?,
                    source_kind: row.get(1)?,
                    video_id: row.get(2)?,
                    canonical_url: row.get(3)?,
                    title: row.get(4)?,
                    duration_sec: row.get(5)?,
                    thumbnail: row.get(6)?,
                    raw_fingerprint: row.get(7)?,
                    published_fingerprint: row.get(8)?,
                    first_project_id: row.get(9)?,
                    first_project_name: row.get(10)?,
                    last_project_id: row.get(11)?,
                    last_project_name: row.get(12)?,
                    last_episode_id: row.get(13)?,
                    last_material_id: row.get(14)?,
                    first_used_at: row.get(15)?,
                    last_used_at: row.get(16)?,
                    export_count: row.get(17)?,
                    last_export_id: row.get(18)?,
                    last_export_path: row.get(19)?,
                    status: row.get(20)?,
                    notes: row.get(21)?,
                    created_at: row.get(22)?,
                    updated_at: row.get(23)?,
                })
            },
        )?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn remove_creation_history(&self, id: &str) -> AppResult<()> {
        let trimmed = id.trim();
        if trimmed.is_empty() {
            return Err(AppError::validation("历史记录 ID 不能为空"));
        }
        let conn = self.db.lock()?;
        let affected = conn.execute("DELETE FROM creation_history WHERE id = ?1", params![trimmed])?;
        if affected == 0 {
            return Err(AppError::not_found("creation_history", trimmed));
        }
        Ok(())
    }

    pub fn find_creation_history_for_source(
        &self,
        source_url: &str,
        file_path: Option<&str>,
        published_fingerprint: Option<&str>,
    ) -> AppResult<Option<CreationHistoryMatch>> {
        let ident = crate::creation_history::normalize_source_identity(source_url, file_path);
        let conn = self.db.lock()?;

        let map_row = |row: &Row<'_>| -> rusqlite::Result<CreationHistoryMatch> {
            Ok(CreationHistoryMatch {
                history_id: row.get(0)?,
                source_kind: row.get(1)?,
                video_id: row.get(2)?,
                canonical_url: row.get(3)?,
                title: row.get(4)?,
                status: row.get(5)?,
                last_project_id: row.get(6)?,
                last_project_name: row.get(7)?,
                last_used_at: row.get(8)?,
                export_count: row.get(9)?,
                last_export_path: row.get(10)?,
            })
        };

        if let Some(ref vid) = ident.video_id {
            if let Some(hit) = conn
                .query_row(
                    "SELECT h.id, h.source_kind, h.video_id, h.canonical_url, h.title, h.status,
                            h.last_project_id, p.name, h.last_used_at, h.export_count, h.last_export_path
                     FROM creation_history h
                     LEFT JOIN projects p ON p.id = h.last_project_id
                     WHERE h.source_kind = ?1 AND h.video_id = ?2
                     LIMIT 1",
                    params![ident.source_kind, vid],
                    map_row,
                )
                .optional()?
            {
                return Ok(Some(hit));
            }
        }

        if !ident.canonical_url.trim().is_empty() {
            if let Some(hit) = conn
                .query_row(
                    "SELECT h.id, h.source_kind, h.video_id, h.canonical_url, h.title, h.status,
                            h.last_project_id, p.name, h.last_used_at, h.export_count, h.last_export_path
                     FROM creation_history h
                     LEFT JOIN projects p ON p.id = h.last_project_id
                     WHERE h.canonical_url = ?1
                     LIMIT 1",
                    params![ident.canonical_url],
                    map_row,
                )
                .optional()?
            {
                return Ok(Some(hit));
            }
        }

        if let Some(fp) = published_fingerprint.map(str::trim).filter(|s| !s.is_empty()) {
            if let Some(hit) = conn
                .query_row(
                    "SELECT h.id, h.source_kind, h.video_id, h.canonical_url, h.title, h.status,
                            h.last_project_id, p.name, h.last_used_at, h.export_count, h.last_export_path
                     FROM creation_history h
                     LEFT JOIN projects p ON p.id = h.last_project_id
                     WHERE h.published_fingerprint = ?1
                     LIMIT 1",
                    params![fp],
                    map_row,
                )
                .optional()?
            {
                return Ok(Some(hit));
            }
        }

        Ok(None)
    }

    pub fn find_creation_history_for_candidate(
        &self,
        candidate_id: &str,
        webpage_url: &str,
    ) -> AppResult<Option<CreationHistoryMatch>> {
        if let Some(hit) = self.find_creation_history_for_source(webpage_url, None, None)? {
            return Ok(Some(hit));
        }
        if crate::creation_history::is_valid_youtube_id(candidate_id) {
            let synth_url = format!("https://www.youtube.com/watch?v={candidate_id}");
            return self.find_creation_history_for_source(&synth_url, None, None);
        }
        Ok(None)
    }

    /// Returns global excluded YouTube 11-char video IDs and HTTPS canonical URLs for passing
    /// as `excludeIds` / `excludeUrls` to sidecar `ingest.search` and `ingest.findSimilar`.
    pub fn list_excluded_youtube_ids_and_urls(&self) -> AppResult<(Vec<String>, Vec<String>)> {
        let conn = self.db.lock()?;
        let mut stmt = conn.prepare(
            "SELECT video_id, canonical_url FROM creation_history
             ORDER BY last_used_at DESC",
        )?;
        let rows = stmt.query_map([], |row| {
            let vid: Option<String> = row.get(0)?;
            let url: String = row.get(1)?;
            Ok((vid, url))
        })?;
        let mut seen_ids = std::collections::HashSet::new();
        let mut ids = Vec::new();
        let mut seen_urls = std::collections::HashSet::new();
        let mut urls = Vec::new();
        for r in rows {
            let (vid, url) = r?;
            if let Some(v) = vid.map(|s| s.trim().to_string()) {
                if crate::creation_history::is_valid_youtube_id(&v) && seen_ids.insert(v.clone()) {
                    ids.push(v);
                }
            } else if url.starts_with("https://") && seen_urls.insert(url.clone()) {
                urls.push(url);
            }
        }
        Ok((ids, urls))
    }
}

fn merge_json_objects(
    base: serde_json::Value,
    patch: serde_json::Value,
) -> serde_json::Value {
    match (base, patch) {
        (serde_json::Value::Object(mut base_map), serde_json::Value::Object(patch_map)) => {
            for (k, v) in patch_map {
                base_map.insert(k, v);
            }
            serde_json::Value::Object(base_map)
        }
        (_, other) => other,
    }
}

fn sync_category_stats_conn(
    conn: &rusqlite::Connection,
    category_id: &str,
    now: &str,
    latest_hint: Option<&str>,
) -> AppResult<()> {
    let ep_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM episodes WHERE category_id = ?1",
        params![category_id],
        |row| row.get(0),
    )?;
    let pub_count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM episodes WHERE category_id = ?1 AND status = 'published'",
        params![category_id],
        |row| row.get(0),
    )?;
    let latest: String = match latest_hint {
        Some(h) => h.to_string(),
        None => conn
            .query_row(
                "SELECT number_label FROM episodes WHERE category_id = ?1 ORDER BY episode_number DESC, created_at DESC LIMIT 1",
                params![category_id],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or_else(|| "暂无".to_string()),
    };
    conn.execute(
        "UPDATE categories
         SET episode_count = ?1, published_count = ?2, latest_episode = ?3, updated_at = ?4
         WHERE id = ?5",
        params![ep_count, pub_count, latest, now, category_id],
    )?;
    Ok(())
}

fn map_export(row: &Row<'_>) -> rusqlite::Result<AppResult<ExportRecord>> {
    let tags_str: String = row.get(8)?;
    let ai_disclosure_int: i32 = row.get(10)?;
    let publish_status_str: String = row.get(12)?;
    let speed: f64 = row.get(13)?;
    let vertical_int: i32 = row.get(14)?;
    let bgm_path: Option<String> = row.get(15)?;
    let bgm_volume: f64 = row.get(16)?;
    let bgm_fade_sec: f64 = row.get(17)?;
    let bgm_approved_int: i32 = row.get(18)?;
    let meta_str: String = row.get(19)?;
    let tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();
    let publish_status = PublishStatus::from_str(&publish_status_str).unwrap_or(PublishStatus::Draft);
    let metadata = serde_json::from_str(&meta_str).unwrap_or_else(|_| serde_json::json!({}));
    Ok(Ok(ExportRecord {
        id: row.get(0)?,
        project_id: row.get(1)?,
        material_id: row.get(2)?,
        task_id: row.get(3)?,
        format: row.get(4)?,
        package_path: row.get(5)?,
        status: row.get(6)?,
        title: row.get(7)?,
        tags,
        cover_path: row.get(9)?,
        ai_disclosure: ai_disclosure_int != 0,
        ai_disclosure_text: row.get(11)?,
        publish_status,
        speed,
        vertical: vertical_int != 0,
        bgm_path,
        bgm_volume,
        bgm_fade_sec,
        bgm_approved: bgm_approved_int != 0,
        metadata,
        created_at: row.get(20)?,
    }))
}

fn map_style_profile(row: &Row<'_>) -> rusqlite::Result<StyleProfile> {
    let scores_str: String = row.get(3)?;
    let features_str: String = row.get(4)?;
    let notes_str: String = row.get(7)?;
    let fallback_str: String = row.get(8)?;
    let source_str: String = row.get(9)?;
    let status_str: String = row.get(11)?;
    let manual_scores_str: String = row.get(12)?;
    let reviewer: String = row.get(13)?;
    let review_notes: String = row.get(14)?;
    let reviewed_at: Option<String> = row.get(15)?;
    let published_at: Option<String> = row.get(16)?;
    let sample_count: i64 = row.get(17)?;
    let features: serde_json::Value =
        serde_json::from_str(&features_str).unwrap_or_else(|_| serde_json::json!({}));
    let manual_scores: StyleManualScores =
        serde_json::from_str(&manual_scores_str).unwrap_or_default();
    let source_videos: Vec<String> = serde_json::from_str(&source_str).unwrap_or_default();
    let publish_eligibility = evaluate_style_publish_eligibility(
        &manual_scores,
        &features,
        sample_count,
        source_videos.len(),
    );
    Ok(StyleProfile {
        id: row.get(0)?,
        project_id: row.get(1)?,
        version: row.get(2)?,
        status: StyleProfileStatus::from_str_lossy(&status_str),
        scores: serde_json::from_str(&scores_str).unwrap_or_else(|_| serde_json::json!({})),
        manual_scores,
        reviewer,
        review_notes,
        reviewed_at,
        published_at,
        sample_count,
        features,
        confidence: row.get(5)?,
        engine: row.get(6)?,
        notes: serde_json::from_str(&notes_str).unwrap_or_default(),
        fallback_codes: serde_json::from_str(&fallback_str).unwrap_or_default(),
        source_videos,
        publish_eligibility,
        created_at: row.get(10)?,
    })
}

fn map_batch_item(row: &Row<'_>) -> rusqlite::Result<BatchItem> {
    let stage_str: String = row.get(8)?;
    let status_str: String = row.get(9)?;
    let cache_hit_int: i32 = row.get(12)?;
    let req_script_int: i32 = row.get(16)?;
    Ok(BatchItem {
        id: row.get(0)?,
        batch_id: row.get(1)?,
        project_id: row.get(2)?,
        category_id: row.get(3)?,
        episode_id: row.get(4)?,
        episode_label: row.get(5)?,
        episode_title: row.get(6)?,
        material_id: row.get(7)?,
        current_stage: BatchStage::from_str_lossy(&stage_str),
        status: BatchItemStatus::from_str_lossy(&status_str),
        last_task_id: row.get(10)?,
        cache_key: row.get(11)?,
        cache_hit: cache_hit_int != 0,
        error_message: row.get(13)?,
        cut_approved_at: row.get(14)?,
        script_approved_at: row.get(15)?,
        requires_script_approval: req_script_int != 0,
        estimated_cost: row.get(17)?,
        created_at: row.get(18)?,
        updated_at: row.get(19)?,
    })
}

/// Deterministic 128-bit FNV-1a hex digest for cross-episode task cache keys (zero extra deps).
pub fn fnv1a_128_hex(input: &str) -> String {
    let mut h1: u64 = 0xcbf29ce484222325;
    let mut h2: u64 = 0xaf63dc4c8601ec8c;
    for b in input.as_bytes() {
        h1 ^= *b as u64;
        h1 = h1.wrapping_mul(0x100000001b3);
        h2 ^= (*b as u64).wrapping_add(0x9e3779b9);
        h2 = h2.wrapping_mul(0x100000001b3);
    }
    format!("{h1:016x}{h2:016x}")
}

/// Computes a deterministic cache key for a material-level task matching model, params, and fingerprint/path.
pub fn compute_material_cache_key(
    kind: TaskKind,
    model: &str,
    mat: &Material,
    params_sig: &str,
) -> String {
    let identity = mat
        .raw_fingerprint
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| mat.published_fingerprint.as_deref().filter(|s| !s.trim().is_empty()))
        .or_else(|| mat.fingerprint.as_deref().filter(|s| !s.trim().is_empty()))
        .or_else(|| mat.file_path.as_deref().filter(|s| !s.trim().is_empty()))
        .unwrap_or(&mat.id);
    fnv1a_128_hex(&format!(
        "v1|{}|{}|{}|{}",
        kind.as_str(),
        model.trim().to_ascii_lowercase(),
        identity.trim(),
        params_sig.trim()
    ))
}

// ---------------------------------------------------------------------------
// Helpers & Row mappers
// ---------------------------------------------------------------------------

pub fn intervals_overlap(a_in: f64, a_out: f64, b_in: f64, b_out: f64) -> bool {
    const EPS: f64 = 1e-6;
    a_in < b_out - EPS && b_in < a_out - EPS
}

pub fn build_workbench_summary(
    material_id: &str,
    material_duration_sec: f64,
    segments: Vec<WorkbenchSegment>,
) -> WorkbenchSummary {
    let mut sum_all_segments = 0.0;
    let mut kept_duration_sec = 0.0;
    let mut ai_suggested_delete_count = 0usize;
    let mut ai_suggested_saved_sec = 0.0;

    for seg in &segments {
        let active_dur = (seg.src_out_sec - seg.src_in_sec).max(0.0);
        let speed = if seg.speed.is_finite() && (0.5..=2.0).contains(&seg.speed) {
            seg.speed
        } else {
            1.0
        };
        sum_all_segments += (seg.end_sec - seg.start_sec).max(active_dur);
        if seg.is_kept && seg.status == SegmentStatus::Keep {
            kept_duration_sec += active_dur / speed;
        }
        if seg.ai_suggested_delete {
            ai_suggested_delete_count += 1;
            ai_suggested_saved_sec += seg.estimated_saved_sec;
        }
    }

    let original_duration_sec = if material_duration_sec > 0.0 {
        material_duration_sec
    } else {
        sum_all_segments
    };
    let deleted_duration_sec = (original_duration_sec - kept_duration_sec).max(0.0);

    WorkbenchSummary {
        material_id: material_id.to_string(),
        segments,
        original_duration_sec,
        kept_duration_sec,
        deleted_duration_sec,
        ai_suggested_delete_count,
        ai_suggested_saved_sec,
    }
}

pub fn build_edit_summary(
    material_id: &str,
    material_duration_sec: f64,
    segments: &[WorkbenchSegment],
) -> EditSummary {
    build_edit_summary_with_fidelity(material_id, material_duration_sec, segments, false)
}

pub fn build_edit_summary_with_fidelity(
    material_id: &str,
    material_duration_sec: f64,
    segments: &[WorkbenchSegment],
    full_fidelity: bool,
) -> EditSummary {
    if full_fidelity {
        let sum_all: f64 = segments
            .iter()
            .map(|seg| (seg.end_sec - seg.start_sec).max((seg.src_out_sec - seg.src_in_sec).max(0.0)))
            .sum();
        let original_duration_sec = if material_duration_sec > 0.0 {
            material_duration_sec
        } else {
            sum_all
        };
        return EditSummary {
            material_id: material_id.to_string(),
            original_duration_sec,
            edited_duration_sec: original_duration_sec,
            deleted_duration_sec: 0.0,
            total_segment_count: segments.len(),
            kept_segment_count: segments.len().max(1),
            deleted_segment_count: 0,
            compression_ratio: 0.0,
            retention_ratio: if original_duration_sec > 0.0 { 1.0 } else { 0.0 },
        };
    }
    let mut sum_all = 0.0;
    let mut edited_duration_sec = 0.0;
    let mut kept_segment_count = 0usize;
    let mut deleted_segment_count = 0usize;

    for seg in segments {
        let active_dur = (seg.src_out_sec - seg.src_in_sec).max(0.0);
        let speed = if seg.speed.is_finite() && (0.5..=2.0).contains(&seg.speed) {
            seg.speed
        } else {
            1.0
        };
        sum_all += (seg.end_sec - seg.start_sec).max(active_dur);
        if seg.is_kept && seg.status == SegmentStatus::Keep {
            kept_segment_count += 1;
            edited_duration_sec += active_dur / speed;
        } else {
            deleted_segment_count += 1;
        }
    }

    let original_duration_sec = if material_duration_sec > 0.0 {
        material_duration_sec
    } else {
        sum_all
    };
    let deleted_duration_sec = (original_duration_sec - edited_duration_sec).max(0.0);
    let compression_ratio = if original_duration_sec > 0.0 {
        ((deleted_duration_sec / original_duration_sec) * 10_000.0).round() / 10_000.0
    } else {
        0.0
    };
    let retention_ratio = if original_duration_sec > 0.0 {
        ((edited_duration_sec / original_duration_sec) * 10_000.0).round() / 10_000.0
    } else {
        0.0
    };

    EditSummary {
        material_id: material_id.to_string(),
        original_duration_sec,
        edited_duration_sec,
        deleted_duration_sec,
        total_segment_count: segments.len(),
        kept_segment_count,
        deleted_segment_count,
        compression_ratio,
        retention_ratio,
    }
}

fn sanitize_filename(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_whitespace() => '-',
            other => other,
        })
        .collect();
    if cleaned.is_empty() {
        "untitled".to_string()
    } else {
        cleaned
    }
}

fn map_project(row: &Row<'_>) -> rusqlite::Result<Project> {
    let is_fav: i32 = row.get(4)?;
    Ok(Project {
        id: row.get(0)?,
        name: row.get(1)?,
        group_name: row.get(2)?,
        avatar: row.get(3)?,
        is_favorite: is_fav != 0,
        budget_used: row.get(5)?,
        budget_limit: row.get(6)?,
        style_version: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

fn map_category(row: &Row<'_>) -> rusqlite::Result<Category> {
    Ok(Category {
        id: row.get(0)?,
        project_id: row.get(1)?,
        name: row.get(2)?,
        subtitle: row.get(3)?,
        cover: row.get(4)?,
        style_version: row.get(5)?,
        episode_count: row.get(6)?,
        published_count: row.get(7)?,
        exported_count: row.get(8)?,
        material_count: row.get(9)?,
        latest_episode: row.get(10)?,
        latest_updated_at: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

fn map_episode(row: &Row<'_>) -> rusqlite::Result<AppResult<Episode>> {
    let status_str: String = row.get(7)?;
    let spark_str: String = row.get(12)?;
    let tags_str: String = row.get(17)?;
    let ai_disc_int: i32 = row.get(18)?;
    let pub_status_str: String = row.get(20)?;

    let status = match EpisodeStatus::from_str(&status_str) {
        Ok(s) => s,
        Err(e) => return Ok(Err(e)),
    };
    let publish_status =
        PublishStatus::from_str(&pub_status_str).unwrap_or(PublishStatus::Draft);
    let sparkline: Vec<i32> = serde_json::from_str(&spark_str).unwrap_or_default();
    let publish_tags: Vec<String> = serde_json::from_str(&tags_str).unwrap_or_default();

    Ok(Ok(Episode {
        id: row.get(0)?,
        project_id: row.get(1)?,
        category_id: row.get(2)?,
        episode_number: row.get(3)?,
        number_label: row.get(4)?,
        title: row.get(5)?,
        description: row.get(6)?,
        status,
        duration: row.get(8)?,
        published_at: row.get(9)?,
        metric_label: row.get(10)?,
        metric_trend: row.get(11)?,
        sparkline,
        thumbnail: row.get(13)?,
        material_id: row.get(14)?,
        cover_path: row.get(15)?,
        publish_title: row.get(16)?,
        publish_tags,
        ai_disclosure: ai_disc_int != 0,
        ai_disclosure_text: row.get(19)?,
        publish_status,
        created_at: row.get(21)?,
        updated_at: row.get(22)?,
    }))
}

fn infer_material_role(source_url: &str, file_path: Option<&str>) -> MaterialRole {
    let url = source_url.trim();
    let lower_url = url.to_ascii_lowercase();
    let fp = file_path.unwrap_or("").trim();
    if url.is_empty()
        || lower_url.starts_with("local://")
        || fp.starts_with("/demo/")
        || fp.contains("/imports/references/")
    {
        return MaterialRole::Reference;
    }
    MaterialRole::Source
}

fn map_material(row: &Row<'_>) -> rusqlite::Result<AppResult<Material>> {
    let status_str: String = row.get(8)?;
    let rights_str: String = row.get(11)?;
    let meta_str: String = row.get(16)?;
    let role_str: String = row.get::<_, Option<String>>(19)?.unwrap_or_else(|| "source".to_string());

    let status = match MaterialStatus::from_str(&status_str) {
        Ok(s) => s,
        Err(e) => return Ok(Err(e)),
    };
    let rights_status = match RightsStatus::from_str(&rights_str) {
        Ok(r) => r,
        Err(e) => return Ok(Err(e)),
    };
    let role = match MaterialRole::from_str(&role_str) {
        Ok(r) => r,
        Err(e) => return Ok(Err(e)),
    };
    let metadata = serde_json::from_str(&meta_str).unwrap_or_else(|_| serde_json::json!({}));

    Ok(Ok(Material {
        id: row.get(0)?,
        project_id: row.get(1)?,
        category_id: row.get(2)?,
        episode_id: row.get(3)?,
        source_url: row.get(4)?,
        title: row.get(5)?,
        duration_sec: row.get(6)?,
        thumbnail: row.get(7)?,
        status,
        role,
        progress: row.get(9)?,
        error_message: row.get(10)?,
        rights_status,
        fingerprint: row.get(12)?,
        raw_fingerprint: row.get(13)?,
        published_fingerprint: row.get(14)?,
        file_path: row.get(15)?,
        metadata,
        created_at: row.get(17)?,
        updated_at: row.get(18)?,
    }))
}

fn map_segment(row: &Row<'_>) -> rusqlite::Result<AppResult<WorkbenchSegment>> {
    let start_sec: f64 = row.get(7)?;
    let end_sec: f64 = row.get(8)?;
    let src_in_sec: f64 = row.get(9)?;
    let src_out_sec: f64 = row.get(10)?;
    let audio_src: String = row.get(12)?;
    let reason_type_str: String = row.get(14)?;
    let ai_suggested_delete: i32 = row.get(18)?;
    let is_kept: i32 = row.get(19)?;
    let status_str: String = row.get(20)?;

    let reason_type = match ReasonType::from_str(&reason_type_str) {
        Ok(r) => r,
        Err(e) => return Ok(Err(e)),
    };
    let status = match SegmentStatus::from_str(&status_str) {
        Ok(s) => s,
        Err(e) => return Ok(Err(e)),
    };

    let active_in = src_in_sec;
    let active_out = if src_out_sec > src_in_sec {
        src_out_sec
    } else {
        end_sec
    };

    let raw_speed: f64 = row.get(23).unwrap_or(1.0);
    let speed = if raw_speed.is_finite() && (0.5..=2.0).contains(&raw_speed) {
        raw_speed
    } else {
        1.0
    };

    Ok(Ok(WorkbenchSegment {
        id: row.get(0)?,
        project_id: row.get(1)?,
        material_id: row.get(2)?,
        idx: row.get(3)?,
        timeline_order: row.get(4)?,
        track: row.get(5)?,
        title: row.get(6)?,
        start_sec,
        end_sec,
        src_in_sec: active_in,
        src_out_sec: active_out,
        time_range: format!("{}-{}", format_mmss(active_in), format_mmss(active_out)),
        duration_sec: (active_out - active_in).max(0.0),
        speed,
        thumbnail: row.get(11)?,
        audio_src,
        scene_summary: row.get(13)?,
        reason_type,
        reason: row.get(15)?,
        confidence: row.get(16)?,
        estimated_saved_sec: row.get(17)?,
        ai_suggested_delete: ai_suggested_delete != 0,
        is_kept: is_kept != 0 && status == SegmentStatus::Keep,
        status,
        created_at: row.get(21)?,
        updated_at: row.get(22)?,
    }))
}

fn map_script(row: &Row<'_>) -> rusqlite::Result<AppResult<ScriptLine>> {
    let flags_str: String = row.get(8)?;
    let de_ai_flags: Vec<String> = serde_json::from_str(&flags_str).unwrap_or_default();
    Ok(Ok(ScriptLine {
        id: row.get(0)?,
        segment_id: row.get(1)?,
        idx: row.get(2)?,
        text: row.get(3)?,
        time_range: row.get(4)?,
        char_count: row.get(5)?,
        target_sec: row.get(6)?,
        originality_score: row.get(7)?,
        de_ai_flags,
        created_at: row.get(9)?,
        updated_at: row.get(10)?,
    }))
}

fn map_voice_preset(row: &Row<'_>) -> rusqlite::Result<AppResult<VoicePreset>> {
    let is_builtin: i32 = row.get(7)?;
    let available: i32 = row.get(8)?;
    let rights_verified: i32 = row.get(9)?;
    let license_status: String = row.get(10)?;
    let params_str: String = row.get(11)?;
    let params = serde_json::from_str(&params_str).unwrap_or_else(|_| serde_json::json!({}));
    Ok(Ok(VoicePreset {
        id: row.get(0)?,
        name: row.get(1)?,
        gender_label: row.get(2)?,
        style_tag: row.get(3)?,
        description: row.get(4)?,
        sample_text: row.get(5)?,
        source_model: row.get(6)?,
        is_builtin: is_builtin != 0,
        available: available != 0,
        rights_verified: rights_verified != 0,
        license_status,
        params,
        created_at: row.get(12)?,
    }))
}

fn resolve_effective_budget_limit_in_tx(
    tx: &rusqlite::Transaction<'_>,
    project_limit: f64,
) -> f64 {
    let raw: Option<String> = tx
        .query_row(
            "SELECT value_json FROM settings WHERE key = ?1",
            params![APP_SETTINGS_KEY],
            |row| row.get(0),
        )
        .optional()
        .ok()
        .flatten();
    let ep_limit = raw
        .and_then(|s| serde_json::from_str::<AppSettings>(&s).ok())
        .map(|st| st.episode_budget_limit)
        .unwrap_or(0.0);
    if ep_limit > 0.0 {
        project_limit.min(ep_limit)
    } else {
        project_limit
    }
}

fn settle_or_release_budget_in_tx(
    tx: &rusqlite::Transaction<'_>,
    task_id: &str,
    next_status: TaskStatus,
    actual_cost_override: Option<f64>,
    now: &str,
) -> AppResult<bool> {
    if !matches!(
        next_status,
        TaskStatus::Completed | TaskStatus::Failed | TaskStatus::Cancelled
    ) {
        return Ok(false);
    }

    let (project_id, reserved_budget, budget_state_str): (String, f64, String) = tx.query_row(
        "SELECT project_id, reserved_budget, budget_state FROM tasks WHERE id = ?1",
        params![task_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;

    if budget_state_str != TaskBudgetState::Reserved.as_str() {
        return Ok(false);
    }

    match next_status {
        TaskStatus::Completed => {
            let settled = actual_cost_override.unwrap_or(reserved_budget).max(0.0);
            if settled > 0.0 {
                tx.execute(
                    "UPDATE projects SET budget_used = ROUND(budget_used + ?1, 6), updated_at = ?2 WHERE id = ?3",
                    params![settled, now, project_id],
                )?;
            }
            tx.execute(
                "UPDATE tasks SET actual_cost = ?1, budget_state = 'settled', updated_at = ?2 WHERE id = ?3",
                params![settled, now, task_id],
            )?;
        }
        TaskStatus::Failed | TaskStatus::Cancelled => {
            let incurred = actual_cost_override.unwrap_or(0.0).max(0.0);
            if incurred > 0.0 {
                tx.execute(
                    "UPDATE projects SET budget_used = ROUND(budget_used + ?1, 6), updated_at = ?2 WHERE id = ?3",
                    params![incurred, now, project_id],
                )?;
            }
            tx.execute(
                "UPDATE tasks SET actual_cost = ?1, budget_state = 'released', updated_at = ?2 WHERE id = ?3",
                params![incurred, now, task_id],
            )?;
        }
        _ => return Ok(false),
    }

    Ok(true)
}

fn map_task(row: &Row<'_>) -> rusqlite::Result<AppResult<TaskRecord>> {
    let kind_str: String = row.get(3)?;
    let status_str: String = row.get(4)?;
    let payload_str: String = row.get(14)?;
    let budget_state_str: String = row.get(21)?;
    let interrupted_int: i32 = row.get(22)?;
    let checkpoint_str: String = row.get(23)?;

    let kind = match TaskKind::from_str(&kind_str) {
        Ok(k) => k,
        Err(e) => return Ok(Err(e)),
    };
    let status = match TaskStatus::from_str(&status_str) {
        Ok(s) => s,
        Err(e) => return Ok(Err(e)),
    };
    let budget_state = match TaskBudgetState::from_str(&budget_state_str) {
        Ok(b) => b,
        Err(e) => return Ok(Err(e)),
    };
    let payload = serde_json::from_str(&payload_str).unwrap_or_else(|_| serde_json::json!({}));
    let checkpoint = serde_json::from_str(&checkpoint_str).unwrap_or_else(|_| serde_json::json!({}));

    Ok(Ok(TaskRecord {
        id: row.get(0)?,
        project_id: row.get(1)?,
        material_id: row.get(2)?,
        kind,
        status,
        stage: row.get(5)?,
        progress: row.get(6)?,
        model_used: row.get(7)?,
        error_code: row.get(8)?,
        error_message: row.get(9)?,
        attempt: row.get(10)?,
        idempotency_key: row.get(11)?,
        started_at: row.get(12)?,
        finished_at: row.get(13)?,
        payload,
        priority: row.get(17)?,
        queue_seq: row.get(18)?,
        reserved_budget: row.get(19)?,
        actual_cost: row.get(20)?,
        budget_state,
        interrupted: interrupted_int != 0,
        checkpoint,
        sidecar_task_id: row.get(24)?,
        last_callback_seq: row.get(25)?,
        sidecar_cursor_seq: row.get(26)?,
        created_at: row.get(15)?,
        updated_at: row.get(16)?,
    }))
}

fn map_external_agent(
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<AppResult<crate::external_agents::ExternalAgentRecord>> {
    let extra_raw: String = row.get(5)?;
    let extra_args: Vec<String> = serde_json::from_str(&extra_raw).unwrap_or_default();
    let enabled_int: i32 = row.get(1)?;
    Ok(Ok(crate::external_agents::ExternalAgentRecord {
        id: row.get(0)?,
        enabled: enabled_int != 0,
        executable_path: row.get(2)?,
        home_dir: row.get(3)?,
        model: row.get(4)?,
        extra_args,
        detected_version: row.get(6)?,
        login_status: row.get(7)?,
        login_identity: row.get(8)?,
        last_checked_at: row.get(9)?,
        last_message: row.get(10)?,
        updated_at: row.get(11)?,
    }))
}

pub fn validate_loopback_http_url(raw: &str, field: &str) -> AppResult<()> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation(format!("{field} cannot be empty")));
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| AppError::validation(format!("{field} is not a valid URL: {e}")))?;
    if parsed.scheme() != "http" {
        return Err(AppError::validation(format!(
            "{field} must use http:// loopback URL"
        )));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(AppError::validation(format!(
            "{field} must not include credentials"
        )));
    }
    let host = parsed.host_str().unwrap_or("");
    if !matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]") {
        return Err(AppError::validation(format!(
            "{field} must point to a loopback host (127.0.0.1 / localhost / ::1), got '{host}'"
        )));
    }
    Ok(())
}

pub fn validate_settings_path(raw: &str, field: &str, allow_usr_bin: bool) -> AppResult<()> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::validation(format!("{field} cannot be empty")));
    }
    // Allow `~/` user-home shorthand for directory settings.
    let expanded = if let Some(rest) = trimmed.strip_prefix("~/") {
        if let Ok(home) = std::env::var("HOME") {
            std::path::PathBuf::from(home).join(rest)
        } else {
            std::path::PathBuf::from(rest)
        }
    } else {
        std::path::PathBuf::from(trimmed)
    };
    if !expanded.is_absolute() && !trimmed.starts_with("~/") {
        return Err(AppError::validation(format!(
            "{field} must be an absolute path or start with '~/'"
        )));
    }
    for comp in expanded.components() {
        if matches!(comp, std::path::Component::ParentDir) {
            return Err(AppError::validation(format!(
                "{field} must not contain '..' path traversal segments"
            )));
        }
    }
    let canonical = crate::backup::canonicalize_best_effort(&expanded)?;
    let blocked: &[&str] = if allow_usr_bin {
        &["/System", "/etc", "/private/etc", "/dev", "/var/root", "/private/var/root"]
    } else {
        &[
            "/System",
            "/etc",
            "/private/etc",
            "/usr",
            "/bin",
            "/sbin",
            "/dev",
            "/var/root",
            "/private/var/root",
        ]
    };
    for candidate in [expanded.as_path(), canonical.as_path()] {
        let s = candidate.to_string_lossy();
        if blocked
            .iter()
            .any(|prefix| s == *prefix || s.starts_with(&format!("{prefix}/")))
        {
            return Err(AppError::validation(format!(
                "{field} cannot point to protected system directory '{s}'"
            )));
        }
    }
    Ok(())
}
