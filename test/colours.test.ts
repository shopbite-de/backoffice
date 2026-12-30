import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/* A red word on a button with an outline, light and dark: WCAG AA asks for 4.5:1. */
const css = readFileSync(new URL("../app/assets/css/main.css", import.meta.url), "utf8");
const token = (block: string, name: string) =>
  css.slice(css.indexOf(`\n${block} {`)).match(new RegExp(`--${name}: (#[0-9a-f]{6})`))![1]!;
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const light = (rgb: number[]) => {
  const [r, g, b] = rgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: number[], b: number[]) => {
  const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
};

it.each([
  // `dark:bg-input/30` of the variant `outline`
  [".dark", 0.3],
  [":root", 0],
])("a destructive button with an outline can be read (%s)", (block, input) => {
  const card = channels(token(block, "card"));
  const line = channels(token(block, "input"));
  const ground = card.map((c, i) => line[i]! * input + c * (1 - input));
  expect(contrast(channels(token(block, "destructive")), ground)).toBeGreaterThanOrEqual(4.5);
});

it.each([":root", ".dark"])('the light "Zusagen" can be read (%s)', (block) => {
  const item = readFileSync(new URL("../app/components/RequestItem.vue", import.meta.url), "utf8");
  const [, ground, word] = item.match(/bg-(seated) text-([a-z-]+)/)!;
  expect(contrast(channels(token(block, word!)), channels(token(block, ground!)))).toBeGreaterThanOrEqual(4.5);
});
