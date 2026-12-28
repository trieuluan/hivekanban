use std::{
    collections::HashMap,
    fs,
    str::FromStr,
    sync::{LazyLock, RwLock},
};

use convert_case::{Case, Casing};
use serde::{Deserialize, Deserializer, Serialize, de::Error as DeError};
use thiserror::Error;
use ts_rs::TS;

use crate::{
    executors::{AvailabilityInfo, BaseCodingAgent, CodingAgent, StandardCodingAgentExecutor},
    model_selector::PermissionPolicy,
};

/// Return the canonical form for variant keys.
/// – "DEFAULT" is kept as-is  
/// – everything else is converted to SCREAMING_SNAKE_CASE
pub fn canonical_variant_key<S: AsRef<str>>(raw: S) -> String {
    let key = raw.as_ref();
    if key.eq_ignore_ascii_case("DEFAULT") {
        "DEFAULT".to_string()
    } else {
        // Convert to SCREAMING_SNAKE_CASE by first going to snake_case then uppercase
        key.to_case(Case::Snake).to_case(Case::ScreamingSnake)
    }
}

#[derive(Error, Debug)]
pub enum ProfileError {
    #[error("Built-in executor '{executor}' cannot be deleted")]
    CannotDeleteExecutor { executor: BaseCodingAgent },

    #[error("Built-in configuration '{executor}:{variant}' cannot be deleted")]
    CannotDeleteBuiltInConfig {
        executor: BaseCodingAgent,
        variant: String,
    },

    #[error("Validation error: {0}")]
    Validation(String),

    #[error(transparent)]
    Io(#[from] std::io::Error),

    #[error(transparent)]
    Serde(#[from] serde_json::Error),

    #[error("No available executor profile")]
    NoAvailableExecutorProfile,
}

static EXECUTOR_PROFILES_CACHE: LazyLock<RwLock<ExecutorConfigs>> =
    LazyLock::new(|| RwLock::new(ExecutorConfigs::load()));

// New format default profiles (v3 - flattened)
const DEFAULT_PROFILES_JSON: &str = include_str!("../default_profiles.json");

// Executor-centric profile identifier
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS, Hash, Eq)]
pub struct ExecutorProfileId {
    /// The executor type (e.g., "CLAUDE_CODE", "AMP")
    #[serde(alias = "profile", deserialize_with = "de_base_coding_agent_kebab")]
    // Backwards compatibility with ProfileVariantIds, esp stored in DB under ExecutorAction
    pub executor: BaseCodingAgent,
    /// Optional variant name (e.g., "PLAN", "ROUTER")
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
}

// Convert legacy profile/executor names from kebab-case to SCREAMING_SNAKE_CASE, can be deleted 14 days from 3/9/25
fn de_base_coding_agent_kebab<'de, D>(de: D) -> Result<BaseCodingAgent, D::Error>
where
    D: Deserializer<'de>,
{
    let raw = String::deserialize(de)?;
    // kebab-case -> SCREAMING_SNAKE_CASE
    let norm = raw.replace('-', "_").to_ascii_uppercase();
    BaseCodingAgent::from_str(&norm)
        .map_err(|_| D::Error::custom(format!("unknown executor '{raw}' (normalized to '{norm}')")))
}

impl ExecutorProfileId {
    /// Create a new executor profile ID with default variant
    pub fn new(executor: BaseCodingAgent) -> Self {
        Self {
            executor,
            variant: None,
        }
    }

    /// Create a new executor profile ID with specific variant
    pub fn with_variant(executor: BaseCodingAgent, variant: String) -> Self {
        Self {
            executor,
            variant: Some(variant),
        }
    }

    /// Get cache key for this executor profile
    pub fn cache_key(&self) -> String {
        match &self.variant {
            Some(variant) => format!("{}:{}", self.executor, variant),
            None => self.executor.clone().to_string(),
        }
    }
}

impl std::fmt::Display for ExecutorProfileId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.variant {
            Some(variant) => write!(f, "{}:{}", self.executor, variant),
            None => write!(f, "{}", self.executor),
        }
    }
}

