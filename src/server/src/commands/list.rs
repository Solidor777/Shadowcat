//! The one declaration of every command, and the functions that look a command up or run it.

use std::sync::Arc;

use super::{CallCtx, CommandEntry, DryRun, EntryKind, Outcome, RunsOn};
use crate::agent::describe::DescribeInput;
use crate::agent::events::{EventsPage, EventsWaitInput};
use crate::agent::result::ReadRestInput;
use crate::agent::route_tools::{
    AssetIdInput, AssetReadInput, AssetReplaceInput, AssetUpdateInput, AssetUploadInput,
    BackupDocumentInput, BackupDocumentsInput, BackupItemInput, BackupRestoreInput,
    BackupUpdateInput, CapabilityRequirementsInput, ContractsInput, DocumentIdInput, DocumentList,
    DocumentListInput, FileContent, FolderDeleteInput, InviteIdInput, MemberIdInput, NoInput,
    SchemasInput, UploadIdInput, UploadStarted, WorldModulesInput,
};
use crate::checkpoint::{BackupTypeCount, CheckpointPage, Made, SavedPage, SavedRow};
use crate::data::asset::Asset;
use crate::data::document::{
    CapabilityRequirement, ContractDeclaration, Document, SchemaDeclaration, WorldCapDefaults,
};
use crate::http::assets::mutate::{BulkAssetRequest, DeleteAssetsRequest};
use crate::http::assets::query::{AssetPage, AssetQuery};
use crate::http::assets::uploads::CreateUploadRequest;
use crate::http::module_routes::InstalledModuleInfo;
use crate::http::routes::{
    AddMemberRequest, CreateInviteRequest, InviteEntry, MemberEntry, MintedInvite, WorldSnapshot,
};
use crate::http::world_backups::{BackupList, NewBackup};
use crate::modules::WorldModuleEntry;
use crate::ws::handlers::{chat, combat, documents, query, relay, scene};
use crate::ws::protocol::{
    AudioListenAsInput, AudioTransportInput, CallCommandInput, ChangeStepInput, ChoosePortalInput,
    ClientMsg, CombatInput, CombatResourceInput, CombatResultReply, CombatRollInput,
    CombatSetOrderInput, CombatSetTurnInput, DeleteMessageInput, DrawTableInput, EditMessageInput,
    EmoteInput, HelloInput, IntentInput, MergePullInput, MergePushInput, MergeResultReply,
    MergeRevertInput, MoveRequestInput, MoveStreamReply, OpenPortalInput, PathResultReply,
    PathfindInput, PlaceEffectInput, PlayVfxInput, PresentNoteInput, RecalcRollInput,
    ResetExploredFogInput, ResyncRequestInput, ReviseAudienceInput, RulerUpdateInput,
    ScenePingInput, SceneSubscribeInput, SceneUnsubscribeInput, SearchInput, SearchResultReply,
    SendMessageInput, TabRegisterInput, TabResultInput, TimePingInput, ToggleDoorInput,
    UndoChangeInput, UndoResultReply, UnsubscribeInput,
};
use crate::ws::room::RestoreReport;
use crate::ws::session_pause;
use crate::ws::tabs::{TabListInput, TabView};

/// Makes the function that generates a type's shape, or the shape of an empty object when the
/// message has no fields.
macro_rules! shape_of {
    () => {
        super::shape::no_input
    };
    ($ty:ty) => {
        || schemars::schema_for!($ty)
    };
}

/// Makes an entry's optional result shape.
macro_rules! result_of {
    () => {
        None
    };
    ($ty:ty) => {
        Some(|| schemars::schema_for!($ty))
    };
}

/// Makes the pattern for a kind. `input` takes the fields out of the message, `message` keeps the
/// whole message for a function that serves several kinds, and `connection` takes nothing.
macro_rules! taken {
    (input, $variant:ident, $it:ident) => {
        ClientMsg::$variant($it)
    };
    (message, $variant:ident, $it:ident) => {
        $it @ ClientMsg::$variant(_)
    };
    (connection, $variant:ident, $it:ident) => {
        ClientMsg::$variant { .. }
    };
}

/// Makes the call of a kind's handler.
macro_rules! handled {
    ($call:ident, $it:ident) => {
        Outcome::dropped("connection_only")
    };
    ($call:ident, $it:ident, $handler:path) => {
        $handler($call, $it).await
    };
}

