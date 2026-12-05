/**
 * Zotero's side of the sync worker (syncWorker.ts). One worker, started on
 * first use and stopped when it has been idle for a while or the plugin
 * shuts down. Requests carry only paths and small values; bulk bytes move
 * between the worker and the disk, never through Zotero's main thread.
 */
import { config } from "../../../package.json";
import { yieldWhenBusy } from "../../utils/mainThreadTurns";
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
/**
 * The worker holds the files of the packages read this cycle until
 * `releaseSyncFilesInWorker`: it is not stopped for being idle meanwhile
 * (a long merge between the read and the apply).
 */
let holdingFiles = false;
/**
 * The worker stopped (it failed) while holding files of packages read this
 * cycle: they are gone until the cycle reads its packages again.
 */
let heldFilesLost = false;

/** Whether files of packages read this cycle were lost with the worker. */
export function syncFilesLostInWorker(): boolean {
  return heldFilesLost;
}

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
    if (!pending.size && !holdingFiles) stopSyncWorker();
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
  if (holdingFiles) heldFilesLost = true;
  holdingFiles = false;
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
  if (!options.headerOnly) holdingFiles = true;
  return request("read", { path, ...options });
}

/** A checked file of a package read this cycle, or null. */
export function readIncomingFileInWorker(
  path: string,
  id: string,
): Promise<Uint8Array | null> {
  return request("file", { path, id });
}

/** Lets the worker drop the packages read this cycle. */
export async function releaseSyncFilesInWorker(): Promise<void> {
  heldFilesLost = false;
  if (!worker) return;
  await request("release", {});
  holdingFiles = false;
  if (!pending.size) armIdleStop();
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
  return request("hashText", { text });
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

export type PackSection = {
  id: string;
  records: Array<{ id: string; text: string; file?: SyncFileSource }>;
};

/**
 * Builds and writes a sync file at `out` in the worker. Pictures stored as
 * data URLs are sent one by one ahead of the pack, giving Zotero a turn
 * between them.
 */
export async function packSyncFileInWorker(
  out: string,
  header: SyncPackageHeader,
  sections: PackSection[],
  expectStamp?: string | null,
): Promise<{
  checksum: string;
  size: number;
  dropped: string[];
  changed?: true;
  stamp?: string;
}> {
  const job = `${Date.now()}-${++nextId}`;
  const packed: Array<{ id: string; records: PackRecord[] }> = [];
  for (const section of sections) {
    const records: PackRecord[] = [];
    for (const record of section.records) {
      const file = record.file;
      if (file && "dataUrl" in file) {
        await yieldWhenBusy();
        await request("stage", { job, id: record.id, dataUrl: file.dataUrl });
        records.push({
          id: record.id,
          text: record.text,
          file: { staged: true },
        });
      } else {
        records.push({ id: record.id, text: record.text, file });
      }
    }
    packed.push({ id: section.id, records });
  }
  return request("pack", { job, out, header, sections: packed, expectStamp });
}
