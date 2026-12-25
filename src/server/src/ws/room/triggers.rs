//! The triggers of regions: which ones a move, a placement or a turn sets off, and their effects.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;

use uuid::Uuid;

use super::{portal, Room};
use crate::commands::call::{dry_run, note_follow_on};
use crate::data::command::{Operation, WriteOrigin};
use crate::data::document::Document;
use crate::data::engine as eng;
use crate::data::membership::PermissionContext;
use crate::data::repository::Repository;
use crate::data::snapshot::{TurnPassed, WriteTag};
use crate::data::undo_record::UndoKind;
use crate::ws::protocol::ServerMsg;

/// Names, in the report of a dry run, the effect of `trigger` that the real call fires.
fn name_effect(region: Uuid, trigger: &eng::RegionTrigger, token: Uuid) {
    let effect = serde_json::to_value(&trigger.effect).unwrap_or_default();
    let effect = effect["type"].as_str().unwrap_or("of its own");
    note_follow_on(&format!(
        "fire the effect {effect} of region {region} on token {token}"
    ));
}

/// One firing report: the token that entered, the scene it happened in, the cells it
/// entered (`MoveOutcome::entered_cells` for a move, the new footprint cells for a
/// placement), and the arrest stop position when the walk was region-arrested.
/// `TriggerEvent::Exit` fires from the membership diff, not a per-cell crossing:
/// `fire_region_triggers` replaces `SceneEcs::region_membership`'s stored set with the
/// regions intersecting `occupancy` and fires `Exit` on whatever the stored set loses.
pub(crate) struct TriggerReport {
    /// The scene the entry happened in (derived from the token, never the request).
    pub scene: Uuid,
    /// The entering token.
    pub token: Uuid,
    /// The entered cells: a move's deduped transition sequence, or a placement's
    /// footprint cells at the new position.
    pub entered: Vec<(i32, i32)>,
    /// The arrest stop position, `Some` only when the walk was region-arrested.
    pub arrest_stop: Option<(f64, f64)>,
    /// The path-end OCCUPANCY basis for the `Exit` membership diff: the cells whose
    /// intersection with a region's cell set makes the token "inside" it after this
    /// report. Each call site supplies the SAME cell basis its own Enter detection
    /// uses — a move's stop cell (the move executor's region gate and `entered` are
    /// center-cell keyed) or a placement's full footprint — so an `Enter` and its
    /// later `Exit` for one report kind can never drift onto different bases (a
    /// footprint bleed past the center cell would otherwise register membership a
    /// center-keyed `Enter` never fired, and vice versa).
    pub occupancy: Vec<(i32, i32)>,
    /// When `Some`, the only regions whose `Enter`/`Arrest` triggers may fire from `entered`;
    /// `Exit` is never filtered. A carrier-move report sets it to the attached regions the
    /// token has not yet entered, so a stationary token's `entered` centre cell cannot
    /// re-fire the Enter triggers of an unrelated region it already occupies.
    pub enter_only: Option<Vec<Uuid>>,
    /// The number of the change that moved the token here, so that a hop is taken back with it.
    /// `None` for a token that did not move itself.
    pub moved_by: Option<i64>,
}

/// One fired (event, round, combatant, region, trigger-index) tuple — the
/// once-per-turn/round dedup identity for `Room::fire_turn_round_triggers`.
/// Scoped to (combatant, region, trigger identity) — the same axes the
/// recovery dedup's own sets key on — plus the boundary instance (`event`,
/// `round`) so a genuinely NEW turn or round can never be suppressed by an
/// earlier one.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(super) struct TurnRoundFireKey {
    /// The boundary event that fired (`TriggerEvent::TurnStart` & kin).
    event: eng::TriggerEvent,
    /// The round the firing boundary belongs to — the boundary instance:
    /// `(round, combatant)` is one turn for turn-scoped events; for
    /// round-scoped events it is the new round `round_wrap` committed.
    round: u32,
    /// The combatant whose token fired. Round-scoped boundaries expand to
    /// one key per covered combatant, so two member tokens of one region
    /// each fire once per round boundary.
    combatant: Uuid,
    /// The region carrying the fired trigger.
    region: Uuid,
    /// The trigger's index in the region's authored `triggers` list
    /// (`regions::fired_turn_round_triggers` returns it) — the trigger
    /// identity content-equality cannot supply: two identical authored
    /// triggers on one region are two distinct identities (a `resource_delta`
    /// authored twice applies twice).
    trigger: usize,
}

/// Per-combat once-per-turn/round dedup state: the keys already fired within
/// the current round window, and the highest round the firing pass has
/// observed for the combat. A fresh instance sees every fire.
#[derive(Default)]
pub(super) struct TurnRoundDedup {
    /// Highest round observed for the combat; keys older than the previous
    /// round are pruned against it on each pass (`k.round + 1 < last_round`
    /// drops). A key's lifetime is therefore one boundary-to-boundary window
    /// — the same rotation `combat::transition`'s per-sweep recovery dedup
    /// sets keep, retained across commands because the double-fire this set
    /// must catch is a CROSS-command shape: an auto-resolved entry the
    /// `settle_turn` budget parks on has already run its `turn_end`, and the
    /// next `CombatAdvance` ends that SAME (round, combatant) turn again.
    /// A turn that begins again fires again: `fire_turn_round_triggers` takes its keys out.
    /// A committed `CombatRewind` CLEARS the whole entry
    /// (`Room::commit_combat_and_fire`'s `rewind` arm): the rewind re-runs
    /// recovery when the clock re-crosses those boundaries, so the triggers
    /// riding them re-arm in full — pruning alone would only re-arm rounds
    /// outside the retained window, silently suppressing an ordinary
    /// one-round rewind's re-crossing.
    last_round: u32,
    /// The fired keys inside the current/previous round window.
    keys: std::collections::BTreeSet<TurnRoundFireKey>,
}

/// Combats retained in `Room::turn_round_dedup` before the whole map is
/// cleared wholesale — over-invalidation is the safe direction (a cleared
/// set can only re-permit a legitimate-looking fire, never suppress a first
/// one), the same discipline `MAX_LIGHTING_INPUTS_CACHE_ENTRIES` keeps.
/// Entries otherwise live for the room's lifetime: one small set per combat
/// that ever crossed a boundary.
pub(super) const MAX_TURN_ROUND_DEDUP_COMBATS: usize = 64;

/// The token a teleport moves: what `Room::apply_teleport_to` reads of it. Bundled to keep
/// that function under the >7-argument signature limit.
pub(super) struct TeleportSubject<'a> {
    /// The token document id.
    token: Uuid,
    /// The token's current scene (`None` when it sits on no scene).
    scene: Option<Uuid>,
    /// The token's parsed engine body (position/elevation); `None` when it does not parse.
    token_eng: Option<&'a eng::TokenEngine>,
    /// The token's effective owner, whose `vfx_rate` bucket a carried VFX charges; `None`
    /// admits uncharged.
    effective_owner: Option<Uuid>,
}

