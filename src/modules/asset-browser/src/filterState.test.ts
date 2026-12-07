import { test, expect } from "vitest";
import { DEFAULT_FILTER, DEFAULT_SORT_DIRECTION, changesListing, countActiveFilters } from "./filterState";

test("starts with the modified sort, newest first", () => {
  expect(DEFAULT_FILTER.sort).toBe("modified");
  expect(DEFAULT_FILTER.sortDir).toBe("desc");
});

test("has a default direction for each sort", () => {
  expect(DEFAULT_SORT_DIRECTION).toEqual({ modified: "desc", name: "asc", size: "desc" });
});

test("counts a changed direction as an active filter", () => {
  expect(countActiveFilters({ ...DEFAULT_FILTER, sortDir: "asc" })).toBe(1);
});

test("counts nothing for the default filter", () => {
  expect(countActiveFilters(DEFAULT_FILTER)).toBe(0);
});

test("reports a changed direction in changesListing", () => {
  expect(changesListing(DEFAULT_FILTER, { ...DEFAULT_FILTER, sortDir: "asc" })).toBe(true);
});

test("reports no change for equal filters", () => {
  expect(changesListing(DEFAULT_FILTER, { ...DEFAULT_FILTER })).toBe(false);
});
