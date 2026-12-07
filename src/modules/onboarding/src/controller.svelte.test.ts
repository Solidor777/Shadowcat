import { describe, expect, it } from "vitest";
import { TourController } from "./controller.svelte";
import { TourProgress } from "./progress";
import { makeController, memorySettings, mountedAnchors, threeStepTour, tour } from "./__fixtures__/harness";

describe("TourController.evaluate", () => {
  it("offers the first eligible tour", async () => {
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"] });
    await controller.evaluate();
    expect(controller.offer?.id).toBe("example.intro");
  });

  it("offers nothing before the host attaches an environment", async () => {
    const controller = new TourController({
      progress: new TourProgress(memorySettings(), () => {}),
      serverEnabled: async () => true,
    });
    await controller.evaluate();
    expect(controller.offer).toBeNull();
  });

  it("offers nothing when the server disallows tours", async () => {
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"], serverEnabled: false });
    await controller.evaluate();
    expect(controller.offer).toBeNull();
  });

  it("offers nothing after Turn off tours was chosen in an earlier session", async () => {
    const settings = memorySettings({ disabled: true });
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"], settings });
    await controller.evaluate();
    expect(controller.offer).toBeNull();
  });

  it("makes at most one offer per session", async () => {
    const tours = [tour({ id: "example.one" }), tour({ id: "example.two" })];
    const { controller } = makeController({ tours, mounted: ["example.a"] });
    await controller.evaluate();
    controller.dismissOffer();
    await controller.evaluate();
    expect(controller.offer).toBeNull();
  });

  it("does not offer a tour that is already finished at its current version", async () => {
    const settings = memorySettings({ "g:example.intro": 1 });
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"], settings });
    await controller.evaluate();
    expect(controller.offer).toBeNull();
  });
});

describe("TourController answers to the offer", () => {
  it("Not now closes the offer and records the tour as done, so a later session does not offer it again", async () => {
    const first = makeController({ tours: [tour()], mounted: ["example.a"] });
    await first.controller.evaluate();
    first.controller.dismissOffer();
    expect(first.controller.offer).toBeNull();
    expect(first.settings.writes).toEqual([{ "g:example.intro": 1 }]);

    const nextSession = makeController({
      tours: [tour()],
      mounted: ["example.a"],
      settings: memorySettings({ "g:example.intro": 1 }),
    });
    await nextSession.controller.evaluate();
    expect(nextSession.controller.offer).toBeNull();
  });

  it("Turn off tours records the switch, marks every registered tour done, and closes the offer", async () => {
    const tours = [tour(), tour({ id: "example.gm-only", audience: "gm" }), tour({ id: "example.world", scope: "world", version: 3 })];
    const { controller, settings } = makeController({
      tours,
      mounted: ["example.a"],
      viewer: { world: "w1", role: "player", serverRole: "user" },
    });
    await controller.evaluate();
    controller.disableForever();
    expect(controller.offer).toBeNull();
    expect(settings.slice).toEqual({
      disabled: true,
      "g:example.intro": 1,
      "g:example.gm-only": 1,
      "w:w1:example.world": 3,
    });
  });

  it("Not now opens no instructions card", async () => {
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"] });
    await controller.evaluate();
    controller.dismissOffer();
    expect(controller.howTo).toBe(false);
  });

  it("Turn off tours opens no instructions card", async () => {
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"] });
    await controller.evaluate();
    controller.disableForever();
    expect(controller.howTo).toBe(false);
  });

  it("the end of a started tour queues the how-to-reach-tours instructions until acknowledged", async () => {
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"] });
    await controller.evaluate();
    controller.startOffer();
    expect(controller.howTo).toBe(false);
    controller.end();
    expect(controller.howTo).toBe(true);
    controller.acknowledgeHowTo();
    expect(controller.howTo).toBe(false);
  });

  it("starting a tour from the replay list does not queue the instructions", () => {
    const { controller } = makeController({ tours: [], mounted: ["example.a"] });
    controller.start(tour());
    expect(controller.howTo).toBe(false);
  });

  it("Start closes the offer and shows the first step", async () => {
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"] });
    await controller.evaluate();
    controller.startOffer();
    expect(controller.offer).toBeNull();
    expect(controller.active?.stepIndex).toBe(0);
  });
});

