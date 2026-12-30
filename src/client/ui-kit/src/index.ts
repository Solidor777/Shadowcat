// Public surface of the shared Svelte UI runtime. The shell and every UI module
// import these seams from here — never from each other (the contract-only
// element boundary).
export { getAppContext, setAppContext, __APP_CONTEXT_KEY__ } from "./appContext";
export type { AppContext, TFunc, HooksEmitApi, ProgressNotification, NoticeHandle, MemberProfile, UndoApi } from "./appContext";
export { default as Surface } from "./Surface.svelte";
export { default as Icon } from "./Icon.svelte";
export { ICONS } from "./icons";
export type { IconName } from "./icons";
export { default as PanelIcon } from "./PanelIcon.svelte";
export { resolvePanelIcon } from "./panelIcon";
export type { PanelIconView } from "./panelIcon";
export { findTourAnchor } from "./tourAnchors";
export { placedCard, defaultCardPlacement, cardStacks } from "./placedCard";
export type { PlacedCardParams, PlacedCardHandle } from "./placedCard";
export { t, locale, locales, i18n, plural, compare } from "./i18n.svelte";
export { notifications, activeNotifications } from "./notifications.svelte";
export { default as NotificationHost } from "./NotificationHost.svelte";
export { SceneInteractionBridge } from "./sceneInteraction";
export type { SceneInteraction } from "./sceneInteraction";
export { Dice3DBridge } from "./dice3dInteraction";
export { ToursBridge, type ReplayableTour, type TourPlayer, type ToursApi, type ToursFeed } from "./toursBridge.svelte";
export type { Dice3DHost, Dice3DInteraction } from "./dice3dInteraction";
export { createMenuKeyboard } from "./MenuKeyboard";
export type { MenuKeyboard } from "./MenuKeyboard";
export { createArrowGroup } from "./arrowGroup";
export type { ArrowGroup, ArrowGroupOptions } from "./arrowGroup";
export { default as ContextMenu } from "./ContextMenu.svelte";
export { default as RowMenuButton } from "./RowMenuButton.svelte";
export { default as EmptyState } from "./EmptyState.svelte";
export { default as LiveRegion } from "./LiveRegion.svelte";
export { default as SettingsRow } from "./SettingsRow.svelte";
export { default as SettingsLayout } from "./SettingsLayout.svelte";
export { default as SavedNote } from "./SavedNote.svelte";
export { groupSections, SETTINGS_FILTER_KEY, SETTINGS_SAVED_KEY } from "./settingsCategories";
export { sceneDisplayName } from "./sceneDisplayName";
export { docTypeLabel } from "./docTypeLabel";
export type {
  SettingsCategory,
  SettingsCategorySection,
  SettingsFilter,
  SettingsSaved,
  SettingsSectionEntry,
} from "./settingsCategories";
export { disabledReason } from "./disabledReason";
export type { DisabledReasonParams } from "./disabledReason";
export { longPressLabel } from "./longPressLabel";
export type { LongPressLabelParams } from "./longPressLabel";
export { default as Popover } from "./Popover.svelte";
export { default as Select } from "./Select.svelte";
export { default as SoundVolume } from "./SoundVolume.svelte";
export { SELECT_MENU_MAX_OPTIONS } from "./selectOptions";
export type { SelectOption } from "./selectOptions";
export { default as OverflowBar } from "./OverflowBar.svelte";
export { default as OverflowMenu } from "./OverflowMenu.svelte";
export { createOverflowController } from "./overflowController.svelte";
export type { OverflowController, OverflowControllerOptions } from "./overflowController.svelte";
export { overflowLayout } from "./overflowLayout";
export type { OverflowLayout } from "./overflowLayout";
export {
  createContextMenuTrigger,
  createRowMenuTriggers,
  DEFAULT_CONTEXT_MENU_LONG_PRESS_MS,
  CONTEXT_MENU_SLOP_PX,
} from "./contextMenu";
export type { ContextMenuItem, ContextMenuRequest, ContextMenuTrigger, ContextMenuTriggerOptions } from "./contextMenu";
export { EscapeCoordinator, escapeCoordinator, escapeSave, escapeWithin, ESCAPE_PRIORITY } from "./escapeCoordinator";
export { trapFocus } from "./focusTrap";
export { default as DialogHost } from "./DialogHost.svelte";
export { default as PortalChooser } from "./PortalChooser.svelte";
export { confirmDelete, deleteMenuItems, deleteEmbeddedMenuItems } from "./deleteMenu";
export { backupMenuItems, notifyBackedUp, showBackups, BACKUP_PANEL, type BackupMenuContext } from "./backupMenu";
export { documentName } from "./deleteMenu";
export type { DeleteContext } from "./deleteMenu";
export { confirmDialog } from "./confirmDialog";
export type { ConfirmOptions } from "./confirmDialog";
export { promptDialog } from "./promptDialog";
export type { PromptOptions } from "./promptDialog";
export { ActorSelection } from "./actorSelection.svelte";
export { TokenSelection } from "./tokenSelection.svelte";
export { ownedTokenIds } from "./ownedTokens";
export { isEmojiOnly } from "./emojiOnly";
export { effectiveTokenId, effectiveTokenFor, type EffectiveTokenInput } from "./effectiveToken";
export { SettingsNav } from "./settingsNav.svelte";
export { BackupNav } from "./backupNav.svelte";
export type { BackupNavTarget } from "./backupNav.svelte";
export { SceneSelection } from "./sceneSelection.svelte";
export { SpeakAs } from "./speakAs.svelte";
export { SpeakAsToken } from "./speakAsToken.svelte";
export { SnapModePreference } from "./snapModePreference.svelte";
export { StageView, viewAsCandidates, type StageVision } from "./stageView.svelte";
export { ShareRulerPreference, shareRulerStorageKey } from "./shareRulerPreference.svelte";
export { StoredPreference, choiceCodec, flagCodec, LAYOUT_CHOICES } from "./storedPreference.svelte";
export type { PreferenceCodec, PreferenceStorage, LayoutChoice } from "./storedPreference.svelte";
export type { ShareRulerStorage } from "./shareRulerPreference.svelte";
export { sizeClass, isCompactViewport } from "./sizeClass.svelte";
export type { SizeClass } from "./sizeClass.svelte";
export { deviceClass } from "./deviceClass.svelte";
export type { DeviceClass } from "./deviceClass.svelte";
export { PanelsBridge, MAX_NAMED_LAYOUTS, MAX_LAYOUT_NAME_CHARS, isValidLayoutName } from "./panelsBridge.svelte";
export type { PanelCloseEvents, PanelDockZone, PanelLayoutsApi, PanelPlacement, PanelPosition, PanelRect, PanelsApi, PanelsChipsView, DockedPanelPlacement, DockedPanelPosition, TabbedPanelPlacement, FloatingPanelPlacement, MinimizedPanelPlacement, OffScreenPanelPosition } from "./panelsBridge.svelte";
export { panelName } from "./panelName";
export { createPanelNames } from "./panelNames.svelte";
export { createAssetMeta, type AssetMetaReader } from "./assetMeta.svelte";
export { changeField, setField, setFields, unsetField } from "./sheetEdit";
export type { FieldEdit } from "./sheetEdit";
export { default as SystemTreeEditor } from "./SystemTreeEditor.svelte";
export { default as LightEmissionEditor } from "./LightEmissionEditor.svelte";
export { default as ConditionTogglePalette } from "./ConditionTogglePalette.svelte";
export { default as EmissionEditor } from "./EmissionEditor.svelte";
export { default as VisionAssignmentsEditor } from "./VisionAssignmentsEditor.svelte";
export { default as MovementTagsEditor } from "./MovementTagsEditor.svelte";
export { default as TagChips } from "./TagChips.svelte";
export { default as PasswordField } from "./PasswordField.svelte";
export { default as DocFolderTree } from "./DocFolderTree.svelte";
export {
  typedFolderChildren,
  typedFolderSiblings,
  appendTypedFolderSortKey,
  buildTypedFolderDoc,
  isDescendantOrSelf,
} from "./folderTree";
export type { FolderTreeLabels, FolderDeleteChoice } from "./folderTree";
export { SheetsController } from "./sheetsController.svelte";
export type { SheetsControllerDeps } from "./sheetsController.svelte";
export { default as MergeConflictModal } from "./MergeConflictModal.svelte";
export type { ConflictGroup } from "./mergeConflict";
export { TemplatesController } from "./templatesController.svelte";
export type { TemplatesControllerDeps, PendingSession } from "./templatesController.svelte";
export { AssetPickController } from "./assetPickController.svelte";
export type { PickAssetOptions, PickAssetMultiple, PendingPick } from "./assetPickController.svelte";
export { default as TemplateModalHost } from "./TemplateModalHost.svelte";
export type { ChatApi, TemplatesApi } from "./appContext";
export { default as TemplateControls } from "./TemplateControls.svelte";
export { default as SheetHost } from "./SheetHost.svelte";
export { default as PermissionsEditor } from "./PermissionsEditor.svelte";
export { default as UserMultiSelect } from "./UserMultiSelect.svelte";
export { default as EffectsList } from "./EffectsList.svelte";
export { listEffects, effectOriginText } from "./effectsList";
export type { EffectEntry, EffectLookup } from "./effectsList";
export { default as RollTooltip } from "./RollTooltip.svelte";
export { copyText } from "./clipboard";
export { default as CopyField } from "./CopyField.svelte";
export { default as SegmentList } from "./SegmentList.svelte";
export {
  THEME_TOKEN_NAMES,
  BUILTIN_THEMES,
  DEFAULT_THEME_ID,
  CONTRAST_PAIRINGS,
  THEME_ISOLATION_CLASS,
  THEME_ISOLATION_SHEET_ID,
  resolveTheme,
  sanitizeCustomTheme,
  sanitizeCustomThemes,
  colorThemeTokenNames,
  contrastWarnings,
  themeIsolationCss,
  wcagContrast,
} from "./theme";
export type { ThemeDefinition, ThemeTokenName, CustomTheme, ContrastPairing } from "./theme";
export { ThemeController, theme, activeTheme } from "./theme.svelte";
export type { PersistedTheme, ThemeListener } from "./theme.svelte";
export { PerformanceController, performanceController } from "./performance.svelte";
export type { PerformanceStats, PerformanceListener } from "./performance.svelte";
export { scrollFade } from "./scrollFade";
export { saveOnLeave } from "./saveOnLeave";
export type { SaveOnLeave } from "./saveOnLeave";
export { default as TextBox } from "./TextBox.svelte";
export { SETTINGS_FILE_FORMAT, SettingsFileError, buildSettingsFile, parseSettingsFile, planImport } from "./settingsTransfer";
export type {
  SettingsScope,
  SettingsFile,
  InstalledModule,
  UnusedModuleSettings,
  SkippedSetting,
  ImportPlan,
  SettingsTransfer,
  SettingsFileErrorCode,
} from "./settingsTransfer";
