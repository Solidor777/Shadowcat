# Phase 8: the two combat commands

Shared types are in the index file's "Interfaces used by more than one task".

### Task 35: Set the turn and set the order

**Files:**
- Modify: `src/server/src/combat/transition.rs`, `src/server/src/combat/mod.rs`, `src/server/src/ws/room.rs` (`commit_combat_and_fire`), `src/server/src/ws/room/triggers.rs` (`fire_turn_round_triggers`), `src/server/src/ws/protocol.rs`, `src/server/src/ws/protocol/input.rs`, `src/server/src/ws/handlers/combat.rs`, `src/server/src/commands/list.rs`, `src/client/core/src/wire.ts`
- Test: `src/server/src/combat/tests/set_turn.rs` (new, beside `transition.rs` there), `src/server/src/ws/conn/tests/combat_intents.rs`, `src/server/tests/dry_run.rs`, `src/client/core/src/e2e/tools/combat.e2e.test.ts`

**Interfaces:**
- Consumes: `Working::from_snapshot`, `run_turn_end`, `enter_turn`, `flush_eval_notices`, `flush_expiry_notices`, `coalesce_updates`, `trigger_plan`, `set_engine` in `transition.rs`; `Room::commit_combat_and_fire`.
- Produces: `ClientMsg::CombatSetTurn(CombatSetTurnInput { request_id: Uuid, combat_id: Uuid, combatant_id: Uuid })` and `ClientMsg::CombatSetOrder(CombatSetOrderInput { request_id: Uuid, combat_id: Uuid, order: Vec<Uuid> })`, answered with `combat_result` or `combat_error` like the other ten.
- Produces: `pub(crate) fn set_turn_with_trigger_plan(snap: &CombatSnapshot, target: Uuid, world: Uuid, author: Uuid, now: i64) -> Result<(Vec<Operation>, Vec<TurnRoundBoundary>), CombatError>` and `pub(crate) fn set_order(snap: &CombatSnapshot, order: Vec<Uuid>) -> Result<Vec<Operation>, CombatError>`.
- Produces: `CombatError::NotInCombat` ("that combatant is not in this combat"), `CombatError::EventTurn` ("an event cannot take a turn") and `CombatError::BadOrder` ("the order must list each combatant of this combat once").

**Set the turn.** Needs a running combat, or `NotRunning`. The target must be in the order (`NotInCombat`), must not be an event entry (`EventTurn`: an event resolves by itself when an advance passes it, and nothing would resolve it here), and must not be the current one (the existing `Empty`, "nothing to do"). Then: `run_turn_end` for the current combatant, `enter_turn` for the target, the two notice flushes, `coalesce_updates`. It does not call `settle_turn`, since that applies the skip rule, and a hidden or defeated target is allowed. `enter_turn` writes the history record and drops the redo records past the cursor, which is what the design asks. The order and the round stay.

**Triggers of a second turn.** The room remembers which turn and round triggers it has fired (`TurnRoundFireKey`: event, round, combatant, region, trigger), so that none fires twice for one turn. With this command a combatant can have a second turn in the same round, and its triggers must fire again. So before the triggers of a set turn are fired, the keys of this combat for turn starts and turn ends of the present round are taken out, as a rewind takes them out. Keys for the start and end of a round stay. A dry run takes nothing out.

The second turn may also begin with an ordinary advance: A, then B, then the GM sets A, then two advances run through B again. So in `fire_turn_round_triggers`, whenever the plan starts a combatant's turn, whatever began it, the keys of that combatant for a turn end in that round are taken out. An advance does not take out a key for a turn start, so a turn that is parked and taken up again still fires its start once.

**Set the order.** Allowed in any state of the combat. `order` must hold the same ids as the present order, each once. The same order again gives `Empty`. It writes `/engine/order` as `sort` does. The current turn stays with the same combatant.

Both are for the GM: `authorize` refuses each kind it does not name to a player, and that is what these two get. `ClientMsg::combat_request_id` names both, so the session pause covers them.

- [ ] **Step 1:** Write both functions, the messages and the entries (`DryRun::Supported`).
- [ ] **Step 2: Run it once** from the terminal agent on a combat with four combatants: set the turn from the first to the fourth, watch the tracker in a browser, rewind, and set the order.
- [ ] **Step 3: Write the tests** in `combat/tests/set_turn.rs`:
  - `the_outgoing_and_the_chosen_get_their_steps_and_nobody_between`: with a one-turn effect on each of A, B, C and D and A current, set D: the effects of A count down as an advance from A does, D's turn start runs (the movement budget is full), B and C are unchanged. The operations for A and D equal those of an advance when D is next in the order.
  - `a_rewind_returns_to_the_turn_before`, and `setting_the_turn_drops_the_redo_records` (rewind, set, then the advance does not redo).
  - `a_hidden_and_a_defeated_combatant_can_be_chosen`.
  - `the_order_and_the_round_stay`.
  - One refusal each: not running, not in this combat, an event, the current one.
  - `a_new_order_keeps_the_current_turn`; `an_order_that_misses_repeats_or_adds_an_id_is_refused`.
  In `combat_intents.rs`: `a_player_cannot_set_the_turn_or_the_order`, and `setting_the_turn_fires_the_turn_triggers_of_both` (regions with a turn-end and a turn-start trigger), and `a_second_turn_in_one_round_fires_its_triggers_again`: A has a turn, then D is set, then A is set again and advanced: A's turn-start trigger and its turn-end trigger have each fired twice, and the round's own trigger once. And `a_second_turn_by_an_advance_fires_its_end_again`: A, advance to B, set A, advance to B, advance past B: B's turn-end trigger has fired twice. In the dry-run table: both commands. Tool tests: `does` and `refuses` for both.
- [ ] **Step 4: Verify.** `cargo test -p shadowcat combat`, `cargo test -p shadowcat --test dry_run`, `pnpm --filter @shadowcat/core test wire`, `pnpm --filter @shadowcat/core test:e2e`, `pnpm lint:command-tests` pass.
- [ ] **Step 5: Commit** with subject `feat: a GM can set whose turn it is and the turn order directly`.
