/**
 * Zotero's side of the sync worker (syncWorker.ts). One worker, started on
 * first use and stopped when it has been idle for a while or the plugin
 * shuts down. Requests carry only paths and small values; bulk bytes move
 * between the worker and the disk, never through Zotero's main thread.
 */
import { config } from "../../../package.json";
import type { SyncPackageHeader } from "./syncPackage";
import type { PackRecord, ReadResult } from "./syncWorker";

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
export function readSyncFileInWorker(
  path: string,
  options: { known?: string; headerOnly?: boolean } = {},
): Promise<ReadResult> {
  return request("read", { path, ...options });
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

export function hashDataUrlInWorker(
  dataUrl: string,
): Promise<{ hash: string; mime: string; size: number } | null> {
  return request("hashDataUrl", { dataUrl });
}

export function encodeFileInWorker(
  path: string,
  mime: string,
): Promise<string | null> {
  return request("encodeFile", { path, mime });
}

/** A file's content as base64, or null when it cannot be read. */
export function readFileBase64InWorker(path: string): Promise<string | null> {
  return request("readBase64", { path });
}

/**
 * Copies a file to `out`, checking its bytes against `hash`; false when it
 * cannot be read or does not match.
 */
export function saveFileInWorker(
  source: SyncFileSource,
  hash: string,
  out: string,
): Promise<boolean> {
  return request("saveFile", { source, hash, out });
}

/** The SHA-256 of a text's UTF-8 bytes, computed off the main thread. */
export function hashTextInWorker(text: string): Promise<string> {
  return hashTextPiecesInWorker([text]);
}

/**
 * The SHA-256 of the UTF-8 bytes of a text given as pieces (joined in
 * order), computed off the main thread: the pieces are never joined here.
 */
export function hashTextPiecesInWorker(
  pieces: ReadonlyArray<string>,
): Promise<string> {
  return request("hashText", { pieces });
}

/** Writes a text as UTF-8, whole or not at all, off the main thread. */
export async function writeTextInWorker(
  path: string,
  text: string,
): Promise<void> {
  await request("writeText", { path, text });
}

/** Whether every text is valid base64 (checked off the main thread). */
export function checkBase64InWorker(texts: string[]): Promise<boolean> {
  return request("checkBase64", { texts });
}

/** Writes base64 content to a file; false when it is not valid base64. */
export function writeFileBase64InWorker(
  path: string,
  base64: string,
): Promise<boolean> {
  return request("writeBase64", { path, base64 });
}

export type SyncFileSource = { path: string } | { dataUrl: string };

export type PackSection = { id: string; records: PackRecord[] };

/** Builds and writes a sync file at `out` in the worker. */
export function packSyncFileInWorker(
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
  return request("pack", { out, header, sections, expectStamp });
}
