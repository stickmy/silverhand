use super::{SqliteConsoleAnalyticsError, SqliteConsoleAnalyticsRead};
use crate::foundation::conversation_lifecycle_sql::{conversation_archived, conversation_open};
use silverhand_backend_core::application_orchestration::console_analytics::{
    CalendarWindow, ConsoleWorkspaceActivity, ConsoleWorkspacesQuery, ConsoleWorkspacesSnapshot,
    WORKSPACE_PAGE_SIZE,
};
use sqlx::Row;

impl SqliteConsoleAnalyticsRead {
    pub(super) async fn read_workspaces_inner(
        &self,
        query: ConsoleWorkspacesQuery,
        now_ms: i64,
    ) -> Result<ConsoleWorkspacesSnapshot, SqliteConsoleAnalyticsError> {
        if !query.is_valid() {
            return Err(sqlx::Error::Protocol("invalid console workspaces query".into()).into());
        }
        let calendar = CalendarWindow::ending_at(now_ms, query.days)
            .ok_or_else(|| sqlx::Error::Protocol("unsupported console calendar".into()))?;
        let start = calendar.start_ms().expect("nonempty calendar");
        let offset = (query.page - 1).saturating_mul(WORKSPACE_PAGE_SIZE);

        let mut transaction = self.pool.begin().await?;
        let total_matching: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM workspaces \
             WHERE owner_agent_id IS NULL \
               AND (?1='' OR instr(lower(name),lower(?1))>0 OR id=?1)",
        )
        .bind(&query.search)
        .fetch_one(&mut *transaction)
        .await?;

        let sql = concat!(
            "WITH messages_in_window AS MATERIALIZED ( \
                SELECT c.workspace_id, COUNT(*) AS message_count, MAX(m.created_at) AS last_message_at \
                FROM messages m INDEXED BY idx_messages_product_activity_created_at \
                JOIN conversations c ON c.id = m.conversation_id \
                WHERE m.from_kind IN ('user','agent') \
                  AND m.cc_source_message_id IS NULL \
                  AND m.created_at >= ?1 AND m.created_at <= ?2 \
                  AND c.placement_kind = 'workspace' \
                  AND c.workspace_id IS NOT NULL \
                GROUP BY c.workspace_id \
            ), channel_counts AS ( \
                SELECT workspace_id, \
                  SUM(CASE WHEN ",
            conversation_open!(""),
            " THEN 1 ELSE 0 END) AS active_channels, \
                  SUM(CASE WHEN ",
            conversation_archived!(""),
            " THEN 1 ELSE 0 END) AS archived_channels \
                FROM conversations \
                WHERE placement_kind = 'workspace' AND workspace_id IS NOT NULL \
                GROUP BY workspace_id \
            ), member_counts AS ( \
                SELECT workspace_id, COUNT(*) AS member_count \
                FROM workspace_users GROUP BY workspace_id \
            ), agent_counts AS ( \
                SELECT workspace_id, COUNT(*) AS agent_count \
                FROM workspace_members GROUP BY workspace_id \
            ) \
            SELECT w.id AS workspace_id, w.name, w.created_at, w.archived_at, \
              COALESCE(mc.member_count, 0) AS member_count, \
              COALESCE(ac.agent_count, 0) AS agent_count, \
              COALESCE(cc.active_channels, 0) AS active_channels, \
              COALESCE(cc.archived_channels, 0) AS archived_channels, \
              COALESCE(mw.message_count, 0) AS message_count, \
              mw.last_message_at \
            FROM workspaces w \
            LEFT JOIN member_counts mc ON mc.workspace_id = w.id \
            LEFT JOIN agent_counts ac ON ac.workspace_id = w.id \
            LEFT JOIN channel_counts cc ON cc.workspace_id = w.id \
            LEFT JOIN messages_in_window mw ON mw.workspace_id = w.id \
            WHERE w.owner_agent_id IS NULL \
              AND (?3='' OR instr(lower(w.name),lower(?3))>0 OR w.id=?3) \
            ORDER BY message_count DESC, w.archived_at IS NOT NULL ASC, w.created_at DESC, w.id \
            LIMIT ?4 OFFSET ?5"
        );

        let rows = sqlx::query(sql)
            .bind(start)
            .bind(now_ms)
            .bind(&query.search)
            .bind(WORKSPACE_PAGE_SIZE)
            .bind(offset)
            .fetch_all(&mut *transaction)
            .await?;

        let mut workspaces = Vec::with_capacity(rows.len());
        for row in rows {
            workspaces.push(ConsoleWorkspaceActivity {
                workspace_id: row.try_get("workspace_id")?,
                name: row.try_get("name")?,
                created_at: row.try_get("created_at")?,
                archived_at: row.try_get("archived_at")?,
                member_count: row.try_get("member_count")?,
                agent_count: row.try_get("agent_count")?,
                active_channels: row.try_get("active_channels")?,
                archived_channels: row.try_get("archived_channels")?,
                message_count: row.try_get("message_count")?,
                last_message_at: row.try_get("last_message_at")?,
            });
        }

        transaction.commit().await?;
        Ok(ConsoleWorkspacesSnapshot {
            generated_at_ms: now_ms,
            total_matching,
            workspaces,
        })
    }
}
