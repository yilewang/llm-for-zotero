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
import { mainThreadBusy, yieldWhenBusy } from "./mainThreadTurns";

type Frame =
  | { list: unknown[]; next: number }
  | {
      object: Record<string, unknown>;
      keys: string[];
      next: number;
      /** A field is written already, so the next one follows a comma. */
      written: boolean;
    };

/** Characters per piece: small enough to join or send without a stall. */
const PIECE_LENGTH = 64 * 1024;

export type JsonTextOptions = {
  /** Object keys in sorted order, so equal content gives equal text. */
  sortKeys?: boolean;
  /**
   * Text to write in place of a string, or undefined to write it as is.
   * May answer at once; a promise is awaited.
   */
  replaceString?: (
    text: string,
  ) => string | undefined | Promise<string | undefined>;
};

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The JSON text of `value`, as pieces to be joined in order.
 *
 * A long chat has millions of tokens, so the loop allocates as little as
 * it can per token (the garbage it leaves is collected in pauses that hold
 * the thread too): it is synchronous until the thread has been busy long
 * enough to yield, an object's keys are one array, and each key's
 * `"key":` text is made once per call.
 */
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
  const keyTexts = new Map<string, string>();
  const keyText = (key: string) => {
    let text = keyTexts.get(key);
    if (text === undefined) {
      text = `${JSON.stringify(key)}:`;
      keyTexts.set(key, text);
    }
    return text;
  };
  const stack: Frame[] = [];
  const replaceString = options.replaceString;
  /** Writes a value or opens it; a promise only while a replacement runs. */
  const open = (entry: unknown): Promise<void> | void => {
    if (typeof entry === "string" && replaceString) {
      const replaced = replaceString(entry);
      if (replaced instanceof Promise) {
        return replaced.then((text) => {
          write(text !== undefined ? text : JSON.stringify(entry));
        });
      }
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
      const object = entry as Record<string, unknown>;
      const keys = Object.keys(object);
      if (options.sortKeys) keys.sort(compareKeys);
      stack.push({ object, keys, next: 0, written: false });
    }
  };
  const opened = open(value);
  if (opened) await opened;
  while (stack.length) {
    const frame = stack[stack.length - 1];
    let opening: Promise<void> | void = undefined;
    if ("list" in frame) {
      if (frame.next >= frame.list.length) {
        write("]");
        stack.pop();
      } else {
        if (frame.next > 0) write(",");
        opening = open(frame.list[frame.next++]);
      }
    } else {
      // Undefined fields are left out, as JSON.stringify leaves them.
      let key: string | undefined;
      while (frame.next < frame.keys.length) {
        const candidate = frame.keys[frame.next++];
        if (frame.object[candidate] !== undefined) {
          key = candidate;
          break;
        }
      }
      if (key === undefined) {
        write("}");
        stack.pop();
      } else {
        if (frame.written) write(",");
        frame.written = true;
        write(keyText(key));
        opening = open(frame.object[key]);
      }
    }
    if (opening) await opening;
    if (mainThreadBusy()) await yieldWhenBusy();
  }
  if (out.length) pieces.push(out.join(""));
  return pieces;
}

/** The JSON text of `value`, as JSON.stringify gives it, with turns. */
export async function stringifyWithTurns(value: unknown): Promise<string> {
  return (await jsonTextPieces(value)).join("");
}
