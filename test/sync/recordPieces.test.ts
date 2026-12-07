/**
 * A large record reaches the main thread in pieces (syncPackage.ts,
 * recordInPieces) and is joined back exactly.
 */
import assert from "node:assert/strict";
import {
  joinRecordPieces,
  recordInPieces,
} from "../../src/services/sync/syncPackage";

const noTurn = async () => undefined;

function chatRecord(messages: number) {
  return {
    id: "chat-1",
    vv: { a: 3 },
    at: 1,
    by: "a",
    data: {
      title: "a long chat",
      messages: Array.from({ length: messages }, (_, i) => ({
        id: `m${i}`,
        text: `message ${i} `.repeat(20),
      })),
      deletes: [{ id: "gone", e: 2 }],
    },
    h: "hash",
  };
}

describe("sync record pieces", function () {
  it("leaves a small record as its text", async function () {
    const text = JSON.stringify(chatRecord(10));
    assert.equal(recordInPieces(text), text);
    assert.deepEqual(await joinRecordPieces(text, noTurn), chatRecord(10));
  });

  it("cuts a large record's long lists into pieces and joins them back exactly", async function () {
    const record = chatRecord(5_000);
    const text = JSON.stringify(record);
    const pieces = recordInPieces(text);
    assert.notEqual(typeof pieces, "string");
    if (typeof pieces === "string") return;
    assert.deepEqual(
      pieces.lists.map(([key, list]) => [key, list.length]),
      [["messages", 25]],
    );
    let turns = 0;
    const joined = await joinRecordPieces(pieces, async () => {
      turns++;
    });
    assert.equal(turns, 25);
    // Same content and the same key order, so the same text again.
    assert.equal(JSON.stringify(joined), text);
  });
});