/// The one hop a fire applies: a fixed destination, or a choice that registers an offer.
pub(super) enum HopEffect<'a> {
    /// A `TriggerEffect::Teleport` target, applied at once.
    Fixed(&'a eng::PortalTarget),
    /// A `TriggerEffect::PortalChoice`, offered to the token's owner and the GMs.
    Choice(portal::PortalSource<'a>),
}

/// The firing-plan input bundle for `Room::apply_region_trigger_effects` —
/// what fires, the rows the secrecy forcing searches, the combat a
/// `ResourceDelta` resolves against, and the one-hop teleport guard. Bundled
/// to keep the application funnel under the >7-argument signature limit
/// (`MoveRequestInputs`'s own discipline).
pub(super) struct TriggerEffectPlan<'a> {
    /// The (region id, trigger) pairs to apply, in fire order.
    pub(super) fired: Vec<(Uuid, eng::RegionTrigger)>,
    /// The identity rows a `ChatNotice`'s audience forcing searches (an
    /// unresolvable row fails closed to forced-GM-only).
    pub(super) secrecy_rows: &'a [crate::scene::regions::TriggerRegion],
    /// The combat a `ResourceDelta` resolves against: `Some` for the
    /// turn/round fire site (the FIRING combat — correct even for a token
    /// teleported off its combat's scene), `None` for the movement sites
    /// (the token's scene's ACTIVE combat, the rule the movement sites have
    /// always used).
    pub(super) combat_hint: Option<Uuid>,
    /// Whether a `Teleport` effect may apply on this pass (the one-hop
    /// anti-loop guard; `false` only on a teleport destination's own
    /// re-fire).
    pub(super) allow_teleport: bool,
    /// The tag of the commit when it moves the token: a chosen portal's hop is
    /// the person's own change (`UndoKind::Portal`), any other is
    /// `UndoKind::Hop`. A commit that moves nothing has no tag.
    pub(super) hop_tag: WriteTag,
}

/// The tag of a fixed portal's hop: `after` is the change that moved the token onto it.
///
/// # Examples
///
/// ```text
/// let tag = hop_tag(Some(moved.seq));
/// ```
fn hop_tag(after: Option<i64>) -> WriteTag {
    WriteTag {
        undo: Some(UndoKind::Hop { after }),
        ..WriteTag::default()
    }
}

/// The post-commit tail of one combat intent — everything
/// `Room::commit_combat_and_fire` does AFTER the transition's own commit.
/// Bundled to keep the method under the >7-argument signature limit
/// (`MoveRequestInputs`'s own discipline).
pub(crate) struct CombatTriggerTail<'a> {
    /// The snapshot the transition resolved from (combat id, combatant→token
    /// kinds) — the firing pass's lookup table.
    pub snap: &'a crate::combat::CombatSnapshot,
    /// The transition's turn/round boundary record (empty for every intent
    /// but a boundary-crossing `start`, `advance` or `advance_round`).
    pub plan: Vec<crate::combat::transition::TurnRoundBoundary>,
    /// Whether the committed intent was a `CombatRewind` or `CombatRewindRound`: its commit re-arms
    /// the combat's `turn_round_dedup` entry (recovery re-runs on the
    /// re-crossed boundaries, so the triggers riding them re-fire too).
    pub rewind: bool,
    /// Whether the committed intent was a `CombatSetTurn`: the turns of the present round may
    /// then be second turns, whose triggers fire again.
    pub set_turn: bool,
}

