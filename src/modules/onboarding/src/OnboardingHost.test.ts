import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/svelte";
import { ContributionRegistry, TOUR_CONTRACT, type TourMeta } from "@shadowcat/core";
import { ToursBridge } from "@shadowcat/ui-kit";
import { setAppContextForTest } from "@shadowcat/ui-kit/test";
import OnboardingHost from "./OnboardingHost.svelte";
import { TourController } from "./controller.svelte";
import { TourProgress } from "./progress";
import { memorySettings, tour, type MemorySettings } from "./__fixtures__/harness";
import { mountAnchor } from "./__fixtures__/dom";

/** Stubs `fetch` so `GET /api/config` answers with the given switch.
 * @param enabled The `onboarding_enabled` value to report.
 * @example
 * ```ts
 * serverReports(true);
 * ```
 */
function serverReports(enabled: boolean): void {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ onboarding_enabled: enabled })));
}

beforeEach(() => serverReports(true));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

/** Mounts the host the way a session does: a fresh controller over `settings`, tours in a real
 * registry, anchors in the document.
 * @param tours The tours to contribute.
 * @param settings The account settings; share one across calls to model a second session.
 * @param tourSeam The app context's tour-activity seam.
 * @returns The render result.
 * @example
 * ```ts
 * const view = session([tour()], memorySettings());
 * ```
 */
function session(tours: TourMeta[], settings: MemorySettings, tourSeam: ToursBridge = new ToursBridge()) {
  const contributions = new ContributionRegistry();
  tours.forEach((t) => contributions.contribute({ id: `tour:${t.id}`, contract: TOUR_CONTRACT, component: null, tour: t }));
  const controller = new TourController({
    progress: new TourProgress(settings, () => {}),
    serverEnabled: async () => (await fetch("/api/config").then((r) => r.json())).onboarding_enabled !== false,
  });
  const view = render(OnboardingHost, { props: { controller }, context: setAppContextForTest({ contributions, role: "gm", tours: tourSeam }) });
  return { view, controller, contributions };
}

