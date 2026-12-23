use super::{SqliteConsoleAnalyticsError, SqliteConsoleAnalyticsRead};
use silverhand_backend_core::application_orchestration::console_analytics::{
    CalendarWindow, ConsoleAgentItem, ConsoleComputerItem, ConsoleFleetSnapshot, FLEET_LIST_LIMIT,
};
use sqlx::Row;

impl SqliteConsoleAnalyticsRead {
    pub(super) async fn read_fleet_inner(
        &self,
        days: i64,
        now_ms: i64,
    ) -> Result<ConsoleFleetSnapshot, SqliteConsoleAnalyticsError> {
        if !matches!(days, 7 | 30) {
            return Err(sqlx::Error::Protocol("unsupported console window".into()).into());
        }
        let calendar = CalendarWindow::ending_at(now_ms, days)
            .ok_or_else(|| sqlx::Error::Protocol("unsupported console calendar".into()))?;
        let start = calendar.start_ms().expect("nonempty calendar");

        let mut transaction = self.pool.begin().await?;
        let counts = sqlx::query(
            "SELECT \
               (SELECT COUNT(*) FROM hosts) AS total_computers, \
               (SELECT COUNT(*) FROM hosts WHERE revoked_at IS NULL) AS active_computers, \
               (SELECT COUNT(*) FROM agents) AS total_agents",
        )
        .fetch_one(&mut *transaction)
        .await?;

        let computer_rows = sqlx::query(
            "WITH host_agents AS ( \
                SELECT host_id, COUNT(*) AS agent_count FROM agents GROUP BY host_id \
            ) \
            SELECT h.id AS host_id, h.name, h.display_label, h.kind, h.provisioning_source, \
              u.name AS owner_name, h.daemon_version, COALESCE(ha.agent_count, 0) AS agent_count, \
              h.created_at, h.activated_at, h.last_seen_at, h.revoked_at \
            FROM hosts h \
            LEFT JOIN users u ON u.id = h.user_id \
            LEFT JOIN host_agents ha ON ha.host_id = h.id \
            ORDER BY h.revoked_at IS NOT NULL ASC, \
              COALESCE(h.last_seen_at, h.created_at) DESC, h.id \
            LIMIT ?1",
        )
        .bind(FLEET_LIST_LIMIT)
        .fetch_all(&mut *transaction)
        .await?;

        let mut computers = Vec::with_capacity(computer_rows.len());
        for row in computer_rows {
            computers.push(ConsoleComputerItem {
                host_id: row.try_get("host_id")?,
                name: row.try_get("name")?,
                display_label: row.try_get("display_label")?,
                kind: row.try_get("kind")?,
                provisioning_source: row.try_get("provisioning_source")?,
                owner_name: row.try_get("owner_name")?,
                daemon_version: row.try_get("daemon_version")?,
                agent_count: row.try_get("agent_count")?,
                created_at: row.try_get("created_at")?,
                activated_at: row.try_get("activated_at")?,
                last_seen_at: row.try_get("last_seen_at")?,
                revoked_at: row.try_get("revoked_at")?,
            });
        }

        let agent_rows = sqlx::query(
            "WITH agent_messages AS MATERIALIZED ( \
                SELECT from_agent_id AS agent_id, COUNT(*) AS message_count \
                FROM messages INDEXED BY idx_messages_product_activity_created_at \
                WHERE from_kind IN ('user','agent') AND from_kind = 'agent' \
                  AND cc_source_message_id IS NULL \
                  AND created_at >= ?1 AND created_at <= ?2 \
                GROUP BY from_agent_id \
            ) \
            SELECT a.id AS agent_id, a.name, a.display_name, a.runtime, a.model, \
              a.session_scope, a.materialization_status, a.host_id, h.name AS host_name, \
              u.name AS owner_name, COALESCE(am.message_count, 0) AS message_count, \
              a.last_activity_at, a.created_at \
            FROM agents a \
            JOIN hosts h ON h.id = a.host_id \
            JOIN users u ON u.id = a.created_by_user_id \
            LEFT JOIN agent_messages am ON am.agent_id = a.id \
            ORDER BY message_count DESC, COALESCE(a.last_activity_at, a.created_at) DESC, a.id \
            LIMIT ?3",
        )
        .bind(start)
        .bind(now_ms)
        .bind(FLEET_LIST_LIMIT)
        .fetch_all(&mut *transaction)
        .await?;

        let mut agents = Vec::with_capacity(agent_rows.len());
        for row in agent_rows {
            agents.push(ConsoleAgentItem {
                agent_id: row.try_get("agent_id")?,
                name: row.try_get("name")?,
                display_name: row.try_get("display_name")?,
                runtime: row.try_get("runtime")?,
                model: row.try_get("model")?,
                session_scope: row.try_get("session_scope")?,
                materialization_status: row.try_get("materialization_status")?,
                host_id: row.try_get("host_id")?,
                host_name: row.try_get("host_name")?,
                owner_name: row.try_get("owner_name")?,
                message_count: row.try_get("message_count")?,
                last_activity_at: row.try_get("last_activity_at")?,
                created_at: row.try_get("created_at")?,
            });
        }

        transaction.commit().await?;
        Ok(ConsoleFleetSnapshot {
            generated_at_ms: now_ms,
            days,
            total_computers: counts.try_get("total_computers")?,
            active_computers: counts.try_get("active_computers")?,
            total_agents: counts.try_get("total_agents")?,
            computers,
            agents,
        })
    }
}
