//! Choices are part of the hashed plan. Only indices travel back from the UI.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct ChoiceGroup {
    label: String,
    options: Vec<String>,
    #[serde(default)]
    multiple: bool,
    #[serde(default)]
    required: bool,
    #[serde(default)]
    recommended: Option<String>,
}

fn valid_label(s: &str) -> bool {
    !s.is_empty() && s.trim() == s && s.chars().count() <= 160 && !s.contains(char::is_control)
}

impl ChoiceGroup {
    fn valid(&self) -> bool {
        valid_label(&self.label)
            && (2..=12).contains(&self.options.len())
            && self
                .options
                .iter()
                .enumerate()
                .all(|(i, s)| valid_label(s) && !self.options[..i].contains(s))
            && self
                .recommended
                .as_ref()
                .is_none_or(|s| self.options.contains(s))
    }
}

pub fn groups(plan: &str) -> Vec<ChoiceGroup> {
    // Only a leading declaration is authoritative. Ignore examples in the body.
    let first = plan.trim_start().lines().next().unwrap_or_default();
    if let Some(raw) = first.strip_prefix("<!-- hivekanban:choices ") {
        return raw
            .strip_suffix(" -->")
            .filter(|s| s.len() <= 16384 && !s.contains("-->"))
            .and_then(|s| serde_json::from_str::<Vec<ChoiceGroup>>(s).ok())
            .filter(|groups| {
                groups.len() <= 8
                    && groups.iter().enumerate().all(|(i, g)| {
                        g.valid() && !groups[..i].iter().any(|other| other.label == g.label)
                    })
            })
            .unwrap_or_default();
    }
    legacy_table(plan).into_iter().collect()
}

// A single comparison table with explicit option columns is a shortcut only.
// Never turn an old plan into a mandatory decision.
fn legacy_table(plan: &str) -> Option<ChoiceGroup> {
    let mut lines = plan.lines().map(str::trim).peekable();
    let mut fence = None;
    let mut found = None;
    while let Some(line) = lines.next() {
        if let Some((marker, length)) = fence {
            if line.len() >= length && line.trim_matches(marker).is_empty() {
                fence = None;
            }
            continue;
        }
        if line.starts_with("```") || line.starts_with("~~~") {
            let marker = if line.starts_with('`') { '`' } else { '~' };
            fence = Some((marker, line.len() - line.trim_start_matches(marker).len()));
            continue;
        }
        if !line.starts_with('|')
            || !line.ends_with('|')
            || !lines
                .peek()
                .is_some_and(|s| s.starts_with('|') && s.contains("---"))
        {
            continue;
        }
        let options: Vec<_> = line
            .trim_matches('|')
            .split('|')
            .skip(1)
            .take(13)
            .map(|s| s.trim().to_owned())
            .collect();
        let separator = lines.peek()?.trim_matches('|');
        if separator.split('|').count() != options.len() + 1
            || !separator.split('|').all(|s| {
                let dashes = s.trim().trim_matches(':');
                dashes.len() >= 3 && dashes.bytes().all(|b| b == b'-')
            })
        {
            continue;
        }
        if !options.iter().all(|s| {
            ["Hướng ", "Phương án ", "Option ", "Approach "]
                .iter()
                .any(|prefix| {
                    s.strip_prefix(prefix).is_some_and(|tail| {
                        tail.starts_with(|c: char| c.is_ascii_uppercase() || c.is_ascii_digit())
                            && tail[1..].starts_with([' ', ':'])
                    })
                })
        }) {
            continue;
        }
        let group = ChoiceGroup {
            label: "Options".into(),
            options,
            multiple: false,
            required: false,
            recommended: None,
        };
        if group.valid() {
            if found.is_some() {
                return None;
            }
            found = Some(group);
        }
    }
    found
}

pub fn decision_note(
    groups: &[ChoiceGroup],
    selections: &[Vec<usize>],
    note: Option<String>,
    approve: bool,
) -> Result<Option<String>> {
    ensure!(
        selections.is_empty() || selections.len() == groups.len(),
        "Invalid plan choice groups"
    );
    let mut lines = vec![];
    for (i, group) in groups.iter().enumerate() {
        let picks = selections.get(i).map(Vec::as_slice).unwrap_or_default();
        ensure!(
            !approve || !group.required || !picks.is_empty(),
            "Missing required choice: {}",
            group.label
        );
        ensure!(
            picks.len() <= group.options.len() && (group.multiple || picks.len() <= 1),
            "Invalid selection count"
        );
        let mut labels = vec![];
        for (j, &idx) in picks.iter().enumerate() {
            ensure!(
                idx < group.options.len() && !picks[..j].contains(&idx),
                "Invalid plan option"
            );
            labels.push(group.options[idx].as_str());
        }
        if !labels.is_empty() {
            lines.push(format!("{}: {}", group.label, labels.join(", ")));
        }
    }
    if lines.is_empty() {
        return Ok(note);
    }
    if let Some(text) = note {
        lines.push(text);
    }
    Ok(Some(lines.join("\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAN: &str = r#"<!-- hivekanban:choices [{"label":"Palette","options":["Neutral","Warm"],"required":true,"recommended":"Neutral"},{"label":"Extras","multiple":true,"options":["SVG","Glass"]}] -->
# Plan"#;

    #[test]
    fn validate_before_approval_and_allow_partial_replan() {
        let g = groups(PLAN);
        assert_eq!(g.len(), 2);
        assert!(decision_note(&g, &[], None, true).is_err());
        assert!(decision_note(&g, &[vec![], vec![1]], None, true).is_err());
        assert_eq!(
            decision_note(&g, &[], Some("revise".into()), false)
                .unwrap()
                .as_deref(),
            Some("revise")
        );
        assert_eq!(
            decision_note(&g, &[vec![], vec![0]], None, false)
                .unwrap()
                .as_deref(),
            Some("Extras: SVG")
        );
        for invalid in [
            vec![vec![1]],
            vec![vec![0, 1], vec![]],
            vec![vec![1], vec![0, 0]],
            vec![vec![9], vec![]],
        ] {
            assert!(decision_note(&g, &invalid, None, true).is_err());
        }
        let picks = [vec![1], vec![0, 1]];
        for _ in 0..2 {
            assert_eq!(
                decision_note(&g, &picks, Some("test".into()), true)
                    .unwrap()
                    .as_deref(),
                Some("Palette: Warm\nExtras: SVG, Glass\ntest")
            );
        }
        assert!(decision_note(&groups("# Replanned"), &picks, None, true).is_err());
    }

    #[test]
    fn examples_and_broken_metadata_do_not_force_choices() {
        for text in [
            "# Legacy".to_owned(),
            format!("```\n{PLAN}\n```"),
            PLAN.replace("Warm", "Neutral"),
            PLAN.replace("Neutral", ""),
            PLAN.replace("true", "???"),
        ] {
            assert!(groups(&text).is_empty());
            assert!(decision_note(&groups(&text), &[], None, true).is_ok());
        }
    }

    #[test]
    fn legacy_palette_table_is_optional() {
        let text = "| Token / Metric | Hướng A — Neutral | Hướng B — Warm | Hướng C — Soft Ice |\n|---|---|---|---|";
        let g = groups(text);
        assert!(decision_note(&g, &[], None, true).unwrap().is_none());
        assert_eq!(
            decision_note(&g, &[vec![2]], None, true)
                .unwrap()
                .as_deref(),
            Some("Options: Hướng C — Soft Ice")
        );
        assert!(groups(&format!("```md\n{text}\n```")).is_empty());
        assert!(groups(&format!("{text}\n{text}")).is_empty());
    }
}
