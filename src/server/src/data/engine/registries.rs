//! This module defines the engine bands of the singleton config documents.
//!
//! The doc_types are `channel-registry`, `faction-registry`, `condition-registry`, `chat-settings`
//! and `dice-settings`.
//!
//! The client's `Channel`, `FactionStance`, `Faction`, `Condition`, `ChatSettingsEngine`,
//! `DiceSettingsEngine` and `ChannelDiceOverride` (`DiceSettingsEngine.channel_overrides`'s value
//! type) are the TypeScript types generated from these structs and enums.
//!
//! `chat::settings::ChatContentPolicy` is a type alias onto `ChatSettingsEngine`, and
//! `chat::settings::resolve_dice_context` reads `DiceSettingsEngine` directly. Both bodies live on
//! the `engine` band, ingress-validated like every other engine-defined doc_type.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two crate-level deny attributes this module declares.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use super::MAX_CHANNEL_CHARS;

/// A chat channel's display config (exported to the client as `Channel`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::Channel;
///
/// let channel = Channel { name: "Out of Character".into() };
/// assert_eq!(channel.name, "Out of Character");
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct Channel {
    /// Display name shown on the channel tab.
    /// Not empty.
    pub name: String,
}

/// The world's channel registry: a singleton config document. Keyed by
/// channel id — a MAP, not an array, so add/rename/remove are single-key
/// field Updates (`set_pointer` cannot grow arrays).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::ChannelRegistryEngine;
///
/// let registry = ChannelRegistryEngine::seed();
/// assert!(registry.channels.contains_key("general"));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct ChannelRegistryEngine {
    /// Channels keyed by channel id (message docs reference the key).
    /// At least one; a key has at most `MAX_CHANNEL_CHARS` characters.
    pub channels: BTreeMap<String, Channel>,
}

impl ChannelRegistryEngine {
    /// Default world seed: the single `general` channel. The engine
    /// definition — the client renders whatever the registry holds and
    /// declares no seed of its own.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::ChannelRegistryEngine;
    ///
    /// assert_eq!(ChannelRegistryEngine::seed().channels["general"].name, "General");
    /// ```
    pub fn seed() -> Self {
        let mut channels = BTreeMap::new();
        channels.insert(
            "general".to_string(),
            Channel {
                name: "General".to_string(),
            },
        );
        Self { channels }
    }

    /// Ingress validation: the registry must hold at least one channel — an
    /// empty registry wedges all chat, since message ingest validates
    /// `MessageEngine.channel` against membership — every channel needs a
    /// non-empty name, and a key longer than `MAX_CHANNEL_CHARS` could never
    /// be posted to.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::ChannelRegistryEngine;
    ///
    /// assert!(ChannelRegistryEngine::seed().validate().is_ok());
    ///
    /// let empty = ChannelRegistryEngine { channels: Default::default() };
    /// assert!(empty.validate().is_err()); // would wedge all chat
    /// ```
    pub fn validate(&self) -> Result<(), String> {
        if self.channels.is_empty() {
            return Err("channel-registry must declare at least one channel".to_string());
        }
        for (id, channel) in &self.channels {
            if id.chars().count() > MAX_CHANNEL_CHARS {
                return Err(format!(
                    "channel id '{id}' exceeds {MAX_CHANNEL_CHARS} characters"
                ));
            }
            if channel.name.trim().is_empty() {
                return Err(format!("channel '{id}' has an empty name"));
            }
        }
        Ok(())
    }
}

/// A faction's stance toward the party (exported to the client as `FactionStance`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::FactionStance;
///
/// let stance = FactionStance::Hostile;
/// assert_ne!(stance, FactionStance::Friendly);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "lowercase")]
pub enum FactionStance {
    /// Allied with the party.
    Friendly,
    /// Neither allied nor opposed.
    Neutral,
    /// Opposed to the party.
    Hostile,
}

/// A faction's display + stance (exported to the client as `Faction`). `color`
/// is "#rrggbb" (the token border color).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::{Faction, FactionStance};
///
/// let faction = Faction {
///     name: "Thieves' Guild".into(),
///     color: "#3fb950".into(),
///     stance: FactionStance::Neutral,
///     movement: vec![],
/// };
/// assert_eq!(faction.stance, FactionStance::Neutral);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct Faction {
    /// Display name (factions panel, sheets).
    pub name: String,
    /// `#rrggbb` token border color (render layer reads it).
    pub color: String,
    /// Stance toward the party.
    pub stance: FactionStance,
    /// Movement-type tags unioned into every member actor's resolved set
    /// (`SceneEcs::token_movement_tags` / `resolveTokenActor`). Same vocabulary and
    /// engine-reserved semantics as `ActorEngine::movement` — `"flying"`/`"incorporeal"`
    /// ignore terrain COST only; unknown tags are inert system vocabulary.
    #[serde(default)]
    pub movement: Vec<String>,
}