/// Declares the commands. Each row names a `ClientMsg` kind, its input type and its facts. The macro
/// writes the table, `message_name` and `dispatch`. Each `match` has one arm per row and no catch-all,
/// so a `ClientMsg` kind without a row does not compile. `by` names the handler; a kind that only
/// the socket loop can serve says `connection`.
macro_rules! command_list {
    ($(
        $variant:ident $(($input:ty))? = $name:literal {
            kind: $kind:ident, changes: $changes:literal, runs_on: $on:ident,
            dry_run: $dry:ident $(, result: $result:ty)?,
            by: $by:ident $(($handler:path))?,
            about: $about:literal
        }
    )+) => {
        /// Every kind of message, in the order of the declaration.
        static ENTRIES: &[CommandEntry] = &[$(
            CommandEntry {
                name: $name,
                about: $about,
                input: shape_of!($($input)?),
                result: result_of!($($result)?),
                changes: $changes,
                runs_on: RunsOn::$on,
                dry_run: DryRun::$dry,
                kind: EntryKind::$kind,
                routes: &[],
            },
        )+];

        /// The name of the command a message calls, which is the frame's `type` tag.
        ///
        /// # Examples
        ///
        /// ```
        /// use shadowcat::commands::message_name;
        /// use shadowcat::ws::protocol::ClientMsg;
        ///
        /// assert_eq!(message_name(&ClientMsg::Pong), "pong");
        /// ```
        pub fn message_name(msg: &ClientMsg) -> &'static str {
            match msg {
                $(ClientMsg::$variant { .. } => $name,)+
            }
        }

        /// Runs one command and says how it ended. A browser's message and a call through the agent
        /// door both come here, so the session pause is checked once, for both.
        ///
        /// A kind that belongs to one open connection, such as a subscription, is refused with
        /// `connection_only`.
        ///
        /// # Examples
        ///
        /// ```
        /// use shadowcat::commands::{dispatch, CallCtx, Outcome};
        /// use shadowcat::ws::protocol::ClientMsg;
        ///
        /// async fn pong_is_no_operation(call: &CallCtx<'_>) {
        ///     let outcome = dispatch(call, ClientMsg::Pong).await;
        ///     assert!(matches!(outcome, Outcome::Refused { frame: None, .. }));
        /// }
        /// ```
        pub async fn dispatch(call: &CallCtx<'_>, msg: ClientMsg) -> Outcome {
            if let Some(frame) = session_pause::msg_refusal(call.room, call.ctx, &msg).await {
                return Outcome::refused("paused", None, Arc::unwrap_or_clone(frame));
            }
            match msg {
                $(taken!($by, $variant, it) => handled!(call, it $(, $handler)?),)+
            }
        }
    };
}