impl Room {
    /// Fire the region triggers a token report sets off: every enabled trigger-bearing region
    /// covering an `entered` cell fires its `Enter` effects, and when `arrest_stop` is `Some`
    /// (the executor reported a region-arrest), regions covering the arrest cell fire their
    /// `Arrest` effects. `Exit` effects fire from the membership diff: the regions
    /// intersecting the report's `occupancy` basis (its own Enter basis — a move's stop
    /// cell, a placement's footprint) replace `SceneEcs::region_membership`'s stored set
    /// UNCONDITIONALLY, and any region the stored set loses fires its `Exit` triggers —
    /// including, via `SceneEcs::trigger_region_row`'s unfiltered by-id rows, a region the
    /// report's scene/elevation table no longer selects (a cross-scene portal or an
    /// elevation-changing teleport). This is the membership-diff's ONLY writer, so the
    /// stored set can never skew from the firing decision. Effects themselves apply through
    /// `apply_region_trigger_effects`, THE one application path every fire site funnels
    /// into — `execute_move` (entered-cell sequence from `MoveOutcome`),
    /// `fire_placement_triggers` (footprint cells of the new position), and
    /// `fire_turn_round_triggers` (the combat boundary plan) — so the sites
    /// cannot drift on what an effect means.
    ///
    /// Effects are server-authored and commit as ONE batch via `commit_ops_locked` under
    /// `WriteOrigin::Trigger` — never batched with the client-origin write that
    /// triggered them (the split discipline `execute_move`'s position commit states). A commit
    /// failure is logged and swallowed rather than propagated: the triggering write already
    /// stands, and failing the caller over a lost effect would desync it from what was
    /// actually written (the movement decrement's own precedent).
    ///
    /// PRECONDITION: caller holds `publish_guard` (`commit_ops_locked` requires it).
    ///
    /// # Effect semantics
    ///
    /// - `ConditionAdd`/`ConditionRemove`: applied to the token's actor host — the embedded
    ///   actor copy first, else the linked actor (`combat::eval::formula_host`'s
    ///   precedence) — folded onto the host's current `conditions` array and written as ONE
    ///   OCC `Operation::Update` (`combat::ops::set_engine` supplies the pre-image).
    ///   Idempotent: adding a present condition or removing an absent one is a no-op.
    /// - `ResourceDelta`: combat-scoped. The token's combatant in the scene's ACTIVE combat
    ///   is resolved (`token_id` match first, else the resolved actor —
    ///   `SceneEcs::combatant_for_token`'s precedence), each `amount` is evaluated via
    ///   `combat::eval::eval_formula` against the combatant's formula host, and amounts
    ///   naming the same resource are summed into ONE `ResourceOp::Delta` per key (net-delta
    ///   per report, clamped once by `combat::transition::resource`). No active combat, no
    ///   combatant, a `Mirror` binding, an unknown key, or an amount that fails to evaluate
    ///   is a no-op surfaced in ONE deduplicated GM-only chat notice
    ///   (`combat::transition::eval_notice`'s shape).
    /// - `ChatNotice`: posted as a `MessageKind::System` message authored by the mover. The
    ///   authored audience is FORCED to `GmOnly` when the region's `/engine` band is not
    ///   visible to every world member — a wider notice would name or imply a region some
    ///   recipients cannot see. `Owner` (effective owner + every GM) has no
    ///   `chat::Audience` shape of its own, so it builds the `GmOnly` permission shape and
    ///   grants the token's effective owner a read on top.
    /// - `Teleport`: the token moves to the target — same-scene (`target.scene: None`) as a
    ///   server-authored `Operation::Update` of `/engine/x`,`/engine/y` (+ `/engine/elevation`
    ///   when the target names one); cross-scene as the server-authored `Operation::Move`
    ///   reparenting PLUS the position Update, in the SAME committed batch (one seq). At most
    ///   ONE teleport applies per token per fire (a region's own trigger list could carry
    ///   several; only the first wins). The target scene's existence is checked at FIRE time,
    ///   never at ingress (`validate_engine_tree` is pure): a missing target scene is a GM-only
    ///   notice, no move. After a teleport the destination cells fire `Enter` effects EXCEPT
    ///   another `Teleport` (one hop per move; a chained portal is refused with a GM-only
    ///   notice) — enforced by the recursive re-fire passing `allow_teleport: false`. A token
    ///   teleported OFF its combat's scene keeps its combatant record and turn but moves
    ///   unbudgeted there (a portal is a legitimate escape), made visible by a GM-only notice
    ///   when an active combat runs on the source scene.
    /// - `PortalChoice` (on `Enter`): shares the one-hop slot with `Teleport` (the first of the
    ///   two in the fired list wins). With `allow_teleport` it moves nothing: it registers a
    ///   per-token offer (`offer_portal`) and broadcasts `ServerMsg::PortalOffer` to the token's
    ///   owner and the GMs. The owner's answer (`handle_choose_portal`) runs the chosen target
    ///   back through this funnel as a synthetic `Teleport`, so it shares `apply_teleport_to`.
    ///
    /// `allow_teleport` is a FUNCTION parameter rather than a `TriggerReport` field by
    /// deliberate choice: the report describes the entry EVENT (scene, token, cells, arrest),
    /// while the flag is a property of the firing PASS (the one-hop anti-loop), so it travels
    /// beside `ts`, not inside the event description.
    pub(crate) async fn fire_region_triggers(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        report: TriggerReport,
        ts: i64,
        allow_teleport: bool,
    ) {
        let TriggerReport {
            scene,
            token,
            entered,
            arrest_stop,
            occupancy,
            enter_only,
            moved_by,
        } = report;
        let entered: &[(i32, i32)] = &entered;
        use crate::scene::regions;

        // The entering token's document, loaded AFTER the triggering write committed, so the
        // actor join and every condition pre-image read committed state.
        let token_doc = match repo.get_document(token).await {
            Ok(Some(doc)) => doc,
            Ok(None) => {
                tracing::debug!(%token, "region triggers: the entering token is gone; no effects fire");
                return;
            }
            Err(err) => {
                tracing::debug!(%token, ?err, "region triggers: the entering token could not be loaded; no effects fire");
                return;
            }
        };

        // The token's actor join, resolved once: `TokenEngine.actor_id` else the embedded
        // copy's id (`SceneEcs::combatant_for_token`'s rule). The CONDITIONS host uses the
        // `formula_host` precedence instead (embedded copy first, else the linked actor) —
        // the two answers differ only for a token carrying both, and each consumer's own
        // precedent is kept.
        let token_eng: Option<eng::TokenEngine> = token_doc
            .engine
            .clone()
            .and_then(|v| serde_json::from_value(v).ok());

        // The authoritative identity table (the server springs secret regions), the arrest
        // cell, and the Exit-firing inputs — one WRITE guard
        // (the membership diff updates `SceneEcs::region_membership`), no lock across an
        // await. `trigger_regions` is filtered to the entering token's floor: a region
        // banded to another level never fires on this token (`elevation::band_contains`).
        let (regions, arrest_cell, exited, stale_rows) = {
            let mut ecs = self.scene.write().await;
            let regions = ecs
                .trigger_regions(
                    scene,
                    crate::scene::elevation::elevation_or_ground(
                        token_eng.as_ref().and_then(|t| t.elevation),
                    ),
                    Some(token),
                )
                .unwrap_or_default();
            let arrest_cell = match arrest_stop {
                Some(pos) => ecs
                    .scene_grid_sizes()
                    .get(&scene)
                    .map(|&cell| ecs.resolve_grid_shape(scene, cell).cell_of(pos)),
                None => None,
            };
            // Exit membership diff: the regions intersecting the report's OCCUPANCY basis
            // (its own Enter basis — a move's stop cell, a placement's footprint) replace
            // the stored set UNCONDITIONALLY, and whatever the stored set loses is this
            // report's exited list. Unconditional even when nothing fires: a stored entry
            // is dropped on the move out of its region whether or not the region carries
            // an `Exit` trigger, so a later edit ADDING one can never fire an exit for a
            // region the token had already left.
            let exited = {
                let now: std::collections::BTreeSet<Uuid> = regions
                    .iter()
                    .filter(|r| occupancy.iter().any(|c| r.cells.contains(c)))
                    .map(|r| r.region_id)
                    .collect();
                if dry_run() {
                    let inside = ecs.region_membership_of(token);
                    let left = inside.into_iter().flatten().filter(|id| !now.contains(id));
                    // The regions the token carries come along, so it does not leave them. They
                    // still lie at the old place here.
                    let carried = ecs.attached_regions_of(token);
                    left.filter(|id| !carried.contains(id)).copied().collect()
                } else {
                    ecs.diff_region_membership(token, now)
                }
            };
            // Stale rows: exited ids the scene/elevation-filtered table no longer selects
            // (a cross-scene portal or an elevation-changing teleport carried the token
            // out of a region its stored membership still names). Their rows resolve by
            // id WITHOUT the band filter (`SceneEcs::trigger_region_row`), so the exit
            // still fires; fired below with an empty `entered` so no Enter/Arrest can
            // fire from them. Partitioned from `regions` by construction, so no trigger
            // can fire twice on one report.
            let stale_rows: Vec<regions::TriggerRegion> = exited
                .iter()
                .filter(|id| !regions.iter().any(|r| r.region_id == **id))
                .filter_map(|&id| ecs.trigger_region_row(id))
                .collect();
            (regions, arrest_cell, exited, stale_rows)
        };
        let mut fired = regions::fired_triggers(&regions, entered, arrest_cell, &exited);
        if let Some(only) = &enter_only {
            // Enter/Arrest narrow to the named regions; an Exit pair (its region id is in
            // `exited`) always stays.
            fired.retain(|(id, _)| only.contains(id) || exited.contains(id));
        }
        fired.extend(regions::fired_triggers(&stale_rows, &[], None, &exited));
        if dry_run() {
            for (region, trigger) in &fired {
                name_effect(*region, trigger, token);
            }
            return;
        }
        // The rows a notice's secrecy forcing searches: the scene table AND the stale
        // exit rows (an Exit-fired notice rides the identical rule).
        let mut secrecy_rows = regions;
        secrecy_rows.extend(stale_rows);
        self.apply_region_trigger_effects(
            repo,
            ctx,
            token_doc,
            TriggerEffectPlan {
                fired,
                secrecy_rows: &secrecy_rows,
                combat_hint: None,
                allow_teleport,
                hop_tag: hop_tag(moved_by),
            },
            ts,
        )
        .await;
    }

