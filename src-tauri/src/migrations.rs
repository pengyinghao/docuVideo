use rusqlite::Connection;

use crate::error::{AppError, AppResult};
use crate::time_util::now_iso8601;

pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

/// Ordered list of embedded SQL migrations.
pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "0001_initial",
        sql: include_str!("migrations/0001_initial.sql"),
    },
    Migration {
        version: 2,
        name: "0002_edl_editing",
        sql: include_str!("migrations/0002_edl_editing.sql"),
    },
    Migration {
        version: 3,
        name: "0003_segment_audio_src",
        sql: include_str!("migrations/0003_segment_audio_src.sql"),
    },
    Migration {
        version: 4,
        name: "0004_categories_episodes_publish",
        sql: include_str!("migrations/0004_categories_episodes_publish.sql"),
    },
    Migration {
        version: 5,
        name: "0005_task_queue_and_budget",
        sql: include_str!("migrations/0005_task_queue_and_budget.sql"),
    },
    Migration {
        version: 6,
        name: "0006_acceptance_fixes",
        sql: include_str!("migrations/0006_acceptance_fixes.sql"),
    },
    Migration {
        version: 7,
        name: "0007_style_and_export_options",
        sql: include_str!("migrations/0007_style_and_export_options.sql"),
    },
    Migration {
        version: 8,
        name: "0008_external_agents",
        sql: include_str!("migrations/0008_external_agents.sql"),
    },
    Migration {
        version: 9,
        name: "0009_creator_profile",
        sql: include_str!("migrations/0009_creator_profile.sql"),
    },
    Migration {
        version: 10,
        name: "0010_segment_speed",
        sql: include_str!("migrations/0010_segment_speed.sql"),
    },
    Migration {
        version: 11,
        name: "0011_batch_items",
        sql: include_str!("migrations/0011_batch_items.sql"),
    },
    Migration {
        version: 12,
        name: "0012_style_profile_lifecycle",
        sql: include_str!("migrations/0012_style_profile_lifecycle.sql"),
    },
    Migration {
        version: 13,
        name: "0013_creation_history",
        sql: include_str!("migrations/0013_creation_history.sql"),
    },
    Migration {
        version: 14,
        name: "0014_exports_nullable_material",
        sql: include_str!("migrations/0014_exports_nullable_material.sql"),
    },
    Migration {
        version: 15,
        name: "0015_materials_role",
        sql: include_str!("migrations/0015_materials_role.sql"),
    },
    Migration {
        version: 16,
        name: "0016_style_profiles_auto_publish",
        sql: include_str!("migrations/0016_style_profiles_auto_publish.sql"),
    },
];

/// Latest schema version defined by embedded migrations.
pub const LATEST_SCHEMA_VERSION: i64 = 16;

/// Runs all unapplied migrations inside transactions and returns the latest schema version.
pub fn run_migrations(conn: &mut Connection) -> AppResult<i64> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        );",
    )
    .map_err(|e| AppError::migration(format!("Failed to ensure schema_migrations table: {e}")))?;

    let mut current_version = get_schema_version(conn)?;

    for migration in MIGRATIONS {
        if migration.version <= current_version {
            continue;
        }
        if migration.version == 14 {
            // SQLite requires foreign_keys = OFF outside a transaction to rebuild a table referenced by no FKs.
            conn.execute_batch("PRAGMA foreign_keys = OFF;")
                .map_err(|e| AppError::migration(format!("Failed to disable FK for v14: {e}")))?;
        }
        let res = (|| -> AppResult<()> {
            let tx = conn
                .transaction()
                .map_err(|e| AppError::migration(format!("Failed to begin migration tx: {e}")))?;
            tx.execute_batch(migration.sql).map_err(|e| {
                AppError::migration(format!(
                    "Migration v{} ({}) failed: {e}",
                    migration.version, migration.name
                ))
            })?;
            if migration.version == 13 {
                crate::creation_history::backfill_creation_history(&tx).map_err(|e| {
                    AppError::migration(format!("Migration v13 backfill failed: {e}"))
                })?;
            }
            tx.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
                rusqlite::params![migration.version, migration.name, now_iso8601()],
            )
            .map_err(|e| AppError::migration(format!("Failed to record migration version: {e}")))?;
            tx.commit()
                .map_err(|e| AppError::migration(format!("Failed to commit migration tx: {e}")))?;
            Ok(())
        })();
        if migration.version == 14 {
            let _ = conn.execute_batch("PRAGMA foreign_keys = ON;");
        }
        res?;
        current_version = migration.version;
    }

    Ok(current_version)
}

pub fn get_schema_version(conn: &Connection) -> AppResult<i64> {
    let version: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);
    Ok(version)
}