/// Unified executor identity + user-selectable overrides.
///
/// This is the single object that flows through API requests, action types,
/// scratch persistence, and frontend state whenever an executor is used.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
pub struct ExecutorConfig {
    /// The executor type (e.g., CLAUDE_CODE, AMP)
    #[serde(alias = "profile", deserialize_with = "de_base_coding_agent_kebab")]
    pub executor: BaseCodingAgent,
    /// Optional variant/preset name (e.g., "PLAN", "ROUTER")
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
    /// Per-turn Captain intent. Never inherited by another turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub crew_phase: Option<String>,
    /// Model override (e.g., "anthropic/claude-sonnet-4-20250514")
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    /// Agent mode override
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    /// Reasoning effort override (e.g., "high", "medium")
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_id: Option<String>,
    /// Permission policy override
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_policy: Option<PermissionPolicy>,
}

impl ExecutorConfig {
    /// Create from just an executor (default variant, no overrides)
    pub fn new(executor: BaseCodingAgent) -> Self {
        Self {
            executor,
            variant: None,
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: None,
        }
    }

    /// Extract the profile identity portion for profile lookup
    pub fn profile_id(&self) -> ExecutorProfileId {
        ExecutorProfileId {
            executor: self.executor,
            variant: self.variant.clone(),
        }
    }

    /// Returns true if any override field is set
    pub fn has_overrides(&self) -> bool {
        self.model_id.is_some()
            || self.agent_id.is_some()
            || self.reasoning_id.is_some()
            || self.permission_policy.is_some()
    }
}

impl From<ExecutorProfileId> for ExecutorConfig {
    fn from(id: ExecutorProfileId) -> Self {
        Self {
            executor: id.executor,
            variant: id.variant,
            crew_phase: None,
            model_id: None,
            agent_id: None,
            reasoning_id: None,
            permission_policy: None,
        }
    }
}

impl std::fmt::Display for ExecutorConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.profile_id().fmt(f)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
pub struct ExecutorProfile {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recently_used_models: Option<ExecutorRecentModels>,
    #[serde(flatten)]
    pub configurations: HashMap<String, CodingAgent>,
}

impl ExecutorProfile {
    /// Get variant configuration by name, or None if not found
    pub fn get_variant(&self, variant: &str) -> Option<&CodingAgent> {
        self.configurations.get(variant)
    }

    /// Add or update a variant configuration
    pub fn set_variant(
        &mut self,
        variant_name: String,
        config: CodingAgent,
    ) -> Result<(), &'static str> {
        let key = canonical_variant_key(&variant_name);
        if key == "DEFAULT" {
            return Err(
                "Cannot override 'DEFAULT' variant using set_variant, use set_default instead",
            );
        }
        self.configurations.insert(key, config);
        Ok(())
    }

    /// Set the default configuration
    pub fn set_default(&mut self, config: CodingAgent) {
        self.configurations.insert("DEFAULT".to_string(), config);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS, Default)]
pub struct ExecutorRecentModels {
    /// Ordered list of recently used model keys (most recent last).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<String>,
    /// Last-used reasoning effort per model
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub reasoning_by_model: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, TS)]
pub struct ExecutorConfigs {
    pub executors: HashMap<BaseCodingAgent, ExecutorProfile>,
}

impl ExecutorConfigs {
    /// Normalise all variant keys in-place
    fn canonicalise(&mut self) {
        for profile in self.executors.values_mut() {
            let mut replacements = Vec::new();
            for key in profile.configurations.keys().cloned().collect::<Vec<_>>() {
                let canon = canonical_variant_key(&key);
                if canon != key {
                    replacements.push((key, canon));
                }
            }
            for (old, new) in replacements {
                if let Some(cfg) = profile.configurations.remove(&old) {
                    // If both lowercase and canonical forms existed, keep canonical one
                    profile.configurations.entry(new).or_insert(cfg);
                }
            }
        }
    }

    /// Get cached executor profiles
    pub fn get_cached() -> ExecutorConfigs {
        EXECUTOR_PROFILES_CACHE.read().unwrap().clone()
    }

    /// Reload executor profiles cache
    pub fn reload() {
        let mut cache = EXECUTOR_PROFILES_CACHE.write().unwrap();
        *cache = Self::load();
    }

    /// Load executor profiles from file or defaults
    pub fn load() -> Self {
        let mut profiles = Self::load_saved();
        profiles.add_plan_defaults();
        profiles
    }

