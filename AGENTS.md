# Silverhand

- **Actor & boundary model**: Humans and agents share domain operations via authenticated `Principal`s; UI/CLI visibility is never authorization. Rust (`rust/`) owns persistence, ACL, and routing; `packages/host` owns child agent processes and local filesystems. Embedded Desktop and remote deployments traverse identical HTTP/WS contracts.
- **Write-lock truth & post-commit effects**: Verify mutable state and row-count caps inside `backend-sqlite`'s `BEGIN IMMEDIATE` `sqlx::Transaction`, never via a pre-read in `backend-server` followed by overwrite. Dispatch WS/daemon/mail side effects only after `tx.commit()`.
- **Pure-reader UI & idempotent WS convergence**: `@silverhand/app-ui` components only read caches; conversation WS events converge idempotently in `features/realtime/conversation-ingestor.ts` (across both active projections and warm-inactive windows) and advance `markSatisfied` only after cache effects settle.
- **Verification**: Run `./scripts/test.sh --scope <shared|host|cli|client|app-ui|desktop|ios>` and `cargo test --manifest-path rust/Cargo.toml`. Never point tests at `~/.silverhand`.
