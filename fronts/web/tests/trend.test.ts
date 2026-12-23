import assert from "node:assert/strict";
import test from "node:test";
import { spacedLabels, yearPositions, yearRuns } from "../src/trend.ts";

test("a year is drawn at its place on the axis, a missing year leaves a gap", () => {
  assert.deepEqual(yearPositions([2014, 2015, 2016], 0, 100), [0, 50, 100]);
  // 2015 and 2016 are not published for this commune: 2017 is not drawn next to 2014.
  assert.deepEqual(yearPositions([2014, 2017, 2018], 0, 100), [0, 75, 100]);
  assert.deepEqual(yearPositions([2024], 40, 100), [70], "a single year is drawn in the middle");
});

test("labels are thinned from the latest year, which is always kept", () => {
  const close = yearPositions([2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026], 30, 330); // 25 px apart
  assert.deepEqual([...spacedLabels(close, 60)].sort((a, b) => a - b), [0, 3, 6, 9, 12]);
  assert.deepEqual([...spacedLabels(yearPositions([2024, 2025, 2026], 44, 844), 60)].sort((a, b) => a - b), [0, 1, 2], "room for every year");
  // Years apart from each other are judged on their real distance, not on their rank.
  assert.deepEqual([...spacedLabels(yearPositions([2014, 2015, 2026], 0, 600), 60)].sort((a, b) => a - b), [1, 2]);
  assert.deepEqual([...spacedLabels([70], 60)], [0]);
});

test("a line joins years that follow each other, never two years around a missing one", () => {
  const every = () => true;
  assert.deepEqual(yearRuns([2014, 2015, 2016], every), [[0, 1, 2]]);
  assert.deepEqual(yearRuns([2014, 2015, 2018, 2019, 2022], every), [[0, 1], [2, 3], [4]]);
  // A year published without a median price breaks the line as a missing year does.
  assert.deepEqual(yearRuns([2014, 2015, 2016, 2017], (index) => index !== 1), [[0], [2, 3]]);
  assert.deepEqual(yearRuns([2014, 2015], () => false), []);
});