    // Keep generated presets virtual so future changes to DEFAULT flow through.
    // Reuse a saved PLAN and its options. Only fresh presets start without a pin.
    fn add_plan_defaults(&mut self) {
        for (executor, profile) in &mut self.executors {
            if crate::permissions::require_plan_support(*executor).is_err()
                || profile.configurations.iter().any(|(key, agent)| {
                    key != "DEFAULT"
                        && agent.get_preset_options().permission_policy
                            == Some(PermissionPolicy::Plan)
                })
            {
                continue;
            }
            let existing = profile.configurations.get("PLAN");
            let Some(base) = existing.or_else(|| profile.configurations.get("DEFAULT")) else {
                continue;
            };
            let Ok(mut value) = serde_json::to_value(base) else {
                continue;
            };
            let Some(fields) = value
                .as_object_mut()
                .and_then(|m| m.values_mut().next())
                .and_then(|v| v.as_object_mut())
            else {
                continue;
            };
            if existing.is_none() {
                fields.remove("model");
            }
            fields.insert("plan".into(), true.into());
            let Ok(plan) = serde_json::from_value::<CodingAgent>(value) else {
                continue;
            };
            profile.configurations.insert("PLAN".into(), plan);
        }
    }

    fn load_saved() -> Self {
        let profiles_path = workspace_utils::assets::profiles_path();

        // Load defaults first
        let mut defaults = Self::builtins();
        defaults.canonicalise();

        // Try to load user overrides
        let content = match fs::read_to_string(&profiles_path) {
            Ok(content) => content,
            Err(_) => {
                tracing::info!("No user profiles.json found, using defaults only");
                return defaults;
            }
        };

        // Parse user overrides
        match serde_json::from_str::<Self>(&content) {
            Ok(mut user_overrides) => {
                tracing::info!("Loaded user profile overrides from profiles.json");
                user_overrides.canonicalise();
                Self::merge_with_defaults(defaults, user_overrides)
            }
            Err(e) => {
                tracing::error!(
                    "Failed to parse user profiles.json: {}, using defaults only",
                    e
                );
                defaults
            }
        }
    }

    /// Save user profile overrides to file (only saves what differs from defaults)
    pub fn save_overrides(&self) -> Result<(), ProfileError> {
        let profiles_path = workspace_utils::assets::profiles_path();
        let mut defaults = Self::builtins();
        defaults.canonicalise();

        // Canonicalise current config before computing overrides
        let mut self_clone = self.clone();
        self_clone.canonicalise();

        self_clone.omit_generated(Self::load_saved());
        // Compute differences from defaults
        let overrides = Self::compute_overrides(&defaults, &self_clone)?;

        // Validate the merged result would be valid
        let merged = Self::merge_with_defaults(defaults, overrides.clone());
        Self::validate_merged(&merged)?;

        // Write overrides directly to file
        let content = serde_json::to_string_pretty(&overrides)?;
        fs::write(&profiles_path, content)?;

        tracing::info!("Saved profile overrides to {:?}", profiles_path);
        Ok(())
    }

    fn omit_generated(&mut self, mut saved: Self) {
        let original = saved.clone();
        saved.add_plan_defaults();
        for (executor, profile) in &mut self.executors {
            if let Some(key) = saved.plan_variant(*executor)
                && !original.has_variant(*executor, &key)
                && profile.configurations.get(&key)
                    == saved.executors[executor].configurations.get(&key)
            {
                profile.configurations.remove(&key);
            }
        }
    }

    /// Deep merge defaults with user overrides
    fn merge_with_defaults(mut defaults: Self, overrides: Self) -> Self {
        for (executor_key, override_profile) in overrides.executors {
            match defaults.executors.get_mut(&executor_key) {
                Some(default_profile) => {
                    // Merge configurations (user configs override defaults, new ones are added)
                    for (config_name, config) in override_profile.configurations {
                        default_profile.configurations.insert(config_name, config);
                    }
                    if override_profile.recently_used_models.is_some() {
                        default_profile.recently_used_models =
                            override_profile.recently_used_models;
                    }
                }
                None => {
                    // New executor, add completely
                    defaults.executors.insert(executor_key, override_profile);
                }
            }
        }

        defaults
    }

