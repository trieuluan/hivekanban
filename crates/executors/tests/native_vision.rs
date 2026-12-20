//! Opt-in live check with synthetic pixels. Requires installed CLI binaries and a
//! loopback HiveRouter route with vision. Uses the configured router's quota.
use executors::{
    agent_input::AgentInput,
    env::{ExecutionEnv, RepoContext},
    executors::{
        StandardCodingAgentExecutor,
        claude::ClaudeCode,
        codex::{Codex, ROUTER_BASE_URL_ENV},
    },
};
use serde_json::{Value, json};
use std::{collections::HashMap, time::Duration};
use tokio::io::{AsyncBufReadExt, BufReader};

#[tokio::test]
#[ignore = "uses local HiveRouter and the selected provider"]
async fn claude_vision() {
    probe("claude", Turn::Image).await;
}

#[tokio::test]
#[ignore = "uses local HiveRouter and the selected provider"]
async fn codex_vision() {
    probe("codex", Turn::Image).await;
}

#[tokio::test]
#[ignore = "uses local HiveRouter and the selected provider"]
async fn claude_image_steer() {
    probe("claude", Turn::ImageSteer).await;
}

#[tokio::test]
#[ignore = "uses local HiveRouter and the selected provider"]
async fn codex_image_steer() {
    probe("codex", Turn::ImageSteer).await;
}

fn sample(path: &std::path::Path, follow_up: bool) {
    image::RgbImage::from_fn(300, 160, |x, y| {
        let (x, y) = (x as i32, y as i32);
        image::Rgb(if (x - 65).pow(2) + (y - 80).pow(2) < 48 * 48 {
            if follow_up { [0, 255, 0] } else { [0, 0, 255] }
        } else if (162..260).contains(&x) && (34..132).contains(&y) {
            if follow_up {
                [255, 255, 0]
            } else {
                [255, 0, 0]
            }
        } else {
            [255; 3]
        })
    })
    .save(path)
    .unwrap();
}
#[tokio::test]
#[ignore = "uses installed AGY with a temporary workspace"]
async fn agy_staged_image() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join(".vibe-attachments");
    std::fs::create_dir(&dir).unwrap();
    sample(&dir.join("sample.png"), false);
    let agent: executors::executors::antigravity::Antigravity =
        serde_json::from_value(json!({})).unwrap();
    let env = ExecutionEnv::new(RepoContext::default(), false, String::new());
    let mut run=agent.spawn(tmp.path(),"Name the colours and shapes from left to right. Use the image viewer only. Four English words. ![sample](.vibe-attachments/sample.png)",&env).await.unwrap();
    let mut lines = BufReader::new(run.child.inner().stdout.take().unwrap()).lines();
    let answer = tokio::time::timeout(Duration::from_secs(90), async {
        let mut text = String::new();
        while let Some(line) = lines.next_line().await.unwrap() {
            if let Ok(event) = serde_json::from_str::<Value>(&line)
                && let Some(reply) = event.pointer("/Message/text").and_then(Value::as_str)
            {
                text.push_str(reply);
            }
        }
        text.to_lowercase()
            .replace(',', "")
            .contains("blue circle red square")
    })
    .await;
    let _ = run.child.kill().await;
    assert!(answer.unwrap());
}

#[tokio::test]
#[ignore = "uses local HiveRouter and the selected provider"]
async fn codex_text_steer() {
    probe("codex", Turn::TextSteer).await;
}

#[derive(Clone, Copy, PartialEq)]
enum Turn {
    Image,
    ImageSteer,
    TextSteer,
}

