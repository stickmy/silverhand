//! Operator-console product aggregates.
//!
//! This is a deliberately small read model: it exposes bounded counts, never
//! message bodies, source conversations, or arbitrary SQL. User activity exposes
//! only the identity required for operator drill-down and bounded statistics.

use crate::foundation::persistence::PersistenceFailure;
use chrono::{Duration, NaiveDate};
use std::future::Future;

pub const TIME_ZONE: &str = "Asia/Shanghai";
pub const TREND_DAYS: i64 = 30;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleTotals {
    pub users: i64,
    pub agents: i64,
    pub regular_workspaces: i64,
    pub active_channels: i64,
    pub archived_channels: i64,
    pub messages: i64,
    pub active_computers: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActivityWindow {
    pub days: i64,
    pub authenticated_users: i64,
    pub speaking_users: i64,
    pub human_messages: i64,
    pub agent_messages: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DailyActivity {
    pub date: String,
    pub speaking_users: i64,
    pub human_messages: i64,
    pub agent_messages: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CategoryCount {
    pub category: String,
    pub count: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleAnalyticsSnapshot {
    pub generated_at_ms: i64,
    pub totals: ConsoleTotals,
    pub windows: Vec<ActivityWindow>,
    pub daily_activity: Vec<DailyActivity>,
    pub agent_runtimes: Vec<CategoryCount>,
}

pub const USER_PAGE_SIZE: i64 = 25;
pub const TOP_USERS_LIMIT: i64 = 10;
pub const WORKSPACE_PAGE_SIZE: i64 = 25;
pub const FLEET_LIST_LIMIT: i64 = 200;
pub const FAILURE_REASONS_LIMIT: i64 = 10;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleUserActivity {
    pub user_id: String,
    pub name: String,
    pub display_name: String,
    pub message_count: i64,
    pub active_days: i64,
    pub conversation_count: i64,
    pub last_message_at: Option<i64>,
    pub last_authenticated_at: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleUsersQuery {
    pub days: i64,
    pub search: String,
    pub page: i64,
}

impl ConsoleUsersQuery {
    pub fn is_valid(&self) -> bool {
        matches!(self.days, 7 | 30)
            && (1..=10_000).contains(&self.page)
            && self.search.chars().count() <= 128
            && !self.search.chars().any(char::is_control)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleUsersSnapshot {
    pub generated_at_ms: i64,
    pub total_matching: i64,
    pub users: Vec<ConsoleUserActivity>,
    pub top_users: Vec<ConsoleUserActivity>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleUserDay {
    pub date: String,
    pub message_count: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleUserDetail {
    pub generated_at_ms: i64,
    pub user: ConsoleUserActivity,
    pub daily_activity: Vec<ConsoleUserDay>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleWorkspacesQuery {
    pub days: i64,
    pub search: String,
    pub page: i64,
}

impl ConsoleWorkspacesQuery {
    pub fn is_valid(&self) -> bool {
        matches!(self.days, 7 | 30)
            && (1..=10_000).contains(&self.page)
            && self.search.chars().count() <= 128
            && !self.search.chars().any(char::is_control)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleWorkspaceActivity {
    pub workspace_id: String,
    pub name: String,
    pub created_at: i64,
    pub archived_at: Option<i64>,
    pub member_count: i64,
    pub agent_count: i64,
    pub active_channels: i64,
    pub archived_channels: i64,
    pub message_count: i64,
    pub last_message_at: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleWorkspacesSnapshot {
    pub generated_at_ms: i64,
    pub total_matching: i64,
    pub workspaces: Vec<ConsoleWorkspaceActivity>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleComputerItem {
    pub host_id: String,
    pub name: String,
    pub display_label: Option<String>,
    pub kind: String,
    pub provisioning_source: String,
    pub owner_name: Option<String>,
    pub agent_count: i64,
    pub created_at: i64,
    pub activated_at: Option<i64>,
    pub last_seen_at: Option<i64>,
    pub revoked_at: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleAgentItem {
    pub agent_id: String,
    pub name: String,
    pub display_name: String,
    pub runtime: String,
    pub model: Option<String>,
    pub session_scope: String,
    pub materialization_status: String,
    pub host_id: String,
    pub host_name: String,
    pub owner_name: String,
    pub message_count: i64,
    pub last_activity_at: Option<i64>,
    pub created_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleFleetSnapshot {
    pub generated_at_ms: i64,
    pub days: i64,
    pub total_computers: i64,
    pub active_computers: i64,
    pub total_agents: i64,
    pub computers: Vec<ConsoleComputerItem>,
    pub agents: Vec<ConsoleAgentItem>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleFailureReasonCount {
    pub reason: String,
    pub count: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleInboxHealth {
    pub pending: i64,
    pub in_flight: i64,
    pub failed_24h: i64,
    pub failed_total: i64,
    pub recent_failure_reasons: Vec<ConsoleFailureReasonCount>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleScheduleHealth {
    pub pending: i64,
    pub firing: i64,
    pub done: i64,
    pub cancelled: i64,
    pub failed: i64,
    pub overdue: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleStorageSummary {
    pub attachments_count: i64,
    pub attachments_bytes: i64,
    pub tasks_total: i64,
    pub tasks_open: i64,
    pub active_sessions_24h: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ConsoleSystemSnapshot {
    pub generated_at_ms: i64,
    pub inbox_health: ConsoleInboxHealth,
    pub schedule_health: ConsoleScheduleHealth,
    pub storage_summary: ConsoleStorageSummary,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CalendarWindow {
    pub dates: Vec<String>,
    pub bounds: Vec<(i64, i64)>,
}

impl CalendarWindow {
    pub fn ending_at(now_ms: i64, days: i64) -> Option<Self> {
        if !(1..=366).contains(&days) {
            return None;
        }

        let now = chrono::DateTime::from_timestamp_millis(now_ms)?
            .with_timezone(&chrono_tz::Asia::Shanghai);
        let end_date = now.date_naive() + Duration::days(1);
        let start_date = end_date - Duration::days(days);
        let midnight = |date: NaiveDate| {
            date.and_hms_opt(0, 0, 0)?
                .and_local_timezone(chrono_tz::Asia::Shanghai)
                .single()
                .map(|value| value.timestamp_millis())
        };

        let dates = (0..days)
            .map(|offset| (start_date + Duration::days(offset)).to_string())
            .collect();
        let bounds = (0..days)
            .map(|offset| {
                Some((
                    midnight(start_date + Duration::days(offset))?,
                    midnight(start_date + Duration::days(offset + 1))?,
                ))
            })
            .collect::<Option<Vec<_>>>()?;

        Some(Self { dates, bounds })
    }

    pub fn start_ms(&self) -> Option<i64> {
        self.bounds.first().map(|(start, _)| *start)
    }
}

pub trait ConsoleAnalyticsRead: Clone + Send + Sync + 'static {
    fn read_users(
        &self,
        query: ConsoleUsersQuery,
        now_ms: i64,
    ) -> impl Future<Output = Result<ConsoleUsersSnapshot, PersistenceFailure>> + Send;

    fn read_user(
        &self,
        user_id: String,
        days: i64,
        now_ms: i64,
    ) -> impl Future<Output = Result<Option<ConsoleUserDetail>, PersistenceFailure>> + Send;

    fn read_snapshot(
        &self,
        now_ms: i64,
    ) -> impl Future<Output = Result<ConsoleAnalyticsSnapshot, PersistenceFailure>> + Send;

    fn read_workspaces(
        &self,
        query: ConsoleWorkspacesQuery,
        now_ms: i64,
    ) -> impl Future<Output = Result<ConsoleWorkspacesSnapshot, PersistenceFailure>> + Send;

    fn read_fleet(
        &self,
        days: i64,
        now_ms: i64,
    ) -> impl Future<Output = Result<ConsoleFleetSnapshot, PersistenceFailure>> + Send;

    fn read_system(
        &self,
        now_ms: i64,
    ) -> impl Future<Output = Result<ConsoleSystemSnapshot, PersistenceFailure>> + Send;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calendar_window_uses_complete_shanghai_days() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-09-09T13:00:00+08:00")
            .unwrap()
            .timestamp_millis();
        let window = CalendarWindow::ending_at(now, 30).unwrap();

        assert_eq!(window.dates.len(), 30);
        assert_eq!(window.dates.first().unwrap(), "2026-08-11");
        assert_eq!(window.dates.last().unwrap(), "2026-09-09");
        assert_eq!(window.bounds[29].1 - window.bounds[29].0, 86_400_000);
        let utc = |text| {
            chrono::DateTime::parse_from_rfc3339(text)
                .unwrap()
                .timestamp_millis()
        };
        assert_eq!(window.start_ms(), Some(utc("2026-08-10T16:00:00Z")));
        assert_eq!(window.bounds[29].1, utc("2026-09-09T16:00:00Z"));
        assert!(window.bounds.windows(2).all(|pair| pair[0].1 == pair[1].0));
    }

    #[test]
    fn calendar_window_rejects_unbounded_ranges() {
        assert!(CalendarWindow::ending_at(0, 0).is_none());
        assert!(CalendarWindow::ending_at(0, 367).is_none());
        assert!(CalendarWindow::ending_at(i64::MAX, 1).is_none());
        assert_eq!(CalendarWindow::ending_at(0, 1).unwrap().dates.len(), 1);
        assert_eq!(CalendarWindow::ending_at(0, 366).unwrap().dates.len(), 366);
    }
}