    /// Compute what overrides are needed to transform defaults into current config
    fn compute_overrides(defaults: &Self, current: &Self) -> Result<Self, ProfileError> {
        let mut overrides = Self {
            executors: HashMap::new(),
        };

        // Fast scan for any illegal deletions BEFORE allocating/cloning
        for (executor_key, default_profile) in &defaults.executors {
            // Check if executor was removed entirely
            if !current.executors.contains_key(executor_key) {
                return Err(ProfileError::CannotDeleteExecutor {
                    executor: *executor_key,
                });
            }

            let current_profile = &current.executors[executor_key];

            // Check if ANY built-in configuration was removed
            for config_name in default_profile.configurations.keys() {
                if !current_profile.configurations.contains_key(config_name) {
                    return Err(ProfileError::CannotDeleteBuiltInConfig {
                        executor: *executor_key,
                        variant: config_name.clone(),
                    });
                }
            }
        }

        for (executor_key, current_profile) in &current.executors {
            if let Some(default_profile) = defaults.executors.get(executor_key) {
                let mut override_configurations = HashMap::new();

                // Check each configuration in current profile
                for (config_name, current_config) in &current_profile.configurations {
                    if let Some(default_config) = default_profile.configurations.get(config_name) {
                        // Only include if different from default
                        if current_config != default_config {
                            override_configurations
                                .insert(config_name.clone(), current_config.clone());
                        }
                    } else {
                        // New configuration, always include
                        override_configurations.insert(config_name.clone(), current_config.clone());
                    }
                }

                let mut override_profile = ExecutorProfile {
                    recently_used_models: None,
                    configurations: override_configurations,
                };

                if current_profile.recently_used_models != default_profile.recently_used_models {
                    override_profile.recently_used_models = current_profile
                        .recently_used_models
                        .clone()
                        .or_else(|| Some(ExecutorRecentModels::default()));
                }

                if !override_profile.configurations.is_empty()
                    || override_profile.recently_used_models.is_some()
                {
                    overrides.executors.insert(*executor_key, override_profile);
                }
            } else {
                // New executor, include completely
                overrides
                    .executors
                    .insert(*executor_key, current_profile.clone());
            }
        }

        Ok(overrides)
    }

    /// Default supplies the fallback, never an implicit named Plan preset.
    fn planning_profiles(&self, executor: BaseCodingAgent) -> impl Iterator<Item = &String> {
        self.executors
            .get(&executor)
            .into_iter()
            .flat_map(|p| p.configurations.iter())
            .filter(|(name, agent)| {
                name.as_str() != "DEFAULT"
                    && agent.get_preset_options().permission_policy
                        == Some(crate::model_selector::PermissionPolicy::Plan)
            })
            .map(|(name, _)| name)
    }

    /// PLAN remains an intent marker for older clients, even when the actual
    /// selected preset is named differently.
    pub fn is_plan_preset(&self, executor: BaseCodingAgent, name: &str) -> bool {
        name.eq_ignore_ascii_case("PLAN")
            || self
                .plan_variant(executor)
                .is_some_and(|key| key.eq_ignore_ascii_case(name))
    }

    pub fn plan_variant(&self, executor: BaseCodingAgent) -> Option<String> {
        let mut plans = self.planning_profiles(executor);
        let one = plans.next()?;
        plans.next().is_none().then(|| one.clone())
    }

    /// Validate that merged profiles are consistent and valid
    fn validate_merged(merged: &Self) -> Result<(), ProfileError> {
        for (executor_key, profile) in &merged.executors {
            if merged.planning_profiles(*executor_key).nth(1).is_some() {
                return Err(ProfileError::Validation(format!(
                    "Select only one Plan profile for {executor_key}"
                )));
            }
            // Ensure default configuration exists
            let default_config = profile.configurations.get("DEFAULT").ok_or_else(|| {
                ProfileError::Validation(format!(
                    "Executor '{executor_key}' is missing required 'default' configuration"
                ))
            })?;

            // Validate that the default agent type matches the executor key
            if BaseCodingAgent::from(default_config) != *executor_key {
                return Err(ProfileError::Validation(format!(
                    "Executor key '{executor_key}' does not match the agent variant '{default_config}'"
                )));
            }

            // Ensure configuration names don't conflict with reserved words
            for config_name in profile.configurations.keys() {
                if config_name.starts_with("__") {
                    return Err(ProfileError::Validation(format!(
                        "Configuration name '{config_name}' is reserved (starts with '__')"
                    )));
                }
            }
        }
        Ok(())
    }