impl Faction {
    /// Ingress validation beyond serde shape: css-`#rrggbb` `color`.
    pub(crate) fn validate(&self) -> Result<(), String> {
        crate::data::engine::geometry::validate_hex_color(&self.color)
    }
}

/// The world's faction registry: a singleton config document. Keyed by
/// faction id — an actor's `faction` field references a key. A MAP, not an
/// array, for the same single-key-Update reason as `ChannelRegistryEngine`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::FactionRegistryEngine;
///
/// let registry = FactionRegistryEngine::seed();
/// assert!(registry.factions.contains_key("hostile"));
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct FactionRegistryEngine {
    /// Factions keyed by faction id (`ActorEngine.faction` references a key).
    pub factions: BTreeMap<String, Faction>,
}

impl FactionRegistryEngine {
    /// Ingress validation beyond serde shape: every faction's `color` validates through
    /// `Faction::validate`.
    pub(crate) fn validate(&self) -> Result<(), String> {
        for (id, faction) in &self.factions {
            faction
                .validate()
                .map_err(|m| format!("factions.{id}: {m}"))?;
        }
        Ok(())
    }

    /// Default three-faction world seed (friendly / neutral / hostile); the
    /// client declares no seed of its own.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::FactionRegistryEngine;
    ///
    /// let s = FactionRegistryEngine::seed();
    /// assert_eq!(s.factions.len(), 3);
    /// assert_eq!(s.factions["friendly"].color, "#3fb950");
    /// ```
    pub fn seed() -> Self {
        let mut factions = BTreeMap::new();
        factions.insert(
            "friendly".to_string(),
            Faction {
                name: "Friendly".to_string(),
                color: "#3fb950".to_string(),
                stance: FactionStance::Friendly,
                movement: vec![],
            },
        );
        factions.insert(
            "neutral".to_string(),
            Faction {
                name: "Neutral".to_string(),
                color: "#9e9e9e".to_string(),
                stance: FactionStance::Neutral,
                movement: vec![],
            },
        );
        factions.insert(
            "hostile".to_string(),
            Faction {
                name: "Hostile".to_string(),
                color: "#f85149".to_string(),
                stance: FactionStance::Hostile,
                movement: vec![],
            },
        );
        Self { factions }
    }
}

/// A status condition's display (exported to the client as `Condition`). `icon`
/// is a short glyph (emoji) rendered as a token badge.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::Condition;
///
/// let condition = Condition { name: "Prone".into(), icon: "🛌".into(), fx: None, overlay: false };
/// assert!(condition.fx.is_none()); // no built-in token-art effect declared
/// assert!(!condition.overlay); // renders as a badge chip only
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct Condition {
    /// Display name (conditions panel, tooltips).
    pub name: String,
    /// Short glyph (emoji) rendered as a token badge.
    pub icon: String,
    /// Built-in token-art effects applied to tokens carrying this condition
    /// (folded client-side into the token's render fx, in condition array
    /// order). Presentational only — the server never reads it. Absent = no
    /// fx.
    #[serde(default)]
    #[ts(optional)]
    pub fx: Option<ConditionFx>,
    /// `true` marks the condition as an overlay: the first overlay condition in a token's
    /// effective condition order also renders as one large centered glyph over the token, in
    /// addition to its badge chip. Presentational only — the server never reads it. Absent =
    /// `false`.
    #[serde(default)]
    pub overlay: bool,
}

impl Condition {
    /// Ingress validation beyond serde shape: authored fx colors are css
    /// `#rrggbb` strings.
    pub(crate) fn validate(&self) -> Result<(), String> {
        if let Some(fx) = &self.fx {
            if let Some(tint) = &fx.tint {
                crate::data::engine::geometry::validate_hex_color(tint)?;
            }
            if let Some(highlight) = &fx.highlight {
                crate::data::engine::geometry::validate_hex_color(highlight)?;
            }
        }
        Ok(())
    }
}

/// A condition's built-in token-art effects (css colors), folded by the
/// client's `TokenView.toSpec` into the token's render fx.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::registries::ConditionFx;
///
/// let fx = ConditionFx { tint: Some("#f85149".into()), desaturate: Some(true), highlight: None };
/// assert!(fx.desaturate.unwrap());
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct ConditionFx {
    /// Channel-tint target color (css `#rrggbb`), or absent for none.
    #[serde(default)]
    #[ts(optional)]
    pub tint: Option<String>,
    /// `true` strips the token art to luminance.
    #[serde(default)]
    #[ts(optional)]
    pub desaturate: Option<bool>,
    /// Brighten-toward target color (css `#rrggbb`), or absent for none.
    #[serde(default)]
    #[ts(optional)]
    pub highlight: Option<String>,
}

