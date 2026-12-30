//! This module loads a `CombatSnapshot`, the state a pure `transition` runs against.
//!
//! The snapshot holds one combat document, its combatants, their hosts, the optional history document
//! and resource registry, the sibling active combats on the scene and the resolved-rules override
//! chain.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::HashMap;

use async_trait::async_trait;
use uuid::Uuid;

use crate::data::document::{world_of, Document};
use crate::data::engine::combat::{
    CombatDefaults, CombatEngine, CombatHistoryEngine, CombatantEngine, CombatantGroupEngine,
    CombatantKind, ResourceRegistryEngine,
};
use crate::data::engine::{
    SceneEngine, SystemDefaultsEngine, WorldSettingsEngine, COMBATANT_DOC_TYPE,
    COMBATANT_GROUP_DOC_TYPE, COMBAT_DOC_TYPE, COMBAT_HISTORY_DOC_TYPE, RESOURCE_REGISTRY_DOC_TYPE,
    SYSTEM_DEFAULTS_DOC_TYPE, WORLD_SETTINGS_DOC_TYPE,
};
use crate::data::repository::Repository;
use crate::data::DataError;

use super::CombatError;

/// One combatant: its document and parsed `CombatantEngine`, kept together
/// so a transition never re-parses the same JSON twice.
///
/// # Examples
///
/// ```
/// use shadowcat::combat::Combatant;
/// use shadowcat::data::document::{Document, PermissionSet, Scope};
/// use shadowcat::data::engine::combat::{CombatantEngine, CombatantKind};
/// use std::collections::BTreeMap;
/// use uuid::Uuid;
///
/// let engine = CombatantEngine {
///     kind: CombatantKind::Event { lifespan: None, message: None },
///     initiative: Some(10.0),
///     tiebreak: 0.0,
///     defeated: false,
///     group: None,
///     resources: BTreeMap::new(),
/// };
/// let doc = Document {
///     id: Uuid::new_v4(),
///     scope: Scope::World { world_id: Uuid::new_v4() },
///     doc_type: "combatant".to_string(),
///     schema_version: 1,
///     name: Some("Goblin".to_string()),
///     source: None,
///     base: None,
///     owner: None,
///     permissions: PermissionSet::default(),
///     embedded: Default::default(),
///     parent_id: Some(Uuid::new_v4()),
///     engine: Some(serde_json::to_value(&engine).unwrap()),
///     system: serde_json::json!({}),
///     created_at: 0,
///     updated_at: 0,
/// };
/// let combatant = Combatant { doc, engine };
/// assert_eq!(combatant.engine.initiative, Some(10.0));
/// ```
#[derive(Clone, Debug)]
pub struct Combatant {
    /// The stored document.
    pub doc: Document,
    /// Its parsed engine band.
    pub engine: CombatantEngine,
}

/// One combatant group: its document and parsed `CombatantGroupEngine`.
///
/// # Examples
///
/// ```
/// use shadowcat::combat::CombatantGroup;
/// use shadowcat::data::document::{Document, PermissionSet, Scope};
/// use shadowcat::data::engine::combat::CombatantGroupEngine;
/// use uuid::Uuid;
///
/// let engine = CombatantGroupEngine {
///     name: "Rat swarm".to_string(),
///     color: None,
/// };
/// let doc = Document {
///     id: Uuid::new_v4(),
///     scope: Scope::World { world_id: Uuid::new_v4() },
///     doc_type: "combatant-group".to_string(),
///     schema_version: 1,
///     name: None,
///     source: None,
///     base: None,
///     owner: None,
///     permissions: PermissionSet::default(),
///     embedded: Default::default(),
///     parent_id: Some(Uuid::new_v4()),
///     engine: Some(serde_json::to_value(&engine).unwrap()),
///     system: serde_json::json!({}),
///     created_at: 0,
///     updated_at: 0,
/// };
/// let group = CombatantGroup { doc, engine };
/// assert_eq!(group.engine.name, "Rat swarm");
/// ```
#[derive(Clone, Debug)]
pub struct CombatantGroup {
    /// The stored document.
    pub doc: Document,
    /// Its parsed engine band.
    pub engine: CombatantGroupEngine,
}

