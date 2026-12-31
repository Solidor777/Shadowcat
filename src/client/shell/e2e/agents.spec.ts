import { test, expect, login, openPanel, openSettingsCategory } from "./fixtures";
import { connectAgent } from "../../core/src/e2e/tools/support";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

// A GM makes an agent key on the settings screen, a program uses it to back up an actor and rename
// it, and the GM sees the new name and the agent's mark on the roster, revokes the key, and restores
// the actor from its menu.
test("a GM's key lets a program work in the world until it is revoked", async ({ page, account }) => {
  await login(page, account.username, account.password);
  const worldName = `Agent World ${Date.now().toString(36)}`;
  await page.getByLabel("Name", { exact: true }).fill(worldName);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.getByTestId("launcher-trigger")).toBeVisible({ timeout: 30_000 });

  await openPanel(page, "asset-browser:panel");
  await page.getByTestId("asset-upload-input").setInputFiles({ name: "tok.png", mimeType: "image/png", buffer: PNG_1X1 });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);
  await openPanel(page, "actors:panel");
  const actors = page.locator(".actors");
  await actors.getByPlaceholder("Name", { exact: true }).fill("Lanternbearer");
  await actors.getByTestId("visual-pick").click();
  const pickDialog = page.getByTestId("asset-pick-dialog");
  await pickDialog.getByTestId("asset-tile").first().click();
  await pickDialog.getByTestId("pick-confirm").click();
  await actors.getByRole("button", { name: "Create actor" }).click();
  await expect(actors.getByRole("button", { name: "Lanternbearer", exact: true })).toBeVisible({ timeout: 15_000 });

  await openPanel(page, "settings:panel");
  await openSettingsCategory(page, "settings:panel", "agents");
  const keys = page.locator(".agent-keys");
  await keys.getByLabel("Name").fill("laptop");
  await keys.getByRole("button", { name: "Create" }).click();
  const key = await keys.getByTestId("agent-key").inputValue();
  const command = await keys.getByTestId("agent-command").inputValue();
  const door = /shadowcat "([^"]+)"/.exec(command)![1];

  const me = (await (await page.request.get("/api/me")).json()) as { id: string };
  const worlds = (await (await page.request.get("/api/worlds")).json()) as { id: string; name: string }[];
  const world = worlds.find((w) => w.name === worldName)!.id;
  // Read with the key made on the screen: a second key would be a second program on the roster, which
  // would keep the agent's mark there after this one is revoked.
  const program = await connectAgent({ baseUrl: new URL(page.url()).origin, fixture: { world } }, key);
  const listed = (await program.whole("document_list", { type: "actor" })).data as unknown as { documents: { id: string }[] };
  const actor = listed.documents[0].id;
  await program.close();

  // The call a program makes: one tool call to the world's door with the key.
  const call = (name: string, input: object) =>
    page.request.post(door, {
      headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } },
    });
  const rename = () =>
    call("intent", {
      ops: [
        { op: "update", doc_id: actor, changes: [{ path: "/name", old: "Lanternbearer", new: "Torchbearer" }] },
      ],
    });
  for (const run of [() => call("backup_create", { scope: { kind: "documents", ids: [actor] }, name: "By the agent" }), rename]) {
    const answer = await run();
    expect(answer.status()).toBe(200);
    expect(await answer.text()).not.toContain('"isError":true');
  }

  await openPanel(page, "actors:panel");
  await expect(actors.getByRole("button", { name: "Torchbearer", exact: true })).toBeVisible({ timeout: 15_000 });
  const mark = page.getByTestId(`presence-agent-${me.id}`);
  await expect(mark).toBeVisible();
  await openPanel(page, "settings:panel");

  await keys.getByRole("button", { name: "Revoke" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke" }).click();
  await expect(keys.getByText("No keys yet.")).toBeVisible();
  await expect(mark).toHaveCount(0);
  expect((await rename()).status()).toBe(401);

  await openPanel(page, "actors:panel");
  await actors.getByTestId("actor-row").click({ button: "right" });
  await page.getByTestId("context-menu-item-restore").click();
  // The row is found by its name: a backup of the whole server, made by another test sharing it,
  // lists the actor too.
  await page.locator(".backup-browser").getByRole("group", { name: "By the agent" }).click({ button: "right" });
  await page.getByTestId("context-menu-item-restore").click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await openPanel(page, "actors:panel");
  await expect(actors.getByRole("button", { name: "Lanternbearer", exact: true })).toBeVisible({ timeout: 15_000 });
});