    /// Load from the new v3 defaults
    pub fn from_defaults() -> Self {
        let mut defaults = Self::builtins();
        defaults.add_plan_defaults();
        defaults
    }

    fn builtins() -> Self {
        serde_json::from_str(DEFAULT_PROFILES_JSON).unwrap_or_else(|e| {
            tracing::error!("Failed to parse embedded default_profiles.json: {}", e);
            panic!("Default profiles v3 JSON is invalid")
        })
    }

    pub fn has_variant(&self, executor: BaseCodingAgent, variant: &str) -> bool {
        let canon = canonical_variant_key(variant);
        self.executors
            .get(&executor)
            .and_then(|profile| profile.get_variant(&canon))
            .is_some()
    }

    pub fn get_coding_agent(&self, executor_profile_id: &ExecutorProfileId) -> Option<CodingAgent> {
        self.executors
            .get(&executor_profile_id.executor)
            .and_then(|executor| {
                executor.get_variant(
                    &executor_profile_id
                        .variant
                        .clone()
                        .unwrap_or("DEFAULT".to_string()),
                )
            })
            .cloned()
    }

    pub fn get_coding_agent_with_fallback(
        &self,
        executor_profile_id: &ExecutorProfileId,
    ) -> Option<CodingAgent> {
        self.get_coding_agent(executor_profile_id).or_else(|| {
            executor_profile_id.variant.as_ref().and_then(|_| {
                self.get_coding_agent(&ExecutorProfileId::new(executor_profile_id.executor))
            })
        })
    }

    /// Normalize `config.variant` against the configured profiles for `config.executor`.
    /// Clears `"DEFAULT"` / empty / unconfigured variants to `None`.
    /// Returns `true` when an unconfigured `"PLAN"` variant was dropped so callers can
    /// promote the run to native/prompt Plan mode.
    pub fn normalize_config_variant(&self, config: &mut ExecutorConfig) -> bool {
        let Some(raw) = config.variant.as_deref() else {
            return false;
        };
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("DEFAULT") {
            config.variant = None;
            return false;
        }
        let canon = canonical_variant_key(trimmed);
        if canon == "DEFAULT" {
            config.variant = None;
            return false;
        }
        if self.has_variant(config.executor, &canon) {
            config.variant = Some(canon);
            return false;
        }
        let was_plan = canon == "PLAN";
        tracing::warn!(
            executor = %config.executor,
            variant = %canon,
            "Executor profile variant not configured; falling back to DEFAULT"
        );
        config.variant = None;
        was_plan
    }

    pub fn get_coding_agent_or_default(
        &self,
        executor_profile_id: &ExecutorProfileId,
    ) -> CodingAgent {
        self.get_coding_agent(executor_profile_id)
            .unwrap_or_else(|| {
                let mut default_executor_profile_id = executor_profile_id.clone();
                default_executor_profile_id.variant = Some("DEFAULT".to_string());
                self.get_coding_agent(&default_executor_profile_id)
                    .expect("No default variant found")
            })
    }
    pub async fn get_recommended_executor_profile(
        &self,
    ) -> Result<ExecutorProfileId, ProfileError> {
        let mut agents_with_info: Vec<(BaseCodingAgent, AvailabilityInfo)> = Vec::new();

        for &base_agent in self.executors.keys() {
            let profile_id = ExecutorProfileId::new(base_agent);
            if let Some(coding_agent) = self.get_coding_agent(&profile_id) {
                let info = coding_agent.get_availability_info();
                if info.is_available() {
                    agents_with_info.push((base_agent, info));
                }
            }
        }

        if agents_with_info.is_empty() {
            return Err(ProfileError::NoAvailableExecutorProfile);
        }

        agents_with_info.sort_by(|a, b| {
            use crate::executors::AvailabilityInfo;
            match (&a.1, &b.1) {
                // Both have login detected - compare timestamps (most recent first)
                (
                    AvailabilityInfo::LoginDetected {
                        last_auth_timestamp: time_a,
                    },
                    AvailabilityInfo::LoginDetected {
                        last_auth_timestamp: time_b,
                    },
                ) => time_b.cmp(time_a),
                // LoginDetected > InstallationFound
                (AvailabilityInfo::LoginDetected { .. }, AvailabilityInfo::InstallationFound) => {
                    std::cmp::Ordering::Less
                }
                (AvailabilityInfo::InstallationFound, AvailabilityInfo::LoginDetected { .. }) => {
                    std::cmp::Ordering::Greater
                }
                // LoginDetected > NotFound
                (AvailabilityInfo::LoginDetected { .. }, AvailabilityInfo::NotFound) => {
                    std::cmp::Ordering::Less
                }
                (AvailabilityInfo::NotFound, AvailabilityInfo::LoginDetected { .. }) => {
                    std::cmp::Ordering::Greater
                }
                // InstallationFound > NotFound
                (AvailabilityInfo::InstallationFound, AvailabilityInfo::NotFound) => {
                    std::cmp::Ordering::Less
                }
                (AvailabilityInfo::NotFound, AvailabilityInfo::InstallationFound) => {
                    std::cmp::Ordering::Greater
                }
                // Same state - equal
                _ => std::cmp::Ordering::Equal,
            }
        });

        let selected = agents_with_info[0].0;
        tracing::info!("Recommended executor: {}", selected);
        Ok(ExecutorProfileId::new(selected))
    }
}

