use super::{SqliteConsoleAnalyticsError, SqliteConsoleAnalyticsRead};
use silverhand_backend_core::application_orchestration::console_analytics::{
    ConsoleFailureReasonCount, ConsoleInboxHealth, ConsoleScheduleHealth, ConsoleStorageSummary,
    ConsoleSystemSnapshot, FAILURE_REASONS_LIMIT,
};
use sqlx::Row;

const DAY_MS: i64 = 86_400_000;

impl SqliteConsoleAnalyticsRead {
    pub(super) async fn read_system_inner(
        &self,
        now_ms: i64,
    ) -> Result<ConsoleSystemSnapshot, SqliteConsoleAnalyticsError> {
        let day_ago = now_ms.saturating_sub(DAY_MS);
        let mut transaction = self.pool.begin().await?;

        let inbox_row = sqlx::query(
            "SELECT \
               COALESCE(SUM(CASE WHEN delivered_at IS NULL AND failed_at IS NULL THEN 1 ELSE 0 END), 0) AS pending, \
               COALESCE(SUM(CASE WHEN delivered_at IS NULL AND failed_at IS NULL AND in_flight_owner IS NOT NULL THEN 1 ELSE 0 END), 0) AS in_flight, \
               COALESCE(SUM(CASE WHEN failed_at IS NOT NULL AND failed_at >= ?1 THEN 1 ELSE 0 END), 0) AS failed_24h, \
               COALESCE(SUM(CASE WHEN failed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS failed_total \
             FROM conversation_inboxes",
        )
        .bind(day_ago)
        .fetch_one(&mut *transaction)
        .await?;

        let reason_rows = sqlx::query(
            "SELECT COALESCE(NULLIF(trim(failed_reason), ''), 'unknown') AS reason, COUNT(*) AS count \
             FROM conversation_inboxes \
             WHERE failed_at IS NOT NULL \
             GROUP BY reason \
             ORDER BY count DESC, reason ASC \
             LIMIT ?1",
        )
        .bind(FAILURE_REASONS_LIMIT)
        .fetch_all(&mut *transaction)
        .await?;

        let mut recent_failure_reasons = Vec::with_capacity(reason_rows.len());
        for row in reason_rows {
            recent_failure_reasons.push(ConsoleFailureReasonCount {
                reason: row.try_get("reason")?,
                count: row.try_get("count")?,
            });
        }

        let schedule_row = sqlx::query(
            "SELECT \
               COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending, \
               COALESCE(SUM(CASE WHEN status = 'firing' THEN 1 ELSE 0 END), 0) AS firing, \
               COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS done, \
               COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled, \
               COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed, \
               COALESCE(SUM(CASE WHEN status = 'pending' AND next_fire_at < ?1 THEN 1 ELSE 0 END), 0) AS overdue \
             FROM schedules",
        )
        .bind(now_ms)
        .fetch_one(&mut *transaction)
        .await?;

        let storage_row = sqlx::query(
            "SELECT \
               (SELECT COUNT(*) FROM attachments) AS attachments_count, \
               COALESCE((SELECT SUM(size) FROM attachments), 0) AS attachments_bytes, \
               (SELECT COUNT(*) FROM tasks) AS tasks_total, \
               (SELECT COUNT(*) FROM tasks WHERE status IN ('todo', 'in_progress', 'in_review')) AS tasks_open, \
               (SELECT COUNT(*) FROM auth_sessions WHERE revoked_at IS NULL AND last_used_at >= ?1) AS active_sessions_24h",
        )
        .bind(day_ago)
        .fetch_one(&mut *transaction)
        .await?;

        transaction.commit().await?;
        Ok(ConsoleSystemSnapshot {
            generated_at_ms: now_ms,
            inbox_health: ConsoleInboxHealth {
                pending: inbox_row.try_get("pending")?,
                in_flight: inbox_row.try_get("in_flight")?,
                failed_24h: inbox_row.try_get("failed_24h")?,
                failed_total: inbox_row.try_get("failed_total")?,
                recent_failure_reasons,
            },
            schedule_health: ConsoleScheduleHealth {
                pending: schedule_row.try_get("pending")?,
                firing: schedule_row.try_get("firing")?,
                done: schedule_row.try_get("done")?,
                cancelled: schedule_row.try_get("cancelled")?,
                failed: schedule_row.try_get("failed")?,
                overdue: schedule_row.try_get("overdue")?,
            },
            storage_summary: ConsoleStorageSummary {
                attachments_count: storage_row.try_get("attachments_count")?,
                attachments_bytes: storage_row.try_get("attachments_bytes")?,
                tasks_total: storage_row.try_get("tasks_total")?,
                tasks_open: storage_row.try_get("tasks_open")?,
                active_sessions_24h: storage_row.try_get("active_sessions_24h")?,
            },
        })
    }
}
