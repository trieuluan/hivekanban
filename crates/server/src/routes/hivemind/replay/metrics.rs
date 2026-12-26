use super::{Value, json};
use services::services::remediation::{meter::Reading, usage::Meter};
use std::collections::BTreeMap;

#[derive(Default)]
pub(super) struct Usage {
    requests: Vec<Reading>,
    input: u64,
    output: u64,
    cached: u64,
    cost: f64,
    priced: usize,
    unknown_cache: bool,
}

impl Usage {
    pub fn stream(&mut self, body: &str) {
        for line in body.lines().rev().filter_map(|l| l.strip_prefix("data:")) {
            if let Ok(event) = serde_json::from_str::<Value>(line)
                && event["type"] == "response.completed"
            {
                self.record(&event["response"]);
                break;
            }
        }
    }
    pub fn record(&mut self, data: &Value) {
        let u = &data["usage"];
        let read = |a: &Value, b: &Value, c: &Value| {
            a.as_u64()
                .or_else(|| b.as_u64())
                .or_else(|| c.as_u64())
                .filter(|n| *n <= 1_000_000_000)
        };
        let Some(i) = read(
            &u["input_tokens"],
            &u["prompt_tokens"],
            &data["prompt_eval_count"],
        ) else {
            return;
        };
        let Some(o) = read(
            &u["output_tokens"],
            &u["completion_tokens"],
            &data["eval_count"],
        ) else {
            return;
        };
        let cache = read(
            &u["input_tokens_details"]["cached_tokens"],
            &u["prompt_tokens_details"]["cached_tokens"],
            &u["cached_tokens"],
        );
        let c = cache.unwrap_or(0);
        if c > i {
            return;
        }
        self.unknown_cache |= cache.is_none();
        // Store normalized counts only. The shared meter applies tiers per request.
        let written = read(
            &u["input_tokens_details"]["cache_write_tokens"],
            &u["cache_creation_input_tokens"],
            &Value::Null,
        )
        .unwrap_or(0);
        let reasoning = read(
            &u["output_tokens_details"]["reasoning_tokens"],
            &u["completion_tokens_details"]["reasoning_tokens"],
            &u["reasoning_tokens"],
        )
        .unwrap_or(0);
        if written + c > i || reasoning > o {
            return;
        }
        self.requests.push(Reading {
            usage: Meter {
                input: Some((i - c - written) as i64),
                output: Some(o as i64),
                cache_read: Some(c as i64),
                cache_write: Some(written as i64),
                ..Default::default()
            },
            reasoning: reasoning as i64,
            one_hour: u["cache_creation_1h_input_tokens"]
                .as_u64()
                .unwrap_or(0)
                .min(written) as i64,
            ..Default::default()
        });
        self.input += i;
        self.output += o;
        self.cached += c;
        if let Some(cost) = u["cost"].as_f64().filter(|v| *v >= 0.0 && *v < 1e9) {
            self.cost += cost;
            self.priced += 1;
        }
    }
    fn estimate(&mut self, model: &str, rates: &Value) -> Option<f64> {
        if self.unknown_cache {
            return None;
        }
        let (provider, name) = model.split_once('/').unwrap_or(("", model));
        self.requests
            .iter_mut()
            .map(|r| {
                r.provider = Some(provider.to_owned());
                r.usage.model = Some(name.to_owned());
                r.prices = rates.is_object().then(|| rates.clone());
                r.estimate_usd()
            })
            .sum()
    }
    pub fn report(&mut self, calls: usize, model: &str, ms: u64) -> Value {
        let rates = std::env::var("HIVEDECK_REPLAY_PRICING")
            .ok()
            .and_then(|v| serde_json::from_str::<Value>(&v).ok())
            .unwrap_or_default();
        let complete = calls > 0 && self.requests.len() == calls;
        let reported = complete && self.priced == calls;
        let usd = if reported {
            Some(self.cost)
        } else if complete {
            self.estimate(model, &rates[model])
        } else {
            None
        };
        json!({"calls":calls,"ms":ms,"input":complete.then_some(self.input),"output":complete.then_some(self.output),
        "cached":(complete&&!self.unknown_cache).then_some(self.cached),"tokens":complete.then_some(self.input+self.output),
        "usd":usd,"estimated":usd.is_some()&&!reported})
    }
}

pub(super) fn quality(
    base: &BTreeMap<String, String>,
    changes: &BTreeMap<String, String>,
) -> Value {
    let (mut added, mut removed, mut warnings, mut blockers) = (0, 0, 0, 0);
    for (path, text) in changes {
        let old = base.get(path).map_or("", String::as_str);
        if old == text {
            continue;
        }
        let diff = similar::TextDiff::configure()
            .timeout(std::time::Duration::from_millis(100))
            .diff_lines(old, text.as_str());
        for line in diff.iter_all_changes() {
            match line.tag() {
                similar::ChangeTag::Delete => {
                    removed += 1;
                    continue;
                }
                similar::ChangeTag::Equal => continue,
                similar::ChangeTag::Insert => added += 1,
            }
            let s = line.value().trim();
            if [
                "<<<<<<<",
                ">>>>>>>",
                "debugger;",
                "debugger ",
                "breakpoint()",
            ]
            .iter()
            .any(|x| s.starts_with(x))
                || s == "debugger"
                || [
                    "// @ts-nocheck",
                    "// @ts-ignore",
                    "/* eslint-disable",
                    "// eslint-disable",
                    "test.skip(",
                    "it.only(",
                    "test.only(",
                ]
                .iter()
                .any(|x| s.starts_with(x))
            {
                blockers += 1;
            } else if [
                "// TODO",
                "// FIXME",
                "console.log(",
                "console.debug(",
                "# TODO",
                "# FIXME",
            ]
            .iter()
            .any(|x| s.starts_with(x))
            {
                warnings += 1;
            }
        }
    }
    json!({"added":added,"removed":removed,"warnings":warnings,"blockers":blockers})
}