fn parse_base_coding_agent_token(token: &str) -> Option<BaseCodingAgent> {
    let normalized = token
        .trim()
        .replace("\\_", "_")
        .replace('-', "_")
        .to_ascii_uppercase();
    if normalized.is_empty() {
        return None;
    }
    BaseCodingAgent::from_str(&normalized).ok()
}

fn strip_ascii_prefix_ignore_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    debug_assert!(prefix.is_ascii());
    let head = s.as_bytes().get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix.as_bytes()) {
        // Matching an ASCII prefix guarantees bytes `0..prefix.len()` are ASCII,
        // so `prefix.len()` is always a valid UTF-8 char boundary.
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

/// Parse an executor directive string such as `"ANTIGRAVITY"`, `"ANTIGRAVITY PLAN"`,
/// `"agy:plan"`, `"ANTIGRAVITY/PLAN"`, or `"ANTIGRAVITY (PLAN)"`.
/// Canonicalizes `"DEFAULT"` to `None`.
pub fn parse_executor_and_variant(raw: &str) -> Option<(BaseCodingAgent, Option<String>)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Some(agent) = parse_base_coding_agent_token(trimmed) {
        return Some((agent, None));
    }

    let split_idx = trimmed.find(|c: char| c == ':' || c == '/' || c.is_ascii_whitespace())?;
    let head = trimmed[..split_idx].trim();
    let tail_raw = trimmed[split_idx + 1..].trim();

    let agent = parse_base_coding_agent_token(head)?;
    let tail = tail_raw
        .strip_prefix('(')
        .and_then(|s| s.strip_suffix(')'))
        .unwrap_or(tail_raw)
        .trim();
    let tail = strip_ascii_prefix_ignore_case(tail, "variant:")
        .unwrap_or(tail)
        .trim();

    if tail.is_empty()
        || !tail
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return None;
    }

    let canon = canonical_variant_key(tail);
    if canon == "DEFAULT" {
        Some((agent, None))
    } else {
        Some((agent, Some(canon)))
    }
}