describe("TourController stepping", () => {
  it("skips steps whose target is not mounted, forward and back", () => {
    const { controller } = makeController({ tours: [], mounted: ["example.a", "example.c"] });
    expect(controller.start(threeStepTour())).toBe(true);
    expect(controller.active?.stepIndex).toBe(0);
    controller.next();
    expect(controller.active?.stepIndex).toBe(2);
    expect(controller.active?.shown).toEqual([0, 2]);
    controller.back();
    expect(controller.active?.stepIndex).toBe(0);
  });

  it("starts at the first step that can be shown", () => {
    const { controller } = makeController({ tours: [], mounted: ["example.b"] });
    controller.start(threeStepTour());
    expect(controller.active?.stepIndex).toBe(1);
  });

  it("refuses to start a tour with no step to show", () => {
    const { controller } = makeController({ tours: [], mounted: [] });
    expect(controller.start(threeStepTour())).toBe(false);
    expect(controller.active).toBeNull();
  });

  it("stays on the first step when Back is pressed there", () => {
    const { controller } = makeController({ tours: [], mounted: ["example.a", "example.b", "example.c"] });
    controller.start(threeStepTour());
    controller.back();
    expect(controller.active?.stepIndex).toBe(0);
  });

  it("ends and records the tour when Next is pressed on the last step", () => {
    const { controller, settings } = makeController({ tours: [], mounted: ["example.a"] });
    controller.start(tour({ version: 4 }));
    controller.next();
    expect(controller.active).toBeNull();
    expect(settings.writes).toEqual([{ "g:example.intro": 4 }]);
  });

  it("records a skipped tour the same as a finished one", () => {
    const { controller, settings } = makeController({ tours: [], mounted: ["example.a", "example.b"] });
    controller.start(threeStepTour());
    controller.end();
    expect(settings.writes).toEqual([{ "g:example.intro": 1 }]);
  });

  it("records a world-scoped tour under the viewer's world", () => {
    const { controller, settings } = makeController({ tours: [], mounted: ["example.a"] });
    controller.start(tour({ scope: "world" }));
    controller.end();
    expect(settings.writes).toEqual([{ "w:w1:example.intro": 1 }]);
  });
});

describe("TourController reveal", () => {
  it("brings a step's anchor on screen before counting and showing it", () => {
    const mounted: string[] = [];
    const revealed: string[] = [];
    const { controller } = makeController({
      tours: [],
      mounted,
      reveal: (target) => {
        revealed.push(target);
        mounted.push(target);
      },
    });
    expect(controller.start(threeStepTour())).toBe(true);
    expect(controller.active?.shown).toEqual([0, 1, 2]);
    expect(revealed).toContain("example.a");
    expect(revealed[revealed.length - 1]).toBe("example.a");
  });

  it("does not reveal an anchor that is already on screen", () => {
    const revealed: string[] = [];
    const { controller } = makeController({ tours: [], mounted: ["example.a"], reveal: (target) => revealed.push(target) });
    controller.start(tour());
    expect(revealed).toEqual(["example.a"]);
  });

  it("refuses a tour whose anchor stays off screen after the reveal", () => {
    const { controller } = makeController({ tours: [], mounted: [], reveal: () => {} });
    expect(controller.start(tour())).toBe(false);
    expect(controller.active).toBeNull();
  });

  it("never reveals while deciding an automatic offer", async () => {
    const revealed: string[] = [];
    const { controller } = makeController({ tours: [tour()], mounted: [], reveal: (target) => revealed.push(target) });
    await controller.evaluate();
    expect(revealed).toEqual([]);
  });
});

