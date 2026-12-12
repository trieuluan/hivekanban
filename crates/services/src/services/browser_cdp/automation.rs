//! Trusted input is planned once for both Electron and standalone Chromium.
//! Only these constructors produce CDP commands. No raw CDP method comes from MCP.
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize, Debug)]
pub struct Step {
    pub method: &'static str,
    pub params: Value,
    pub delay_ms: u64,
}

#[derive(Deserialize, Serialize, Debug)]
pub struct Gesture {
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub end_x: Option<f64>,
    pub end_y: Option<f64>,
    pub duration_ms: Option<u64>,
    pub scale: Option<f64>,
}

pub fn keys(chord: &str, phase: &str) -> Result<Vec<Step>> {
    ensure!(
        matches!(phase, "press" | "down" | "up"),
        "Expected press, down or up"
    );
    let mut parts = chord.split('+').collect::<Vec<_>>();
    let key = parts.pop().unwrap_or_default();
    let mut modifiers = 0;
    for part in parts {
        modifiers |= match part.to_ascii_lowercase().as_str() {
            "alt" | "option" => 1,
            "ctrl" | "control" => 2,
            "cmd" | "meta" | "command" => 4,
            "shift" => 8,
            _ => bail!("Unsupported modifier {part}"),
        };
    }
    let (code, vk) = match key {
        "Escape" => (key.to_owned(), 27),
        "Tab" => (key.to_owned(), 9),
        "Enter" => (key.to_owned(), 13),
        "Backspace" => (key.to_owned(), 8),
        "Delete" => (key.to_owned(), 46),
        "ArrowLeft" => (key.to_owned(), 37),
        "ArrowUp" => (key.to_owned(), 38),
        "ArrowRight" => (key.to_owned(), 39),
        "ArrowDown" => (key.to_owned(), 40),
        "Home" => (key.to_owned(), 36),
        "End" => (key.to_owned(), 35),
        "PageUp" => (key.to_owned(), 33),
        "PageDown" => (key.to_owned(), 34),
        "Space" | " " => ("Space".into(), 32),
        "Shift" => ("ShiftLeft".into(), 16),
        "Control" => ("ControlLeft".into(), 17),
        "Alt" => ("AltLeft".into(), 18),
        "Meta" => ("MetaLeft".into(), 91),
        _ if key.len() == 1 && key.as_bytes()[0].is_ascii_alphanumeric() => {
            let c = key.to_ascii_uppercase();
            (
                format!(
                    "{}{c}",
                    if c.as_bytes()[0].is_ascii_digit() {
                        "Digit"
                    } else {
                        "Key"
                    }
                ),
                c.as_bytes()[0],
            )
        }
        _ => bail!("Unsupported key {key}. Use preview_type for text"),
    };
    let key = if key == "Space" { " " } else { key };
    let mut steps = vec![];
    for down in [true, false] {
        if (down && phase == "up") || (!down && phase == "down") {
            continue;
        }
        let mut params = json!({
            "type": if down {"rawKeyDown"} else {"keyUp"},
            "key": key, "code": code, "windowsVirtualKeyCode": vk, "modifiers": modifiers
        });
        if down && modifiers & 6 != 0 && key.eq_ignore_ascii_case("a") {
            params["commands"] = json!(["selectAll"]);
        }
        if down && modifiers & 7 == 0 && (key.len() == 1 || key == "Enter") {
            params["type"] = json!("keyDown");
            params["text"] = json!(if key == "Enter" { "\r" } else { key });
        }
        steps.push(Step {
            method: "Input.dispatchKeyEvent",
            params,
            delay_ms: 0,
        });
    }
    Ok(steps)
}