/// Infer an executor profile variant (e.g. `"PLAN"`, `"FAST"`) from card metadata lines
/// (`Execution agent: ...` first, then `Tier: ...`) for the given target executor.
pub fn infer_variant_from_card_text(
    text: &str,
    target_executor: BaseCodingAgent,
) -> Option<String> {
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = strip_ascii_prefix_ignore_case(trimmed, "execution agent:")
            && let Some((agent, Some(variant))) = parse_executor_and_variant(rest)
            && agent == target_executor
        {
            return Some(variant);
        }
    }

    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = strip_ascii_prefix_ignore_case(trimmed, "tier:") {
            let token = rest
                .split_whitespace()
                .next()
                .unwrap_or("")
                .trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
                .to_ascii_lowercase();
            match token.as_str() {
                "design-plan" | "plan" => return Some("PLAN".to_string()),
                "fast" => return Some("FAST".to_string()),
                _ => {}
            }
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_executor_and_variant_supports_inline_syntaxes() {
        assert_eq!(
            parse_executor_and_variant("ANTIGRAVITY"),
            Some((BaseCodingAgent::Antigravity, None))
        );
        assert_eq!(
            parse_executor_and_variant("agy"),
            Some((BaseCodingAgent::Antigravity, None))
        );
        assert_eq!(
            parse_executor_and_variant("ANTIGRAVITY PLAN"),
            Some((BaseCodingAgent::Antigravity, Some("PLAN".to_string())))
        );
        assert_eq!(
            parse_executor_and_variant("agy:plan"),
            Some((BaseCodingAgent::Antigravity, Some("PLAN".to_string())))
        );
        assert_eq!(
            parse_executor_and_variant("ANTIGRAVITY/PLAN"),
            Some((BaseCodingAgent::Antigravity, Some("PLAN".to_string())))
        );
        assert_eq!(
            parse_executor_and_variant("ANTIGRAVITY (PLAN)"),
            Some((BaseCodingAgent::Antigravity, Some("PLAN".to_string())))
        );
        assert_eq!(
            parse_executor_and_variant("ANTIGRAVITY DEFAULT"),
            Some((BaseCodingAgent::Antigravity, None))
        );
        assert_eq!(
            parse_executor_and_variant("CLAUDE_CODE FAST"),
            Some((BaseCodingAgent::ClaudeCode, Some("FAST".to_string())))
        );
        assert_eq!(
            parse_executor_and_variant("CLAUDE\\_CODE FAST"),
            Some((BaseCodingAgent::ClaudeCode, Some("FAST".to_string())))
        );
        assert_eq!(parse_executor_and_variant(""), None);
        assert_eq!(parse_executor_and_variant("UNKNOWN_AGENT PLAN"), None);
        assert_eq!(parse_executor_and_variant("ANTIGRAVITY PLAN EXTRA"), None);
    }

    #[test]
    fn infer_variant_from_card_text_checks_execution_agent_and_tier() {
        assert_eq!(
            infer_variant_from_card_text(
                "Execution agent: ANTIGRAVITY PLAN\nTier: standard",
                BaseCodingAgent::Antigravity
            ),
            Some("PLAN".to_string())
        );
        assert_eq!(
            infer_variant_from_card_text(
                "Execution agent: ANTIGRAVITY\nTier: design-plan",
                BaseCodingAgent::Antigravity
            ),
            Some("PLAN".to_string())
        );
        assert_eq!(
            infer_variant_from_card_text(
                "Execution agent: CLAUDE_CODE\nTier: fast",
                BaseCodingAgent::ClaudeCode
            ),
            Some("FAST".to_string())
        );
        assert_eq!(
            infer_variant_from_card_text(
                "Execution agent: CODEX\nTier: strong",
                BaseCodingAgent::Codex
            ),
            None
        );
        assert_eq!(
            infer_variant_from_card_text(
                "Execution agent: CLAUDE_CODE FAST",
                BaseCodingAgent::Antigravity
            ),
            None
        );
        assert_eq!(
            infer_variant_from_card_text(
                "Execution agent: CLAUDE\\_CODE\nTier: standard\n\nPhần 1/4 của tính năng \"chọn gắn sub khi Save\". Đọc trước (chỉ đọc):",
                BaseCodingAgent::ClaudeCode
            ),
            None
        );
        assert_eq!(
            infer_variant_from_card_text(
                "Đọc kỹ hướng dẫn\nExecution agent: ANTIGRAVITY\nTier: design-plan",
                BaseCodingAgent::Antigravity
            ),
            Some("PLAN".to_string())
        );
    }

    #[test]
    fn normalize_config_variant_preserves_configured_and_falls_back_on_missing() {
        let mut profiles = ExecutorConfigs::from_defaults();
        let agy_default = profiles
            .get_coding_agent(&ExecutorProfileId::new(BaseCodingAgent::Antigravity))
            .expect("ANTIGRAVITY default profile exists");
        profiles
            .executors
            .get_mut(&BaseCodingAgent::Antigravity)
            .expect("ANTIGRAVITY profile exists")
            .set_variant("PLAN".to_string(), agy_default)
            .unwrap();

        let mut agy_plan = ExecutorConfig::new(BaseCodingAgent::Antigravity);
        agy_plan.variant = Some("plan".to_string());
        assert!(!profiles.normalize_config_variant(&mut agy_plan));
        assert_eq!(agy_plan.variant.as_deref(), Some("PLAN"));

        let mut default_cfg = ExecutorConfig::new(BaseCodingAgent::ClaudeCode);
        default_cfg.variant = Some("  default ".to_string());
        assert!(!profiles.normalize_config_variant(&mut default_cfg));
        assert_eq!(default_cfg.variant, None);

        let mut whitespace_cfg = ExecutorConfig::new(BaseCodingAgent::ClaudeCode);
        whitespace_cfg.variant = Some("   ".to_string());
        assert!(!profiles.normalize_config_variant(&mut whitespace_cfg));
        assert_eq!(whitespace_cfg.variant, None);

        profiles
            .executors
            .get_mut(&BaseCodingAgent::ClaudeCode)
            .unwrap()
            .configurations
            .remove("PLAN");
        let mut claude_plan = ExecutorConfig::new(BaseCodingAgent::ClaudeCode);
        claude_plan.variant = Some("plan".to_string());
        assert!(profiles.normalize_config_variant(&mut claude_plan));
        assert_eq!(claude_plan.variant, None);

        let mut codex_fast = ExecutorConfig::new(BaseCodingAgent::Codex);
        codex_fast.variant = Some("FAST".to_string());
        assert!(!profiles.normalize_config_variant(&mut codex_fast));
        assert_eq!(codex_fast.variant, None);
    }

    #[test]
    fn get_coding_agent_with_fallback_returns_default_for_missing_variant() {
        let profiles = ExecutorConfigs::builtins();
        let missing_plan =
            ExecutorProfileId::with_variant(BaseCodingAgent::ClaudeCode, "PLAN".to_string());
        assert!(profiles.get_coding_agent(&missing_plan).is_none());
        let fallback = profiles.get_coding_agent_with_fallback(&missing_plan);
        assert!(matches!(fallback, Some(CodingAgent::ClaudeCode(_))));
    }
}

