//! Agent presence policy: which runtime-slot statuses mean an agent has a live
//! running process, plus validated activity instants for durable analytics.
//!
//! Pure background policy: owns no timer, task, sleep, or driver mechanics.
//!
//! ONE authority for the "is this slot running" predicate shared by:
//! * `GET /api/agents/:id/presence` (projects `{ "running": bool }`), and
//! * the custody / runtime-delivery writers (emit `agent_presence_changed` when
//!   an agent's aggregate running bit flips `false ↔ true`).

use thiserror::Error;

/// The exact `agent_runtime_slots.observed_status` tokens that represent a live
/// running process (starting up or active). Any other status (`idle`, `crashed`)
/// means no live process is running on that slot.
pub const RUNNING_OBSERVED_STATUSES: [&str; 2] = ["starting", "active"];

/// Whether a persisted `agent_runtime_slots.observed_status` token represents a
/// live running process.
pub fn is_running_observed_status(status: &str) -> bool {
    RUNNING_OBSERVED_STATUSES.contains(&status)
}

/// The largest integer an IEEE-754 double — the JavaScript `number` the wire
/// contract carries — represents exactly: `2^53 - 1`.
pub const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// A stored `last_activity_at` validated as a usable non-negative JS-safe unix
/// millisecond instant (used for durable activity tracking / fleet analytics).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ActivityInstant(i64);

/// A stored `last_activity_at` outside the usable JS-safe range. Carries the
/// offending value for the operator log; it is never rendered to the client.
#[derive(Clone, Copy, Debug, Eq, Error, PartialEq)]
#[error("last_activity_at {0} is negative or leaves the JS safe-integer range")]
pub struct ActivityInstantOutOfRange(pub i64);

impl ActivityInstant {
    /// The largest raw stamp this type accepts: the JS-safe integer ceiling.
    pub const MAX: i64 = MAX_SAFE_INTEGER;

    /// Validate a stored value at decode or before write.
    pub fn new(value: i64) -> Result<Self, ActivityInstantOutOfRange> {
        if (0..=Self::MAX).contains(&value) {
            Ok(Self(value))
        } else {
            Err(ActivityInstantOutOfRange(value))
        }
    }

    /// The validated stamp, for the writer to store back.
    pub fn get(self) -> i64 {
        self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn running_statuses_are_exactly_starting_and_active() {
        assert!(is_running_observed_status("starting"));
        assert!(is_running_observed_status("active"));
        assert!(!is_running_observed_status("idle"));
        assert!(!is_running_observed_status("crashed"));
        assert!(!is_running_observed_status(""));
    }

    #[test]
    fn an_ordinary_stamp_is_accepted() {
        let instant = ActivityInstant::new(1_000).expect("an ordinary stamp is in range");
        assert_eq!(instant.get(), 1_000);
    }

    #[test]
    fn the_epoch_is_the_low_boundary() {
        let instant = ActivityInstant::new(0).expect("zero is a legal stamp");
        assert_eq!(instant.get(), 0);
    }

    #[test]
    fn the_max_safe_integer_is_the_high_boundary() {
        let instant = ActivityInstant::new(MAX_SAFE_INTEGER).expect("largest wire-safe timestamp");
        assert_eq!(instant.get(), MAX_SAFE_INTEGER);
    }

    #[test]
    fn a_negative_stamp_is_refused() {
        assert_eq!(ActivityInstant::new(-1), Err(ActivityInstantOutOfRange(-1)));
    }

    #[test]
    fn beyond_js_safe_integer_is_refused() {
        let just_over = MAX_SAFE_INTEGER + 1;
        assert_eq!(
            ActivityInstant::new(just_over),
            Err(ActivityInstantOutOfRange(just_over))
        );
    }
}
