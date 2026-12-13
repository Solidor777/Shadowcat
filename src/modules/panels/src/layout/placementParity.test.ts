// @vitest-environment node
// Compile-time check; `pnpm -r typecheck` is what fails when the two shapes drift.
import { expect, it } from "vitest";
import type { DefaultPlacement } from "@shadowcat/core";
import type { ResolvedDefaultPlacement } from "./tree";

/** Flattens an intersection or `Omit` result into one object type so two structurally identical shapes compare equal. */
type Flat<T> = { [K in keyof T]: T[K] };

/** `true` when `A` and `B` are the identical type: mutual assignability alone would pass an optional field added to one side only. */
type Identical<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** A `DefaultPlacement` with its docked `startClosed` narrowed to the boolean form the controller resolves it to. */
type WithBooleanStartClosed<P> = P extends { kind: "docked" } ? Flat<Omit<P, "startClosed"> & { startClosed?: boolean }> : Flat<P>;

/** Fails to compile unless `ResolvedDefaultPlacement` is `DefaultPlacement` with only `startClosed` narrowed. */
const parity: Identical<ResolvedDefaultPlacement, WithBooleanStartClosed<DefaultPlacement>> = true;

it("keeps ResolvedDefaultPlacement in step with DefaultPlacement", () => {
  expect(parity).toBe(true);
});
