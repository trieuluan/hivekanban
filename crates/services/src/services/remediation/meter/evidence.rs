use super::*;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn concrete(name: &str) -> bool {
    !name.is_empty()
        && !matches!(
            name,
            "default"
                | "DEFAULT"
                | "planner"
                | "coder"
                | "auto"
                | "multiple"
                | "<synthetic>"
                | "unknown"
        )
}
#[derive(Default)]
pub(super) struct Evidence {
    models: BTreeSet<String>,
    pub(super) amp: BTreeMap<String, Reading>,
    pub(super) sdk: BTreeMap<(String, String), Reading>,
}
impl Evidence {
    pub(super) fn observe(&mut self, v: &Value) {
        if v["type"] == "assistant"
            && let Some(name) = text(&v["message"]["model"]).filter(|n| concrete(n))
        {
            self.models.insert(name);
        }
        // Amp's terminal result can omit usage. Do not mix assistant counters
        // with a terminal total, or count repeated message IDs twice.
        if v["type"] == "assistant"
            && v["session_id"]
                .as_str()
                .is_some_and(|id| id.starts_with("T-"))
        {
            let m = &v["message"];
            let u = &m["usage"];
            if let (Some(input), Some(output)) =
                (count(&u["input_tokens"]), count(&u["output_tokens"]))
            {
                let id = text(&m["id"])
                    .or_else(|| text(&v["uuid"]))
                    .unwrap_or_else(|| {
                        use std::hash::{DefaultHasher, Hash, Hasher};
                        let mut hash = DefaultHasher::new();
                        m.to_string().hash(&mut hash);
                        format!("anonymous-{}", hash.finish())
                    });
                self.amp.insert(
                    id,
                    Reading {
                        usage: Meter {
                            model: text(&m["model"]),
                            input: Some(input),
                            output: Some(output),
                            cache_read: count(&u["cache_read_input_tokens"]),
                            cache_write: count(&u["cache_creation_input_tokens"]),
                            ..Default::default()
                        },
                        route: "unknown",
                        ..Default::default()
                    },
                );
            }
        }
        // OpenCode and MiMo emit multiple snapshots per assistant message.
        // The normalized token_usage event repeats only the latest snapshot.
        if v["type"] != "sdk_event" || v["event"]["type"] != "message.updated" {
            return;
        }
        let m = &v["event"]["properties"]["info"];
        if m["role"] != "assistant" {
            return;
        }
        let t = &m["tokens"];
        let (Some(session), Some(id), Some(input), Some(output)) = (
            text(&m["sessionID"]),
            text(&m["id"]),
            count(&t["input"]),
            count(&t["output"]),
        ) else {
            return;
        };
        let reasoning = count(&t["reasoning"]).unwrap_or(0);
        let read = count(&t["cache"]["read"]).unwrap_or(0);
        let write = count(&t["cache"]["write"]).unwrap_or(0);
        if input + output + read + write + reasoning == 0 {
            return;
        }
        // The SDK can expose reasoning separately or within output. Only add
        // separate tokens when its own total proves the partition.
        let separate = count(&t["total"]) == Some(input + output + reasoning + read + write);
        self.sdk.insert(
            (session, id),
            Reading {
                provider: text(&m["providerID"]),
                usage: Meter {
                    model: text(&m["modelID"]),
                    input: Some(input),
                    output: Some(output + if separate { reasoning } else { 0 }),
                    cache_read: Some(read),
                    cache_write: Some(write),
                    cost: rate(&m["cost"]).filter(|n| *n > 0.),
                    ..Default::default()
                },
                reasoning,
                route: "unknown",
                ..Default::default()
            },
        );
    }
    pub(super) fn resolve(&self, rows: &mut [Reading]) {
        if let [r] = rows
            && self.models.len() == 1
            && r.usage.model.as_deref().is_none_or(|s| !concrete(s))
        {
            r.usage.model = self.models.first().cloned();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn line(v: Value) -> LogMsg {
        LogMsg::Stdout(v.to_string())
    }

    #[test]
    fn sdk_snapshots_and_final_usage_do_not_stack() {
        let snapshot = |id: &str, out: u32, cost: f64| {
            line(
                json!({"type":"sdk_event","event":{"type":"message.updated","properties":{"info":{"id":id,"sessionID":"s","role":"assistant","modelID":"m","providerID":"p","cost":cost,"tokens":{"input":5,"output":out,"cache":{"read":20},"reasoning":2,"total":27+out}}}}}),
            )
        };
        let rows = decode(&[
            snapshot("first", 1, 0.),
            snapshot("first", 3, 0.5),
            snapshot("first", 3, 0.5),
            snapshot("second", 2, 0.),
            line(json!({"type":"token_usage","input_tokens":5,"output_tokens":2})),
        ]);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].usage.cost, Some(0.5));
        assert_eq!(rows[1].usage.cost, None);
        assert_eq!(rows[0].usage.output, Some(5));
        assert_eq!(rows[1].usage.cache_read, Some(20));
    }
    #[test]
    fn mixed_combos_never_inherit_the_last_model() {
        let msg = |m: &str| line(json!({"type":"assistant","message":{"model":m}}));
        let total = line(
            json!({"type":"result","subtype":"success","model":"planner","usage":{"input_tokens":12,"output_tokens":7}}),
        );
        assert_eq!(
            decode(&[msg("a"), total.clone()])[0].usage.model.as_deref(),
            Some("a")
        );
        assert_eq!(
            decode(&[msg("a"), msg("b"), total])[0]
                .usage
                .model
                .as_deref(),
            Some("planner")
        );
    }
    #[test]
    fn terminal_shapes_and_credits_are_not_dollars() {
        let agy = decode(&[
            line(json!({"event":"init","init":{"model":"gemini-4-carbon-medium"}})),
            line(
                json!({"event":"result","result":{"usage":{"input_tokens":9,"output_tokens":4,"thinking_tokens":3}}}),
            ),
        ]);
        assert_eq!(
            agy[0].usage.model.as_deref(),
            Some("gemini-4-carbon-medium")
        );
        assert_eq!(agy[0].usage.output, Some(4));
        let amp = line(
            json!({"type":"assistant","session_id":"T-123","message":{"id":"msg","usage":{"input_tokens":4,"output_tokens":7}}}),
        );
        assert_eq!(decode(&[amp.clone(), amp]).len(), 1);
        for msg in [
            json!({"type":"result","usage":{"inputTokens":9,"outputTokens":4}}),
            json!({"type":"completion","usage":{"input_tokens":9,"output_tokens":4,"factory_credits":9999}}),
            json!({"Usage":{"input_tokens":9,"output_tokens":4,"credits":9999}}),
        ] {
            let rows = decode(&[line(msg)]);
            assert_eq!(rows[0].usage.input, Some(9));
            assert_eq!(rows[0].usage.cost, None);
        }
    }
    #[tokio::test]
    async fn single_projection_for_every_executor_and_role() -> sqlx::Result<()> {
        use executors::executors::BaseCodingAgent;
        let (pool, session) = super::super::super::tests::fixture().await;
        for agent in BaseCodingAgent::all() {
            for kind in ["orchestrator", "standard"] {
                sqlx::query("UPDATE workspaces SET kind=?")
                    .bind(kind)
                    .execute(&pool)
                    .await?;
                sqlx::query("UPDATE sessions SET executor=?")
                    .bind(agent.to_string())
                    .execute(&pool)
                    .await?;
                let id = Uuid::new_v4();
                sqlx::query(
                    "INSERT INTO execution_processes(id,session_id,status) VALUES(?,?,'completed')",
                )
                .bind(id)
                .bind(session)
                .execute(&pool)
                .await?;
                let reading = || Reading {
                    usage: Meter {
                        input: Some(20),
                        output: Some(5),
                        model: Some("claude-sonnet-5-5".into()),
                        ..Default::default()
                    },
                    ..Default::default()
                };
                native(&pool, id, vec![reading()]).await?;
                for _ in 0..2 {
                    save(
                        &pool,
                        id,
                        "req",
                        Reading {
                            billed: Some(0.18),
                            prices: Some(json!({"input":2,"output":10})),
                            ..reading()
                        },
                    )
                    .await?;
                }
                let row = sqlx::query_as::<_, (String, i64, f64)>(
                    "SELECT source,input,cost FROM remediation_usage WHERE execution=?",
                )
                .bind(id)
                .fetch_one(&pool)
                .await?;
                assert_eq!(row, ("proxy".into(), 20, 0.00009));
                let billed = sqlx::query_scalar::<_, f64>(
                    "SELECT sum(billed) FROM usage_events WHERE execution=?",
                )
                .bind(id)
                .fetch_one(&pool)
                .await?;
                assert_eq!(billed, 0.18);
            }
        }
        Ok(())
    }
}