describe("TourController across sessions", () => {
  it("a second session over the same stored state does not offer a finished tour", async () => {
    const settings = memorySettings();
    const first = makeController({ tours: [tour()], mounted: ["example.a"], settings });
    await first.controller.evaluate();
    first.controller.startOffer();
    first.controller.end();

    const second = makeController({ tours: [tour()], mounted: ["example.a"], settings });
    await second.controller.evaluate();
    expect(second.controller.offer).toBeNull();
  });

  it("a bumped version is offered again to a user who finished the old one", async () => {
    const settings = memorySettings();
    const first = makeController({ tours: [tour({ version: 1 })], mounted: ["example.a"], settings });
    await first.controller.evaluate();
    first.controller.startOffer();
    first.controller.end();

    const second = makeController({ tours: [tour({ version: 2 })], mounted: ["example.a"], settings });
    await second.controller.evaluate();
    expect(second.controller.offer?.version).toBe(2);
  });
});

describe("TourController.busy", () => {
  it("is false until an environment is attached", () => {
    const controller = new TourController({
      progress: new TourProgress(memorySettings(), () => {}),
      serverEnabled: async () => true,
    });
    expect(controller.busy()).toBe(false);
  });

  it("is true from attach until the first decision, then follows the offer and the running tour", async () => {
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"] });
    expect(controller.busy()).toBe(true);
    await controller.evaluate();
    expect(controller.offer).not.toBeNull();
    expect(controller.busy()).toBe(true);
    controller.startOffer();
    expect(controller.busy()).toBe(true);
    controller.end();
    // The instructions card is the next first-run card, so the engine still holds the screen.
    expect(controller.busy()).toBe(true);
    controller.acknowledgeHowTo();
    expect(controller.busy()).toBe(false);
  });

  it("shows the instructions in place of the offer when Take the tour finds nothing to show", async () => {
    const mounted = ["example.a"];
    const { controller } = makeController({ tours: [tour()], mounted });
    await controller.evaluate();
    mounted.length = 0;
    controller.startOffer();
    expect(controller.offer).toBeNull();
    expect(controller.howTo).toBe(true);
    expect(controller.active).toBeNull();
  });

  it("is false once Not now answers the offer", async () => {
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"] });
    await controller.evaluate();
    controller.dismissOffer();
    expect(controller.busy()).toBe(false);
  });

  it("is false once the decision finds nothing to offer", async () => {
    const { controller } = makeController({ tours: [], mounted: [] });
    await controller.evaluate();
    expect(controller.busy()).toBe(false);
  });

  it("is false when the server disallows tours", async () => {
    const { controller } = makeController({ tours: [tour()], mounted: ["example.a"], serverEnabled: false });
    await controller.evaluate();
    expect(controller.busy()).toBe(false);
  });

  it("is false after a tour that started while the server switch was being read has ended", async () => {
    let release: () => void = () => {};
    const gate = new Promise<boolean>((resolve) => (release = () => resolve(true)));
    const controller = new TourController({ progress: new TourProgress(memorySettings(), () => {}), serverEnabled: () => gate });
    controller.attach({ tours: () => [tour()], viewer: () => ({ world: "w1", role: "gm", serverRole: "user" }), resolve: mountedAnchors(["example.a"]), reveal: () => {} });
    const pending = controller.evaluate();
    controller.start(tour());
    release();
    await pending;
    controller.end();
    controller.acknowledgeHowTo();
    expect(controller.busy()).toBe(false);
  });

  it("is false once a tour started before the first decision has ended", () => {
    const { controller } = makeController({ tours: [], mounted: ["example.a"] });
    controller.start(tour());
    controller.end();
    expect(controller.busy()).toBe(false);
  });

  it("is true while the instructions card is up after a started tour ends, and false once it is acknowledged", async () => {
    const ended = makeController({ tours: [tour()], mounted: ["example.a"] });
    await ended.controller.evaluate();
    ended.controller.startOffer();
    ended.controller.end();
    expect(ended.controller.busy()).toBe(true);
    ended.controller.acknowledgeHowTo();
    expect(ended.controller.busy()).toBe(false);
  });

  it("is false right after Turn off tours", async () => {
    const off = makeController({ tours: [tour()], mounted: ["example.a"] });
    await off.controller.evaluate();
    off.controller.disableForever();
    expect(off.controller.busy()).toBe(false);
  });

  it("is false once Not now answers before the first decision", () => {
    const later = makeController({ tours: [tour()], mounted: ["example.a"] });
    later.controller.dismissOffer();
    expect(later.controller.busy()).toBe(false);
  });
});
