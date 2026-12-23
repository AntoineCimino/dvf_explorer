import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const source = (name: string) => fs.readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8");
const css = source("styles.css");

/** The colours declared in one block of the stylesheet. */
function colours(block: string) {
  return Object.fromEntries([...block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/g)].map(([, name, value]) => [name, value]));
}
const block = (start: string) => {
  const from = css.indexOf(start);
  assert.ok(from >= 0, start);
  return css.slice(from, css.indexOf("}", from));
};
const light = colours(block(":root {"));
const dark = colours(block(':root[data-theme="dark"] {'));
const darkByDevice = colours(block(':root:not([data-theme="light"]) {'));

const channel = (value: number) => (value /= 255) <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const luminance = (hex: string) => [1, 3, 5].map((at) => channel(parseInt(hex.slice(at, at + 2), 16)))
  .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
function contrast(one: string, other: string) {
  const [high, low] = [luminance(one), luminance(other)].sort((left, right) => right - left);
  return (high + 0.05) / (low + 0.05);
}

// Text needs 4.5:1 (WCAG 1.4.3); the edge of a field and the colour of an icon need 3:1 (1.4.11).
const TEXT: Array<[string, string]> = [
  ["ink", "bg"], ["ink", "bg-subtle"], ["ink", "bg-muted"], ["ink", "brand-soft"],
  ["ink-2", "bg"], ["ink-2", "bg-subtle"], ["ink-2", "bg-muted"], ["ink-2", "brand-soft"],
  ["ink-3", "bg"], ["ink-3", "bg-subtle"],
  ["brand", "bg"], ["brand", "bg-subtle"], ["brand", "brand-soft"], ["on-brand", "brand"], ["on-brand", "brand-strong"],
  ["danger", "danger-soft"], ["danger", "bg"], ["bg", "ink"],
];
const SHAPES: Array<[string, string]> = [
  ["control", "bg"], ["control", "bg-subtle"], ["brand", "bg"],
  ...["flat", "house", "premises", "land", "other"].flatMap((kind): Array<[string, string]> =>
    [[`kind-${kind}`, "bg"], [`kind-${kind}`, "bg-subtle"], [`kind-${kind}`, "brand-soft"]]),
];

for (const [name, theme] of [["light", light], ["dark", dark]] as const) {
  test(`${name} theme: text and shapes are readable`, (context) => {
    const lines: string[] = [];
    for (const [pairs, minimum] of [[TEXT, 4.5], [SHAPES, 3]] as const) {
      for (const [front, back] of pairs) {
        assert.ok(theme[front] && theme[back], `${front} / ${back} is declared`);
        const ratio = contrast(theme[front], theme[back]);
        lines.push(`${front} on ${back}: ${ratio.toFixed(2)}`);
        assert.ok(ratio >= minimum, `${name}: ${front} on ${back} is ${ratio.toFixed(2)}, below ${minimum}`);
      }
    }
    // SHOW_CONTRAST=1 npm test lists every ratio in the report of the test.
    if (process.env.SHOW_CONTRAST) context.diagnostic(`${name}: ${lines.join(", ")}`);
  });
}

test("the dark theme is the same whether the device or the switch asks for it", () => {
  assert.deepEqual(darkByDevice, dark);
  assert.deepEqual(Object.keys(dark).sort(), Object.keys(light).sort());
});

test("pages use the named colours only", () => {
  const pages = fs.readdirSync(new URL("../src/", import.meta.url)).filter((name) => name.endsWith(".tsx"));
  assert.ok(pages.length > 0);
  for (const name of pages) {
    const text = source(name);
    assert.equal(text.match(/#[0-9a-fA-F]{3,8}\b/)?.[0], undefined, `${name}: loose hex colour`);
    assert.equal(text.match(/\b(?:bg|text|border|ring|fill|stroke|decoration|accent|shadow)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|white|black)\b/)?.[0],
      undefined, `${name}: palette class`);
    // French quotation marks are text; arrows, triangles, crosses and ticks drawn with characters are not.
    assert.equal(text.match(/[▾▸▴◂▼▲↑↓←→‹›×✕✓]/)?.[0], undefined, `${name}: text character used as an icon`);
  }
});