/// The world's condition registry: a singleton config document. Keyed by
/// condition id — an actor's `conditions` array holds keys. A MAP, not an
/// array, for the same single-key-Update reason as `ChannelRegistryEngine`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::ConditionRegistryEngine;
///
/// let registry = ConditionRegistryEngine::seed();
/// assert!(registry.conditions.contains_key("unconscious"));
/// assert_eq!(registry.conditions.len(), 9);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct ConditionRegistryEngine {
    /// Conditions keyed by condition id (`ActorEngine.conditions` holds keys).
    pub conditions: BTreeMap<String, Condition>,
}

impl ConditionRegistryEngine {
    /// Ingress validation beyond serde shape: every entry's own `validate`
    /// (fx css color shapes), keyed by condition id in the error message.
    pub(crate) fn validate(&self) -> Result<(), String> {
        for (id, condition) in &self.conditions {
            condition
                .validate()
                .map_err(|m| format!("conditions.{id}: {m}"))?;
        }
        Ok(())
    }

    /// Default nine-condition emoji-glyph world seed. The engine definition —
    /// the client's conditions UI renders whatever the registry holds. `dead` and
    /// `unconscious` carry `overlay: true` (drawn over the token art); the rest are badges.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::ConditionRegistryEngine;
    ///
    /// let s = ConditionRegistryEngine::seed();
    /// assert_eq!(s.conditions.len(), 9);
    /// assert_eq!(s.conditions["dead"].icon, "💀");
    /// assert!(s.conditions["dead"].overlay && s.conditions["unconscious"].overlay);
    /// assert!(!s.conditions["prone"].overlay);
    /// ```
    pub fn seed() -> Self {
        let entries: [(&str, &str, &str); 9] = [
            ("dead", "Dead", "💀"),
            ("unconscious", "Unconscious", "😵"),
            ("prone", "Prone", "🛌"),
            ("stunned", "Stunned", "💫"),
            ("poisoned", "Poisoned", "🤢"),
            ("blinded", "Blinded", "🙈"),
            ("invisible", "Invisible", "👻"),
            ("hasted", "Hasted", "⚡"),
            ("slowed", "Slowed", "🐌"),
        ];
        let mut conditions = BTreeMap::new();
        for (id, name, icon) in entries {
            conditions.insert(
                id.to_string(),
                Condition {
                    name: name.to_string(),
                    icon: icon.to_string(),
                    fx: None,
                    overlay: matches!(id, "dead" | "unconscious"),
                },
            );
        }
        Self { conditions }
    }
}

/// The engine body of the world's singleton `module-settings` document. The band is intentionally
/// empty: every module's world-scoped settings live in the document's opaque `system` band, keyed
/// by module id at the top level, so the server never interprets them.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::ModuleSettingsEngine;
///
/// let engine: ModuleSettingsEngine = serde_json::from_value(serde_json::json!({})).unwrap();
/// assert_eq!(engine, ModuleSettingsEngine {});
/// // deny_unknown_fields: a smuggled key is rejected, fail-closed.
/// assert!(serde_json::from_value::<ModuleSettingsEngine>(serde_json::json!({ "x": 1 })).is_err());
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct ModuleSettingsEngine {}

/// GM-configured chat content policy (exported to the client as `ChatSettingsEngine`).
/// Every field optional/absent-safe; a partial body is a valid engine band.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::ChatSettingsEngine;
///
/// let policy = ChatSettingsEngine { markdown: Some(true), ..Default::default() };
/// assert_eq!(policy.markdown, Some(true));
/// assert!(policy.html.is_none()); // absent-safe: falls through to server default
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, default)]
pub struct ChatSettingsEngine {
    /// Allow markdown rendering in message bodies.
    pub markdown: Option<bool>,
    /// Allow sanitized inline HTML in message bodies.
    pub html: Option<bool>,
    /// Allow image embeds.
    pub images: Option<bool>,
    /// Allow clickable hyperlinks.
    pub hyperlinks: Option<bool>,
    /// Allow mailto links.
    pub emails: Option<bool>,
    /// Tri-state: absent defaults ON whenever `hyperlinks` is also on, per
    /// `ChatSettingsEngine::previews_enabled`; `Some(true)`/`Some(false)` are
    /// an explicit GM override.
    pub link_previews: Option<bool>,
    /// Whether players who are not party to a blind roll a player made still see that it
    /// happened (a card saying a blind roll was made, never its formula or result). It never
    /// applies to a GM's blind roll. Absent means `false`: the message is invisible to every
    /// player except its roller; the GM always sees it.
    pub blind_visible_to_players: Option<bool>,
    /// Whether the owner of the actor a GM's blind roll is attributed to sees that the roll
    /// happened. It is the only setting that shows a GM's blind roll to a player. Absent means
    /// `false`.
    pub blind_visible_to_actor_owner: Option<bool>,
}