#[cfg(test)]
mod plan_defaults_tests {
    use super::*;
    #[test]
    fn native_plan_coverage_and_roundtrip() {
        let mut p = ExecutorConfigs::from_defaults();
        for executor in p.executors.keys() {
            assert_eq!(
                p.plan_variant(*executor).is_some(),
                crate::permissions::require_plan_support(*executor).is_ok(),
                "{executor}"
            );
        }
        p.omit_generated(ExecutorConfigs::builtins());
        assert_eq!(p, ExecutorConfigs::builtins());
    }
    #[test]
    fn marked_custom_plan_is_not_replaced_or_duplicated() {
        let mut saved = ExecutorConfigs::from_defaults();
        let e = BaseCodingAgent::ClaudeCode;
        let map = &mut saved.executors.get_mut(&e).unwrap().configurations;
        let preset = map.remove("PLAN").unwrap();
        map.insert("CUSTOM".into(), preset);
        let mut loaded = saved.clone();
        loaded.add_plan_defaults();
        assert_eq!(loaded.plan_variant(e).as_deref(), Some("CUSTOM"));
        assert!(loaded.is_plan_preset(e, "custom"));
        loaded.omit_generated(saved.clone());
        assert_eq!(loaded, saved);
    }

    #[test]
    fn saved_names_and_pins_survive() {
        let mut saved = ExecutorConfigs::builtins();
        let e = BaseCodingAgent::Codex;
        let map = &mut saved.executors.get_mut(&e).unwrap().configurations;
        let CodingAgent::Codex(c) = map.get_mut("DEFAULT").unwrap() else {
            panic!()
        };
        c.model = Some("custom".into());
        map.insert("PLAN".into(), map["DEFAULT"].clone());
        let mut live = saved.clone();
        live.add_plan_defaults();
        assert_eq!(live.plan_variant(e).as_deref(), Some("PLAN"));
        assert_eq!(live.executors[&e].configurations.len(), 2);
        assert_eq!(
            live.executors[&e].configurations["PLAN"]
                .get_preset_options()
                .model_id
                .as_deref(),
            Some("custom")
        );
        let once = live.clone();
        live.add_plan_defaults();
        assert_eq!(live, once);
        live.omit_generated(saved.clone());
        let CodingAgent::Codex(plan) = saved
            .executors
            .get_mut(&e)
            .unwrap()
            .configurations
            .get_mut("PLAN")
            .unwrap()
        else {
            panic!()
        };
        plan.plan = true;
        assert_eq!(live, saved);
    }
}
