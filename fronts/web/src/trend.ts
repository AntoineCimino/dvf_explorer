/** Where the years of a trend are drawn. No drawing here, so that it is tested without a browser. */

/** Horizontal place of each year between `start` and `end`. A missing year leaves its place empty: the years on both sides are not drawn as neighbours. */
export function yearPositions(years: number[], start: number, end: number): number[] {
  const [first, last] = [years[0], years[years.length - 1]];
  return years.map((year) => last === first ? (start + end) / 2 : start + (year - first) / (last - first) * (end - start));
}

/** The labels that are kept: from the latest year backwards, each one only where it has `room`. */
export function spacedLabels(positions: number[], room: number): Set<number> {
  const kept = new Set<number>();
  let next = Infinity;
  for (let index = positions.length - 1; index >= 0; index -= 1) {
    if (next - positions[index] < room) continue;
    kept.add(index);
    next = positions[index];
  }
  return kept;
}

/** Years that follow each other and have a value, as runs of indexes. A line joins the years of a run, never two years around a missing one: nobody measured that trend. */
export function yearRuns(years: number[], hasValue: (index: number) => boolean): number[][] {
  const runs: number[][] = [];
  years.forEach((year, index) => {
    if (!hasValue(index)) return;
    const run = runs[runs.length - 1];
    if (run && years[run[run.length - 1]] === year - 1) run.push(index);
    else runs.push([index]);
  });
  return runs;
}
