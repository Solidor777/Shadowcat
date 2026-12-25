# backup-browser

## Purpose

The GM's browser for what the server has saved of this world: checkpoints (shown as folders),
single backups, settings backups and damaged files. It searches and filters them, opens a
checkpoint, shows a saved document read-only, and renames, tags, restores and deletes.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `backup-browser:panel` | `shadowcat.panel` | `BackupBrowserPanel` | order 7, icon `archive`, labelKey `backupBrowser.tab`, **gmOnly**, launcher-closed |

## Components

- `BackupBrowserPanel.svelte`: the list, loaded 50 rows at a time, with search and filters. Settings
  backups are listed only under the scope "Settings". The list is read again when the panel is shown.
- `CheckpointRow.svelte`: one checkpoint. Opening it lists its documents; "Restore" puts back the
  checked documents, or the whole checkpoint when none is checked. A settings backup has no
  checkboxes and goes back as a whole, and its documents have no menu. Naming a document inside any
  other checkpoint also keeps it as a single backup, which stays when the checkpoint goes. A
  version that lies only in a checkpoint offers Restore and Rename, not Tags or Delete.
- `NewBackup.svelte`: opened by "New". The GM picks documents, names the backup or leaves the name
  empty, and backs them up as one item. What sits inside a document comes with it.
- `DocumentChecklist.svelte`: documents with checkboxes, children under their parent, with a search
  field and a type filter above 50 rows.
- `SavedDocument.svelte`: a document as it was saved. In a narrow panel it covers the list.
- Every restore asks first and says what goes back.

## Contracts & seams

- **Requires** `shadowcat.panel`; depends on `core-ui ^0.1.0`.
- `AppContext.backupNav`: another module calls `backupNav.open(...)`, then
  `panels.open("backup-browser:panel")`, to show one document's saved versions or the saved copies
  of the world or of its settings.
- The server routes under `/api/worlds/{world}/backups`, through `@shadowcat/core`.

## Pointers

- Source: `src/modules/backup-browser/`
- API: [`@shadowcat/module-backup-browser`](/api/ts/modules/_shadowcat_module-backup-browser.html)
