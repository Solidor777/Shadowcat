import { expect } from "@playwright/test";
import { SEED_ACCOUNTS, SEED_NAMES, seedWorld } from "../../e2e-support/ux-walk/seed-world";
import { enterWorldSteps, openPanelSteps, showPanelSteps } from "../../e2e-support/ux-walk/steps";
import { test } from "../../e2e-support/ux-walk/walk-fixture";

// The GM writes a note and a table: opens the notes panel, creates a note, writes its body, then
// opens the tables panel, draws from the seeded weather table and builds a new loot table with
// one row. The world is seeded with the briefing note and the weather table.

/** The title the new note is created with. */
const NOTE_TITLE = "Synthetic Lore";

/** The text of the new note's body. */
const NOTE_BODY = "Synthetic lore text.";

/** The name the new table is created with. */
const TABLE_NAME = "Synthetic Loot";

/** The text of the new table's row. */
const ROW_TEXT = "Copper coin";

test.use({ walkServerKind: "seeded" });

test("rest-notes-tables", async ({ openWalk, walkServer }) => {
  await seedWorld(walkServer.url);
  const session = await openWalk("gm");
  const page = session.page;
  await enterWorldSteps(session, SEED_ACCOUNTS.gm, SEED_NAMES.world);

  const sheets = page.getByRole("dialog", { name: "Sheet", exact: true });
  const noteSheet = sheets.filter({ has: page.getByTestId("note-title") });
  const tableSheet = sheets.filter({ has: page.getByTestId("table-name") });

  // Notes. The create form needs a name before its button enables, so the title is typed first.
  const notesPanel = page.getByTestId("notes-panel");
  const notesDeps = (await notesPanel.isVisible()) ? [] : ["open-notes"];
  await openPanelSteps(session, "notes:panel", "open-notes", notesPanel);
  const noteName = page.getByTestId("notes-name");
  await session.step(
    "type-note-title",
    (io) => io.typeInto(noteName, NOTE_TITLE),
    async () => {
      await expect(noteName).toHaveValue(NOTE_TITLE);
      await expect(page.getByTestId("notes-create")).toBeEnabled();
    },
    { dependsOn: notesDeps },
  );
  await session.step(
    "create-note",
    (io) => io.tap(page.getByTestId("notes-create")),
    async () => {
      await expect(notesPanel.getByTestId("note-open").filter({ hasText: NOTE_TITLE })).toBeVisible();
      await expect(noteSheet.filter({ has: page.locator("h2.panel-title", { hasText: NOTE_TITLE }) })).toBeVisible();
    },
    { dependsOn: ["type-note-title"] },
  );
  await session.step(
    "edit-note-body",
    (io) => io.tap(noteSheet.getByTestId("note-edit")),
    noteSheet.getByTestId("note-source"),
    { dependsOn: ["create-note"] },
  );
  const source = noteSheet.getByTestId("note-source");
  await session.step(
    "type-note-body",
    (io) => io.typeInto(source, NOTE_BODY),
    async () => {
      await expect(source).toHaveValue(NOTE_BODY);
    },
    { dependsOn: ["edit-note-body"] },
  );
  session.note("format-bold: no such control; the note editor is a plain markdown textarea with no formatting toolbar, so the step is left out");
  await session.step(
    "save-note-body",
    (io) => io.tap(noteSheet.getByTestId("note-save")),
    async () => {
      await expect(noteSheet.getByTestId("note-body").getByText(NOTE_BODY)).toBeVisible();
    },
    { dependsOn: ["type-note-body"] },
  );
  session.note("create-folder: no such control; the notes panel has no folders, a note nests under another note only");
  session.note("move-note-to-folder: no such control; no folder exists in the notes panel, so there is nothing to drag a note into");

  // Tables.
  const tablesPanel = page.getByTestId("tables-panel");
  const tablesDeps = (await tablesPanel.isVisible()) ? [] : ["open-tables"];
  await openPanelSteps(session, "tables:panel", "open-tables", tablesPanel);
  const weatherOpen = tablesPanel.getByTestId("table-row").filter({ hasText: SEED_NAMES.table }).getByTestId("table-open");
  await session.step(
    "open-weather-table",
    (io) => io.tap(weatherOpen),
    async () => {
      await expect(tableSheet.filter({ has: page.locator("h2.panel-title", { hasText: SEED_NAMES.table }) })).toBeVisible();
    },
    { dependsOn: tablesDeps },
  );

  const chatPanel = page.locator('[data-tour="chat.panel"]');
  const chatDeps = (await chatPanel.isVisible()) ? [] : ["open-chat"];
  await openPanelSteps(session, "chat:panel", "open-chat", chatPanel);
  const weatherSheet = tableSheet.filter({ has: page.locator("h2.panel-title", { hasText: SEED_NAMES.table }) });
  await session.step(
    "draw-from-table",
    (io) => io.tap(weatherSheet.getByTestId("table-draw")),
    chatPanel.locator('[data-tour="chat.messages"]').getByText(/Clear|Rain|Fog|Wind/).first(),
    { dependsOn: ["open-weather-table", ...chatDeps] },
  );

  // The create form needs a name before its button enables, so the name is typed first.
  // Chat is in front after the draw, so the tables panel is brought forward again.
  const tableName = page.getByTestId("tables-name");
  const tablesAgainDeps = await showPanelSteps(session, "tables:panel", "show-tables", tablesPanel);
  await session.step(
    "name-table",
    (io) => io.typeInto(tableName, TABLE_NAME),
    async () => {
      await expect(tableName).toHaveValue(TABLE_NAME);
      await expect(page.getByTestId("tables-create")).toBeEnabled();
    },
    { dependsOn: tablesAgainDeps },
  );
  await session.step(
    "create-table",
    (io) => io.tap(page.getByTestId("tables-create")),
    async () => {
      await expect(tablesPanel.getByTestId("table-open").filter({ hasText: TABLE_NAME })).toBeVisible();
      await expect(tableSheet.filter({ has: page.locator("h2.panel-title", { hasText: TABLE_NAME }) })).toBeVisible();
    },
    { dependsOn: ["name-table"] },
  );
  const lootSheet = tableSheet.filter({ has: page.locator("h2.panel-title", { hasText: TABLE_NAME }) });
  await session.step(
    "add-row",
    (io) => io.tap(lootSheet.getByTestId("table-add-row")),
    lootSheet.getByTestId("table-row"),
    { dependsOn: ["create-table"] },
  );
  const entryText = lootSheet.getByTestId("entry-text");
  // A new row holds no result entry; the entry's text field exists only after "Add result".
  await session.step(
    "add-row-entry",
    (io) => io.tap(lootSheet.getByTestId("row-add-entry")),
    entryText,
    { dependsOn: ["add-row"] },
  );
  // The textarea commits on change, when it loses focus; the sheet shows no sign of the commit.
  session.note("type-row-text: the sheet shows no visible sign that the row text was saved; the field only echoes the typed text");
  await session.step(
    "type-row-text",
    (io) => io.typeInto(entryText, ROW_TEXT),
    async () => {
      await expect(entryText).toHaveValue(ROW_TEXT);
    },
    { dependsOn: ["add-row-entry"] },
  );
  await session.step(
    "close-table-sheet",
    (io) => io.tap(lootSheet.locator("xpath=ancestor::*[contains(@class,'dv-groupview')][1]").locator(".sc-group-actions").getByRole("button", { name: "Close" })),
    async () => {
      await expect(lootSheet).toBeHidden();
    },
    { dependsOn: ["create-table"] },
  );
});