describe("OnboardingHost", () => {
  it("offers a tour to a fresh user, runs it, and does not offer it to the next session", async () => {
    mountAnchor("example.a");
    const settings = memorySettings();
    const first = session([tour()], settings);
    await waitFor(() => expect(first.view.getByTestId("tour-offer")).toBeTruthy());

    await fireEvent.click(first.view.getByTestId("tour-offer-start"));
    expect(first.view.queryByTestId("tour-offer")).toBeNull();
    await fireEvent.click(first.view.getByTestId("tour-next"));
    expect(first.view.queryByTestId("tour-overlay")).toBeNull();
    expect(settings.slice).toEqual({ "g:example.intro": 1 });
    first.view.unmount();

    const second = session([tour()], settings);
    await second.controller.evaluate();
    expect(second.view.queryByTestId("tour-offer")).toBeNull();
  });

  it("Turn off tours persists across sessions", async () => {
    mountAnchor("example.a");
    const settings = memorySettings();
    const first = session([tour()], settings);
    await waitFor(() => expect(first.view.getByTestId("tour-offer")).toBeTruthy());
    await fireEvent.click(first.view.getByTestId("tour-offer-never"));
    expect(first.view.queryByTestId("tour-offer")).toBeNull();
    first.view.unmount();

    const second = session([tour()], settings);
    await second.controller.evaluate();
    expect(second.view.queryByTestId("tour-offer")).toBeNull();
    expect(settings.slice).toEqual({ disabled: true, "g:example.intro": 1 });
  });

  it("Not now hides the toast and the tour is not offered again in a later session", async () => {
    mountAnchor("example.a");
    const settings = memorySettings();
    const first = session([tour()], settings);
    await waitFor(() => expect(first.view.getByTestId("tour-offer")).toBeTruthy());
    await fireEvent.click(first.view.getByTestId("tour-offer-later"));
    expect(first.view.queryByTestId("tour-offer")).toBeNull();
    expect(settings.writes).toEqual([{ "g:example.intro": 1 }]);
    first.view.unmount();

    const second = session([tour()], settings);
    await second.controller.evaluate();
    expect(second.view.queryByTestId("tour-offer")).toBeNull();
  });

  it("Turn off tours ends in the instructions for reaching tours later, which Got it closes", async () => {
    mountAnchor("example.a");
    const { view } = session([tour()], memorySettings());
    await waitFor(() => expect(view.getByTestId("tour-offer")).toBeTruthy());
    await fireEvent.click(view.getByTestId("tour-offer-never"));
    expect(view.getByTestId("tour-hint").textContent).toContain("onboarding.hint.message");
    await fireEvent.click(view.getByTestId("tour-hint-dismiss"));
    expect(view.queryByTestId("tour-hint")).toBeNull();
  });

  it("Not now shows no second card", async () => {
    mountAnchor("example.a");
    const { view } = session([tour()], memorySettings());
    await waitFor(() => expect(view.getByTestId("tour-offer")).toBeTruthy());
    await fireEvent.click(view.getByTestId("tour-offer-later"));
    expect(view.queryByTestId("tour-offer")).toBeNull();
    expect(view.queryByTestId("tour-hint")).toBeNull();
  });

  it("after Take the tour the instructions wait until the tour has ended", async () => {
    mountAnchor("example.a");
    const { view } = session([tour()], memorySettings());
    await waitFor(() => expect(view.getByTestId("tour-offer")).toBeTruthy());
    await fireEvent.click(view.getByTestId("tour-offer-start"));
    expect(view.queryByTestId("tour-hint")).toBeNull();
    await fireEvent.click(view.getByTestId("tour-next"));
    expect(view.getByTestId("tour-hint")).toBeTruthy();
  });

  it("offers nothing when the server switch is off", async () => {
    serverReports(false);
    mountAnchor("example.a");
    const { view, controller } = session([tour()], memorySettings());
    await controller.evaluate();
    expect(view.queryByTestId("tour-offer")).toBeNull();
  });

  it("offers a tour contributed after mount", async () => {
    mountAnchor("example.a");
    const { view, contributions, controller } = session([], memorySettings());
    await controller.evaluate();
    expect(view.queryByTestId("tour-offer")).toBeNull();
    contributions.contribute({ id: "tour:late", contract: TOUR_CONTRACT, component: null, tour: tour() });
    await waitFor(() => expect(view.getByTestId("tour-offer")).toBeTruthy());
  });

  it("offers nothing when no step target is on screen", async () => {
    const { view, controller } = session([tour()], memorySettings());
    await controller.evaluate();
    expect(view.queryByTestId("tour-offer")).toBeNull();
  });
});

describe("OnboardingHost reports tour activity to the app context", () => {
  it("is busy while the offer or the tour is up and idle after the tour ends", async () => {
    mountAnchor("example.a");
    const seam = new ToursBridge();
    const first = session([tour()], memorySettings(), seam);
    await waitFor(() => expect(first.view.getByTestId("tour-offer")).toBeTruthy());
    expect(seam.busy()).toBe(true);
    await fireEvent.click(first.view.getByTestId("tour-offer-start"));
    expect(seam.busy()).toBe(true);
    await fireEvent.click(first.view.getByTestId("tour-next"));
    // The instructions card follows the tour; the engine is idle once it is dismissed.
    await waitFor(() => expect(first.view.getByTestId("tour-hint")).toBeTruthy());
    expect(seam.busy()).toBe(true);
    await fireEvent.click(first.view.getByTestId("tour-hint-dismiss"));
    await waitFor(() => expect(seam.busy()).toBe(false));
  });

  it("is idle once the host is torn down while the offer is up", async () => {
    mountAnchor("example.a");
    const seam = new ToursBridge();
    const first = session([tour()], memorySettings(), seam);
    await waitFor(() => expect(first.view.getByTestId("tour-offer")).toBeTruthy());
    expect(seam.busy()).toBe(true);
    first.view.unmount();
    expect(seam.busy()).toBe(false);
  });

  it("is idle when the user answers Not now", async () => {
    mountAnchor("example.a");
    const seam = new ToursBridge();
    const first = session([tour()], memorySettings(), seam);
    await waitFor(() => expect(first.view.getByTestId("tour-offer")).toBeTruthy());
    await fireEvent.click(first.view.getByTestId("tour-offer-later"));
    await waitFor(() => expect(seam.busy()).toBe(false));
  });
});