/// World-default dice aggregation mode (`DiceSettingsEngine.mode`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::DiceModeSetting;
///
/// assert_eq!(DiceModeSetting::default(), DiceModeSetting::Total);
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "snake_case")]
pub enum DiceModeSetting {
    /// Sum the kept dice (the default).
    #[default]
    Total,
    /// Count successes against a threshold.
    SuccessCount,
}

/// World-default roll direction (`DiceSettingsEngine.direction`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::DiceDirectionSetting;
///
/// assert_eq!(DiceDirectionSetting::default(), DiceDirectionSetting::HighWins);
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "snake_case")]
pub enum DiceDirectionSetting {
    /// Higher totals win (the default).
    #[default]
    HighWins,
    /// Lower totals win.
    LowWins,
}

/// A single channel's full override of the world-default dice aggregation
/// mode + win direction (`DiceSettingsEngine.channel_overrides`'s value
/// type). Mirrors `DiceSettingsEngine`'s own `{mode, direction}` shape
/// exactly — full replacement, never a partial-field merge: an override
/// always carries BOTH fields, so a channel either fully overrides the
/// world default or (absent from the map) fully inherits it; there is no
/// "override just mode, inherit direction" state to resolve.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::{ChannelDiceOverride, DiceDirectionSetting, DiceModeSetting};
///
/// let over = ChannelDiceOverride {
///     mode: DiceModeSetting::SuccessCount,
///     direction: DiceDirectionSetting::LowWins,
/// };
/// assert_eq!(over.mode, DiceModeSetting::SuccessCount);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields)]
pub struct ChannelDiceOverride {
    /// This channel's aggregation mode, overriding `DiceSettingsEngine.mode`.
    pub mode: DiceModeSetting,
    /// This channel's win direction, overriding `DiceSettingsEngine.direction`.
    pub direction: DiceDirectionSetting,
}

/// GM-configured ambient dice-notation context (exported to the client as
/// `DiceSettingsEngine`). `#[serde(default)]` on the struct means a partial
/// or absent body fills the rest with the safe default (Total + HighWins,
/// empty `channel_overrides`, no `sound`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::DiceSettingsEngine;
///
/// let settings = DiceSettingsEngine::default();
/// assert!(settings.channel_overrides.is_empty());
/// ```
#[derive(
    Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, default)]
pub struct DiceSettingsEngine {
    /// Aggregation mode ambient dice notation resolves under (the world default).
    pub mode: DiceModeSetting,
    /// Win direction ambient dice notation resolves under (the world default).
    pub direction: DiceDirectionSetting,
    /// Per-channel full overrides, keyed by `channel-registry`'s channel id.
    /// A channel absent from this map (including every channel when the map
    /// is empty) resolves against `mode`/`direction` above — this is a
    /// full-replacement override, not a partial merge, matching how the
    /// world default itself is an unconditional pair rather than
    /// independently-optional fields (see `ChannelDiceOverride`'s doc).
    #[serde(default)]
    pub channel_overrides: BTreeMap<String, ChannelDiceOverride>,
    /// The dice-clatter one-shot asset played at throw time (`dice-3d`'s trigger, played
    /// through `AudioApi.playOneShot`); `None` = silent.
    /// A bare `Uuid` like every other asset reference in `chat::mod` (e.g.
    /// `Segment::Image::asset_id`) — no separate existence check at this layer, the asset
    /// endpoint 404s on a dangling id the same way an image segment's would.
    #[serde(default)]
    #[ts(optional)]
    pub sound: Option<Uuid>,
}

impl DiceSettingsEngine {
    /// Ingress validation beyond serde shape. `sound` is a bare `Uuid`, fully checked by the
    /// type itself, so this always succeeds; it exists as the home for the next
    /// `DiceSettingsEngine` field that needs a runtime check, the same reason
    /// `ChannelRegistryEngine`/`ConditionRegistryEngine` each carry one.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::DiceSettingsEngine;
    ///
    /// assert!(DiceSettingsEngine::default().validate().is_ok());
    /// ```
    pub fn validate(&self) -> Result<(), String> {
        Ok(())
    }
}
