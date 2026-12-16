import { test, expect, mainButton, login, createAccount, openPanel, DUAL_SESSION_TIMEOUT_MS } from "./fixtures";
import { buildSilentWav } from "../e2e-support/wav";
import { latchAttributeMax } from "./attribute-latch";
import { pickDropdown } from "./dropdown-support";

/** The short silent WAV the upload tests use: PCM16, mono, 8kHz, about 0.2s — small enough to keep
 * the upload fast, long enough for `symphonia`'s WAV decoder to report a non-zero `duration_ms`, which
 * the server's own track-end sweep (`audio::transport::plan_advance`) needs to decide when a track
 * has ended. */
const SHORT_WAV = buildSilentWav({ seconds: 0.2, sampleRate: 8000, channels: 1 });

// Dual-session (GM + player), same rationale `combat-tracker.spec.ts`/`tables.spec.ts` state for
// their own dual-session assertions: the server is the sole authority for what each recipient's
// client ever renders, so a single-session spec cannot prove the player-side gate.
test("audio: GM uploads a track, creates a playlist, plays it, and a player sees no transport controls", async ({
  page,
  browser,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);

  const playerName = `player-${test.info().workerIndex}-${Date.now().toString(36)}`;
  const playerPassword = "pw-player-e2e";
  const worldName = `Audio World ${Date.now().toString(36)}`;

  const gm = page;
  await login(gm, account.username, account.password);
  await gm.getByLabel("New world name").fill(worldName);
  await gm.getByRole("button", { name: "Create world" }).click();
  await expect(gm.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await openPanel(gm, "settings:panel");
  await createAccount(gm, playerName, playerPassword);
  await pickDropdown(gm.getByLabel(/^Role(: .*)?$/), { label: "player" });
  await mainButton(gm, "Create invite").click();
  const code = await gm.getByLabel("Code", { exact: true }).inputValue();
  expect(code.length).toBeGreaterThan(0);

  const playerCtx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const player = await playerCtx.newPage();

  try {
    await login(player, playerName, playerPassword);
    await player.getByLabel("Invite code").fill(code);
    await player.getByRole("button", { name: "Join with an invite code" }).click();
    await expect(player.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

    await gm.getByRole("button", { name: /leave world/i }).click();
    await gm.getByRole("button", { name: new RegExp(worldName) }).click();
    await expect(gm.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

    // Upload the test track via the asset browser.
    await openPanel(gm, "asset-browser:panel");
    await gm
      .getByTestId("asset-upload-input")
      .setInputFiles({ name: "tone.wav", mimeType: "audio/wav", buffer: SHORT_WAV });
    const tile = gm.getByTestId("asset-tile");
    await expect(tile).toHaveCount(1);

    // Both sides open the Audio panel.
    await openPanel(gm, "audio:panel");
    await openPanel(player, "audio:panel");

    // GM unlocks its own device audio (per-tab gesture the shell requires before the first
    // `AudioContext.resume()` — see `StatusBar`'s `audio-unlock` control).
    await gm.getByTestId("audio-unlock").click();

    // Create a playlist and add the uploaded track. `PlaylistSheet`'s add-track opens the
    // asset-pick overlay scoped to `kind: "audio"` FIRST — a track row always carries a
    // non-empty asset id (`PlaylistEngine::validate` rejects an unassigned track), so picking
    // precedes the row — and the just-uploaded tile is the world's only audio asset, hence the
    // sole pick candidate.
    await gm.getByTestId("playlists-name").fill("Tavern Loop");
    await gm.getByTestId("playlists-create").click();
    // The just-created playlist's sheet floats to the front (its chrome's accessible name is
    // `<playlist name> — floating window. …`, so a substring name match on the playlist name).
    const sheet = gm.getByRole("dialog", { name: "Tavern Loop" });
    await expect(sheet).toBeVisible({ timeout: 15_000 });
    await expect(sheet.getByTestId("playlist-name")).toHaveValue("Tavern Loop");
    await sheet.getByTestId("playlist-add-track").click();
    const pickDialog = gm.getByTestId("asset-pick-dialog");
    await expect(pickDialog).toBeVisible({ timeout: 15_000 });
    await pickDialog.getByTestId("asset-tile").click();
    await gm.getByTestId("pick-confirm").click();
    await expect(sheet.getByTestId("track-row")).toHaveCount(1);
    // The 0.2s track would move on (and, in a one-track sequential playlist, restart) at once
    // when the sheet's Loop is off, so the track loops and stays one live entry until the GM acts.
    await sheet.getByTestId("track-loop").check();
    // The sheet floats over the panel's list, so it is closed to reach the Play button below.
    await sheet.getByRole("button", { name: "Close" }).click();
    await expect(sheet).toHaveCount(0);

    // Play it from the panel's playlists list — the list is search-first (the ActorsPanel
    // live-search shape), so the row appears only once the search names it.
    await gm.getByTestId("playlists-search").fill("Tavern");
    await expect(gm.getByTestId("playlist-row")).toHaveCount(1);
    await gm.getByTestId("playlist-play").click();

    // GM sees exactly one live entry; the player's own panel reflects the SAME server-derived
    // `audio-state` singleton, so its `data-audio-playing` count agrees without the player
    // performing any action.
    await expect(gm.getByTestId("audio-panel")).toHaveAttribute("data-audio-playing", "1", { timeout: 15_000 });
    await expect(player.getByTestId("audio-panel")).toHaveAttribute("data-audio-playing", "1", { timeout: 15_000 });

    // The player sees the now-playing row but no transport controls: gated on `ctx.role ===
    // "gm"` in `AudioPanel.svelte`.
    await expect(player.getByTestId("playing-row")).toHaveCount(1);
    await expect(player.getByTestId("playing-pause")).toHaveCount(0);
    await expect(player.getByTestId("playing-stop")).toHaveCount(0);

    // GM pauses; both sides drop to 0.
    await gm.getByTestId("playing-pause").click();
    await expect(gm.getByTestId("audio-panel")).toHaveAttribute("data-audio-playing", "0", { timeout: 15_000 });
    await expect(player.getByTestId("audio-panel")).toHaveAttribute("data-audio-playing", "0", { timeout: 15_000 });
  } finally {
    await playerCtx.close();
  }
});

// A soundboard playlist: its Play all button starts every sound at once, and a single sound plays
// once then leaves. The silent track
// lasts about 0.2s and is not looped, so each entry leaves `audio-state` on its own a few seconds
// after its end (the server keeps a play-once sound listed that long): the live count is latched (`latchAttributeMax`) rather than polled, since a poll can straddle the
// whole window and read 0 both times.
test("audio: a soundboard starts every sound at once with Play all and a single sound plays once then leaves", async ({
  page,
  account,
}) => {
  test.setTimeout(DUAL_SESSION_TIMEOUT_MS);
  const worldName = `Audio Modes ${Date.now().toString(36)}`;

  await login(page, account.username, account.password);
  await page.getByLabel("New world name").fill(worldName);
  await page.getByRole("button", { name: "Create world" }).click();
  await expect(page.locator(".stage-host")).toHaveAttribute("data-render-ready", "true", { timeout: 30_000 });

  await openPanel(page, "asset-browser:panel");
  await page.getByTestId("asset-upload-input").setInputFiles({ name: "tone.wav", mimeType: "audio/wav", buffer: SHORT_WAV });
  await expect(page.getByTestId("asset-tile")).toHaveCount(1);

  await openPanel(page, "audio:panel");
  await page.getByTestId("audio-unlock").click();
  await page.getByTestId("playlists-name").fill("Layers");
  await page.getByTestId("playlists-create").click();
  const sheet = page.getByRole("dialog", { name: "Layers" });
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  for (const n of [1, 2]) {
    await sheet.getByTestId("playlist-add-track").click();
    const pickDialog = page.getByTestId("asset-pick-dialog");
    await expect(pickDialog).toBeVisible({ timeout: 15_000 });
    await pickDialog.getByTestId("asset-tile").click();
    await page.getByTestId("pick-confirm").click();
    await expect(sheet.getByTestId("track-row")).toHaveCount(n);
  }

  const panel = page.getByTestId("audio-panel");
  await pickDropdown(sheet.getByTestId("playlist-mode"), "soundboard");
  await page.getByTestId("playlists-search").fill("Layers");
  await expect(page.getByTestId("playlist-row")).toHaveCount(1);
  const layers = await latchAttributeMax(panel, "data-audio-playing");
  await page.getByTestId("playlist-play-all").click();
  await expect.poll(() => layers.max(), { timeout: 15_000 }).toBe(2);
  await expect(panel).toHaveAttribute("data-audio-playing", "0", { timeout: 15_000 });

  await expect(sheet.getByTestId("track-trigger")).toHaveCount(2);
  const shot = await latchAttributeMax(panel, "data-audio-playing");
  await sheet.getByTestId("track-trigger").first().click();
  await expect.poll(() => shot.max(), { timeout: 15_000 }).toBe(1);
  await expect(panel).toHaveAttribute("data-audio-playing", "0", { timeout: 15_000 });
});
