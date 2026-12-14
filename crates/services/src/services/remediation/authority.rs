//! Authorization is separate from readiness (busy, preflight, budget, review).
use super::*;
use api_types::remediation::Effect;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum Authority {
    Automatic,
    Owner,
    Forbidden,
}

pub(super) const CREW_LIMITS: &str = "Stay inside the registered worktree and approved scope. Routine local code, builds and tests must respect read-only limits. No shared data writes, deployments, external connections or Demo effects without specific Owner authorization. Never execute live trades, destroy important data or override policy.\n";

pub(super) fn required(effect: Effect) -> Authority {
    match effect {
        Effect::Worktree | Effect::LocalRead => Authority::Automatic,
        Effect::DatabaseWrite | Effect::Deployment | Effect::External | Effect::Demo => {
            Authority::Owner
        }
        Effect::LiveTrade | Effect::Destructive | Effect::PolicyOverride => Authority::Forbidden,
    }
}

pub(super) fn validate_option(action: &str, effect: Option<Effect>) -> Result<()> {
    // Never infer authority from an agent's description, including a local label.
    if let Some(effect) = effect {
        ensure!(
            required(effect) != Authority::Forbidden,
            "Prohibited effect. Offer a safe alternative."
        );
        ensure!(
            action == "resume" || effect == Effect::LocalRead,
            "Effect exceeds read-only scope"
        );
    }
    Ok(())
}

// A technical finding cannot carry an external action into the automatic queue.
// Only upgrade risk. A local label never downgrades a design decision or a hold.
pub(super) fn classify_report(r: &mut Report) -> Result<()> {
    let mut owner = false;
    for effect in r.effect.into_iter().chain(
        r.brief
            .iter()
            .flat_map(|b| b.options.iter().filter_map(|o| o.effect)),
    ) {
        match required(effect) {
            Authority::Forbidden => {
                anyhow::bail!("Prohibited effect. No grant can authorize this action.")
            }
            Authority::Owner => owner = true,
            Authority::Automatic => {}
        }
    }
    if owner
        && matches!(
            r.kind.as_str(),
            "FIXABLE_BUG" | "EVIDENCE_GAP" | "CAPTAIN_REVIEW"
        )
    {
        r.kind = "EXTERNAL_LIMIT".into();
    }
    Ok(())
}

pub(super) fn route(f: &Finding, settings: &Settings) -> Authority {
    if f.waiting(settings) || f.pending_inspection().is_some() {
        return Authority::Owner;
    }
    if !settings.enabled || f.paused {
        return Authority::Forbidden;
    }
    if f.preflight() && f.inspectable {
        return Authority::Automatic;
    }
    if f.local_stopped() {
        return Authority::Forbidden;
    }
    if f.grant_once || f.captain_pending || f.phase.is_some() {
        return Authority::Automatic;
    }
    match f.kind.as_str() {
        "FIXABLE_BUG" | "EVIDENCE_GAP" if !f.blocked(settings) => Authority::Automatic,
        "EXTERNAL_LIMIT" | "DESIGN_DECISION" => Authority::Owner,
        _ => Authority::Forbidden,
    }
}

pub(super) fn may_dispatch<'a>(
    f: &Finding,
    mut items: impl Iterator<Item = &'a Finding> + Clone,
    settings: &Settings,
) -> bool {
    route(f, settings) == Authority::Automatic
        && !f.preflight()
        && f.retry_at.is_none()
        && f.phase.is_none()
        && !items.clone().any(|i| {
            i.captain_pending || i.paused || i.pending_inspection().is_some() || i.waiting(settings)
        })
        && (f.grant_once || items.all(|i| !i.blocked(settings)))
}

// Keep the legacy coordination detail for older clients. Project the same
// gate used at dispatch into the public execution contract.
pub(super) fn execution<'a>(
    f: &Finding,
    items: impl Iterator<Item = &'a Finding> + Clone,
    settings: &Settings,
    item: &Value,
) -> Value {
    let detail = item["coordination"].as_str().unwrap_or_default();
    let dispatch = may_dispatch(f, items, settings)
        && !f.action_missing
        && matches!(detail, "dispatch" | "automatic");
    let failed = matches!(
        item["inspection"]["state"].as_str(),
        Some("failed" | "interrupted")
    );
    let (state, mode) = match detail {
        "awaiting_owner" => ("waiting_permission", "request"),
        "owner_paused" | "local_stopped" => ("paused", "hold"),
        "inspecting" => ("running", "investigate"),
        "dispatching" | "dispatched" => ("running", "implement"),
        "review" => ("review", "verify"),
        _ if f.kind == "PASS" => ("done", "hold"),
        _ if !settings.enabled || f.paused => ("paused", "hold"),
        _ if failed || f.action_missing => ("failed", "diagnose"),
        "preflight" if f.inspectable => ("ready", "investigate"),
        _ if dispatch => (
            "ready",
            if f.kind == "EVIDENCE_GAP" {
                "verify"
            } else {
                "implement"
            },
        ),
        "missing_tool" | "external_blocked" => ("failed", "diagnose"),
        _ => ("waiting_dependency", "hold"),
    };
    json!({"state":state,"mode":mode,"reason":detail,"version":f.version,
        "dispatch":dispatch,"dependency":item["resolution"]["dependency"],
        "operation":if mode=="investigate"&&state=="ready"{Some("runtime_preflight")}else if dispatch{Some("run_session_prompt")}else{None}})
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn effect_boundaries() {
        use Effect::*;
        for e in [LiveTrade, Destructive, PolicyOverride] {
            assert!(validate_option("resume", Some(e)).is_err());
        }
        for e in [DatabaseWrite, Deployment, External, Demo] {
            assert_eq!(required(e), Authority::Owner);
            assert!(validate_option("design", Some(e)).is_err());
            assert!(validate_option("resume", Some(e)).is_ok());
        }
        assert!(validate_option("design", Some(LocalRead)).is_ok());
        assert_eq!(required(Worktree), Authority::Automatic);
    }
}