/// Everything a pure `transition` needs for one command against one combat.
///
/// # Examples
///
/// ```
/// use shadowcat::combat::CombatSnapshot;
/// use shadowcat::data::document::{Document, PermissionSet, Scope};
/// use shadowcat::data::engine::combat::{
///     CombatEngine, EffectLifecycleDefaults, Enforcement, Interpretation, MovementRules,
///     TurnControl,
/// };
/// use std::collections::HashMap;
/// use uuid::Uuid;
///
/// let engine = CombatEngine {
///     scene_id: Uuid::new_v4(),
///     active: false,
///     round: 0,
///     turn: None,
///     turn_control: TurnControl::OwnerMayEnd,
///     order: Vec::new(),
///     movement: MovementRules {
///         resource: None,
///         interpretation: Interpretation::PerCell,
///         enforcement: Enforcement::None,
///     },
///     effect_cleanup: true,
///     effect_link: Default::default(),
///     rewind_restore: true,
///     forward_restore: false,
///     turns_taken: 0,
///     effect_lifecycle: EffectLifecycleDefaults::default(),
/// };
/// let combat = Document {
///     id: Uuid::new_v4(),
///     scope: Scope::World { world_id: Uuid::new_v4() },
///     doc_type: "combat".to_string(),
///     schema_version: 1,
///     name: None,
///     source: None,
///     base: None,
///     owner: None,
///     permissions: PermissionSet::default(),
///     embedded: Default::default(),
///     parent_id: None,
///     engine: Some(serde_json::to_value(&engine).unwrap()),
///     system: serde_json::json!({}),
///     created_at: 0,
///     updated_at: 0,
/// };
/// let snapshot = CombatSnapshot {
///     combat,
///     engine,
///     combatants: Vec::new(),
///     hosts: HashMap::new(),
///     history: None,
///     registry: None,
///     other_active: Vec::new(),
///     groups: Vec::new(),
///     chain: (None, None, None),
/// };
/// assert!(snapshot.combatants.is_empty());
/// assert!(!snapshot.engine.active);
/// ```
#[derive(Debug)]
pub struct CombatSnapshot {
    /// The combat document.
    pub combat: Document,
    /// Its parsed engine band.
    pub engine: CombatEngine,
    /// Every combatant child, parsed.
    pub combatants: Vec<Combatant>,
    /// Every combatant-group child, parsed.
    pub groups: Vec<CombatantGroup>,
    /// Every token/actor document a combatant names, keyed by its own id;
    /// present only when the host document actually exists.
    pub hosts: HashMap<Uuid, Document>,
    /// The combat's turn-history document and parsed engine, when one exists.
    pub history: Option<(Document, CombatHistoryEngine)>,
    /// The world's turn-resource registry, when one exists.
    pub registry: Option<ResourceRegistryEngine>,
    /// Other combats active on the same scene (`start`'s pre-empt step reads this).
    pub other_active: Vec<Document>,
    /// The resolved-rules override chain: (system-defaults, world-settings, scene).
    pub chain: (
        Option<CombatDefaults>,
        Option<CombatDefaults>,
        Option<CombatDefaults>,
    ),
}

/// Where `load_from` reads documents: the store, or the documents of an open write.
#[async_trait]
pub(crate) trait SnapshotSource: Send {
    /// The document `id`, when it is there.
    async fn document(&mut self, id: Uuid) -> Result<Option<Document>, DataError>;
    /// The documents whose parent is `parent`, in the order of their ids.
    async fn children(&mut self, parent: Uuid) -> Result<Vec<Document>, DataError>;
    /// The documents of `world` with one of the types `doc_types`, in the order of their ids.
    async fn of_types(
        &mut self,
        world: Uuid,
        doc_types: &[&str],
    ) -> Result<Vec<Document>, DataError>;
}

/// The store as a `SnapshotSource`.
struct Stored<'a>(&'a dyn Repository);

#[async_trait]
impl SnapshotSource for Stored<'_> {
    async fn document(&mut self, id: Uuid) -> Result<Option<Document>, DataError> {
        self.0.get_document(id).await
    }

    async fn children(&mut self, parent: Uuid) -> Result<Vec<Document>, DataError> {
        self.0.query_children(parent).await
    }

    async fn of_types(
        &mut self,
        world: Uuid,
        doc_types: &[&str],
    ) -> Result<Vec<Document>, DataError> {
        self.0.query_documents_by_types(world, doc_types).await
    }
}

