//! What the `engine` part of each kind of document looks like, as a JSON Schema for programs.

use schemars::{schema_for, Schema};

use super::*;

/// The shape of the `engine` part of documents of the kind `doc_type`, or `None` for a kind that has
/// none.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::engine_shape;
///
/// let token = engine_shape("token").unwrap().to_value();
/// assert!(token["properties"]["x"].is_object());
/// assert!(engine_shape("item").is_none()); // all its fields are in `system`
/// ```
pub fn engine_shape(doc_type: &str) -> Option<Schema> {
    // Implicit coupling: the kinds and the types are those of `normalize_engine`.
    Some(match doc_type {
        "token" => schema_for!(TokenEngine),
        "scene" => schema_for!(SceneEngine),
        "wall" => schema_for!(WallEngine),
        "region" => schema_for!(RegionEngine),
        "light" => schema_for!(LightEngine),
        "drawing" => schema_for!(DrawingEngine),
        "template" => schema_for!(TemplateEngine),
        "actor" => schema_for!(ActorEngine),
        "message" => schema_for!(crate::chat::MessageEngine),
        "world-settings" => schema_for!(WorldSettingsEngine),
        "vision-modes" => schema_for!(VisionModesEngine),
        "light-gradation" => schema_for!(LightGradationEngine),
        "chat-settings" => schema_for!(ChatSettingsEngine),
        "dice-settings" => schema_for!(DiceSettingsEngine),
        "channel-registry" => schema_for!(ChannelRegistryEngine),
        "faction-registry" => schema_for!(FactionRegistryEngine),
        "condition-registry" => schema_for!(ConditionRegistryEngine),
        "combat" => schema_for!(CombatEngine),
        "combatant" => schema_for!(CombatantEngine),
        "resource-registry" => schema_for!(ResourceRegistryEngine),
        "effect" => schema_for!(EffectEngine),
        "system-defaults" => schema_for!(SystemDefaultsEngine),
        "combat-history" => schema_for!(CombatHistoryEngine),
        "combatant-group" => schema_for!(CombatantGroupEngine),
        "asset_folder" => schema_for!(asset_folder::AssetFolderEngine),
        "table_folder" => schema_for!(table_folder::TableFolderEngine),
        "table" => schema_for!(TableEngine),
        "note" => schema_for!(NoteEngine),
        "playlist" => schema_for!(PlaylistEngine),
        "audio-state" => schema_for!(AudioStateEngine),
        "module-settings" => schema_for!(ModuleSettingsEngine),
        _ => return None,
    })
}