command_list! {
    Hello(HelloInput) = "hello" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Opens a connection: names the world and the last change the client holds."
    }
    Intent(IntentInput) = "intent" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(documents::intent),
        about: "Changes documents: creates, updates, moves or deletes them in one step, all of them \
                or none. This is how scenes, tokens, walls, lights, actors, items, notes, settings \
                and every other document are edited. Deleting a document also deletes what lies in it, \
                and deleting an actor the tokens linked to it, on every scene. A combatant leaves its \
                encounter with its deleted token (one without a token with its actor), the turn \
                passing on when it had it, and a deleted scene takes its encounters with it. An update names each field by its path and \
                carries the old value beside the new one, so read the document first. The caller \
                needs the right to do each operation; a GM has all of them. The answer lists the \
                change that was saved. Usual refusals: `conflict` when a field no longer holds the \
                old value given (read the document again), `invalid` when a value does not fit or \
                there are too many operations in one call, `forbidden` without the right. Chat \
                messages cannot be written this way; use send_message."
    }
    ResyncRequest(ResyncRequestInput) = "resync_request" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Asks for the changes a connection missed."
    }
    TimePing(TimePingInput) = "time_ping" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Measures the time difference between the client and the server."
    }
    Pong = "pong" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Answers the server's sign-of-life check."
    }
    Search(SearchInput) = "search" {
        kind: Message, changes: false, runs_on: Server, dry_run: NotApplicable, result: SearchResultReply,
        by: input(query::search),
        about: "Finds documents by the words in them: names, texts and system values. Returns the \
                best matches first, each with the whole document and a short excerpt. `limit` sets \
                how many come back, and `doc_types` keeps only the named types, such as `actor` or \
                `note`. Any member may search and finds only what they may read. Refused when too \
                many types are named."
    }
    Unsubscribe(UnsubscribeInput) = "unsubscribe" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Ends a live search on a connection."
    }
    SceneSubscribe(SceneSubscribeInput) = "scene_subscribe" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Follows one computed channel of a scene on a connection, such as what a person can \
                see."
    }
    SceneUnsubscribe(SceneUnsubscribeInput) = "scene_unsubscribe" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Stops following a computed channel of a scene."
    }
    ScenePing(ScenePingInput) = "scene_ping" {
        kind: Message, changes: true, runs_on: Server, dry_run: NotApplicable,
        by: input(relay::scene_ping),
        about: "Shows a short ping at a point of a scene to everyone in the world. Nothing is saved. \
                `x` and `y` are scene coordinates. Any member who may read the scene can ping. \
                Nothing is shown, and no error comes back, when the scene is not readable or when \
                too many pings are sent in a minute."
    }
    Emote(EmoteInput) = "emote" {
        kind: Message, changes: true, runs_on: Server, dry_run: NotApplicable,
        by: input(relay::emote),
        about: "Shows an emote of one to four emoji over a token to everyone in the world. Nothing \
                is saved. A GM may use any token on the scene, a player only a token they own. \
                Nothing is shown, and no error comes back, when the token is not on that scene, the \
                emote is too long, or too many are sent in a minute."
    }
    RulerUpdate(RulerUpdateInput) = "ruler_update" {
        kind: Message, changes: true, runs_on: Server, dry_run: NotApplicable,
        by: input(relay::ruler_update),
        about: "Shows a measuring ruler along a list of points of a scene to everyone in the world, \
                under the caller's name. Nothing is saved. Send it again to move the ruler, and with \
                `active` false to take it away. Any member who may read the scene can do this. \
                Nothing is shown, and no error comes back, for a scene that is not readable or for \
                points far outside it."
    }
    ResetExploredFog(ResetExploredFogInput) = "reset_explored_fog" {
        kind: Message, changes: true, runs_on: Server, dry_run: NotApplicable,
        by: input(relay::reset_explored_fog),
        about: "Makes players forget what they have explored of a scene, so the fog covers it again. \
                It cannot be taken back. Without `user` it covers everyone, and without `level` \
                every level. Only a GM may do this. Refused for a scene that is not in this world, \
                and for a single `user` on a scene whose explored area is shared by all players."
    }
    Pathfind(PathfindInput) = "pathfind" {
        kind: Message, changes: false, runs_on: Server, dry_run: NotApplicable, result: PathResultReply,
        by: input(query::pathfind),
        about: "Finds a walkable route on a scene from `start` through each waypoint to the last \
                one, around walls and closed doors, in scene coordinates. Name `token` to use that \
                token's real size and movement. Returns the points of the route and its cost in \
                cells, and says whether something ends it early. Nothing moves; give the points to \
                move_request to walk them. Fails with `unreachable` when there is no way, `exceeded` \
                when the search is too large, and `invalid` for a request that makes no sense."
    }
    MoveRequest(MoveRequestInput) = "move_request" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: MoveStreamReply,
        by: input(scene::move_request),
        about: "Walks tokens, each along a list of points from where it stands to its goal, in scene \
                coordinates. Take the points from pathfind. The server checks walls, doors and \
                movement, animates each walk for everyone, saves the new positions as one change, \
                and sets off traps and other regions on the way. A GM may move any token, a player \
                one they own. Returns where the first token stopped, and whether something stopped \
                it early; the positions of all of them are in the answer's changes. A refused token \
                stays where it is and the others move; the answer then names the refused ones. To \
                put a token somewhere without walking, write its position with intent. Usual \
                refusals: a path does not begin at its token, the way is blocked, it is not the \
                token's turn, or the game is paused for a player."
    }
    SendMessage(SendMessageInput) = "send_message" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(chat::send_message),
        about: "Posts a chat message in a channel, under the caller's name or, with `actor_owner`, \
                as a character. The text may hold formatting, dice such as `[[1d20+5]]` and commands \
                such as `/roll 2d6`. `audience` decides who may read it: everyone, only the GM, \
                chosen people, or a blind roll that only the GM sees. The answer lists the saved \
                message with its roll results. When the dice cannot be read, no message is posted \
                and the caller gets a private notice that says why. Refused for an empty or too long \
                text, an unknown channel, a character the caller may not speak as, or too many \
                messages in a minute."
    }
    EditMessage(EditMessageInput) = "edit_message" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(chat::edit_message),
        about: "Replaces the text of a chat message. Its channel and its readers stay the same. \
                People may edit their own messages, a GM all of them. Refused for a message that \
                holds a roll, a message that does not exist or was deleted, and too many edits in a \
                minute."
    }
    DeleteMessage(DeleteMessageInput) = "delete_message" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(chat::delete_message),
        about: "Deletes a chat message: its text goes, and a mark that a message was deleted stays. \
                People may delete their own messages, a GM all of them. Refused for a message that \
                does not exist or that the caller may not delete."
    }
    RecalcRoll(RecalcRollInput) = "recalc_roll" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(chat::recalc_roll),
        about: "Corrects a roll in a chat message: rolls named dice again, sets a die to a face, or \
                takes dice out, and works out the total anew. The earlier result stays in the roll's \
                history. Only a GM may do this. The ids of the roll and its dice are in the message. \
                Refused when the message, the roll or a die does not exist."
    }
    ReviseAudience(ReviseAudienceInput) = "revise_audience" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(chat::revise_audience),
        about: "Changes who may read a chat message that is already posted, for example to show a \
                hidden roll to everyone. Only a GM may do this. Refused when the message does not \
                exist or a named reader is not a member of the world."
    }
    DrawTable(DrawTableInput) = "draw_table" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(chat::draw_table),
        about: "Draws rows from a random table and posts them as one chat message. `count` sets how \
                many draws; a row that points to another table draws from that one too. The caller \
                must be able to read the table. The answer lists the saved message with the rows \
                drawn. Refused for a table without rows, a table that leads back to itself, too many \
                draws, or an unknown channel."
    }
    PresentNote(PresentNoteInput) = "present_note" {
        kind: Message, changes: true, runs_on: Server, dry_run: NotApplicable,
        by: input(relay::present_note),
        about: "Opens a note on the screen of everyone in the world. Nothing is saved. Only a GM may \
                do this. Refused when the note does not exist or is not shared with the players yet; \
                share it first by changing its permissions with intent."
    }
    CombatStart(CombatInput) = "combat_start" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Starts a combat, or goes on with one that was paused. A new one begins at round 1 \
                with the first combatant in order. Another combat running on the same scene is \
                paused. Only a GM may do this. The combat and its combatants are documents, made \
                with intent. Refused when the combat does not exist, and with `nothing to do` when \
                it has no combatants in order."
    }
    CombatPause(CombatInput) = "combat_pause" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Pauses a running combat. Its round, turn and order stay, and combat_start goes on \
                from there. Only a GM may do this. Refused when the combat does not exist or is not \
                running."
    }
    CombatEnd(CombatInput) = "combat_end" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Ends a combat and deletes it with its combatants. Effects that last until the end of \
                combat are removed. Only a GM may do this. Refused when the combat does not exist."
    }
    CombatAdvance(CombatInput) = "combat_advance" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Ends the current turn and starts the next one; after the last combatant a new round \
                begins. Effects count down, and regions that act at the start or end of a turn act. \
                A GM may always do this, and the owner of the current combatant when the combat \
                allows it. Refused when the combat is not running or it is not the caller's turn."
    }
    CombatRewind(CombatInput) = "combat_rewind" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Goes back to the turn before the current one and, when the combat's settings say so, \
                also puts its combatants and effects back as they were then. Only a GM may do this. \
                Refused with `cannot rewind further` at the first turn kept."
    }
    CombatAdvanceRound(CombatInput) = "combat_advance_round" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Skips the rest of the round and starts the first turn of the next one. Effects count \
                down for the turns skipped. Only a GM may do this. Refused when the combat is not \
                running."
    }
    CombatRewindRound(CombatInput) = "combat_rewind_round" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Goes back to the first turn of this round, or of the round before when the first \
                turn is the current one. Only a GM may do this. Refused with `cannot rewind further` \
                when no earlier turn is kept."
    }
    CombatRoll(CombatRollInput) = "combat_roll" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Rolls initiative for the named combatants or groups of combatants, each with its own \
                dice text such as `1d20+3`, posts one chat message per roll in `channel`, and sorts \
                the order. A GM may roll for anyone, a player for combatants they own. Refused when \
                a combatant is named twice, the dice cannot be read, or the channel does not exist."
    }
    CombatResource(CombatResourceInput) = "combat_resource" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Changes one tracked resource of a combatant, such as movement or actions left, by an \
                amount or to a value. The result is kept between zero and the maximum. A GM may \
                change any combatant, a player one they own. Refused when the combatant or the \
                resource does not exist, and for a resource that only mirrors a value of the actor; \
                change the actor with intent."
    }
    CombatSort(CombatInput) = "combat_sort" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Puts the combatants in order of their initiative without rolling, and drops an order \
                set by hand. Only a GM may do this. Refused when the combat does not exist."
    }
    CombatSetTurn(CombatSetTurnInput) = "combat_set_turn" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Gives the turn to a named combatant at once: the turn of the one who has it ends and \
                that of the named one begins, with nobody between them touched. The order and the \
                round stay. A hidden or defeated combatant can be named. Only a GM may do this. \
                Refused when the combat is not running, or the combatant is not in it, is an event, \
                or already has the turn."
    }
    CombatSetOrder(CombatSetOrderInput) = "combat_set_order" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: CombatResultReply,
        by: message(combat::combat_control),
        about: "Sets the turn order by hand, running or not. `order` lists every combatant id of the \
                present order, each once. The turn stays with the same combatant. Only a GM may do \
                this. Refused when an id is missing, repeated or new, or the order is already that."
    }
    MergePull(MergePullInput) = "merge_pull" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: MergeResultReply,
        by: message(documents::merge),
        about: "Brings the latest version of a template into one document that was made from it, and \
                keeps the changes made to that document. Call it first without `resolutions`. When \
                both sides changed the same field, nothing is saved and the answer lists the \
                conflicts; call again with the paths where the template should win, or with an empty \
                list to keep the document's own values. A GM or the document's owner may do this. \
                Refused when the document was not made from a template, or when it changed between \
                the two calls."
    }
    MergePush(MergePushInput) = "merge_push" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: MergeResultReply,
        by: message(documents::merge),
        about: "Brings a template's latest version into every document in the world that was made \
                from it. The answer says for each one whether it was updated or has conflicts. Call \
                again with `resolutions`, per document, to settle the conflicts: while a document has \
                one, none is written. All are written as one change. A GM or the template's owner \
                may do this. Refused when the template does not exist."
    }
    MergeRevert(MergeRevertInput) = "merge_revert" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: MergeResultReply,
        by: message(documents::merge),
        about: "Sets a document that was made from a template back to that template and drops the \
                changes made to it. Its place on the scene stays. A GM or the document's owner may \
                do this. Refused when the document was not made from a template."
    }
    AudioTransport(AudioTransportInput) = "audio_transport" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(relay::audio_transport),
        about: "Plays, pauses, resumes, stops, seeks or skips music and sounds for everyone in the \
                world. Play takes a playlist or a single sound asset; the other operations name an \
                entry of the list of playing sounds, which is in the `audio-state` document. Only a \
                GM may do this. Refused when nothing with that id is playing, the playlist is empty, \
                or too many sounds play at once."
    }
    AudioListenAs(AudioListenAsInput) = "audio_listen_as" {
        kind: Message, changes: true, runs_on: Tab, dry_run: NotApplicable,
        by: connection,
        about: "Makes one browser tab hear the scene from where a token stands, or from the usual \
                place again when no token is named. It changes only what that tab plays. Only a GM \
                may do this."
    }
    PlayVfx(PlayVfxInput) = "play_vfx" {
        kind: Message, changes: true, runs_on: Server, dry_run: NotApplicable,
        by: input(relay::play_vfx),
        about: "Plays a visual effect once at a point of a scene, for everyone in the world, with a \
                sound if one is named. Nothing is saved. `asset` is the id of an animated image. A \
                GM or a player who may read the scene can do this. Nothing plays, and no error comes \
                back, when the scene is not readable, a value is out of range, or too many effects \
                play in a minute."
    }
    ToggleDoor(ToggleDoorInput) = "toggle_door" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(scene::toggle_door),
        about: "Opens, closes or locks a door. A door is a wall document with a door state. A GM may \
                set any state, which also makes a plain wall a door. A player may only open or close it, and only with a token of theirs \
                that stands near the door and sees it; a locked door stays as it is for them. The \
                answer lists the changed wall. Refused with `door rejected`, without saying why, \
                when the wall does not exist or is on another scene, or the caller may not use it."
    }
    PlaceEffect(PlaceEffectInput) = "place_effect" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(scene::place_effect),
        about: "Places an area effect that an enabled module offers, such as a web or a cloud, on a \
                scene. Name the module and the placement as its manifest declares them, and the \
                shape to cover. Effect and triggers come from the module. The module decides who may \
                place it and whether a caster token is needed. The answer lists the region that was \
                made. Refused with `placement rejected` when the module does not offer it, the shape \
                is too large or too far from the caster, or the caller may not place it."
    }
    ChoosePortal(ChoosePortalInput) = "choose_portal" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(scene::choose_portal),
        about: "Answers a portal's question where a token should go: `choice` is the number of a \
                destination in the offer, and leaving it empty says no. The token appears at the \
                destination at once. A GM or the token's owner may answer, once per offer. Offers \
                come from open_portal or from a token stepping into the portal. Refused when the \
                offer ran out or was answered, the token left the portal, or the game is paused for \
                a player."
    }
    OpenPortal(OpenPortalInput) = "open_portal" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported,
        by: input(scene::open_portal),
        about: "Asks again for the destinations of the portal a token stands in. The offer goes to \
                the token's owner and the GMs and names each destination with its number; \
                choose_portal answers it. A GM or the token's owner may ask. Refused with `portal \
                rejected` when the token stands in no portal that the caller may use."
    }
    UndoChange(UndoChangeInput) = "undo_change" {
        kind: Plumbing, changes: true, runs_on: Server, dry_run: NotApplicable,
        by: input(documents::undo_change),
        about: "Puts one of the sender's own changes back, or does it again."
    }
    ChangeUndo(ChangeStepInput) = "change_undo" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: UndoResultReply,
        by: input(documents::change_undo),
        about: "Takes back the newest change made with your key that is in force, and leaves every \
                change of anyone else as it is. Up to 100 changes can be taken back, one a call, \
                also after the server restarts. A value that someone else has changed since goes back all \
                the same, with a warning. A change that can't go back, for example because its \
                document has been deleted since, is passed over with a warning and the one before it \
                is taken. Turns in combat and edits of a stored file's name, tags or folder are not \
                in it. Refused when nothing is left to take back."
    }
    ChangeRedo(ChangeStepInput) = "change_redo" {
        kind: Message, changes: true, runs_on: Server, dry_run: Supported, result: UndoResultReply,
        by: input(documents::change_redo),
        about: "Does again the change that change_undo took back last. A new change made with your \
                key leaves nothing to redo. Refused when nothing is left to redo."
    }
    TabRegister(TabRegisterInput) = "tab_register" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Offers the tools of one browser tab."
    }
    TabFocus = "tab_focus" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Says that a browser tab gained focus."
    }
    TabResult(TabResultInput) = "tab_result" {
        kind: Plumbing, changes: false, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Answers the call of a tab's tool."
    }
    CallCommand(CallCommandInput) = "call_command" {
        kind: Plumbing, changes: true, runs_on: Server, dry_run: NotApplicable,
        by: connection,
        about: "Calls a tool of the sender's own browser tabs."
    }
}