/// Loads a `CombatSnapshot` for `combat_id` in `world`. `NotFound` when the
/// document is absent, is not a `combat`, or is scoped to a different world
/// — the three cases collapse to one variant so a caller can never use the
/// distinction to probe existence of a combat outside its own world.
///
/// # Examples
///
/// ```
/// use shadowcat::auth::role::ServerRole;
/// use shadowcat::combat::load_snapshot;
/// use shadowcat::data::command::{Operation, WriteOrigin};
/// use shadowcat::data::document::{Document, PermissionSet, Scope, WorldRole};
/// use shadowcat::data::engine::combat::{
///     CombatEngine, EffectLifecycleDefaults, Enforcement, Interpretation, MovementRules,
///     TurnControl,
/// };
/// use shadowcat::data::membership::PermissionContext;
/// use shadowcat::data::repository::Repository;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use uuid::Uuid;
///
/// # #[tokio::main]
/// # async fn main() {
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let gm = repo
///     .create_user("gm", None, ServerRole::User, 0)
///     .await
///     .unwrap();
/// let world = repo.create_world_owned("test", gm, 0).await.unwrap();
///
/// let engine = CombatEngine {
///     scene_id: Uuid::new_v4(),
///     active: false,
///     round: 0,
///     turn: None,
///     turn_control: TurnControl::OwnerMayEnd,
///     order: Vec::new(),
///     movement: MovementRules {
///         resource: None,
///         interpretation: Interpretation::PerCell,
///         enforcement: Enforcement::None,
///     },
///     effect_cleanup: true,
///     effect_link: Default::default(),
///     rewind_restore: true,
///     forward_restore: false,
///     turns_taken: 0,
///     effect_lifecycle: EffectLifecycleDefaults::default(),
/// };
/// let combat_id = Uuid::new_v4();
/// let doc = Document {
///     id: combat_id,
///     scope: Scope::World { world_id: world.id },
///     doc_type: "combat".to_string(),
///     schema_version: 1,
///     name: None,
///     source: None,
///     base: None,
///     owner: None,
///     permissions: PermissionSet::default(),
///     embedded: Default::default(),
///     parent_id: None,
///     engine: Some(serde_json::to_value(&engine).unwrap()),
///     system: serde_json::json!({}),
///     created_at: 0,
///     updated_at: 0,
/// };
/// let ctx = PermissionContext {
///     user_id: gm,
///     world_role: WorldRole::Gm,
/// };
/// repo.apply_intent(
///     &ctx,
///     world.id,
///     vec![Operation::Create { doc }],
///     0,
///     WriteOrigin::Client,
/// )
/// .await
/// .unwrap();
///
/// let snapshot = load_snapshot(&repo, world.id, combat_id).await.unwrap();
/// assert_eq!(snapshot.combat.id, combat_id);
/// assert!(snapshot.combatants.is_empty());
/// # }
/// ```
pub async fn load_snapshot(
    repo: &dyn Repository,
    world: Uuid,
    combat_id: Uuid,
) -> Result<CombatSnapshot, CombatError> {
    load_from(&mut Stored(repo), world, combat_id).await
}

