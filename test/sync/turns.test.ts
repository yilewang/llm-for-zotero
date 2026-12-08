/**
 * The pieces of long main-thread work (mainThreadTurns.ts, jsonWithTurns.ts)
 * give exactly what the one-call versions give, so a record's hash and a
 * chat's order are the same as before they yielded.
 */
import assert from "node:assert/strict";
import {
  jsonTextPieces,
  stringifyWithTurns,
} from "../../src/utils/jsonWithTurns";
import { sortWithTurns } from "../../src/utils/mainThreadTurns";

function sortedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [
          key,
          sortedKeys((value as Record<string, unknown>)[key]),
        ]),
    );
  }
  return value;
}

function longChat(messages: number) {
  return {
    title: 'émoji 📚 and quotes " \\ \n',
    skipped: undefined,
    messages: Array.from({ length: messages }, (_, i) => ({
      z: i,
      id: `m${i}`,
      text: `message ${i} 📚 `.repeat(40),
      none: null,
      list: [1, undefined, "two", { b: 1, a: [true, false] }],
    })),
  };
}

describe("main-thread turns", function () {
  it("writes a long value's JSON in pieces that join to the one-call text", async function () {
    const chat = longChat(3_000);
    const pieces = await jsonTextPieces(chat, { sortKeys: true });
    assert.ok(pieces.length > 10, `only ${pieces.length} pieces`);
    assert.equal(pieces.join(""), JSON.stringify(sortedKeys(chat)));
    // Encoded one by one, the pieces give the whole text's bytes: no
    // character is cut between two pieces, so the hash is unchanged.
    const encoder = new TextEncoder();
    assert.deepEqual(
      Buffer.concat(pieces.map((piece) => encoder.encode(piece))),
      Buffer.from(encoder.encode(pieces.join(""))),
    );
    assert.equal(await stringifyWithTurns(chat), JSON.stringify(chat));
  });

  it("writes a replaced string in place of the string", async function () {
    const pieces = await jsonTextPieces(
      { a: "short", b: "x".repeat(100) },
      {
        replaceString: async (text) =>
          text.length > 50 ? `{"long":${text.length}}` : undefined,
      },
    );
    assert.equal(pieces.join(""), `{"a":"short","b":{"long":100}}`);
  });

  it("leaves out undefined fields first, last and alone, and takes a replacement given at once", async function () {
    const value = {
      a: undefined,
      b: { x: undefined },
      c: [],
      d: {},
      e: [{ y: undefined, z: 1 }, undefined],
      f: "long text",
      g: undefined,
    };
    assert.equal(
      (await jsonTextPieces(value, { sortKeys: true })).join(""),
      JSON.stringify(value),
    );
    const replaced = await jsonTextPieces(value, {
      replaceString: (text) => (text.length > 5 ? "0" : undefined),
    });
    assert.equal(replaced.join(""), JSON.stringify({ ...value, f: 0 }));
  });

  it("sorts as the built-in stable sort does, ties kept in order", async function () {
    for (const size of [0, 1, 255, 256, 257, 1_000, 10_007]) {
      const items = Array.from({ length: size }, (_, i) => ({
        key: (i * 7919) % 97,
        place: i,
      }));
      const compare = (a: { key: number }, b: { key: number }) => a.key - b.key;
      assert.deepEqual(
        await sortWithTurns(items, compare),
        [...items].sort(compare),
        `size ${size}`,
      );
    }
  });
});