/// The operations that only the agent door has. A browser has an open connection that does the same.
static AGENT_ENTRIES: &[CommandEntry] = &[
    CommandEntry {
        name: "events_wait",
        about: "Returns the changes made in the world after the change number `after_seq`, by anyone, \
                oldest first. When there is none yet it waits up to `wait_ms` for one, so calling it \
                again and again follows the world. `current_seq` is the number of the newest change. \
                `gap` true means that the changes do not follow on from your number: read the \
                documents again. Pings, rulers and other things that are shown but not saved are not \
                listed.",
        input: shape_of!(EventsWaitInput),
        result: result_of!(EventsPage),
        changes: false,
        runs_on: RunsOn::Server,
        dry_run: DryRun::NotApplicable,
        kind: EntryKind::Agent,
        routes: &[],
    },
    CommandEntry {
        name: "read_rest",
        about: "Returns the next part of an answer that was too long to send whole. The last line of \
                such an answer gives the `call_id` and the `offset` to ask with. Join the parts \
                without their last lines to get the whole answer. The server keeps the last four long \
                answers of a key, and fewer when they are very large: read the rest before you \
                call other tools.",
        input: shape_of!(ReadRestInput),
        result: None,
        changes: false,
        runs_on: RunsOn::Server,
        dry_run: DryRun::NotApplicable,
        kind: EntryKind::Agent,
        routes: &[],
    },
    CommandEntry {
        name: "describe_shapes",
        about: "Tells what a document or a command looks like, as JSON Schema. With `doc_type` it \
                returns the shape of the whole document as `document`, of its `engine` part as \
                `engine`, and what the modules of this world declared for its `system` part as \
                `system`. With `command` it returns the shape of the input and of the result. With \
                neither it returns the names there are. Use it before you create a kind of document \
                for the first time.",
        input: shape_of!(DescribeInput),
        result: None,
        changes: false,
        runs_on: RunsOn::Server,
        dry_run: DryRun::NotApplicable,
        kind: EntryKind::Agent,
        routes: &[],
    },
    CommandEntry {
        name: "tab_list",
        about: "Lists the browser tabs you have open in this world, the one that had focus last \
                first, each with its `tab_id` and the tools it offers. A call of a tab's tool goes \
                to the first one; give `tab` to choose another. The list is empty when no tab is \
                open.",
        input: shape_of!(TabListInput),
        result: result_of!(Vec<TabView>),
        changes: false,
        runs_on: RunsOn::Server,
        dry_run: DryRun::NotApplicable,
        kind: EntryKind::Agent,
        routes: &[],
    },
];

