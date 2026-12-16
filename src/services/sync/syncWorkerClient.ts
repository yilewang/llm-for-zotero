/**
 * Zotero's side of the sync worker (syncWorker.ts). One worker, started on
 * first use and stopped when it has been idle for a while or the plugin
 * shuts down. Requests carry only paths and small values; bulk bytes move
 * between the worker and the disk, never through Zotero's main thread.
 * Bulk text (a file's records, a text to hash or write) goes over first in
 * messages of bounded size (sendTexts), and the request names it.
 */
import { config } from "../../../package.json";
import type { SyncPackageHeader } from "./syncPackage";
import type {
  PackRequest,
  ReadAnswer,
  ReadResult,
  RecordTextsAt,
} from "./syncWorker";

const IDLE_STOP_MS = 5 * 60 * 1000;

type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
};

let worker: Worker | null = null;
let nextId = 0;
const pending = new Map<number, Pending>();
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function failAll(error: Error): void {
  for (const request of pending.values()) request.reject(error);
  pending.clear();
}

function getWorker(): Worker {
  if (worker) return worker;
  const WorkerCtor = (
    Zotero.getMainWindow() as unknown as Window & { Worker: typeof Worker }
  ).Worker;
  const started = new WorkerCtor(
    `chrome://${config.addonRef}/content/scripts/syncWorker.js`,
  );
  started.onmessage = (event) => {
    const { id, result, error, fatal } = (event as MessageEvent).data;
    if (fatal) {
      stopSyncWorker();
      failAll(new Error(`Sync worker failed: ${fatal}`));
      return;
    }
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    if (error) request.reject(new Error(error));
    else request.resolve(result);
    if (!pending.size) armIdleStop();
  };
  // An answer that could not be received: which request it answered is
  // unknown, so every pending request fails.
  started.onmessageerror = () => {
    stopSyncWorker();
    failAll(new Error("Sync worker failed: an answer could not be received"));
  };
  started.onerror = (event: ErrorEvent) => {
    event.preventDefault();
    stopSyncWorker();
    failAll(new Error(`Sync worker failed: ${event.message}`));
  };
  worker = started;
  return started;
}

function armIdleStop(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!pending.size) stopSyncWorker();
  }, IDLE_STOP_MS);
}