async fn probe(cli: &str, turn: Turn) {
    let steer = turn != Turn::Image;
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path();
    let model =
        std::env::var("HIVE_VISION_MODEL").expect("set HIVE_VISION_MODEL to a vision route");
    let router = "http://127.0.0.1:20128/v1";
    let mut session = None::<String>;
    for follow_up in [false, true] {
        let src = tempfile::tempdir().unwrap();
        let path = src.path().join("sample.png");
        sample(&path, follow_up);
        let prompt = "Name the colours and shapes from left to right in the newest attached image. No tools or files. Answer only in four English words. ![sample](.vibe-attachments/sample.png)";
        let input = AgentInput::prepare(
            prompt.to_owned(),
            HashMap::from([(".vibe-attachments/sample.png".to_string(), path)]),
        )
        .await;
        assert_eq!(input.images.len(), 1);
        drop(src);
        let mut env = ExecutionEnv::new(RepoContext::default(), false, String::new());
        if !steer {
            env.images = input.images.clone();
        }
        env.insert("HOME", home.to_string_lossy());
        env.insert("CODEX_HOME", home.to_string_lossy());
        env.insert("CLAUDE_CONFIG_DIR", home.to_string_lossy());
        let agent: Box<dyn StandardCodingAgentExecutor> = if cli == "claude" {
            env.insert("ANTHROPIC_BASE_URL", router);
            env.insert("ANTHROPIC_AUTH_TOKEN", "local");
            env.insert("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1");
            let agent: ClaudeCode = serde_json::from_value(json!({
                "base_command_override":"claude","model":model,
                "disable_api_key":true,"additional_params":["--tools ''"]
            }))
            .unwrap();
            Box::new(agent)
        } else {
            env.insert(ROUTER_BASE_URL_ENV, router);
            let agent: Codex = serde_json::from_value(json!({
                "base_command_override":"codex","model":model,
                "sandbox":"read-only","ask_for_approval":"never"
            }))
            .unwrap();
            Box::new(agent)
        };
        let mut run = match &session {
            Some(id) => agent
                .spawn_follow_up(home, &input.text, id, None, &env)
                .await
                .unwrap(),
            None => agent
                .spawn(
                    home,
                    if steer {
                        "Say ready. An image will follow. Do not use tools."
                    } else {
                        &input.text
                    },
                    &env,
                )
                .await
                .unwrap(),
        };
        let mut lines = BufReader::new(run.child.inner().stdout.take().unwrap()).lines();
        let result = tokio::time::timeout(Duration::from_secs(90), async {
            let mut answer = false;
            let mut pending = steer.then_some(input);
            while let Some(line) = lines.next_line().await.unwrap() {
                assert!(!line.contains("iVBORw0KGgo"));
                let Ok(event) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let kind = event["type"]
                    .as_str()
                    .or(event["method"].as_str())
                    .unwrap_or_default();
                if !follow_up
                    && let Some(id) = event
                        .pointer("/params/thread/id")
                        .or_else(|| event.get("session_id"))
                        .and_then(Value::as_str)
                {
                    session = Some(id.to_owned());
                }
                if matches!(kind, "turn/started" | "system")
                    && let Some(next) = pending.take()
                {
                    let handle = run.steer.as_ref().unwrap();
                    if turn == Turn::TextSteer {
                        handle
                            .steer("Reply only with kiwi zebra".into())
                            .await
                            .unwrap();
                    } else {
                        handle.steer_input(prompt.to_string(), next).await.unwrap();
                    }
                }
                let item = &event["params"]["item"];
                assert!(!matches!(
                    item["type"].as_str(),
                    Some(
                        "commandExecution"
                            | "fileChange"
                            | "mcpToolCall"
                            | "imageView"
                            | "webSearch"
                            | "dynamicToolCall"
                    )
                ));
                assert!(!line.contains("\"type\":\"tool_use\""));
                if kind == "thread/tokenUsage/updated" {
                    println!(
                        "Codex usage {}",
                        event
                            .pointer("/params/tokenUsage/last")
                            .unwrap_or(&Value::Null)
                    );
                }
                if kind == "result" {
                    println!(
                        "Claude input tokens {}",
                        event.pointer("/usage/input_tokens").unwrap_or(&Value::Null)
                    );
                }
                if kind == "result" || kind == "item/completed" || kind == "assistant" {
                    let response = event
                        .pointer("/params/item/text")
                        .or_else(|| event.pointer("/message/content/0/text"))
                        .or_else(|| event.get("result"))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let words = response
                        .to_lowercase()
                        .split(|c: char| !c.is_alphabetic())
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join(" ");
                    answer |= words.contains(if turn == Turn::TextSteer {
                        "kiwi zebra"
                    } else if follow_up {
                        "green circle yellow square"
                    } else {
                        "blue circle red square"
                    });
                }
                if matches!(kind, "result" | "turn/completed") && (!steer || answer) {
                    break;
                }
            }
            answer
        })
        .await;
        if let Some(cancel) = run.cancel {
            cancel.cancel();
        }
        let _ = run.child.kill().await;
        assert!(
            result.expect("CLI timeout"),
            "vision answer missing, follow_up={follow_up}"
        );
        assert!(session.is_some());
        if steer {
            break;
        }
    }
}
