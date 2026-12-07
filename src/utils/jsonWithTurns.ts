/**
 * JSON text of a large value (a chat of thousands of messages), written
 * without recursion and in pieces, so Zotero gets its turns on the way
 * (mainThreadTurns.ts): JSON.stringify of such a value holds the window
 * for tens of milliseconds.
 *
 * The text is what JSON.stringify gives for plain data (objects, arrays,
 * strings, numbers, booleans, null; undefined fields left out, undefined
 * in a list written as null), with object keys sorted when asked. A piece
 * ends only between two tokens, so it never splits a character.
 */
import { yieldWhenBusy } from "./mainThreadTurns";

type Frame =
  | { list: unknown[]; next: number }
  | { entries: Array<[string, unknown]>; next: number };

/** Characters per piece: small enough to join or send without a stall. */
const PIECE_LENGTH = 64 * 1024;

export type JsonTextOptions = {
  /** Object keys in sorted order, so equal content gives equal text. */
  sortKeys?: boolean;
  /** Text to write in place of a string, or undefined to write it as is. */
  replaceString?: (text: string) => Promise<string | undefined>;
};

/** The JSON text of `value`, as pieces to be joined in order. */
export async function jsonTextPieces(
  value: unknown,
  options: JsonTextOptions = {},
): Promise<string[]> {
  const pieces: string[] = [];
  let out: string[] = [];
  let length = 0;
  const write = (text: string) => {
    out.push(text);
    length += text.length;
    if (length >= PIECE_LENGTH) {
      pieces.push(out.join(""));
      out = [];
      length = 0;
    }
  };
  const stack: Frame[] = [];
  const open = async (entry: unknown) => {
    if (typeof entry === "string" && options.replaceString) {
      const replaced = await options.replaceString(entry);
      if (replaced !== undefined) {
        write(replaced);
        return;
      }
    }
    if (entry === null || typeof entry !== "object") {
      write(JSON.stringify(entry) ?? "null");
    } else if (Array.isArray(entry)) {
      write("[");
      stack.push({ list: entry, next: 0 });
    } else {
      write("{");
      const entries = Object.entries(entry as Record<string, unknown>).filter(
        ([, field]) => field !== undefined,
      );
      if (options.sortKeys) {
        entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      }
      stack.push({ entries, next: 0 });
    }
  };
  await open(value);
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if ("list" in frame) {
      if (frame.next >= frame.list.length) {
        write("]");
        stack.pop();
        continue;
      }
      if (frame.next > 0) write(",");
      await open(frame.list[frame.next++]);
    } else {
      if (frame.next >= frame.entries.length) {
        write("}");
        stack.pop();
        continue;
      }
      const [key, field] = frame.entries[frame.next];
      write(`${frame.next > 0 ? "," : ""}${JSON.stringify(key)}:`);
      frame.next++;
      await open(field);
    }
    await yieldWhenBusy();
  }
  if (out.length) pieces.push(out.join(""));
  return pieces;
}

/** The JSON text of `value`, as JSON.stringify gives it, with turns. */
export async function stringifyWithTurns(value: unknown): Promise<string> {
  return (await jsonTextPieces(value)).join("");
}
