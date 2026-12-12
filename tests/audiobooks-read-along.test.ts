// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import assert from "node:assert/strict";
// @ts-expect-error Node test types are intentionally outside the browser-only tsconfig.
import test from "node:test";
import "./_localstorage-stub";
import { librivoxDetail } from "./fixtures/librivox";

const match = await import("../src/lib/audiobooks/read-along-match.ts");
const readAlong = await import("../src/lib/audiobooks/read-along.ts");
const librivox = await import("../src/lib/audiobooks/librivox.ts");

test("Gutenberg ids come out of every link shape LibriVox uses", () => {
  const cases: [string | undefined, string | undefined][] = [
    ["http://www.gutenberg.org/etext/1661", "1661"],
    ["https://www.gutenberg.org/ebooks/1342", "1342"],
    ["https://gutenberg.org/ebooks/2701.txt.utf-8", "2701"],
    ["http://www.gutenberg.org/files/158/158-h/158-h.htm", "158"],
    ["https://www.gutenberg.org/cache/epub/84/pg84.txt", "84"],
    ["http://www.gutenberg.net/etext?no=0074", "74"],
    ["http://www.gutenberg.org/catalog/world/readfile?fk_files=1&id=345", "345"],
    ["https://en.wikisource.org/wiki/Emma", undefined],
    ["https://www.gutenberg.org.example.com/ebooks/1", undefined],
    ["https://gutenberg.ca/ebooks/1", undefined],
    ["not a url", undefined],
    [undefined, undefined],
  ];
  for (const [url, id] of cases) assert.equal(match.gutenbergIdFromUrl(url), id, String(url));
});

test("LibriVox keeps the text source and only LibriVox books get a read-along id", () => {
  const raw = { ...librivoxDetail.books[0], url_text_source: "http://www.gutenberg.org/etext/158" };
  const book = librivox.libriVoxBook(raw)!;
  assert.equal(book.textSource, "https://www.gutenberg.org/etext/158");
  assert.equal(readAlong.readAlongId(book), "158");
  assert.equal(readAlong.readAlongId({ ...book, source: "local" }), undefined);
  assert.equal(readAlong.readAlongId({ ...book, textSource: undefined }), undefined);
});

test("title keys read arabic, roman, word and ranged numbers", () => {
  const key = (title: string) => {
    const value = match.titleKey(title);
    return {
      numbers: [...value.numbers],
      outer: [...value.outer],
      words: [...value.words].sort(),
      range: value.range,
    };
  };
  assert.deepEqual(key("CHAPTER IV. The Wolf"), {
    numbers: [4],
    outer: [],
    words: ["wolf"],
    range: false,
  });
  assert.deepEqual(key("Chapters 3-5"), { numbers: [3, 4, 5], outer: [], words: [], range: true });
  assert.deepEqual(key("Chapters IV - VI"), {
    numbers: [4, 5, 6],
    outer: [],
    words: [],
    range: true,
  });
  assert.deepEqual(key("Chapter 1 & 2"), { numbers: [1, 2], outer: [], words: [], range: true });
  assert.deepEqual(key("Book the Second, Chapter Three"), {
    numbers: [3],
    outer: [2],
    words: [],
    range: false,
  });
  assert.deepEqual(key("XII"), { numbers: [12], outer: [], words: [], range: false });
  // A leading "I" is the pronoun, not chapter one.
  assert.deepEqual(key("I Am Born"), {
    numbers: [],
    outer: [],
    words: ["am", "born", "i"],
    range: false,
  });
  assert.deepEqual(key("Émile's Letter"), {
    numbers: [],
    outer: [],
    words: ["emile", "s"],
    range: false,
  });
});

test("numbered sections line up with roman chapters and skip Gutenberg's front and back matter", () => {
  const chapters = [
    "The Project Gutenberg eBook of Emma",
    "Contents",
    "VOLUME I",
    "CHAPTER I",
    "CHAPTER II",
    "CHAPTER III",
    "THE FULL PROJECT GUTENBERG LICENSE",
  ];
  assert.deepEqual(match.matchChapters(["Chapter 1", "Chapter 2", "Chapter 3"], chapters), [
    [3],
    [4],
    [5],
  ]);
});

