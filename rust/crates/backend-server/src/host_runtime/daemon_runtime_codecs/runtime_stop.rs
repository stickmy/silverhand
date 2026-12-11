//! The one transport codec for the existing `runtime_stop` command.
//!
//! Every production sender goes through this owner before it can touch a command
//! FIFO. That keeps the daemon's positive JavaScript-number generation contract,
//! the exact runtime-scope shape, and the response schema in one place.

use std::{error::Error, fmt};

use serde_json::{Value, json};
use silverhand_backend_core::{
    foundation::wire_number::JsSafeInteger,
    host_runtime::runtime_credential::{RuntimeGeneration, RuntimeScope},
};

/// A complete, admitted `runtime_stop` params object. Its payload is private so a
/// sender can move it to the transport but cannot edit one coordinate after the
/// generation admission has passed.
#[derive(Debug)]
pub(crate) struct RuntimeStopCommand {
    params: Value,
}

impl RuntimeStopCommand {
    pub(crate) fn encode(
        scope: &RuntimeScope,
        generation: RuntimeGeneration,
    ) -> Result<Self, RuntimeStopCodecError> {
        let generation = generation.as_i64();
        let generation =
            JsSafeInteger::new(generation).map_err(|_| RuntimeStopCodecError { generation })?;
        if generation.get() <= 0 {
            return Err(RuntimeStopCodecError {
                generation: generation.get(),
            });
        }
        Ok(Self {
            params: json!({
                "runtime_scope": super::scope_wire(scope),
                "runtime_generation": generation.get(),
                "mode": "hard",
            }),
        })
    }

    pub(crate) fn encode_if_idle(
        scope: &RuntimeScope,
        generation: RuntimeGeneration,
        if_idle_ms: i64,
    ) -> Result<Self, RuntimeStopCodecError> {
        let generation = generation.as_i64();
        let generation =
            JsSafeInteger::new(generation).map_err(|_| RuntimeStopCodecError { generation })?;
        if generation.get() <= 0 {
            return Err(RuntimeStopCodecError {
                generation: generation.get(),
            });
        }
        let idle = JsSafeInteger::new(if_idle_ms).map_err(|_| RuntimeStopCodecError {
            generation: if_idle_ms,
        })?;
        if idle.get() <= 0 {
            return Err(RuntimeStopCodecError {
                generation: idle.get(),
            });
        }
        Ok(Self {
            params: json!({
                "runtime_scope": super::scope_wire(scope),
                "runtime_generation": generation.get(),
                "mode": "hard",
                "if_idle_ms": idle.get(),
            }),
        })
    }

    pub(crate) fn into_params(self) -> Value {
        self.params
    }
}

/// A typed runtime generation that cannot be represented by the daemon's
/// `positive()` JavaScript-number schema without rejection or precision loss.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct RuntimeStopCodecError {
    generation: i64,
}

impl RuntimeStopCodecError {
    pub(crate) fn generation(self) -> i64 {
        self.generation
    }
}

impl fmt::Display for RuntimeStopCodecError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(
            "runtime_stop generation must be positive and at most Number.MAX_SAFE_INTEGER",
        )
    }
}

impl Error for RuntimeStopCodecError {}

pub(crate) fn decode_stopped(result: &Value) -> Option<bool> {
    let object = result.as_object()?;
    if object.len() != 3
        || object.get("mode").and_then(Value::as_str) != Some("hard")
        || !object
            .get("exit_code")
            .is_some_and(|value| value.is_null() || value.as_i64().is_some())
    {
        return None;
    }
    object.get("stopped").and_then(Value::as_bool)
}

pub(crate) fn valid_result(result: &Value) -> bool {
    decode_stopped(result).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use silverhand_backend_core::foundation::identity::{AgentId, ConversationId};

    #[test]
    fn generation_admission_is_positive_and_javascript_exact() {
        let scope = RuntimeScope::AgentSlot {
            agent: AgentId::parse("agent-a").unwrap(),
        };
        for invalid in [0, 9_007_199_254_740_992, i64::MAX] {
            assert_eq!(
                RuntimeStopCommand::encode(&scope, RuntimeGeneration::new(invalid).unwrap())
                    .unwrap_err(),
                RuntimeStopCodecError {
                    generation: invalid
                }
            );
        }
        let params = RuntimeStopCommand::encode(
            &scope,
            RuntimeGeneration::new(9_007_199_254_740_991).unwrap(),
        )
        .unwrap()
        .into_params();
        assert_eq!(
            params,
            json!({
                "runtime_scope": {"kind":"agent", "agent_id":"agent-a"},
                "runtime_generation": 9_007_199_254_740_991_i64,
                "mode": "hard",
            })
        );
    }

    #[test]
    fn conversation_command_and_result_schema_are_closed() {
        let command = RuntimeStopCommand::encode(
            &RuntimeScope::ConversationSlot {
                agent: AgentId::parse("agent-a").unwrap(),
                source: ConversationId::parse("conversation-a").unwrap(),
            },
            RuntimeGeneration::new(1).unwrap(),
        )
        .unwrap()
        .into_params();
        assert_eq!(
            command,
            json!({
                "runtime_scope": {
                    "kind": "conversation",
                    "conversation_id": "conversation-a",
                    "agent_id": "agent-a",
                },
                "runtime_generation": 1,
                "mode": "hard",
            })
        );
        for (result, expected) in [
            (json!({"mode":"hard","stopped":true,"exit_code":null}), true),
            (json!({"mode":"hard","stopped":false,"exit_code":7}), true),
            (
                json!({"mode":"hard","stopped":true,"exit_code":null,"extra":true}),
                false,
            ),
            (json!({"stopped":true,"exit_code":null}), false),
            (
                json!({"mode":"soft","stopped":true,"exit_code":null}),
                false,
            ),
            (json!({"mode":"hard","exit_code":null}), false),
            (json!({"mode":"hard","stopped":1,"exit_code":null}), false),
            (json!({"mode":"hard","stopped":true}), false),
            (json!({"mode":"hard","stopped":true,"exit_code":1.5}), false),
            (json!(null), false),
        ] {
            assert_eq!(valid_result(&result), expected, "{result}");
        }
        assert_eq!(
            decode_stopped(&json!({"mode":"hard","stopped":true,"exit_code":0})),
            Some(true)
        );
        assert_eq!(
            decode_stopped(&json!({"mode":"hard","stopped":false,"exit_code":null})),
            Some(false)
        );
        assert_eq!(
            decode_stopped(&json!({"mode":"hard","stopped":1,"exit_code":null})),
            None
        );

        let idle_cmd = RuntimeStopCommand::encode_if_idle(
            &RuntimeScope::AgentSlot {
                agent: AgentId::parse("agent-a").unwrap(),
            },
            RuntimeGeneration::new(2).unwrap(),
            1_800_000,
        )
        .unwrap()
        .into_params();
        assert_eq!(
            idle_cmd,
            json!({
                "runtime_scope": { "kind": "agent", "agent_id": "agent-a" },
                "runtime_generation": 2,
                "mode": "hard",
                "if_idle_ms": 1_800_000,
            })
        );
        assert!(
            RuntimeStopCommand::encode_if_idle(
                &RuntimeScope::AgentSlot {
                    agent: AgentId::parse("agent-a").unwrap(),
                },
                RuntimeGeneration::new(2).unwrap(),
                0,
            )
            .is_err()
        );
    }
}