/// Writes the entries of the tools that are web requests for a browser, each with its input, its result
/// and the routes it stands for.
macro_rules! route_list {
    ($(
        $name:literal ($input:ty) $(-> $result:ty)? {
            changes: $changes:literal, dry_run: $dry:ident, routes: [$($method:literal $path:literal),+],
            about: $about:literal
        }
    )+) => {
        /// The operations a browser does with plain web requests.
        static ROUTE_ENTRIES: &[CommandEntry] = &[$(
            CommandEntry {
                name: $name,
                about: $about,
                input: shape_of!($input),
                result: result_of!($($result)?),
                changes: $changes,
                runs_on: RunsOn::Server,
                dry_run: DryRun::$dry,
                kind: EntryKind::Route,
                routes: &[$(($method, $path)),+],
            },
        )+];
    };
}

route_list! {
    "document_get" (DocumentIdInput) -> Document {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/documents/{id}"],
        about: "Returns one document as it is now. Read it before you change it with intent, which \
                asks for the old values."
    }
    "document_list" (DocumentListInput) -> DocumentList {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/documents"],
        about: "Returns the documents of one kind, whole, in the order of their ids. `total` is how \
                many there are; ask again with a higher `offset` for the next ones. To find documents \
                by a word in them, use search."
    }
    "world_snapshot" (NoInput) -> WorldSnapshot {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/snapshot"],
        about: "Returns every document of the world at once, and as `seq` the number of the newest \
                change in them, which events_wait goes on from. The answer of a large world is very \
                long; document_list and search return less."
    }
    "asset_list" (AssetQuery) -> AssetPage {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{world}/assets"],
        about: "Lists the stored files (images, sounds, videos, PDFs) that fit every filter given, 50 \
                at a time unless `limit` says otherwise. When `next_cursor` is set there are more: \
                call again with the same filters and that text as `cursor`. This returns what is \
                known of each file; asset_read returns the file."
    }
    "asset_get" (AssetIdInput) -> Asset {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/assets/{uuid}/meta"],
        about: "Returns what is known of one stored file: its name, kind, size, folder and tags, and \
                the width and height of an image or the length of a sound."
    }
    "asset_read" (AssetReadInput) -> FileContent {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/assets/{uuid}"],
        about: "Returns a stored file as base64, up to 2 MiB. A larger one is refused as `invalid`, \
                and the refusal names the address to get it from with a plain web request and the same \
                key. For an image, `variant` `preview` or `thumb` is much shorter."
    }
    "asset_read_original" (AssetIdInput) -> FileContent {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/assets/{uuid}/original"],
        about: "Returns the file that was uploaded, as base64, when the server changed it to another \
                format and kept it. The limit is the same as for asset_read. Refused as `not_found` \
                when none was kept; asset_read then returns the only file there is."
    }
    "member_list" (NoInput) -> Vec<MemberEntry> {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/members"],
        about: "Lists the people of the world with their ids, names and roles."
    }
    "invite_list" (NoInput) -> Vec<InviteEntry> {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/invites"],
        about: "Lists the invites to the world: the role each gives, when it runs out, and whether it \
                was used or revoked. The codes themselves cannot be read again."
    }
    "capability_defaults_get" (NoInput) -> WorldCapDefaults {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/capability-defaults"],
        about: "Returns what the roles of the world may do by default, for all documents and for \
                single kinds of document."
    }
    "capability_requirements_get" (NoInput) -> Vec<CapabilityRequirement> {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/capability-requirements"],
        about: "Returns which rights the world asks for before a field of a document may be changed, \
                beyond the usual ones."
    }
    "contracts_get" (NoInput) -> Vec<ContractDeclaration> {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/contracts"],
        about: "Returns the contracts the modules of the world have declared: what they offer each \
                other."
    }
    "schemas_get" (NoInput) -> Vec<SchemaDeclaration> {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/schemas"],
        about: "Returns the shapes the modules of the world have declared for the `system` part of \
                documents. A document that does not fit is refused when it is saved."
    }
    "module_list" (NoInput) -> Vec<InstalledModuleInfo> {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/modules"],
        about: "Lists the modules installed on the server, whether or not this world uses them."
    }
    "world_modules_get" (NoInput) -> Vec<WorldModuleEntry> {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/enabled-modules"],
        about: "Lists the modules that are switched on in this world."
    }
    "asset_upload" (AssetUploadInput) -> Asset {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/worlds/{world}/assets"],
        about: "Stores a file of up to 2 MiB in the world. Images and sounds are converted; a \
                file that is damaged or of an unknown kind is refused as `invalid`. For a larger \
                file use asset_upload_start. A dry run does not apply, undo does not take the \
                file away again, and a backup does not hold it."
    }
    "asset_upload_start" (CreateUploadRequest) -> UploadStarted {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/worlds/{world}/assets/uploads"],
        about: "Begins to send a file of any size in parts. The answer has an id, an address and \
                the size of a part. Send the parts in order with plain PUT requests to that \
                address, with the same key in the Authorization header and the bytes as the body, \
                and put the position of the part's first byte in place of {offset}. Then call \
                asset_upload_finish. A dry run does not apply."
    }
    "asset_upload_finish" (UploadIdInput) -> Asset {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/assets/uploads/{id}/complete"],
        about: "Stores the file whose parts were all sent, after the same checks as asset_upload. \
                Refused as `conflict` while bytes are missing. A dry run does not apply, undo \
                does not take the file away again, and a backup does not hold it."
    }
    "asset_upload_cancel" (UploadIdInput) {
        changes: true, dry_run: NotApplicable, routes: ["DELETE" "/api/assets/uploads/{id}"],
        about: "Gives up a file that is being sent in parts and drops what has arrived. A dry run \
                does not apply."
    }
    "asset_replace" (AssetReplaceInput) -> Asset {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/assets/{uuid}/replace"],
        about: "Puts another file, of up to 2 MiB, in the place of a stored one. Everything that \
                uses it shows the new file. A dry run does not apply, undo does not bring the old \
                file back, and a backup does not hold it."
    }
    "asset_update" (AssetUpdateInput) -> Asset {
        changes: true, dry_run: NotApplicable, routes: ["PATCH" "/api/assets/{uuid}"],
        about: "Renames a stored file, moves it to another folder or sets its tags. What is left \
                out stays; `folder_id` null moves it out of every folder. A dry run and undo do \
                not apply, and a backup does not hold it."
    }
    "asset_bulk" (BulkAssetRequest) -> Vec<Asset> {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/worlds/{world}/assets/bulk"],
        about: "Moves many stored files to one folder and adds or removes tags on them, all of \
                them or none. `folder_id` null moves them out of every folder; leave it out to \
                move nothing. A dry run and undo do not apply, and a backup does not hold it."
    }
    "asset_reconvert" (AssetIdInput) -> Asset {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/assets/{uuid}/reconvert"],
        about: "Converts a stored image again from the file that was uploaded, and refuses as \
                `not_found` when that file was not kept. A sound is converted again from the \
                stored file. A dry run and undo do not apply."
    }
    "asset_delete" (AssetIdInput) {
        changes: true, dry_run: NotApplicable, routes: ["DELETE" "/api/assets/{uuid}"],
        about: "Deletes a stored file. What uses it, such as a scene or a token, then shows no \
                picture or plays no sound. The file goes to the server's trash; change_undo \
                brings it back while the trash holds it. When the server's trash is turned off, \
                the file is gone for good. A dry run does not apply, and a backup does not hold \
                the file."
    }
    "asset_delete_many" (DeleteAssetsRequest) {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/worlds/{world}/assets/delete"],
        about: "Deletes many stored files as one change, all of them or none, as asset_delete \
                deletes one. change_undo brings them back while the server's trash holds them, and \
                never when that trash is turned off. A dry run does not apply, and a backup does \
                not hold the files."
    }
    "asset_folder_delete" (FolderDeleteInput) {
        changes: true, dry_run: Supported, routes: ["DELETE" "/api/asset-folders/{id}"],
        about: "Deletes a folder of stored files with the folders in it. The files move out of \
                every folder, or are deleted too when `assets` is `delete`; those go to the server's \
                trash. The answer lists the change that was saved. change_undo takes it back, \
                with the deleted files while the trash holds them. A backup brings back the folder \
                and never a deleted file."
    }
    "member_add" (AddMemberRequest) {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/worlds/{id}/members"],
        about: "Gives someone who has an account on this server a role in the world, or changes \
                the role of a member. A member whose role changes is disconnected and joins again \
                with the new one. For someone whose id you do not know, use invite_create. A dry \
                run and undo do not apply, and a backup does not hold members."
    }
    "member_remove" (MemberIdInput) {
        changes: true, dry_run: NotApplicable, routes: ["DELETE" "/api/worlds/{id}/members/{user}"],
        about: "Takes someone out of the world and disconnects them. Their account and what they \
                made stay. Refused as `conflict` for the only GM. A dry run and undo do not \
                apply, and a backup does not hold members."
    }
    "invite_create" (CreateInviteRequest) -> MintedInvite {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/worlds/{id}/invites"],
        about: "Makes a code that lets one person join the world with the given role, once, until \
                it runs out. The code is shown only in this answer. A dry run and undo do not \
                apply, and a backup does not hold invites."
    }
    "invite_revoke" (InviteIdInput) {
        changes: true, dry_run: NotApplicable, routes: ["DELETE" "/api/worlds/{id}/invites/{code_id}"],
        about: "Makes an unused invite worthless. Refused as `not_found` when it was used or \
                revoked already. A dry run and undo do not apply, and a backup does not hold \
                invites."
    }
    "capability_defaults_set" (WorldCapDefaults) {
        changes: true, dry_run: NotApplicable, routes: ["PUT" "/api/worlds/{id}/capability-defaults"],
        about: "Sets what the roles of the world may do by default. It takes the place of \
                everything set before, so read capability_defaults_get first and send it back \
                with your change. A dry run and undo do not apply."
    }
    "capability_requirements_set" (CapabilityRequirementsInput) {
        changes: true, dry_run: NotApplicable, routes: ["PUT" "/api/worlds/{id}/capability-requirements"],
        about: "Sets which rights the world asks for before a field of a document may be changed. \
                It takes the place of the whole list, so read capability_requirements_get first \
                and send it back with your change. A dry run and undo do not apply."
    }
    "contracts_set" (ContractsInput) {
        changes: true, dry_run: NotApplicable, routes: ["PUT" "/api/worlds/{id}/contracts"],
        about: "Sets the contracts that modules have declared in the world: what they offer each other. \
                It takes the place of the whole list, so read contracts_get first and send it \
                back with your change. A dry run and undo do not apply."
    }
    "schemas_set" (SchemasInput) {
        changes: true, dry_run: NotApplicable, routes: ["PUT" "/api/worlds/{id}/schemas"],
        about: "Sets the shapes that modules have declared for the `system` part of documents. It takes \
                the place of the whole list, so read schemas_get first and send it back with \
                your change. A dry run and undo do not apply."
    }
    "backup_create" (NewBackup) -> Made {
        changes: true, dry_run: NotApplicable, routes: ["POST" "/api/worlds/{id}/backups"],
        about: "Saves documents of the world as they are now, to put them back later: the whole \
                world, every document of one type, or the documents you name. What sits under a \
                saved document is saved with it. One document alone makes a single backup; more \
                make a checkpoint. The scope `settings` saves the world's settings, its enabled \
                modules and its permission settings, which the other scopes leave out. Do this before \
                risky work made of many calls. Refused as `not_found` when a named document is \
                not there, and as `invalid` when there is nothing to save."
    }
    "backup_list" (BackupList) -> SavedPage {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/backups"],
        about: "Lists what is saved of the world: checkpoints first, then single backups, each \
                newest first. With `document`, the saved versions of that document. Settings \
                checkpoints are listed only with the scope `settings`."
    }
    "backup_types" (NoInput) -> Vec<BackupTypeCount> {
        changes: false, dry_run: NotApplicable, routes: ["GET" "/api/worlds/{id}/backup-types"],
        about: "Lists the types of documents the world holds, with how many there are of each."
    }
    "backup_documents" (BackupDocumentsInput) -> CheckpointPage {
        changes: false, dry_run: NotApplicable,
        routes: ["GET" "/api/worlds/{id}/backups/{item}/documents"],
        about: "Lists the documents that a checkpoint or a backup holds; for a checkpoint of the \
                settings, `settings` also gives its modules and permission settings. Refused as \
                `not_found` when the world has no such item."
    }
    "backup_document" (BackupDocumentInput) -> Document {
        changes: false, dry_run: NotApplicable,
        routes: ["GET" "/api/worlds/{id}/backups/{item}/documents/{document}"],
        about: "Reads one document as a checkpoint or a backup saved it, with nothing left out. \
                Refused as `not_found` when the item does not hold it."
    }
    "backup_update" (BackupUpdateInput) -> SavedRow {
        changes: true, dry_run: NotApplicable,
        routes: ["PATCH" "/api/worlds/{id}/backups/{item}"],
        about: "Gives a checkpoint or a backup a new name, new tags, or both. Refused as \
                `not_found` when the world has no such item."
    }
    "backup_restore" (BackupRestoreInput) -> RestoreReport {
        changes: true, dry_run: Supported,
        routes: ["POST" "/api/worlds/{id}/backups/{item}/restore"],
        about: "Puts documents back as a checkpoint or a backup saved them. A checkpoint of the \
                world with no `documents` named puts the whole world back: what was made since is \
                deleted. A checkpoint of the settings puts all of them back and takes no \
                `documents`; the active scene and the pause stay as they are, and a module that \
                cannot be switched on is named in `left_out`. Otherwise only the saved documents \
                are written, and everything else stays. What it writes over is saved first. Refused as `not_found` when the item \
                or a named document in it is not there, and as `invalid`, naming the file, when a \
                saved file is damaged; then nothing changes."
    }
    "backup_delete" (BackupItemInput) {
        changes: true, dry_run: NotApplicable,
        routes: ["DELETE" "/api/worlds/{id}/backups/{item}"],
        about: "Deletes a checkpoint or a backup. It goes to the server's trash. Undo does not \
                bring it back."
    }
    "world_modules_set" (WorldModulesInput) {
        changes: true, dry_run: NotApplicable, routes: ["PUT" "/api/worlds/{id}/enabled-modules"],
        about: "Sets which installed modules are switched on in the world; every module you leave \
                out is switched off. Read world_modules_get first. Open browser tabs load the \
                change at once. Refused as `invalid`, with every reason, when a module is not \
                installed, does not fit this server or cannot be used beside another one. A dry \
                run and undo do not apply."
    }
}

/// Every command: the messages in the order of their declaration, then what only the agent door has,
/// then the web requests.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::entries;
///
/// assert!(entries().any(|e| e.name == "toggle_door"));
/// ```
pub fn entries() -> impl Iterator<Item = &'static CommandEntry> {
    ENTRIES.iter().chain(AGENT_ENTRIES).chain(ROUTE_ENTRIES)
}

/// The command called `name`, or `None` when there is none.
///
/// # Examples
///
/// ```
/// use shadowcat::commands::entry;
///
/// assert!(entry("search").is_some_and(|e| !e.changes));
/// assert!(entry("no_such_command").is_none());
/// ```
pub fn entry(name: &str) -> Option<&'static CommandEntry> {
    entries().find(|e| e.name == name)
}