test("titled sections match by words even when numbering differs", () => {
  const sections = ["Preface", "Loomings", "The Carpet-Bag", "The Spouter-Inn"];
  const chapters = [
    "Etymology",
    "CHAPTER 1. Loomings.",
    "CHAPTER 2. The Carpet-Bag.",
    "CHAPTER 3. The Spouter-Inn.",
  ];
  assert.deepEqual(match.matchChapters(sections, chapters), [[], [1], [2], [3]]);
});

test("a ranged section takes every chapter of its range", () => {
  const sections = ["Chapters 1-3", "Chapter 4", "Chapters 5 and 6"];
  const chapters = ["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4", "Chapter 5", "Chapter 6"];
  assert.deepEqual(match.matchChapters(sections, chapters), [[0, 1, 2], [3], [4, 5]]);
});

test("a chapter recorded in parts is shared by both sections", () => {
  const sections = ["Chapter 1", "Chapter 2, part 1", "Chapter 2, part 2", "Chapter 3"];
  const chapters = ["CHAPTER I", "CHAPTER II", "CHAPTER III"];
  assert.deepEqual(match.matchChapters(sections, chapters), [[0], [1], [1], [2]]);
});

test("order is kept: a later section never maps before the chapter of an earlier one", () => {
  const sections = ["Book 1, Chapter 1", "Book 1, Chapter 2", "Book 2, Chapter 1"];
  const chapters = ["BOOK I", "CHAPTER I", "CHAPTER II", "BOOK II", "CHAPTER I"];
  const result = match.matchChapters(sections, chapters);
  assert.deepEqual(result, [[1], [2], [4]]);
});

test("sections without titles pair up in order when the counts agree", () => {
  const sections = ["", "", ""];
  const chapters = ["Contents", "Down the Rabbit-Hole", "The Pool of Tears", "A Caucus-Race"];
  assert.deepEqual(match.matchChapters(sections, chapters), [[1], [2], [3]]);
  // Counts that disagree leave the sections unmatched rather than guess.
  assert.deepEqual(match.matchChapters(["", ""], chapters), [[], []]);
});

test("unrelated titles do not match", () => {
  assert.deepEqual(match.matchChapters(["Introduction", "Epilogue"], ["Alpha", "Beta", "Gamma"]), [
    [],
    [],
  ]);
});

test("the read-along drops Gutenberg's matter, maps sections and strips the license banner", () => {
  const contents = new Map([
    ["header.xhtml#", "The Project Gutenberg eBook of Emma"],
    [
      "c1.xhtml#",
      "*** START OF THE PROJECT GUTENBERG EBOOK EMMA ***\n\nEmma Woodhouse, handsome, clever, and rich.",
    ],
    [
      "c2.xhtml#",
      "Miss Taylor married.\n\n*** END OF THE PROJECT GUTENBERG EBOOK EMMA ***\n\nLicense",
    ],
    ["license.xhtml#", "License text"],
  ]);
  const epub = {
    chapters: [
      { path: "header.xhtml#", title: "The Project Gutenberg eBook of Emma" },
      { path: "c1.xhtml#", title: "CHAPTER I" },
      { path: "c2.xhtml#", title: "CHAPTER II" },
      { path: "license.xhtml#", title: "THE FULL PROJECT GUTENBERG LICENSE" },
    ],
    chapterContents: contents,
    entries: new Map(),
  };
  const result = readAlong.buildReadAlong("158", epub, ["Chapter 1", "Chapter 2"]);
  assert.deepEqual(
    result.chapters.map((chapter) => chapter.title),
    ["CHAPTER I", "CHAPTER II"],
  );
  assert.deepEqual(result.sections, [[0], [1]]);
  assert.equal(result.text(0), "Emma Woodhouse, handsome, clever, and rich.");
  assert.equal(result.text(1), "Miss Taylor married.");
  assert.equal(result.text(5), "");
});
