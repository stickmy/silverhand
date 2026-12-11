//! In-process timers and schedulers that realize `backend-core` lifecycle sequences.

pub mod agent_deletion_resumer;
pub mod idle_runtime_reaper;
pub mod presence_grace_timer;
