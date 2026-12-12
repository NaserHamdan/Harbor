// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import assert from "node:assert/strict";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import test from "node:test";

const search = await import("../src/lib/audiobooks/book-search.ts");

type Fake = {
  gutenbergId: string;
  chapters: { title: string; path: string }[];
  sections: number[][];
  text: (chapter: number) => string;
};

function fakeReadAlong(texts: string[], sections: number[][]): Fake {
  return {
    gutenbergId: "1",
    chapters: texts.map((_, index) => ({ title: `Chapter ${index + 1}`, path: `c${index}` })),
    sections,
    text: (index) => texts[index] ?? "",
  };
}

test("folding ignores case, accents, curly quotes and runs of whitespace", () => {
  const { folded, map } = search.foldText("Café  Ölé\n\nIt’s");
  assert.equal(folded, "cafe ole it's");
  assert.equal(map.length, folded.length);
  // "o" of "Ölé" maps back to the "Ö" in the original, after the two spaces.
  assert.equal(map[folded.indexOf("o")], 6);
});

test("a text chapter read across two recordings is shared out between them", () => {
  const text = "one two three four five six seven eight";
  const pieces = search.splitText(text, 2);
  assert.equal(pieces.join(""), text);
  assert.equal(pieces.length, 2);
  assert.ok(pieces[1].startsWith(" "), "cuts on a space");

  const readAlong = fakeReadAlong([text, "last chapter"], [[0], [0], [1]]);
  const spans = search.recordedTexts(readAlong);
  assert.equal(spans.length, 3);
  assert.equal(spans[0][0].text + spans[1][0].text, text);
  assert.equal(spans[2][0].text, "last chapter");
});

test("matches carry the recording's chapter, a snippet and an estimated time", () => {
  const filler = "word ".repeat(200);
  const readAlong = fakeReadAlong(
    [`${filler}The White Whale rose. ${filler}`, "No whales here.", "Unread text with whale."],
    [[0], [1], []],
  );
  const result = search.searchBook(readAlong, [600, 120], "white WHALE");
  assert.equal(result.total, 1);
  const [hit] = result.hits;
  assert.equal(hit.chapterIndex, 0);
  assert.equal(hit.textChapter, 0);
  assert.equal(hit.match, "White Whale");
  assert.ok(hit.before.startsWith("…"));
  assert.ok(hit.after.endsWith("…"));
  // Halfway through the text of a 10 minute chapter, after the spoken preamble.
  assert.ok(hit.offset > 280 && hit.offset < 320, String(hit.offset));

  // The chapter no recording reads is not searched.
  assert.equal(search.searchBook(readAlong, [600, 120], "unread").total, 0);
  assert.equal(search.searchBook(readAlong, [600, 120], "whale").total, 2);
});

test("short queries search nothing and the hit list is capped", () => {
  const readAlong = fakeReadAlong(["aa ".repeat(50)], [[0]]);
  assert.deepEqual(search.searchBook(readAlong, [60], " a "), { hits: [], total: 0 });
  const result = search.searchBook(readAlong, [60], "aa", 10);
  assert.equal(result.total, 50);
  assert.equal(result.hits.length, 10);
});

test("times start a little early and fall back to the chapter start without a length", () => {
  assert.equal(search.estimateOffset(0.5, undefined), 0);
  assert.equal(search.estimateOffset(0, 600), 10);
  assert.equal(search.estimateOffset(1, 600), 595);
  // Short chapters get no preamble.
  assert.equal(search.estimateOffset(0.5, 60), 25);
  assert.equal(search.estimateOffset(0, 60), 0);
});
