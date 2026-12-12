import assert from "node:assert/strict";
import test from "node:test";
import { createWebBookEngine } from "@/lib/audiobooks/book-mode/web-engine";
import type { BookEngineEvent } from "@/lib/audiobooks/book-mode/engine";

/** Just enough of HTMLAudioElement for the engine: events, src, play and pause. */
class FakeAudio extends EventTarget {
  preload = "";
  paused = true;
  ended = false;
  currentTime = 0;
  duration = NaN;
  playbackRate = 1;
  preservesPitch = false;
  volume = 1;
  refuse = false;
  private source = "";
  get src() {
    return this.source;
  }
  set src(value: string) {
    this.source = value;
    this.ended = false;
    if (!this.paused) {
      this.paused = true;
      this.fire("pause");
    }
  }
  getAttribute(name: string) {
    return name === "src" && this.source ? this.source : null;
  }
  removeAttribute() {
    this.source = "";
  }
  load() {}
  play() {
    if (this.refuse) return Promise.reject(new Error("NotAllowedError"));
    this.paused = false;
    this.fire("play");
    return Promise.resolve();
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.fire("pause");
  }
  fire(name: string) {
    this.dispatchEvent(new Event(name));
  }
}

const track = {
  id: "audiobook:librivox:1:s1",
  connectorId: "audiobook",
  playbackUrl: "https://archive.org/1.mp3",
};

async function setup() {
  const audio = new FakeAudio();
  const engine = createWebBookEngine(() => audio as unknown as HTMLAudioElement);
  const events: BookEngineEvent[] = [];
  await engine.listen((event) => events.push(event));
  return { audio, engine, events };
}

const names = (events: BookEngineEvent[]) =>
  events.map((event) => (event.name ? `${event.event}:${event.name}` : event.event));

test("a chapter loads like the native engine reports it, tagged with its track", async () => {
  const { audio, engine, events } = await setup();
  assert.equal(engine.filters, false, "voice boost and skip silence need the native engine");
  const speed = await engine.invoke<number>("music_book_play", { track, speed: 1.5, volume: 0.4 });
  assert.equal(speed, 1.5);
  assert.equal(audio.src, track.playbackUrl);
  assert.equal(audio.playbackRate, 1.5);
  assert.equal(audio.preservesPitch, true);
  assert.equal(audio.volume, 0.4);
  assert.deepEqual(events, [], "play and pause during the load are its own");

  audio.duration = 600;
  audio.fire("loadedmetadata");
  assert.deepEqual(names(events), [
    "property-change:duration",
    "file-loaded",
    "property-change:pause",
  ]);
  assert.equal(events[2].data, false);
  assert.ok(events.every((event) => event.trackId === track.id));
  assert.ok(events.every((event) => event.connectorId === "audiobook"));

  events.length = 0;
  audio.currentTime = 12;
  audio.fire("timeupdate");
  await engine.invoke("music_engine_pause", { paused: true });
  assert.deepEqual(
    events.map((event) => [event.name, event.data]),
    [
      ["time-pos", 12],
      ["pause", true],
    ],
  );
});

test("seek, speed, volume and stop drive the element", async () => {
  const { audio, engine } = await setup();
  await engine.invoke("music_book_play", { track, speed: 1, volume: 2 });
  assert.equal(audio.volume, 1, "volume is clamped");
  await engine.invoke("music_engine_seek", { position: 95 });
  assert.equal(audio.currentTime, 95);
  assert.equal(await engine.invoke("music_book_speed", { speed: 2 }), 2);
  assert.equal(audio.playbackRate, 2);
  assert.deepEqual(await engine.invoke("music_book_chapters"), []);
  await engine.invoke("music_engine_stop", { unpause: false });
  assert.equal(audio.src, "");
  assert.equal(audio.paused, true);
});

test("the end of a file is eof, a broken file an error, and a refused play reads as paused", async () => {
  const { audio, engine, events } = await setup();
  await engine.invoke("music_book_play", { track, speed: 1, volume: 1 });
  audio.fire("loadedmetadata");
  events.length = 0;
  audio.ended = true;
  audio.pause();
  audio.fire("ended");
  assert.deepEqual(
    events.map((event) => [event.event, event.reason]),
    [["end-file", "eof"]],
    "the pause that comes with the end is not reported",
  );

  events.length = 0;
  audio.fire("error");
  assert.deepEqual(
    events.map((event) => [event.event, event.reason]),
    [["end-file", "error"]],
  );

  events.length = 0;
  audio.refuse = true;
  await engine.invoke("music_engine_pause", { paused: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    events.map((event) => [event.name, event.data]),
    [["pause", true]],
  );
});