impl Gesture {
    pub fn plan(&self) -> Result<Vec<Step>> {
        let (x, y) = (self.x, self.y);
        let valid = |n: f64| (0.0..=16384.0).contains(&n);
        ensure!(valid(x) && valid(y), "Expected viewport CSS coordinates");
        let kind = self.kind.as_str();
        let duration = self
            .duration_ms
            .unwrap_or(if kind == "long_press" { 650 } else { 300 });
        ensure!(duration <= 3000, "Maximum gesture duration is 3000ms");
        let moves = matches!(kind, "drag" | "swipe");
        let (ex, ey) = if moves {
            self.end_x
                .zip(self.end_y)
                .filter(|(a, b)| valid(*a) && valid(*b))
                .ok_or_else(|| anyhow::anyhow!("Provide end_x and end_y"))?
        } else {
            (x, y)
        };
        let mut steps = Vec::new();
        let n = (duration / 16).clamp(2, 60);
        if matches!(kind, "tap" | "long_press" | "swipe" | "pinch") {
            let scale = self.scale.unwrap_or(1.5);
            ensure!((0.25..=4.).contains(&scale), "Invalid pinch scale");
            let point = |t: f64| {
                if kind == "pinch" {
                    let r = 30. * (1. + (scale - 1.) * t);
                    json!([{"id":0,"x":x-r,"y":y},{"id":1,"x":x+r,"y":y}])
                } else {
                    json!([{"id":0,"x":x+(ex-x)*t,"y":y+(ey-y)*t}])
                }
            };
            let mut touch = |event: &str, points: Value, delay_ms| {
                steps.push(Step {
                    method: "Input.dispatchTouchEvent",
                    params: json!({"type":event,"touchPoints":points}),
                    delay_ms,
                })
            };
            touch("touchStart", point(0.), 0);
            if moves || kind == "pinch" {
                for i in 1..=n {
                    touch("touchMove", point(i as f64 / n as f64), duration / n);
                }
            }
            touch(
                "touchEnd",
                json!([]),
                if kind == "long_press" { duration } else { 0 },
            );
        } else {
            ensure!(
                matches!(
                    kind,
                    "move" | "down" | "up" | "click" | "double_click" | "right_click" | "drag"
                ),
                "Unknown pointer gesture"
            );
            let (button, mask) = if kind == "right_click" {
                ("right", 2)
            } else {
                ("left", 1)
            };
            let mut mouse = |event: &str, x: f64, y: f64, buttons: i32, count: i32, delay_ms| {
                let button = if event == "mouseMoved" && buttons == 0 {
                    "none"
                } else {
                    button
                };
                steps.push(Step {
                    method: "Input.dispatchMouseEvent",
                    params: json!({
                        "type":event, "x":x, "y":y, "button":button,
                        "buttons":buttons, "clickCount":count
                    }),
                    delay_ms,
                })
            };
            if kind != "up" {
                mouse("mouseMoved", x, y, 0, 0, 0);
            }
            for count in 1..=if kind == "double_click" { 2 } else { 1 } {
                if !matches!(kind, "up" | "move") {
                    mouse("mousePressed", x, y, mask, count, 0);
                }
                if moves {
                    for i in 1..=n {
                        let t = i as f64 / n as f64;
                        mouse(
                            "mouseMoved",
                            x + (ex - x) * t,
                            y + (ey - y) * t,
                            mask,
                            0,
                            duration / n,
                        );
                    }
                }
                if !matches!(kind, "down" | "move") {
                    mouse("mouseReleased", ex, ey, 0, count, 0);
                }
            }
        }
        Ok(steps)
    }
}

pub const PROBE: &str = concat!("(", include_str!("probe.js"), ")");
pub fn probe(options: Value) -> String {
    format!("{}({options})", PROBE)
}

pub type Routes = std::collections::BTreeMap<String, Value>;
pub fn local_origin(raw: &str) -> Result<String> {
    let url = url::Url::parse(raw)?;
    ensure!(
        matches!(url.scheme(), "http" | "https")
            && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")),
        "Only loopback QA apps are supported"
    );
    Ok(url.origin().ascii_serialization())
}
pub fn validate_routes(origin: &str, routes: &Routes) -> Result<()> {
    ensure!(
        local_origin(origin)? == origin,
        "Expected an exact local origin with no path"
    );
    ensure!(
        !routes.is_empty() && routes.len() <= 40 && serde_json::to_vec(routes)?.len() <= 512 * 1024,
        "Expected 1-40 fixtures, maximum 512 KiB"
    );
    for path in routes.keys() {
        ensure!(
            path.starts_with("/api/")
                && !path.contains(['?', '#', '*', '\\'])
                && url::Url::parse(&format!("{origin}{path}"))?.path() == path,
            "Expected an exact /api/... path without query"
        );
    }
    Ok(())
}
pub fn validate_start_path(path: Option<&str>, reload: bool) -> Result<()> {
    if let Some(path) = path {
        ensure!(
            !reload
                && path.starts_with('/')
                && !path.starts_with("//")
                && !path.contains('\\')
                && !path.chars().any(char::is_control),
            "Use a same-origin path from about:blank without reload"
        );
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_keys() {
        let k = keys("Escape", "press").unwrap();
        assert_eq!(k[0].params["windowsVirtualKeyCode"], 27);
        assert_eq!(k[1].params["type"], "keyUp");
        assert_eq!(keys("Shift+Tab", "down").unwrap()[0].params["modifiers"], 8);
        assert_eq!(
            keys("Cmd+a", "press").unwrap()[0].params["commands"][0],
            "selectAll"
        );
        assert!(keys("bogus+Enter", "press").is_err());
    }
    #[test]
    fn start_path_stays_on_origin() {
        assert!(validate_start_path(Some("/chart?demo=1"), false).is_ok());
        for invalid in [
            "//example.org",
            "/\\example.org",
            "https://example.org",
            "/\n/other",
        ] {
            assert!(validate_start_path(Some(invalid), false).is_err());
        }
        assert!(validate_start_path(Some("/"), true).is_err());
    }
    #[test]
    fn gestures() {
        let mut g: Gesture = serde_json::from_value(json!({"kind":"drag","x":50,"y":100})).unwrap();
        assert!(g.plan().is_err());
        g.end_x = Some(200.);
        g.end_y = Some(101.);
        let p = g.plan().unwrap();
        assert_eq!(p[2].params["buttons"], 1);
        assert_eq!(p.last().unwrap().params["buttons"], 0);
        g.kind = "pinch".into();
        let p = g.plan().unwrap();
        assert_eq!(p[0].params["touchPoints"].as_array().unwrap().len(), 2);
        assert_eq!(p.last().unwrap().params["touchPoints"], json!([]));
    }
}
