// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Fader } from "./fader";
import { stubAudioContext, stubGain, type StubParam } from "./__fixtures__/stubContext";

/** A fader over a stub context, with its gain param.
 * @returns The context, the fader and the param.
 * @example
 * ```ts
 * setup().fader.level; // 1
 * ```
 */
function setup() {
  const ctx = stubAudioContext();
  const fader = new Fader(ctx, stubGain());
  return { ctx, fader, gain: fader.node.gain as StubParam };
}

describe("Fader", () => {
  it("moves in a straight line and turns round from the level it is at", () => {
    const { ctx, fader, gain } = setup();
    fader.fade(1, 4, 0);
    expect([0, 1, 4, 9].map((secs) => gain.at(secs))).toEqual([0, 0.25, 1, 1]);
    ctx.currentTime = 2;
    fader.fade(0, 1);
    expect([2, 2.5, 3].map((secs) => gain.at(secs))).toEqual([0.5, 0.25, 0]);
  });

  it("stands still while it is held and then takes the rest of its time", () => {
    const { ctx, fader, gain } = setup();
    fader.fade(0, 4);
    ctx.currentTime = 1;
    fader.hold();
    ctx.currentTime = 10;
    fader.hold();
    expect([fader.level, fader.leftSecs, gain.at(10)]).toEqual([0.75, 3, 0.75]);
    fader.release();
    expect([10, 11, 13].map((secs) => gain.at(secs))).toEqual([0.75, 0.5, 0]);
  });
});