pub(super) fn compare(arms: &[Value]) -> Option<Value> {
    let [a, b] = arms else { return None };
    let delta = |a: f64, b: f64| {
        if a == b {
            0.0
        } else {
            100.0 * (a - b) / a.max(b)
        }
    };
    let (x, y) = (&a["metrics"], &b["metrics"]);
    let gain = |k: &str| Some(delta(x[k].as_f64()?, y[k].as_f64()?));
    let blockers = b["quality"]["blockers"].as_u64()?;
    let warnings = b["quality"]["warnings"].as_u64()?;
    let quality = delta(a["quality"]["warnings"].as_f64()?, warnings as f64);
    let edits = delta(a["revisions"].as_f64()?, b["revisions"].as_f64()?);
    let tokens = gain("tokens")?;
    let time = gain("ms")?;
    let cost = gain("usd").filter(|_| x["estimated"] == y["estimated"]);
    let points =
        (tokens * 0.20 + time * 0.25 + edits * 0.15 + quality * 0.20 + cost.unwrap_or(0.0) * 0.20)
            .round() as i64;
    Some(
        json!({"points":points,"tokens":tokens,"time":time,"cost":cost,"revisions":edits,"quality":quality,
    "eligible":blockers==0 && quality>=0.0 && cost.is_some_and(|v|v>=-20.0) && tokens>=-20.0 && time>=-25.0}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn final_event_once_cache_and_reasoning_are_subsets() {
        let mut u = Usage::default();
        let event = json!({"type":"response.completed","response":{"usage":{"input_tokens":100,"input_tokens_details":{"cached_tokens":60},"output_tokens":20,"output_tokens_details":{"reasoning_tokens":10}}}});
        u.stream(&format!(
            "data: {event}\r\n\r\ndata: {event}\r\n\r\ndata: [DONE]\n"
        ));
        let r = u.report(1, "fixture", 42);
        assert_eq!(r["tokens"], 120);
        assert_eq!(r["cached"], 60);
        assert_eq!(
            u.estimate("fixture", &json!({"input":2,"output":10,"cached":0.1})),
            Some(286.0 / 1e6)
        );
        assert_eq!(u.estimate("fixture", &Value::Null), None);
        assert!(u.report(2, "fixture", 42)["tokens"].is_null());
    }
    #[test]
    fn per_request_prices_handle_cache_creation_and_long_context() {
        let mut u = Usage::default();
        for n in [100, 101] {
            u.record(&json!({"usage":{"input_tokens":n,"output_tokens":2,
                "input_tokens_details":{"cached_tokens":40,"cache_write_tokens":10},
                "output_tokens_details":{"reasoning_tokens":1}}}));
        }
        let price = json!({"input":2,"output":10,"cached":1,"cache_creation":3,"reasoning":20,"long_context":{"threshold":100,"input":4}});
        let cost = u.estimate("codex/model", &price).unwrap();
        assert!((cost - 504.0 / 1e6).abs() < 1e-10);
    }
    #[test]
    fn complete_usage_only() {
        let mut u = Usage::default();
        u.record(&json!({"usage":{"prompt_tokens":12,"completion_tokens":2,"cost":0.1}}));
        u.record(&json!({"usage":{"prompt_tokens":2,"completion_tokens":3,"cost":0.0}}));
        let r = u.report(2, "fixture", 100);
        assert_eq!(r["tokens"], 19);
        assert_eq!(r["usd"], 0.1);
        assert_eq!(r["estimated"], false);
        assert!(r["cached"].is_null());
        u.record(&json!({"prompt_eval_count":1,"eval_count":2}));
        assert_eq!(u.report(3, "fixture", 100)["tokens"], 22);
        assert!(u.report(3, "fixture", 100)["usd"].is_null());
        u.record(&json!({"usage":{"prompt_tokens":12,"completion_tokens":2,"cached_tokens":13}}));
        assert!(u.report(4, "fixture", 100)["tokens"].is_null());
    }
    #[test]
    fn only_introduced_lines_are_checked() {
        let a = BTreeMap::from([("a.js".into(), "debugger;\nold\n".into())]);
        let b = BTreeMap::from([
            ("a.js".into(), "debugger;\n// TODO later\n".into()),
            ("b.js".into(), "  // @ts-ignore\nconsole.log(1)\n".into()),
        ]);
        assert_eq!(
            quality(&a, &b),
            json!({"added":3,"removed":1,"warnings":2,"blockers":1})
        );
    }
    #[test]
    fn equal_pass_gate_requires_pricing_and_no_quality_regression() {
        let a = json!({"metrics":{"tokens":100,"ms":200,"usd":0.5,"estimated":true},"revisions":1,"quality":{"warnings":0,"blockers":0}});
        let mut b = a.clone();
        b["metrics"]["tokens"] = json!(50);
        let score = |b: &Value| compare(&[a.clone(), b.clone()]).unwrap();
        assert_eq!(score(&b)["points"], 10);
        assert_eq!(score(&b)["eligible"], true);
        b["quality"]["warnings"] = json!(1);
        assert_eq!(score(&b)["eligible"], false);
        b["quality"]["warnings"] = json!(0);
        b["metrics"]["usd"] = json!(0.7);
        assert_eq!(score(&b)["eligible"], false);
        b["metrics"]["usd"] = Value::Null;
        assert_eq!(score(&b)["eligible"], false);
        assert!(compare(&[a]).is_none());
    }
}