function request<T>(action: string, data: Record<string, unknown>): Promise<T> {
  const target = getWorker();
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    try {
      // The payload apart from the request's own id, which it may share a
      // field name with.
      target.postMessage({ id, action, data });
    } catch (error) {
      pending.delete(id);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * Most characters one message to the worker carries. Sending a message
 * copies it on the sending thread, about 0.6 ms a megabyte (two bytes a
 * character): bulk text crosses in messages of this size, a turn each.
 */
const MESSAGE_CHARS = 1024 * 1024;

let nextTexts = 0;

/**
 * Sends texts to the worker, each as its pieces in order, and answers the
 * id the worker keeps them under until a request takes them (takeTexts in
 * syncWorker.ts). A piece longer than a message is cut, never inside a
 * character, so the worker may encode it on its own.
 */
async function sendTexts(
  texts: ReadonlyArray<ReadonlyArray<string>>,
): Promise<number> {
  const id = ++nextTexts;
  let batch: Array<[number, string]> = [];
  let chars = 0;
  const flush = async () => {
    await request("receiveTexts", { id, pieces: batch });
    batch = [];
    chars = 0;
  };
  for (let index = 0; index < texts.length; index++) {
    for (const piece of texts[index]) {
      let at = 0;
      while (at < piece.length) {
        let end = Math.min(piece.length, at + MESSAGE_CHARS - chars);
        // A surrogate pair (one character) stays in one piece.
        const last = piece.charCodeAt(end - 1);
        if (end < piece.length && last >= 0xd800 && last <= 0xdbff) end--;
        batch.push([index, piece.slice(at, end)]);
        chars += end - at;
        at = end;
        if (chars >= MESSAGE_CHARS - 1) await flush();
      }
    }
  }
  await request("receiveTexts", { id, pieces: batch, count: texts.length });
  return id;
}

/**
 * Fetches the texts a request answered with (giveTexts in syncWorker.ts),
 * in messages of MESSAGE_CHARS characters, a turn each: receiving a
 * message copies it on the receiving thread, as sending does.
 */
async function fetchTexts(answer: {
  texts: number;
  count: number;
}): Promise<string[]> {
  const pieces: string[][] = Array.from({ length: answer.count }, () => []);
  for (;;) {
    const given = await request<{
      pieces: Array<[number, string]>;
      done: boolean;
    }>("giveTexts", { id: answer.texts, chars: MESSAGE_CHARS });
    for (const [index, piece] of given.pieces) pieces[index].push(piece);
    if (given.done) break;
  }
  // A text is cut only when longer than a message: most come whole.
  return pieces.map((parts) =>
    parts.length === 1 ? parts[0] : parts.join(""),
  );
}

export function stopSyncWorker(): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  worker?.terminate();
  worker = null;
  failAll(new Error("Sync worker stopped"));
}

/**
 * Reads a sync file in the worker. With `known` set to its last checksum,
 * an unchanged file is only hashed.
 */
export async function readSyncFileInWorker(
  path: string,
  options: { known?: string; headerOnly?: boolean } = {},
): Promise<ReadResult> {
  const answer = await request<ReadAnswer>("read", { path, ...options });
  if (answer.same || !answer.parsed.ok) return answer as ReadResult;
  const { header, sections } = answer.parsed;
  const texts = await fetchTexts(answer.parsed);
  const record = (at: RecordTextsAt) =>
    typeof at === "number"
      ? texts[at]
      : {
          head: texts[at.head],
          lists: at.lists.map(([key, pieces]): [string, string[]] => [
            key,
            pieces.map((piece) => texts[piece]),
          ]),
        };
  return {
    checksum: answer.checksum,
    same: false,
    parsed: {
      ok: true,
      header,
      sections: sections.map(([id, records]) => [id, records.map(record)]),
    },
  };
}

/**
 * Which of `hashes` the records of a sync file name; null when the file
 * cannot be read or is of a newer format (then it may name any of them).
 */
export function findNamesInSyncFileInWorker(
  path: string,
  hashes: string[],
): Promise<string[] | null> {
  return request("findNames", { path, hashes });
}

/** A file's bytes when they match `hash`, else null (read in the worker). */
export function readCheckedFileInWorker(
  path: string,
  hash: string,
): Promise<Uint8Array | null> {
  return request("readChecked", { path, hash });
}

export async function hashDataUrlInWorker(
  dataUrl: string,
): Promise<{ hash: string; mime: string; size: number } | null> {
  return request("hashDataUrl", { texts: await sendTexts([[dataUrl]]) });
}

/** A text a request answered with, fetched; null stays null. */
async function fetchedText(
  answer: { texts: number; count: number } | null,
): Promise<string | null> {
  return answer ? (await fetchTexts(answer))[0] : null;
}

export async function encodeFileInWorker(
  path: string,
  mime: string,
): Promise<string | null> {
  return fetchedText(await request("encodeFile", { path, mime }));
}

/** A file's content as base64, or null when it cannot be read. */
export async function readFileBase64InWorker(
  path: string,
): Promise<string | null> {
  return fetchedText(await request("readBase64", { path }));
}

/**
 * Copies a file to `out`, checking its bytes against `hash`; false when it
 * cannot be read or does not match.
 */
export async function saveFileInWorker(
  source: SyncFileSource,
  hash: string,
  out: string,
): Promise<boolean> {
  return request("saveFile", {
    source:
      "path" in source
        ? source
        : { texts: await sendTexts([[source.dataUrl]]) },
    hash,
    out,
  });
}

/**
 * The SHA-256 (hex) of a file's bytes, read and hashed off the main thread;
 * null when it cannot be read.
 */
export function hashFileInWorker(path: string): Promise<string | null> {
  return request("hashFile", { path });
}

/** The SHA-256 of a text's UTF-8 bytes, computed off the main thread. */
export function hashTextInWorker(text: string): Promise<string> {
  return hashTextPiecesInWorker([text]);
}

/**
 * The SHA-256 of the UTF-8 bytes of a text given as pieces (joined in
 * order), computed off the main thread: the pieces are never joined here.
 */
export async function hashTextPiecesInWorker(
  pieces: ReadonlyArray<string>,
): Promise<string> {
  return request("hashText", { texts: await sendTexts([pieces]) });
}

/**
 * Writes a text, given as pieces (joined in order), as UTF-8, whole or not
 * at all, off the main thread.
 */
export async function writeTextInWorker(
  path: string,
  pieces: ReadonlyArray<string>,
): Promise<void> {
  await request("writeText", { path, texts: await sendTexts([pieces]) });
}

/** Whether every text is valid base64 (checked off the main thread). */
export async function checkBase64InWorker(texts: string[]): Promise<boolean> {
  return request("checkBase64", {
    texts: await sendTexts(texts.map((text) => [text])),
  });
}

/** Writes base64 content to a file; false when it is not valid base64. */
export async function writeFileBase64InWorker(
  path: string,
  base64: string,
): Promise<boolean> {
  return request("writeBase64", { path, texts: await sendTexts([[base64]]) });
}

export type SyncFileSource = { path: string } | { dataUrl: string };

/** A section of a file to write: each record's JSON text, as pieces. */
export type PackSection = { id: string; records: string[][] };

/** Builds and writes a sync file at `out` in the worker. */
export async function packSyncFileInWorker(
  out: string,
  header: SyncPackageHeader,
  sections: PackSection[],
  expectStamp?: string | null,
): Promise<{
  checksum: string;
  size: number;
  changed?: true;
  stamp?: string;
}> {
  const texts = await sendTexts(sections.flatMap((section) => section.records));
  return request("pack", {
    out,
    header,
    sections: sections.map((section): PackRequest["sections"][number] => ({
      id: section.id,
      records: section.records.length,
    })),
    texts,
    expectStamp,
  });
}