    /// The effect-application half of region-trigger firing — THE one path
    /// every fire site shares, so a move entry, a placement/teleport, and a
    /// combat turn/round boundary can never drift on what an effect MEANS:
    /// `fire_region_triggers` (movement/placement reports) and
    /// `fire_turn_round_triggers` (the combat boundary plan) both end here.
    /// The caller computes the firing set; this function never re-decides
    /// WHAT fires, only applies it: condition/resource/notice/teleport
    /// effects against `plan.fired`, then ONE batch commit via
    /// `commit_ops_locked` under `WriteOrigin::Trigger` — never batched with
    /// the write whose firing set this was (the `execute_move` split
    /// discipline). A commit failure is logged and swallowed rather than
    /// propagated: the triggering write already stands, and failing the
    /// caller over a lost effect would desync it from what was actually
    /// written (the movement decrement's own precedent).
    ///
    /// `token_doc` is the entering token's committed document (each caller
    /// loads it AFTER the triggering write committed, so the actor join and
    /// every pre-image read committed state); the token's scene is derived
    /// from its `parent_id` — the same value every caller's own derivation
    /// already produces, stated once here instead.
    ///
    /// PRECONDITION: caller holds `publish_guard` (`commit_ops_locked` requires it).
    pub(super) async fn apply_region_trigger_effects(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        token_doc: Document,
        plan: TriggerEffectPlan<'_>,
        ts: i64,
    ) {
        use crate::chat::{build_message_doc, Audience, MessageDraft, MessageKind, Segment};
        use crate::combat::transition::{resource as resource_transition, ResourceOp};
        use crate::combat::CombatError;

        let TriggerEffectPlan {
            fired,
            secrecy_rows,
            combat_hint,
            allow_teleport,
            hop_tag,
        } = plan;
        if fired.is_empty() {
            return;
        }
        let token = token_doc.id;
        // The token's scene, derived from its committed document (a caller's
        // own scene derivation — `execute_move`'s `token_move`, a placement's
        // footprint — resolves to this same value post-commit).
        let scene = token_doc.parent_id;
        // The token's own engine body (position/elevation for a Teleport,
        // `actor_id` for the resource combatant join) — parsed here rather
        // than handed in, so both fire sites share one derivation.
        let token_eng: Option<eng::TokenEngine> = token_doc
            .engine
            .clone()
            .and_then(|v| serde_json::from_value(v).ok());
        let effective_owner = { self.scene.read().await.token_effective_owner(&token_doc) };

        let mut ops: Vec<Operation> = Vec::new();
        let mut failures: Vec<String> = Vec::new();

        let embedded_actor = token_doc
            .embedded
            .get("actor")
            .and_then(|v| v.first())
            .cloned();
        let resolved_actor = token_eng
            .as_ref()
            .and_then(|t| t.actor_id)
            .or_else(|| embedded_actor.as_ref().map(|a| a.id));

        // --- Condition effects, folded onto the host's current array into ONE update ---
        let needs_conditions = fired.iter().any(|(_, t)| {
            matches!(
                t.effect,
                eng::TriggerEffect::ConditionAdd { .. }
                    | eng::TriggerEffect::ConditionRemove { .. }
            )
        });
        if needs_conditions {
            let host: Option<(Document, &str)> = if embedded_actor.is_some() {
                Some((token_doc.clone(), "/embedded/actor/0/engine/conditions"))
            } else if let Some(actor_id) = resolved_actor {
                match repo.get_document(actor_id).await {
                    Ok(Some(actor)) => Some((actor, "/engine/conditions")),
                    _ => {
                        failures.push("condition host actor could not be loaded".to_string());
                        None
                    }
                }
            } else {
                failures.push("the token has no actor host to carry a condition".to_string());
                None
            };
            if let Some((host_doc, pointer)) = host {
                let mut conditions: Vec<String> = serde_json::to_value(&host_doc)
                    .ok()
                    .and_then(|v| v.pointer(pointer).cloned())
                    .and_then(|v| serde_json::from_value(v).ok())
                    .unwrap_or_default();
                let mut dirty = false;
                for (_, trigger) in &fired {
                    match &trigger.effect {
                        eng::TriggerEffect::ConditionAdd { condition }
                            if !conditions.contains(condition) =>
                        {
                            conditions.push(condition.clone());
                            dirty = true;
                        }
                        eng::TriggerEffect::ConditionRemove { condition } => {
                            let before = conditions.len();
                            conditions.retain(|c| c != condition);
                            dirty |= conditions.len() != before;
                        }
                        _ => {}
                    }
                }
                if dirty {
                    match crate::combat::ops::set_engine(
                        &host_doc,
                        pointer,
                        serde_json::json!(conditions),
                    ) {
                        Ok(change) => ops.push(Operation::Update {
                            doc_id: host_doc.id,
                            changes: vec![change],
                        }),
                        Err(_) => {
                            failures.push("condition write could not be built".to_string());
                        }
                    }
                }
            }
        }

        // --- Resource effects, net-summed per key against the token's combatant ---
        let needs_resources = fired
            .iter()
            .any(|(_, t)| matches!(t.effect, eng::TriggerEffect::ResourceDelta { .. }));
        if needs_resources {
            // The combat the delta resolves against: the FIRING combat when
            // the turn/round site named one (`combat_hint` — a boundary's
            // combatant is resolved there even when the token was teleported
            // off that combat's scene), else the token's scene's active
            // combat (the movement sites' rule).
            let combat_id = match combat_hint {
                Some(id) => Some(id),
                None => match scene {
                    Some(scene) => {
                        let active = { self.scene.read().await.active_combat_for_scene(scene) };
                        active.map(|(id, _)| id)
                    }
                    None => None,
                },
            };
            match combat_id {
                None => failures.push("no active combat on the scene".to_string()),
                Some(combat_id) => {
                    match crate::combat::load_snapshot(repo, self.world_id, combat_id).await {
                        Err(_) => {
                            failures
                                .push("the scene's active combat could not be loaded".to_string());
                        }
                        Ok(snap) => {
                            let combatant = snap
                                .combatants
                                .iter()
                                .find(|c| {
                                    matches!(&c.engine.kind, eng::CombatantKind::Actor { token_id: Some(t), .. } if *t == token)
                                })
                                .or_else(|| {
                                    snap.combatants.iter().find(|c| {
                                        matches!(&c.engine.kind, eng::CombatantKind::Actor { actor_id: Some(a), .. } if Some(*a) == resolved_actor)
                                    })
                                });
                            match combatant {
                                None => failures.push(
                                    "the token names no combatant in the active combat".to_string(),
                                ),
                                Some(combatant) => {
                                    let host = crate::combat::eval::formula_host(
                                        &snap.hosts,
                                        &combatant.engine.kind,
                                    );
                                    let mut sums: std::collections::BTreeMap<String, f64> =
                                        std::collections::BTreeMap::new();
                                    for (_, trigger) in &fired {
                                        if let eng::TriggerEffect::ResourceDelta {
                                            resource,
                                            amount,
                                        } = &trigger.effect
                                        {
                                            match crate::combat::eval::eval_formula(amount, host) {
                                                Ok(value) => {
                                                    *sums.entry(resource.clone()).or_insert(0.0) +=
                                                        value;
                                                }
                                                Err(err) => failures.push(format!(
                                                    "resource '{resource}' amount failed to evaluate: {}",
                                                    err.detail
                                                )),
                                            }
                                        }
                                    }
                                    // Every key's FieldChange folds into ONE Update on the
                                    // combatant: the store checks EACH op's pre-image against
                                    // PRE-BATCH state and applies ops in order (two Updates to
                                    // one document are admitted, never chained), so a second
                                    // per-key Update carrying the pre-fire value as its `old`
                                    // would silently overwrite the first's write instead of
                                    // composing with it.
                                    let mut changes = Vec::new();
                                    for (key, sum) in sums {
                                        match resource_transition(
                                            &snap,
                                            combatant.doc.id,
                                            &key,
                                            ResourceOp::Delta { amount: sum },
                                        ) {
                                            Ok(mut resource_ops) => {
                                                if let Some(Operation::Update {
                                                    changes: mut cs,
                                                    ..
                                                }) = resource_ops.pop()
                                                {
                                                    changes.append(&mut cs);
                                                }
                                            }
                                            Err(CombatError::Forbidden) => failures.push(format!(
                                                "resource '{key}' is mirror-bound; its value lives on the actor"
                                            )),
                                            Err(CombatError::NotFound) => failures.push(format!(
                                                "resource '{key}' is not in the world resource registry"
                                            )),
                                            Err(_) => failures.push(format!(
                                                "resource '{key}' adjustment failed"
                                            )),
                                        }
                                    }
                                    if !changes.is_empty() {
                                        ops.push(Operation::Update {
                                            doc_id: combatant.doc.id,
                                            changes,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // --- Teleport: at most ONE per token per fire (a region's own trigger list could in
        // principle carry several teleports; only the FIRST wins — a second is silently ignored
        // rather than double-moving the token, mirroring "one hop per move"). A `PortalChoice`
        // is a kind of teleport: it shares the one-hop guard, so a fire that may not teleport
        // refuses it with the same chained-portal failure. A fixed teleport applies now; a
        // choice only registers an offer (`Room::offer_portal`), and its hop applies later,
        // through this same funnel, when the offer is answered. ---
        let mut teleported: Option<Uuid> = None;
        let hop = fired.iter().find_map(|(region_id, t)| match &t.effect {
            eng::TriggerEffect::Teleport { target } => Some(HopEffect::Fixed(target)),
            eng::TriggerEffect::PortalChoice { prompt, options } if portal::offers_portal(t) => {
                // Secrecy: an unresolvable row fails closed to GM-only, as for a notice.
                let visible_to_all = secrecy_rows
                    .iter()
                    .find(|r| &r.region_id == region_id)
                    .map(|r| r.visible_to_all)
                    .unwrap_or(false);
                Some(HopEffect::Choice(portal::PortalSource {
                    region_id: *region_id,
                    visible_to_all,
                    prompt: prompt.as_ref(),
                    options,
                }))
            }
            _ => None,
        });
        if allow_teleport {
            match hop {
                Some(HopEffect::Fixed(target)) => {
                    let subject = TeleportSubject {
                        token,
                        scene,
                        token_eng: token_eng.as_ref(),
                        effective_owner,
                    };
                    match self
                        .apply_teleport_to(repo, ctx, &subject, target, ts, &mut ops)
                        .await
                    {
                        Ok(dest_scene) => teleported = Some(dest_scene),
                        Err(failure) => failures.push(failure),
                    }
                }
                Some(HopEffect::Choice(source)) => {
                    self.offer_portal(repo, &token_doc, source, ts).await;
                }
                None => {}
            }
        } else if fired.iter().any(|(_, t)| {
            matches!(
                t.effect,
                eng::TriggerEffect::Teleport { .. } | eng::TriggerEffect::PortalChoice { .. }
            )
        }) {
            failures.push("chained portal refused (one hop per move)".to_string());
        }

        // --- Scrolling-text overlays, in fired order. Out-of-band aux broadcast (no document,
        // no seq) mirroring `Emote`'s own shape — the client resolves the anchor position from
        // `token` via `EmoteView`, exactly as a player-fired emote does. `gm_only` mirrors
        // `ChatNotice`'s own secrecy forcing: a region whose `/engine` band is not visible to
        // every world member is delivered only to GM connections (`egress_loop`'s per-connection
        // filter), never broadcast to the whole room. ---
        for (region_id, trigger) in &fired {
            if let eng::TriggerEffect::ScrollingText { text } = &trigger.effect {
                let Some(scene_id) = scene else { continue };
                let visible_to_all = secrecy_rows
                    .iter()
                    .find(|r| &r.region_id == region_id)
                    .map(|r| r.visible_to_all)
                    .unwrap_or(false);
                self.broadcast_aux(ServerMsg::ScrollingText {
                    scene: scene_id,
                    token,
                    text: text.clone(),
                    gm_only: !visible_to_all,
                });
            }
        }

        // --- Chat notices, in fired order ---
        for (region_id, trigger) in &fired {
            if let eng::TriggerEffect::ChatNotice { text, audience } = &trigger.effect {
                // Secrecy: a region whose `/engine` band is not visible to every world member
                // forces GM-only whatever the authored audience says — a wider notice would
                // name or imply a region some recipients cannot see. The row is found by id
                // across `secrecy_rows` (the caller's full row set — the movement site's
                // scene table AND its stale exit rows, so an Exit-fired notice rides the
                // identical rule); an unresolvable row fails closed to forced.
                let visible_to_all = secrecy_rows
                    .iter()
                    .find(|r| &r.region_id == region_id)
                    .map(|r| r.visible_to_all)
                    .unwrap_or(false);
                let forced = !visible_to_all;
                let wire_audience = if forced {
                    Audience::GmOnly
                } else {
                    match audience {
                        eng::NoticeAudience::Public => Audience::Public,
                        eng::NoticeAudience::GmOnly | eng::NoticeAudience::Owner => {
                            Audience::GmOnly
                        }
                    }
                };
                let mut doc = build_message_doc(
                    self.world_id,
                    ctx.user_id,
                    MessageDraft {
                        channel: "region".to_string(),
                        actor_owner: None,
                        audience: wire_audience,
                        kind: MessageKind::System,
                        content: vec![Segment::Text { text: text.clone() }],
                        source: None,
                        system: None,
                    },
                    ts,
                );
                // `Owner` = effective owner + every GM: the GM-only shape plus an explicit
                // owner grant. Never a downgrade of the author (`build_message_doc`'s own
                // users-last invariant), and never under a secrecy force — a secret region's
                // notice reaches no non-GM through any door.
                if !forced && matches!(audience, eng::NoticeAudience::Owner) {
                    if let Some(owner) = effective_owner {
                        if owner != ctx.user_id {
                            doc.permissions
                                .users
                                .insert(owner, crate::data::document::DocRole::Observer);
                        }
                    }
                }
                ops.push(Operation::Create { doc });
            }
        }

        // --- ONE deduplicated GM-only notice for every skipped effect (`eval_notice`'s shape) ---
        if !failures.is_empty() {
            let mut seen = std::collections::HashSet::new();
            let lines: Vec<String> = failures
                .into_iter()
                .filter(|f| seen.insert(f.clone()))
                .collect();
            let doc = build_message_doc(
                self.world_id,
                ctx.user_id,
                MessageDraft {
                    channel: "region".to_string(),
                    actor_owner: None,
                    audience: Audience::GmOnly,
                    kind: MessageKind::System,
                    content: vec![Segment::Text {
                        text: format!("Region trigger did not apply: {}", lines.join("; ")),
                    }],
                    source: None,
                    system: None,
                },
                ts,
            );
            ops.push(Operation::Create { doc });
        }

        if ops.is_empty() {
            return;
        }
        let tag = if teleported.is_some() {
            hop_tag
        } else {
            WriteTag::default()
        };
        match self
            .commit_ops_locked(repo, ctx, ops, ts, WriteOrigin::Trigger, tag)
            .await
        {
            Err(err) => {
                tracing::debug!(
                    ?scene, %token, ?err,
                    "region-trigger commit failed after the triggering write already committed; \
                     the write stands, the effects were not applied"
                );
            }
            Ok(_) => {
                // A teleport that committed re-fires `Enter` on the destination cells — EXCEPT
                // another Teleport (`allow_teleport: false`): one hop per move, so a portal
                // chain can never loop. The destination's other effects (conditions, resources,
                // notices) fire exactly as if the token had been placed there.
                if teleported.is_some() && dry_run() {
                    note_follow_on("fire the effects of the regions at the new place");
                } else if teleported.is_some() {
                    // The hop ends the token's active move stream: its glide no longer
                    // describes where the token is, and the moving lock must not refuse the
                    // next move. Every teleport path (fixed trigger, chosen portal option)
                    // reaches here through this funnel.
                    self.moving.lock().await.remove(&token);
                    let new_footprint = {
                        let ecs = self.scene.read().await;
                        // The ONE footprint-cell computation every fire site shares
                        // (`SceneEcs::token_footprint_cells`), scene derived from the
                        // token's committed document. `None` (the token or its scene
                        // unreadable, or a refused footprint) skips the re-fire silently,
                        // mirroring placement's own `continue`.
                        ecs.token_footprint_cells(token)
                    };
                    if let Some((scene, entered)) = new_footprint {
                        Box::pin(self.fire_region_triggers(
                            repo,
                            ctx,
                            TriggerReport {
                                scene,
                                token,
                                // The destination re-fire is placement-shaped: its
                                // occupancy basis is the destination footprint, the same
                                // cells its Enter detection uses.
                                occupancy: entered.clone(),
                                entered,
                                arrest_stop: None,
                                enter_only: None,
                                // No hop can follow this one.
                                moved_by: None,
                            },
                            ts,
                            false,
                        ))
                        .await;
                        // The teleported token may carry following regions: the zone arrived
                        // with it. The attached pass is itself one-hop (`allow_teleport: false`).
                        Box::pin(self.fire_attached_region_triggers(repo, ctx, token, ts, false))
                            .await;
                    }
                }
            }
        }
    }

    /// The ONE teleport implementation: moves the token described by `subject` to `target`
    /// and returns the destination scene id, or the GM-notice failure line that refused it.
    /// Appends the committing ops (a cross-scene `Move`, the active-combat notice for a token
    /// leaving a combat's scene, the position `Update`) to `ops` and broadcasts the target's
    /// `vfx` at both ends of the hop, charged once to the token owner's `vfx_rate` bucket.
    /// Both a fixed `TriggerEffect::Teleport` and a chosen `PortalOption` apply through it, so
    /// the two can never produce different ops for the same target.
    ///
    /// The destination scene's existence and same-world membership are checked here (fire
    /// time), never at ingress (`validate_engine_tree` is pure — no repository access). A
    /// wrong-world scene would otherwise pass `doc_type == "scene"` and fail deep inside
    /// `commit_ops_locked`'s `check_command_scope`, dropping the whole batch with no GM
    /// notice; returning the failure here lets the batch's other effects still commit.
    ///
    /// PRECONDITION: the caller commits `ops` under `publish_guard`.
    pub(super) async fn apply_teleport_to(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        subject: &TeleportSubject<'_>,
        target: &eng::PortalTarget,
        ts: i64,
        ops: &mut Vec<Operation>,
    ) -> Result<Uuid, String> {
        use crate::chat::{build_message_doc, Audience, MessageDraft, MessageKind, Segment};

        let TeleportSubject {
            token,
            scene,
            token_eng,
            effective_owner,
        } = *subject;
        // The destination scene: the target's own when it names one, else the token's current
        // scene (a same-scene hop). A token on NO scene (reachable only from the turn/round
        // fire site, whose token may sit outside every scene) can hop only to a named target.
        let dest_scene = target.scene.or(scene);
        let scene_exists = match dest_scene {
            Some(dest) => match repo.get_document(dest).await {
                Ok(Some(doc)) => {
                    doc.doc_type == "scene"
                        && crate::data::document::world_of(&doc) == Some(self.world_id)
                }
                _ => false,
            },
            None => false,
        };
        let Some(dest_scene) = dest_scene.filter(|_| scene_exists) else {
            return Err(match dest_scene {
                Some(dest) => format!("teleport target scene {dest} does not exist"),
                None => "the token is on no scene to teleport from".to_string(),
            });
        };
        let Some(t) = token_eng else {
            return Err("token has no engine body to teleport".to_string());
        };
        let mut update_changes = Vec::new();
        update_changes.push(crate::data::command::FieldChange {
            path: "/engine/x".to_string(),
            old: serde_json::json!(t.x),
            new: serde_json::json!(target.x),
            remove: false,
        });
        update_changes.push(crate::data::command::FieldChange {
            path: "/engine/y".to_string(),
            old: serde_json::json!(t.y),
            new: serde_json::json!(target.y),
            remove: false,
        });
        if let Some(new_elev) = target.elevation {
            update_changes.push(crate::data::command::FieldChange {
                path: "/engine/elevation".to_string(),
                old: serde_json::json!(t.elevation),
                new: serde_json::json!(new_elev),
                remove: false,
            });
        }
        if Some(dest_scene) != scene {
            ops.push(Operation::Move {
                doc_id: token,
                parent_id: Some(dest_scene),
                old_parent_id: scene,
            });
            // Active-combat visibility: the budget decrement for the walk that
            // entered the portal already happened; this notice only makes the
            // scene-change visible.
            if let Some(source_scene) = scene {
                if self
                    .scene
                    .read()
                    .await
                    .active_combat_for_scene(source_scene)
                    .is_some()
                {
                    let notice = build_message_doc(
                        self.world_id,
                        ctx.user_id,
                        MessageDraft {
                            channel: "region".to_string(),
                            actor_owner: None,
                            audience: Audience::GmOnly,
                            kind: MessageKind::System,
                            content: vec![Segment::Text {
                                text: format!(
                                    "Token {token} teleported off scene {source_scene} while an active combat is running there"
                                ),
                            }],
                            source: None,
                            system: None,
                        },
                        ts,
                    );
                    ops.push(Operation::Create { doc: notice });
                }
            }
        }
        ops.push(Operation::Update {
            doc_id: token,
            changes: update_changes,
        });
        // A carried `vfx` asset plays at BOTH ends of the hop — the source position
        // on the ORIGIN scene (where the token just vanished from) and the
        // destination position on `dest_scene` (where it now stands) — mirroring
        // `chat::fx`'s `ServerMsg::Vfx` broadcast shape (`ScenePing`'s precedent:
        // out-of-band, no seq, one fresh id per broadcast). Charged against
        // `self.vfx_rate` BEFORE either broadcast — the SAME `Arc<PingRateLimiter>`
        // `RoomRegistry::vfx_rate` hands to `WsState::vfx_rate`, which the raw
        // `ClientMsg::PlayVfx` frame and `/fx` already share — so repeatedly walking
        // into and out of a portal's trigger region cannot emit unlimited,
        // unthrottled broadcasts the way an unthrottled third VFX-broadcast site
        // would (never-fork: one budget source per one-shot family). Keyed on the
        // token's effective owner: a GM-owned/NPC-moved token
        // (`effective_owner: None`) has no attributable player to charge and is
        // admitted uncharged, matching this codebase's broader pattern of GM actions
        // being less restricted than player ones; a player-owned token charges that
        // player's bucket exactly once per fire (one check covers both ends of the
        // hop, not two).
        if let Some(asset) = &target.vfx {
            let vfx_admitted = match effective_owner {
                // A dry run plays nothing, so it takes nothing from the player's budget.
                Some(_) if dry_run() => true,
                Some(owner) => self.vfx_rate.check(owner, ts, crate::ws::VFX_RATE_PER_MIN),
                None => true,
            };
            if vfx_admitted {
                if let Some(source_scene) = scene {
                    self.broadcast_aux(ServerMsg::Vfx {
                        scene: source_scene,
                        user: ctx.user_id,
                        asset: asset.clone(),
                        x: t.x,
                        y: t.y,
                        scale: None,
                        rotation: None,
                        duration_ms: None,
                        sound: None,
                        elevation: t.elevation,
                        id: Uuid::new_v4(),
                    });
                }
                self.broadcast_aux(ServerMsg::Vfx {
                    scene: dest_scene,
                    user: ctx.user_id,
                    asset: asset.clone(),
                    x: target.x,
                    y: target.y,
                    scale: None,
                    rotation: None,
                    duration_ms: None,
                    sound: None,
                    elevation: target.elevation,
                    id: Uuid::new_v4(),
                });
            }
        }
        Ok(dest_scene)
    }

    /// The placement/teleport fire site: token Creates and genuine position Updates in a
    /// committed batch fire `Enter` effects on each token's NEW footprint
    /// (`fire_region_triggers` applies them). Only token ops are candidates — a region-doc
    /// edit never reaches here, so editing a region never re-fires its triggers.
    ///
    /// `seq` is the number of that batch. `tokens` are the candidates `publish` resolved PRE-commit through
    /// `SceneEcs::token_move`: a Create always candidates; an Update only when its applied
    /// post-image position differs from the committed one (the same comparison the move gate
    /// makes, so a wholesale `/engine` write is evaluated on its post-image too). Footprint
    /// cells derive through the SAME machinery the move gate uses
    /// (`SceneEcs::resolve_token_footprint` + `GridShape::footprint_cells`), never a second
    /// footprint formula; a token whose footprint refuses (degenerate size) fires nothing —
    /// the gate's own fail-closed refusal.
    ///
    /// PRECONDITION: caller holds `publish_guard`.
    pub(crate) async fn fire_placement_triggers(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        tokens: Vec<Uuid>,
        seq: i64,
        ts: i64,
    ) {
        // One report per candidate token, resolved post-commit under one read guard.
        let mut reports: Vec<TriggerReport> = Vec::new();
        {
            let ecs = self.scene.read().await;
            let mut seen = std::collections::HashSet::new();
            for token in tokens {
                if !seen.insert(token) {
                    continue;
                }
                // The ONE footprint-cell computation every fire site shares
                // (`SceneEcs::token_footprint_cells`), scene derived from the token.
                let Some((scene, cells)) = ecs.token_footprint_cells(token) else {
                    continue;
                };
                reports.push(TriggerReport {
                    scene,
                    token,
                    // A placement's occupancy basis IS its footprint — the same cells its
                    // Enter detection uses (`TriggerReport::occupancy`).
                    occupancy: cells.clone(),
                    entered: cells,
                    arrest_stop: None,
                    enter_only: None,
                    moved_by: Some(seq),
                });
            }
        }
        let carriers: Vec<Uuid> = reports.iter().map(|r| r.token).collect();
        for report in reports {
            self.fire_region_triggers(repo, ctx, report, ts, true).await;
        }
        for carrier in carriers {
            self.fire_attached_region_triggers(repo, ctx, carrier, ts, true)
                .await;
        }
    }

    /// The carrier-move fire site: after `carrier` committed a new position, fires the
    /// triggers of the regions that follow it on every OTHER token of its scene, tokens that
    /// did not move but that the zone moved onto or off of. Each occupant
    /// (`SceneEcs::attached_occupants`) gets one `TriggerReport` whose occupancy is its centre
    /// cell, so `fire_region_triggers`'s unconditional membership diff yields `Exit` for
    /// regions the zone left; `Enter` fires only for attached regions the token's stored
    /// membership does not name yet (`TriggerReport::enter_only`), so a second carrier step
    /// with the token still inside fires nothing. A carrier with no attached region is a
    /// single index lookup.
    ///
    /// Called after the carrier's own report at every position-commit site:
    /// `execute_move`, `fire_placement_triggers` (placements, GM teleports and drags) and
    /// the post-teleport re-fire in `fire_region_triggers`. `allow_teleport` is `false` only
    /// from that last site, so teleport effects cannot chain across carriers.
    ///
    /// PRECONDITION: caller holds `publish_guard`.
    pub(crate) async fn fire_attached_region_triggers(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        carrier: Uuid,
        ts: i64,
        allow_teleport: bool,
    ) {
        if dry_run() {
            // The regions still lie at the old place, so who they reach is not known.
            let ecs = self.scene.read().await;
            let mut carried = ecs.attached_regions_of(carrier).into_iter();
            if carried.any(|id| ecs.trigger_region_row(id).is_some()) {
                note_follow_on("fire the effects of the regions that the token carries");
            }
            return;
        }
        let occupants = self.scene.read().await.attached_occupants(carrier);
        for occ in occupants {
            let entered = if occ.enter_regions.is_empty() {
                Vec::new()
            } else {
                vec![occ.cell]
            };
            self.fire_region_triggers(
                repo,
                ctx,
                TriggerReport {
                    scene: occ.scene,
                    token: occ.token,
                    entered,
                    arrest_stop: None,
                    occupancy: vec![occ.cell],
                    enter_only: Some(occ.enter_regions),
                    moved_by: None,
                },
                ts,
                allow_teleport,
            )
            .await;
        }
    }

    /// Records which regions `token`, and the tokens in the regions it carries, stand in now, and
    /// fires nothing (`SceneEcs::settle_region_membership`): for a token that was put back to a
    /// place, not moved there.
    ///
    /// PRECONDITION: caller holds `publish_guard`.
    pub(crate) async fn settle_region_membership(&self, token: Uuid) {
        self.scene.write().await.settle_region_membership(token);
    }

    /// Fires the region triggers of the turns and rounds that a write moved encounters across
    /// when it deleted a creature. The caller holds `publish_guard`. The future is boxed because
    /// the triggers' own effects are a write too.
    pub(super) fn fire_passed_turns<'a>(
        &'a self,
        repo: &'a dyn Repository,
        ctx: &'a PermissionContext,
        passed: Vec<TurnPassed>,
        ts: i64,
    ) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>> {
        Box::pin(async move {
            for turns in passed {
                self.fire_turn_round_triggers(repo, ctx, &turns.snap, turns.plan, None, ts)
                    .await;
            }
        })
    }

    /// The turn/round-scoped region-trigger fire site: fires the turn/round
    /// boundaries a COMMITTED `CombatStart`/`CombatAdvance`/`CombatAdvanceRound` transition
    /// crossed (`combat::transition::TurnRoundBoundary` — recorded by the
    /// pure transition, applied here) against the trigger-bearing regions
    /// each boundary combatant's token is a recorded member of
    /// (`SceneEcs::region_membership` — READ here, never written: a clock
    /// boundary does not move tokens, so membership changes only through the
    /// movement/placement funnel). Turn-scoped entries fire for the one
    /// combatant whose turn it is; round-scoped entries expand across
    /// `covered` (the order at crossing time), one fire per member token per
    /// round boundary — `round_wrap`'s own structure. Only a combatant whose
    /// kind names a token (`CombatantKind::Actor { token_id: Some, .. }`)
    /// fires: an unbound combatant has no scene position, so no membership
    /// can prove its occupancy. (The budget gate's `actor_id` fallback
    /// resolves token→combatant; the inverse combatant→token is one-to-many
    /// and would pick one token's position arbitrarily — a forked decision
    /// this rule deliberately avoids.)
    ///
    /// Effects apply through `apply_region_trigger_effects`, the SAME funnel
    /// the movement sites use, committing under `WriteOrigin::Trigger` as a
    /// SECOND batch after the transition's own commit — the split
    /// is structural, not stylistic: the effect ops' OCC pre-images must be
    /// read from committed post-transition state (the transition's own
    /// recovery may have just written the same combatant document).
    /// `apply_intent` admits MULTIPLE `Update`s to one document in a batch
    /// and checks each op's pre-image against PRE-BATCH state, applying in
    /// order — so a folded-in effect op computed from the pre-transition
    /// snapshot would not be rejected; it would silently overwrite the
    /// transition's own write to the same path (the last applied wins).
    /// `combat_hint` resolves a `ResourceDelta` against the FIRING combat
    /// even when the token was teleported off its scene.
    ///
    /// Once-per-turn/round dedup (`Room::turn_round_dedup`, key
    /// `TurnRoundFireKey`) runs at PLAN time: the set records that the clock
    /// crossed the boundary, so an effect commit failure (swallowed inside
    /// the application funnel) is lost exactly as the movement sites'
    /// swallowed failures are — one failure philosophy.
    ///
    /// A turn that begins again fires again. Where `plan` starts a combatant's turn, that
    /// combatant's turn-end keys of the round are taken out, so that second turn ends with its
    /// triggers; its turn-start key stays, so a parked turn taken up again starts once.
    /// `set_turn_round` is the round of a turn set by hand: every turn-start and turn-end key of
    /// that round is taken out, since the turn can be anyone's second. Round keys stay.
    ///
    /// A dry run fires nothing, marks nothing as fired and takes nothing out: it names what would
    /// fire.
    ///
    /// PRECONDITION: caller holds `publish_guard` (`commit_ops_locked`
    /// requires it, and the ONE acquisition must span the write that moved the
    /// clock and this fire — see `commit_combat_and_fire` for the interleave
    /// that rule closes; `fire_passed_turns` runs under the same guard).
    pub(crate) async fn fire_turn_round_triggers(
        &self,
        repo: &dyn Repository,
        ctx: &PermissionContext,
        snap: &crate::combat::CombatSnapshot,
        plan: Vec<crate::combat::transition::TurnRoundBoundary>,
        set_turn_round: Option<u32>,
        ts: i64,
    ) {
        use crate::scene::regions;

        if plan.is_empty() {
            return;
        }
        let taken_out = |key: &TurnRoundFireKey| {
            let of_a_turn = matches!(
                key.event,
                eng::TriggerEvent::TurnStart | eng::TriggerEvent::TurnEnd
            );
            (of_a_turn && set_turn_round == Some(key.round))
                || (key.event == eng::TriggerEvent::TurnEnd
                    && plan.iter().any(|b| {
                        b.event == eng::TriggerEvent::TurnStart
                            && b.combatant == Some(key.combatant)
                            && b.round == key.round
                    }))
        };
        if !dry_run() {
            if let Some(entry) = self.turn_round_dedup.lock().await.get_mut(&snap.combat.id) {
                entry.keys.retain(|key| !taken_out(key));
            }
        }

        // Resolve each boundary to the tokens it fires for, preserving plan
        // (chronological) order for application. `by_token` values are
        // (combatant, event, round) triples.
        let mut token_order: Vec<Uuid> = Vec::new();
        let mut by_token: HashMap<Uuid, Vec<(Uuid, eng::TriggerEvent, u32)>> = HashMap::new();
        for boundary in &plan {
            let combatants: &[Uuid] = match &boundary.combatant {
                Some(c) => std::slice::from_ref(c),
                None => &boundary.covered,
            };
            for &combatant in combatants {
                let Some(token) = snap
                    .combatants
                    .iter()
                    .find(|c| c.doc.id == combatant)
                    .and_then(|c| match c.engine.kind {
                        eng::CombatantKind::Actor { token_id, .. } => token_id,
                        _ => None,
                    })
                else {
                    continue;
                };
                by_token
                    .entry(token)
                    .or_insert_with(|| {
                        token_order.push(token);
                        Vec::new()
                    })
                    .push((combatant, boundary.event, boundary.round));
            }
        }
        if token_order.is_empty() {
            return;
        }

        // The dedup window update, once per pass: fold this plan's highest
        // round in, then prune keys older than the previous round (the
        // rotation `TurnRoundDedup::last_round` documents).
        let plan_max_round = plan.iter().map(|b| b.round).max().unwrap_or(0);
        if !dry_run() {
            let mut dedup = self.turn_round_dedup.lock().await;
            if dedup.len() >= MAX_TURN_ROUND_DEDUP_COMBATS && !dedup.contains_key(&snap.combat.id) {
                dedup.clear();
            }
            let entry = dedup.entry(snap.combat.id).or_default();
            entry.last_round = entry.last_round.max(plan_max_round);
            let last_round = entry.last_round;
            entry.keys.retain(|k| k.round + 1 >= last_round);
        }

        for token in token_order {
            let boundaries = by_token.remove(&token).unwrap_or_default();
            // Membership + identity rows under ONE read guard (never nested
            // with the dedup lock): membership is the occupancy proof; rows
            // resolve by id WITHOUT the per-scene/elevation filter — the
            // `trigger_region_row` rule Exit firing already uses, for the
            // same reason (re-filtering would drop a region the token was
            // legitimately recorded inside).
            let (member, rows) = {
                let ecs = self.scene.read().await;
                let member: std::collections::BTreeSet<Uuid> =
                    ecs.region_membership_of(token).cloned().unwrap_or_default();
                let rows: Vec<regions::TriggerRegion> = member
                    .iter()
                    .filter_map(|&id| ecs.trigger_region_row(id))
                    .collect();
                (member, rows)
            };
            if member.is_empty() {
                continue;
            }
            // The candidate fires in plan order, then the seen-set filter.
            let mut candidates: Vec<(TurnRoundFireKey, (Uuid, eng::RegionTrigger))> = Vec::new();
            for (combatant, event, round) in boundaries {
                for (region, index, trigger) in
                    regions::fired_turn_round_triggers(&rows, &member, event)
                {
                    candidates.push((
                        TurnRoundFireKey {
                            event,
                            round,
                            combatant,
                            region,
                            trigger: index,
                        },
                        (region, trigger),
                    ));
                }
            }
            let fired: Vec<(Uuid, eng::RegionTrigger)> = {
                let mut dedup = self.turn_round_dedup.lock().await;
                if dry_run() {
                    let seen = dedup.get(&snap.combat.id);
                    for (key, (region, trigger)) in candidates {
                        if seen.is_none_or(|seen| !seen.keys.contains(&key)) || taken_out(&key) {
                            name_effect(region, &trigger, token);
                        }
                    }
                    continue;
                }
                let entry = dedup.entry(snap.combat.id).or_default();
                candidates
                    .into_iter()
                    .filter(|(key, _)| entry.keys.insert(*key))
                    .map(|(_, pair)| pair)
                    .collect()
            };
            if fired.is_empty() {
                continue;
            }
            // The token's committed document, loaded after the transition's
            // commit — the application funnel's own discipline.
            let token_doc = match repo.get_document(token).await {
                Ok(Some(doc)) => doc,
                Ok(None) => {
                    tracing::debug!(%token, "turn/round region triggers: the token is gone; no effects fire");
                    continue;
                }
                Err(err) => {
                    tracing::debug!(%token, ?err, "turn/round region triggers: the token could not be loaded; no effects fire");
                    continue;
                }
            };
            self.apply_region_trigger_effects(
                repo,
                ctx,
                token_doc,
                TriggerEffectPlan {
                    fired,
                    secrecy_rows: &rows,
                    combat_hint: Some(snap.combat.id),
                    allow_teleport: true,
                    hop_tag: hop_tag(None),
                },
                ts,
            )
            .await;
        }
    }
}