/// `load_snapshot` from any `SnapshotSource`. `hosts` also holds the tokens and actors that the
/// history records name, so a rewind knows which of their combatants have a creature still.
pub(crate) async fn load_from(
    source: &mut impl SnapshotSource,
    world: Uuid,
    combat_id: Uuid,
) -> Result<CombatSnapshot, CombatError> {
    let combat = source
        .document(combat_id)
        .await?
        .filter(|d| d.doc_type == COMBAT_DOC_TYPE && world_of(d) == Some(world))
        .ok_or(CombatError::NotFound)?;
    let engine: CombatEngine = combat
        .engine
        .clone()
        .and_then(|v| serde_json::from_value(v).ok())
        .ok_or(CombatError::NotFound)?;

    let children = source.children(combat_id).await?;
    let mut combatants = Vec::new();
    let mut groups = Vec::new();
    let mut history = None;
    for child in children {
        match child.doc_type.as_str() {
            COMBATANT_GROUP_DOC_TYPE => {
                match child
                    .engine
                    .clone()
                    .map(serde_json::from_value::<CombatantGroupEngine>)
                {
                    Some(Ok(engine)) => groups.push(CombatantGroup { doc: child, engine }),
                    Some(Err(e)) => tracing::warn!(
                        id = %child.id,
                        error = %e,
                        "unparseable combatant-group engine; skipped"
                    ),
                    None => {
                        tracing::warn!(id = %child.id, "combatant-group with no engine body; skipped");
                    }
                }
            }
            COMBATANT_DOC_TYPE => {
                let Some(raw) = child.engine.clone() else {
                    tracing::warn!(id = %child.id, "combatant with no engine body; skipped");
                    continue;
                };
                match serde_json::from_value::<CombatantEngine>(raw) {
                    Ok(engine) => combatants.push(Combatant { doc: child, engine }),
                    Err(e) => tracing::warn!(
                        id = %child.id,
                        error = %e,
                        "unparseable combatant engine; skipped"
                    ),
                }
            }
            COMBAT_HISTORY_DOC_TYPE if history.is_none() => {
                if let Some(raw) = child.engine.clone() {
                    match serde_json::from_value::<CombatHistoryEngine>(raw) {
                        Ok(h) => history = Some((child, h)),
                        Err(e) => tracing::warn!(
                            id = %child.id,
                            error = %e,
                            "unparseable combat-history engine; skipped"
                        ),
                    }
                }
            }
            _ => {}
        }
    }

    let recorded = history
        .iter()
        .flat_map(|(_, h)| &h.records)
        .flat_map(|record| &record.combatants)
        .map(|captured| &captured.engine.kind);
    let named: std::collections::BTreeSet<Uuid> = combatants
        .iter()
        .map(|c| &c.engine.kind)
        .chain(recorded)
        .filter_map(|kind| match kind {
            CombatantKind::Actor { token_id, actor_id } => Some([*token_id, *actor_id]),
            CombatantKind::Event { .. } => None,
        })
        .flatten()
        .flatten()
        .collect();
    let mut hosts = HashMap::new();
    for id in named {
        if let Some(doc) = source.document(id).await? {
            hosts.insert(id, doc);
        }
    }

    let registry = source
        .of_types(world, &[RESOURCE_REGISTRY_DOC_TYPE])
        .await?
        .into_iter()
        .next()
        .and_then(|d| d.engine)
        .and_then(|v| serde_json::from_value(v).ok());

    let other_active = source
        .of_types(world, &[COMBAT_DOC_TYPE])
        .await?
        .into_iter()
        .filter(|d| {
            d.id != combat_id
                && d.engine
                    .as_ref()
                    .and_then(|v| serde_json::from_value::<CombatEngine>(v.clone()).ok())
                    .is_some_and(|e| e.active && e.scene_id == engine.scene_id)
        })
        .collect();

    let defaults = source
        .of_types(world, &[SYSTEM_DEFAULTS_DOC_TYPE, WORLD_SETTINGS_DOC_TYPE])
        .await?;
    let system = defaults
        .iter()
        .find(|d| d.doc_type == SYSTEM_DEFAULTS_DOC_TYPE)
        .and_then(|d| d.engine.clone())
        .and_then(|v| serde_json::from_value::<SystemDefaultsEngine>(v).ok())
        .and_then(|e| e.combat);
    let world_defaults = defaults
        .iter()
        .find(|d| d.doc_type == WORLD_SETTINGS_DOC_TYPE)
        .and_then(|d| d.engine.clone())
        .and_then(|v| serde_json::from_value::<WorldSettingsEngine>(v).ok())
        .and_then(|e| e.combat);
    let scene = match source.document(engine.scene_id).await? {
        Some(d) => d
            .engine
            .and_then(|v| serde_json::from_value::<SceneEngine>(v).ok())
            .and_then(|e| e.combat),
        None => None,
    };

    Ok(CombatSnapshot {
        combat,
        engine,
        combatants,
        groups,
        hosts,
        history,
        registry,
        other_active,
        chain: (system, world_defaults, scene),
    })
}
