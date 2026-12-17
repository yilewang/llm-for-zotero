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

function chatRecord(messages: number, size = 20) {
  return {
    id: "chat-1",
    vv: { a: 3 },
    at: 1,
    by: "a",
    data: {
      title: "a long chat",
      messages: Array.from({ length: messages }, (_, i) => ({
        id: `m${i}`,
        text: `message ${i} `.repeat(size),
      })),
      deletes: [{ id: "gone", e: 2 }],
    },
    h: "hash",
  };
}

/** Characters of a piece: each is parsed in one go on the main thread. */
const PIECE_CHARS = 256 * 1024;

async function assertCutAndJoined(
  record: ReturnType<typeof chatRecord>,
): Promise<string[]> {
  const text = JSON.stringify(record);
  const pieces = recordInPieces(text);
  assert.notEqual(typeof pieces, "string");
  if (typeof pieces === "string") return [];
  assert.deepEqual(
    pieces.lists.map(([key]) => key),
    ["messages"],
  );
  const list = pieces.lists[0][1];
  let turns = 0;
  const joined = await joinRecordPieces(pieces, async () => {
    turns++;
  });
  assert.equal(turns, list.length);
  // Same content and the same key order, so the same text again.
  assert.equal(JSON.stringify(joined), text);
  return list;
}

describe("sync record pieces", function () {
  it("leaves a small record as its text", async function () {
    const text = JSON.stringify(chatRecord(10));
    assert.equal(recordInPieces(text), text);
    assert.deepEqual(await joinRecordPieces(text, noTurn), chatRecord(10));
  });

  it("cuts a large record's long lists into pieces and joins them back exactly", async function () {
    const list = await assertCutAndJoined(chatRecord(5_000));
    assert.ok(list.length > 1);
    for (const piece of list) assert.ok(piece.length <= PIECE_CHARS);
  });

  it("keeps pieces small when each message is long", async function () {
    // 2,000 answers of about 25,000 characters: by count, 200 of them made
    // a piece of 5 MB.
    const list = await assertCutAndJoined(chatRecord(2_000, 2_000));
    for (const piece of list) assert.ok(piece.length <= PIECE_CHARS);
  });
});
