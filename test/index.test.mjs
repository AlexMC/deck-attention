import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { AttentionBoard, AttentionPublisher, boardItems, fillTemplate, parseSource } from "../dist/index.js";

const now = Date.parse("2026-12-08T16:00:00Z");
const source = (fields) => ({ version: 1, source: "com.superlogical.rex", name: "Rex", updated: "2026-12-08T15:59:00Z", items: [], ...fields });

test("source files are checked, and stale or foreign ones ignored", () => {
  assert.equal(parseSource(source({ version: 2 }), now), null, "a version this reader doesn't know");
  assert.equal(parseSource(source({ source: "" }), now), null);
  assert.equal(parseSource(source({ expires: "2026-12-08T15:59:59Z" }), now), null, "past its expiry: the source stopped");
  assert.ok(parseSource(source({ expires: "2026-12-08T16:01:00Z" }), now));
  assert.deepEqual(parseSource(source({ items: {} }), now).items, [], "Lua writes an empty list as {}");
  const parsed = parseSource(source({
    items: [
      { id: "a", level: "needs-you", title: "dev · omp", detail: "Approve?", since: "2026-12-08T15:00:00Z", ref: "block:a", extra: 1 },
      { id: "b", level: "urgent", title: "unknown level" },
      { id: "c", title: "no level" },
      "junk"
    ],
    handles: { "com.superlogical.rex": "streamdeck://x/{ref}", bad: 3 }
  }), now);
  assert.deepEqual(parsed.items, [{ id: "a", level: "needs-you", title: "dev · omp", detail: "Approve?", since: "2026-12-08T15:00:00Z", ref: "block:a" }]);
  assert.deepEqual(parsed.handles, { "com.superlogical.rex": "streamdeck://x/{ref}" });
});

test("the board orders items by urgency, then by how long they've waited, and finds how to open each", () => {
  const rex = parseSource(source({ items: [
    { id: "done", level: "done", title: "ignite", since: "2026-12-08T10:00:00Z", ref: "block:1" },
    { id: "late", level: "needs-you", title: "dev", since: "2026-12-08T12:00:00Z", ref: "block:2" },
    { id: "early", level: "needs-you", title: "api", since: "2026-12-08T09:00:00Z", ref: "block:3" }
  ] }), now);
  const deck = parseSource(source({
    source: "me.alexcarvalho.rexdeck", name: "Rex Deck",
    handles: { "com.superlogical.rex": "streamdeck://plugins/message/me.alexcarvalho.rexdeck/attention/open?ref={ref}&streamdeck=hidden" }
  }), now);
  const printer = parseSource(source({
    source: "me.alexcarvalho.printdeck", name: "Print Deck",
    items: [{ id: "x1c", level: "failed", title: "P2 X1C", open: "https://example.com/x1c" }]
  }), now);
  const items = boardItems([rex, deck, printer]);
  assert.deepEqual(items.map((item) => item.id), ["early", "late", "x1c", "done"]);
  assert.equal(items[0].sourceName, "Rex");
  assert.equal(items[0].openUrl, "streamdeck://plugins/message/me.alexcarvalho.rexdeck/attention/open?ref=block%3A3&streamdeck=hidden", "another source's handler opens Rex's items");
  assert.equal(items[2].openUrl, "https://example.com/x1c", "without a handler, the item's own URL");
  assert.deepEqual(boardItems([rex, deck, printer], ["com.superlogical.rex"]).map((item) => item.id), ["x1c"], "a consumer leaves out what it shows itself");
  assert.equal(boardItems([rex]).find((item) => item.id === "late").openUrl, undefined, "nothing opens Rex's items when no handler is published");
});

test("templates fill in URL-encoded fields", () => {
  assert.equal(fillTemplate("x://{source}/{id}?ref={ref}", { id: "a b", level: "info", title: "t" }, "s/1"), "x://s%2F1/a%20b?ref=a%20b", "ref falls back to id");
});

test("a publisher's items reach a board through the folder, and leave when it closes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "deck-attention-"));
  try {
    const board = new AttentionBoard({ dir, exclude: ["me.example.self"] });
    const self = new AttentionPublisher("me.example.self", "Self", { dir });
    self.publish([{ id: "mine", level: "needs-you", title: "shown by me" }]);
    const printer = new AttentionPublisher("me.alexcarvalho.printdeck", "Print Deck", { dir, handles: { "me.alexcarvalho.printdeck": "streamdeck://p/{ref}" } });
    printer.publish([{ id: "x1c", level: "done", title: "P2 X1C", ref: "00M0" }]);
    board.read();
    assert.deepEqual(board.items.map((item) => [item.id, item.openUrl]), [["x1c", "streamdeck://p/00M0"]]);

    let changes = 0;
    board.subscribe(() => changes++);
    board.read();
    assert.equal(changes, 0, "no change, no notice");
    printer.publish([]);
    board.read();
    assert.deepEqual([board.items, changes], [[], 1]);

    printer.close();
    self.close();
    assert.deepEqual(readdirSync(dir), [], "closing removes the source's file");

    // A half-written or broken file is skipped, not fatal.
    writeFileSync(join(dir, "broken.json"), "{\"version\":1,");
    board.read();
    assert.deepEqual(board.items, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
