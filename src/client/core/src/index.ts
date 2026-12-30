export { silentLogger, consoleLogger } from "./logger";
export type { Logger } from "./logger";
export { HookBus, STOP } from "./hooks";
export type { HookKind, HookDefinition, OnOptions, Handler, CoreHooks, HookFaultPayload } from "./hooks";
export {
  KeybindingsController,
  KEYDOWN_HOOK,
  KEYDOWN_HOOK_VERSION,
  normalizeCombo,
  canonicalizeCombo,
  comboKey,
  describeCombo,
  isEditableTarget,
  isModifierOnly,
  isApplePlatform,
} from "./keybindings";
export type {
  BindingInfo,
  ComboEvent,
  ComboTranslate,
  KeybindingHooks,
  KeybindingOptions,
  KeybindingOverrides,
  KeybindingRegistration,
  KeydownPayload,
} from "./keybindings";
export { CHAT_HISTORY_LIMIT, CHAT_HISTORY_BYTE_BUDGET, pushChatHistory, parseChatHistory } from "./chat-history";
export { ServiceRegistry } from "./services";
export { MiddlewareChain } from "./middleware";
export type { PipelineName, Middleware } from "./middleware";
export { ManifestSchema, parseManifest, declarationOf } from "./manifest";
export type {
  ModuleManifest,
  ModuleEngines,
  CapRequirement,
  ContractProvide,
  ContractDeclaration,
} from "./manifest";
export { ModuleRegistry, checkSatisfiability } from "./modules";
export {
  MODULE_SETTINGS_DOC_TYPE,
  UserModuleSettings,
  buildWorldModuleSettingsUpdate,
  pointerToken,
  readWorldModuleSettings,
} from "./module-settings";
export type {
  CatalogEntry,
  SatisfiabilityIssue,
  Module,
  ModuleActivationOutcome,
  ModuleActivationResult,
  ModuleContext,
  ModuleInfo,
  ModuleStatusEntry,
} from "./modules";
export { loadModules } from "./loader";
export type { ImportFn, ModuleEntry, ModuleLoadFailure, ModuleLoadResult } from "./loader";
export { resolveCaps, canWritePath, canCreateDoc } from "./capabilities";
export { DEFAULT_CONE_ANGLE_DEGREES, isDrawableConeAngle, rectPoints, ellipsePoints, circlePoints, conePoints, squarePoints, linePoints } from "./geometry";
export { bandContains, levelOf } from "./levels";
export type { SceneLevel, ElevationBand } from "./levels";
export { DocumentStore, setPointer, removePointer, getPointer, applyOperation } from "./store";
export type { Listener, ReadableDocuments } from "./store";
export { ContributionRegistry, PANEL_CONTRACT, SYSTEM_CONTRACT, STAGE_OVERLAY_CONTRACT, SETTINGS_SECTION_CONTRACT, INSPECTOR_SECTION_CONTRACT, ACTOR_SHEET_SECTION_CONTRACT, SCENE_TOOL_CONTRACT, VISION_TREATMENT_CONTRACT, CHAT_CARD_EXTENSION_CONTRACT } from "./contributions";
export { TOUR_CONTRACT, TOUR_ANCHOR_ATTR, TourMetaSchema, TourStepSchema, TourPlacementSchema, TourPlacementSpotSchema, isTourAnchorId, validateTourMeta } from "./tour";
export type { TourMeta, TourStep, TourAudience, TourScope, TourTrigger, TourPlacement, TourPlacementSpot } from "./tour";
export {
  DEFAULT_EDGE_OFFSET,
  SCREEN_SPOTS,
  ELEMENT_SPOTS,
  ScreenSpotSchema,
  ElementSpotSchema,
  CardLengthSchema,
  CardOffsetSchema,
  lengthToPx,
  placeCard,
  placementForLayout,
} from "./placement";
export type { ScreenSpot, ElementSpot, CardLength, CardOffset, ElementAnchor, CardPlacement, Box, Size, ResolvedElement, ResolvedPlacement } from "./placement";
export { CardStacks, placementKey } from "./card-stacks";
export type { CardStackMember, CardStacksListener } from "./card-stacks";
export type { Contribution, Cardinality, PanelMeta, PanelBadge, PanelTitle, DefaultPlacement, PanelSize, DeviceClass, ZoneId, SheetMeta, SettingsSectionMeta, SettingsSectionTransfer, InspectorSectionMeta, SceneToolMeta, VisionTreatmentMeta, VisionTreatmentPaint, VisionTreatmentCell, ChatCardExtensionMeta } from "./contributions";
export { reconcileTopology } from "./topology";
export { I18n, isParseableLocale } from "./i18n";
export type { Messages, I18nParams, AddMessagesOptions } from "./i18n";
export { NotificationCenter } from "./notifications";
export type { NotificationLevel, Notification, NotificationListener, NotificationProgress } from "./notifications";
export { OptimisticClient } from "./optimistic";
export { noticeOncePerGesture } from "./gesture-notice";
export { WsClient, MergeIntentError, NotConnectedError, RequestTimeoutError, PathfindError, SessionPausedError, UndoError, CallCommandError } from "./ws-client";
export type {
  WsClientOptions,
  WsClientHandlers,
  WsTimeoutOptions,
  WireWelcome,
  PathResult,
  MoveSample,
  MoveVisionSample,
  MoveLightSample,
  MoveStream,
  MoveReply,
  TokenPath,
  VfxNotice,
  PortalOfferNotice,
  PresentNoteNotice,
  ResetExploredFogOptions,
  ExploredFogResetNotice,
  MemberProfileNotice,
  RulerNotice,
  TabCallNotice,
  SubscriptionHandle,
  SceneFrame,
  SceneSubscription,
  ChatSendOptions,
  DrawTableOptions,
} from "./ws-client";
export { randomUuid } from "./uuid";
export { labelName, labelOf, type LabelDocs, type UndoLabel } from "./undo-label";
export {
  UndoStack,
  UNDO_LIMIT,
  type PutBackAnswer,
  type UndoDeps,
  type UndoHistory,
  type UndoItem,
  type UndoReason,
  type UndoResult,
} from "./undo-stack";
export { TabToolImage, TabToolRegistry, TabToolRefusal, type JsonSchema, type TabTool } from "./tab-tools";
export { RULER_LIMITS } from "./ruler";
export { webSocketConnect } from "./transport";
export type { Transport, TransportHandlers, Connect } from "./transport";
export {
  parseServerMsg,
  DocumentSchema,
  CommandSchema,
  OperationSchema,
  ServerMsgSchema,
  CapabilityRequirementSchema,
  SearchHitSchema,
  parseCombats,
  EMPTY_COMBATS,
  CombatsPayloadSchema,
  ServerConfigSchema,
  TlsStatusSchema,
} from "./wire";
export type {
  ServerMsg,
  ClientMsg,
  WireDocument,
  WireCommand,
  WireOperation,
  WireFieldChange,
  WireScope,
  WireCapabilityGrants,
  WireRoleCapabilities,
  WireCapabilityRequirement,
  WireContractProvide,
  WireContractDeclaration,
  WireSearchHit,
  WireActorOwnerRef,
  WireAudience,
  WirePermissionSet,
  WireMoveStreamSample,
  WireMoveStreamVisionSample,
  WireRecalcOp,
  WireCombatRollEntry,
  WireResourceOp,
  WireAudioOp,
  CombatsView,
  CombatView,
  CombatantView,
  ResolvedResourceView,
  WireMergeConflict,
  WireMergePullStatus,
  WirePushInstanceStatus,
  WirePushInstanceOutcome,
  WireMergeOutcome,
  WireMergeErrorKind,
  WireEvictionReason,
  TabToolDecl,
  TabImage,
  TabToolResult,
} from "./wire";
export { AssetResolver } from "./assets";
export type {
  AssetOp,
  AssetVariant,
  AudioUrls,
  AssetChangedNotice,
} from "./assets";
export {
  listAssets,
  getAssetMeta,
  uploadAsset,
  replaceAsset,
  deleteAsset,
  deleteAssets,
  queryAssets,
  patchAsset,
  bulkPatchAssets,
  reconvertAsset,
  originalUrl,
  restErrorText,
  deleteAssetFolder,
  MAX_QUERY_IDS,
} from "./asset-rest";
export type { AssetQuery } from "./asset-rest";
export { AssetMetaCache } from "./asset-meta";
export { resolveVfxSource } from "./vfx";
export type { VfxPlayRequest, VfxOneShotRequest, ResolvedVfxSource } from "./vfx";
export { startChunkedUpload, ChunkedUploadError, CHUNK_THRESHOLD_BYTES } from "./asset-upload";
export type { ChunkedUploadOptions } from "./asset-upload";
export { listInstalledModules, getEnabledModules, setEnabledModules } from "./module-rest";
export type { InstalledModuleInfo } from "@shadowcat/types";
export { listUsers, createUser, deleteUser, changeOwnPassword, ChangePasswordError, updateProfile, uploadAvatar, deleteAvatar, avatarUrl, listWorldMembers, createWorldInvite, listWorldInvites, revokeWorldInvite, setWorldMemberRole, removeWorldMember, resetUserPassword, getUiState, putUiState, defaultUiState } from "./user-rest";
export type { ServerUser, WorldMember, ProfileUpdate, MintedInvite, InviteEntry, UiState, UiStatePatch, PutUiStateOptions } from "./user-rest";
export { listTrash, emptyTrash, deleteTrashEntry, TrashEntryGoneError } from "./trash-rest";
export type { TrashEntry, ListTrashOptions, EmptyTrashResult } from "./trash-rest";
export {
  createWorldBackup,
  deleteWorldBackup,
  getBackupDocument,
  listBackupDocuments,
  listBackupTypes,
  listWorldBackups,
  restoreWorldBackup,
  updateWorldBackup,
} from "./world-backup-rest";
export type {
  BackupDocumentsQuery,
  NewWorldBackup,
  WorldBackupChange,
  WorldBackupQuery,
  WorldRestoreRequest,
} from "./world-backup-rest";
export {
  listServerBackups,
  createServerBackup,
  restoreServerBackup,
  deleteServerBackup,
} from "./server-backup-rest";
export { exportWorld, importWorld, type ImportSummary, type LeftOutAsset } from "./world-bundle-rest";
export { getPortMapStatus, setPortForward } from "./portmap-rest";
export type { PortMapStatus } from "@shadowcat/types";
export { listAgentKeys, createAgentKey, revokeAgentKey } from "./agent-rest";
export type { AgentKeyView, MintedAgentKey } from "@shadowcat/types";
export { fmtBytes } from "./format";
export { ACTOR_DOC_TYPE, buildSceneDoc, sceneShowsWalls, isDoorWall, buildTokenDoc, buildSceneEntityDoc, buildActorDoc, buildTokenFromActor, setNameHidden, DEFAULT_WORLD_SETTINGS, resolveSessionPause, sessionFreezes, resolveSceneSettings, resolveViewedScene, compareScenesByCreation, queryScenesInCreationOrder, DEFAULT_GRADATION, resolveGradation, SEED_VISION_MODES, resolveVisionModes, buildLightDoc, DEFAULT_LIGHT_EMISSION, buildRegionDoc, anchoredRegionGeometry, offsetRegionGeometry, carrierPoseFor, resolveRegionGeometry, reanchorRegion, setRegionVisibility, templateToRegionShape, buildRegionFromTemplate, DEFAULT_SCENE_BOUNDS, boundsForPicture, boundsEditForPicture, drawnPictureBounds, type PictureGrid, type PicturePlacement, MAX_SCENE_PADDING_CELLS, envelope, buildItemDoc, ITEM_DOC_TYPE, deterministicId, COMBAT_DOC_TYPE, COMBATANT_DOC_TYPE, COMBATANT_GROUP_DOC_TYPE, RESOURCE_REGISTRY_DOC_TYPE, EFFECT_DOC_TYPE, COMBAT_HISTORY_DOC_TYPE, buildCombatDoc, buildCombatantDoc, buildCombatantGroupDoc, newCombatEngine, ENGINE_COMBAT_DEFAULTS, buildEffectDoc, SYSTEM_DEFAULTS_DOC_TYPE, resolveSettingProvenance, AUTHOR_CAPS, grantAuthor } from "./scene-docs";
export type { RegionAnchor, RegionAnchorWrites, RegionCarrierPose, TemplateRegionRefusal, TemplateRegionShapeResult, TemplateRegionBatchResult, SceneEngine, TokenEngine, ActorEngine, TokenOverrides, RenderVisual, AnimatedSource, GeneratedCrop, GeneratedBorder, GeneratedBackground, VisualTransform, TransformAnchor, FaceVisual, TokenVisual, AuraEmission, SoundEmission, VfxEmission, VfxAnchor, Faction, FactionStance, FactionRegistryEngine, Condition, ConditionFx, ConditionRegistryEngine, MovementRestriction, MovementModel, FogPooling, FacingTurnRule, FacingVision, LightMode, DiagonalRule, EasingMode, EnvironmentLight, GridDistance, SceneVisionOverrides, SceneLightingOverrides, WorldSceneDefaults, WorldSettingsEngine, SessionState, BackgroundAudioItem, Occlusion, AudioOverlay, ResolvedSceneSettings, GradationBand, LightGradationEngine, VisionMode, RenderHint, Perception, VisionModesEngine, VisionAssignment, LightEngine, LightEmission, Falloff, FalloffCurve, RegionShapeKind, RegionShape, RegionGeometry, CompoundShapePart, RegionBehavior, RegionEngine, RegionTrigger, TriggerEvent, TriggerEffect, PortalTarget, PortalOption, NoticeAudience, AmbientLightMode, AmbientLightOverride, RegionOcclusion, SceneDimensions, ItemSystem, DrawingEngine, DrawingShape, TemplateEngine, TemplateShape, Stroke, Fill, Grid, WallEngine, Seg, DoorState, WallDirection, WallSightTier, WallProximity, WallSense, CombatEngine, CombatantEngine, CombatantGroupEngine, CombatantKind, CombatantResource, CombatDefaults, MovementRules, Interpretation, Enforcement, TurnControl, ResourceRegistryEngine, Resource, ResourceBinding, Recovery, Formula, EffectEngine, EffectOrigin, ExpiryNotice, Duration, DurationUnit, ExpiryPoint, EffectLifecycle, EffectLifecycleDefaults, EffectLink, InitiativeCount, EffectSnapshot, CapturedCombatant, TurnRecord, CombatHistoryEngine, CombatantDocOptions, SystemDefaultsEngine, SceneDefaultsOverlay, PathfindingOverlay, AnimationOverlay, SettingSource, SettingPath } from "./scene-docs";
export { resolveTokenActor, resolveTokenFacingVision, effectiveOwner, ownerFloorApplies, actorDisplayName, tokenDisplayName, resolveConditions, conditionTarget, resolveTokenBox, tokenBoxContains, resolveTokenVisual, selectedFaceNamesFor } from "./actor";
export type { EffectiveActor, ConditionTarget, TokenBox, ScenePoint } from "./actor";
export { parseFootprints, EMPTY_FOOTPRINTS } from "./footprints";
export type { FootprintExtent, FootprintLookup } from "./footprints";
export { parseBars, resolveTokenBarAttribute, barRevealed, EMPTY_BARS, MAX_BARS, MAX_BAR_LABEL_CHARS, BAR_DISPLAY_MODES } from "./bars";
export type { BarsLookup, TokenBarsView, ResolvedBarView } from "./bars";
export type { BarAttribute, BarDisplayMode } from "@shadowcat/types";
export { parseAudibility, sceneAudibility, EMPTY_AUDIBILITY, EMPTY_SCENE_AUDIBILITY } from "./audibility";
export type { AudibleEmitter, AudibilityPayload, SceneAudibility } from "./audibility";
export { COMBAT_SERVICE, CombatController, CombatClientError } from "./combat";
export type {
  CombatApi,
  CombatControllerDeps,
  CombatAffordances,
  CreateCombatOptions,
  NewCombatant,
  NewEvent,
  WorldRole,
} from "./combat";
export {
  COMBAT_HOOK_VERSION,
  defineCombatHooks,
  deriveCombatHookEvents,
  commandTouchesCombat,
  CombatHookEmitter,
} from "./combat-hooks";
export type { CombatHookEvent, CombatTurnEvent, CombatTurnStartEvent } from "./combat-hooks";
export { CHAT_COMPOSER_HOOK_VERSION, defineChatComposerHooks } from "./chat-hooks";
export type { ChatComposerSendPayload } from "./chat-hooks";
export { SHEET_CONTRACT_PREFIX, SHEET_FALLBACK_CONTRACT, sheetContract, resolveDocRef, pickSheetContribution, isDiceNotation } from "./sheets";
export type { SheetRef, SheetTarget } from "./sheets";
export { MESSAGE_DOC_TYPE, CHANNEL_REGISTRY_DOC_TYPE, DICE_SETTINGS_DOC_TYPE, CHAT_SETTINGS_DOC_TYPE, MAX_MESSAGE_CHARS, NEW_MESSAGE_MS, MessageKindSchema, DieRecordSchema, RollOutcomeSchema, DocLinkTargetSchema, ChatSegmentSchema, SegmentListSchema, ChatMessageEngineSchema, WireDieKindSchema, WireRawRollSchema, RecalcHistoryEntrySchema, RollEmbedSegmentSchema, parseMessageEngine, isKnownSegment, baseRollDice, numericBounds, firstChannel } from "./chat-docs";
export type { MessageKind, DieRecord, RollOutcome, DocLinkTarget, ChatSegment, UnknownSegment, ChatMessageEngine, ChannelRegistryEngine, ChatSettingsEngine, DiceSettingsEngine, ConstTerm, WireDieKind, WireRawRoll, RecalcHistoryEntry, RollEmbedSegment, TableDrawSegment, SecretSegment, DrawnRow } from "./chat-docs";
export { buildMoveOp } from "./move-op";
export { allocateSortKey, appendSortKey, computeReorderUpdate, buildReorderOps, SORT_KEY_DENSITY } from "./sort-key";
export type { SortKeyAllocation, SortSibling, SortUpdate } from "./sort-key";
export { createDragController, dropIndex, DEFAULT_LONG_PRESS_MS } from "./dnd";
export type { DragTarget, DropPlacement, DropResult, DragControllerOptions, DragController } from "./dnd";
export { buildUpdate } from "./update-op";
export type { FieldEdit } from "./update-op";
export { TABLE_DOC_TYPE, TABLE_FOLDER_DOC_TYPE, buildTableDoc, buildTableFolderDoc } from "./table-docs";
export type {
  TableEngine,
  DrawRule,
  TableRow,
  RowRange,
  TableEntry,
  BuildTableDocOptions,
  BuildTableFolderDocOptions,
} from "./table-docs";
export { NOTE_DOC_TYPE, buildNoteDoc, parseNoteBody, parseNotePageKind, appendNoteSortKey } from "./note-docs";
export type { NoteEngine, NotePageKind, BuildNoteDocOptions } from "./note-docs";
export { PLAYLIST_DOC_TYPE, AUDIO_STATE_DOC_TYPE, buildPlaylistDoc, defaultPlaylistFadeMs, resolveNextTrackAsset } from "./playlist-docs";
export type { AudioChannel, AudioStateEngine, FinishedTrack, PlayingTrack, PlaylistEngine, PlaylistMode, PlaylistTrack, BuildPlaylistDocOptions } from "./playlist-docs";
export { DEFAULT_DUCK_DEPTH, DEFAULT_RECENT_SIZE, MAX_RECENT_SIZE } from "./audio";
export { BACKGROUND_SOUND_START_GAIN, playlistStartGain, soundDefault, worldStartGain, type SoundDefault } from "./sound-default";
export { gainToSliderPosition, sliderPositionToGain } from "./perceptual-volume";
export type { AudioChannelId, AudioChannelPatch, AudioChannelState, AudioApi, OneShotOptions, DuckController, DuckSource, RecentSound, SoundPatch, SoundPreference, SoundSource } from "./audio";
export { structuralDiff, deepEqual, isPlacementExcluded, restampSubtree, placementExclusions, isMergeableBandPointer, normalizeBase } from "./merge";
export type { Diff, MergeBase, EmbeddedBaseChild } from "./merge";
export { snapshotBase, stampInstance, findInstances, syncState } from "./templates";
export type { StampOpts, SyncState } from "./templates";
export { basePath, apiPath, wsUrl, type WsLocation } from "./base-path";
export { PRESETS, resolveAuto, parsePersisted, serializePersisted, effectiveSettings, PERFORMANCE_STORAGE_KEY, fpsCapToTickerValue } from "./performance";
export type { PerformanceSettings, PerformancePreset, DeviceSignals, PersistedPerformance } from "./performance";
export {
  DISMISS_KEY_PREFIX,
  WS_HINT_AFTER_FAILURES,
  dismiss,
  httpWorksWhileSocketFails,
  httpsTargets,
  isDismissed,
  isLoopbackHost,
  plainHttpUrl,
  shouldHintPlainHttp,
  shouldShowHttpsNotice,
  type LocationLike,
} from "./https-access";
