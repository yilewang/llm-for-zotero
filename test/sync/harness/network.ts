/**
 * The test's side of the harness: starts simulated computers and plays
 * Zotero's server between them.
 *
 * The server keeps, for each library object (sync attachment, collection),
 * its latest metadata and, for attachments, its latest file. That is all
 * Zotero file sync offers the plugin: one current version per file, which a
 * computer sees only once it has synced with the server. The test decides
 * when each computer uploads and downloads, and which objects arrive.
 */
import { Worker } from "node:worker_threads";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import type { LibraryObjectMeta } from "./zoteroStandIn";

const here = path.dirname(fileURLToPath(import.meta.url));
const COMPUTER = path.join(here, "computerEntry.mjs");

type ServerObject = {
  meta: LibraryObjectMeta;
  version: number;
  /** Which computer last wrote the object. */
  from: string;
  file?: { version: number; bytes: Uint8Array; mtime: number };
};

export type ChatSnapshot = {
  /** The local conversation key; differs between computers. */
  key: number;
  title: string;
  /** "role@timestamp: text", in stored order. */
  messages: string[];
};

/** A chat without its local key, for comparing computers. */
export function canonical(
  chat: Omit<ChatSnapshot, "key"> & { key?: number },
): string {
  return JSON.stringify({ title: chat.title, messages: chat.messages });
}

export type SyncStatus = {
  state?: string;
  kind?: string;
  message?: string;
  [key: string]: unknown;
};

/** Thrown to a waiting call when its computer stopped dead (a crash test). */
export class ComputerStopped extends Error {}

export class Computer {
  private nextId = 1;
  private pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (err: Error) => void; cmd: string }
  >();
  private worker!: Worker;
  private boot = 0;
  /** Server version this computer has seen everything up to. */
  seenVersion = 0;
  running = false;

  private constructor(
    readonly name: string,
    private readonly root: string,
    private readonly network: Network,
    private readonly options: { downloadMode?: "always" | "on-demand" },
  ) {}

  /** "on-demand": Zotero fetches a file only when asked (download as needed). */
  get downloadMode(): "always" | "on-demand" {
    return this.options.downloadMode || "always";
  }

  static async start(
    name: string,
    network: Network,
    options: { downloadMode?: "always" | "on-demand" } = {},
  ): Promise<Computer> {
    const root = fs.mkdtempSync(path.join(network.root, `${name}-`));
    const computer = new Computer(name, root, network, options);
    await computer.launch();
    return computer;
  }

  /** Starts Zotero on this computer (again), with what it had on disk. */
  private async launch(): Promise<void> {
    const worker = new Worker(COMPUTER, {
      workerData: {
        name: this.name,
        root: this.root,
        zoteroUserId: this.network.zoteroUserId,
        downloadMode: this.options.downloadMode,
        seed: this.network.seed,
        boot: this.boot++,
      },
      execArgv: ["--no-warnings"],
    });
    this.worker = worker;
    await new Promise<void>((resolve, reject) => {
      worker.on("error", reject);
      worker.on("exit", (code) => {
        this.running = false;
        for (const waiter of this.pending.values()) {
          waiter.reject(
            new ComputerStopped(
              `${this.name} stopped (${code}) during ${waiter.cmd}`,
            ),
          );
        }
        this.pending.clear();
        reject(new Error(`${this.name} stopped while starting (${code})`));
      });
      worker.on("message", (message) => {
        if (message.event === "ready") {
          this.running = true;
          resolve();
        } else this.onMessage(message);
      });
    });
  }

  /** Quits (if still running) and starts again from what is on disk. */
  async restart(): Promise<void> {
    if (this.running) await this.worker.terminate();
    await this.launch();
  }

  private onMessage(message: any): void {
    if (message.event === "fetch") {
      const file = this.network.fileFor(message.key);
      void this.call("fetched", { key: message.key, file });
      return;
    }
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    if (message.error) {
      waiter.reject(new Error(`${this.name} ${waiter.cmd}: ${message.error}`));
    } else {
      waiter.resolve(message.result);
    }
  }

  call<T = unknown>(cmd: string, args: unknown = {}): Promise<T> {
    // A stopped computer's worker never answers: fail at once, not hang.
    if (!this.running) {
      return Promise.reject(
        new ComputerStopped(`${this.name} is stopped (${cmd})`),
      );
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, cmd });
      this.worker.postMessage({ id, cmd, args });
    });
  }

  /** One sync cycle. Throws when the cycle ended in an error. */
  async cycle(reason = "test"): Promise<SyncStatus> {
    const status = await this.call<SyncStatus>("cycle", { reason });
    if (status?.state === "problem" || status?.state === "error") {
      const problems = await this.call<{ level: string; text: string }[]>(
        "logs",
        {
          levels: ["error"],
        },
      );
      throw new Error(
        `${this.name}: sync cycle failed: ${JSON.stringify(status)}\n${problems
          .map((p) => p.text)
          .join("\n")}`,
      );
    }
    return status;
  }

  syncOn = false;

  async turnSyncOn(): Promise<SyncStatus> {
    this.syncOn = true;
    return this.call<SyncStatus>("turnSyncOn");
  }

  async turnSyncOff(): Promise<void> {
    this.syncOn = false;
    await this.call("turnSyncOff");
  }

  /** Every built-in chat here, in a form that can be compared across computers. */
  async chats(): Promise<ChatSnapshot[]> {
    const chats = await this.call<
      {
        key: number;
        title: string;
        messages: { role: string; text: string; timestamp: number }[];
      }[]
    >("listChats");
    return chats
      .map((chat) => ({
        key: chat.key,
        title: chat.title,
        messages: chat.messages.map(
          (m) => `${m.role}@${m.timestamp}: ${m.text}`,
        ),
      }))
      .sort((a, b) => canonical(a).localeCompare(canonical(b)));
  }

  /** The chat holding a message with this text, or undefined. */
  async chatWith(text: string): Promise<ChatSnapshot | undefined> {
    return (await this.chats()).find((chat) =>
      chat.messages.some((m) => m.endsWith(`: ${text}`)),
    );
  }

  async stop(): Promise<void> {
    if (this.running) await this.worker.terminate();
  }
}

export class Network {
  readonly root: string;
  readonly zoteroUserId = 4242;
  private objects = new Map<string, ServerObject>();
  private version = 0;
  /** Bytes of files each computer uploaded, for the storage measurement. */
  readonly uploadedBytes = new Map<string, number>();
  /** Files each computer uploaded. */
  readonly uploadedFiles = new Map<string, number>();
  /** How many times a file was uploaded, by its item's title. */
  readonly uploadsByTitle = new Map<string, number>();
  /**
   * The bytes of every file on the server. Files of items in the trash
   * still count against Zotero's storage until the trash is emptied.
   */
  storedBytes(): {
    bytes: number;
    files: number;
    items: number;
    trashedBytes: number;
  } {
    let bytes = 0;
    let files = 0;
    let items = 0;
    let trashedBytes = 0;
    for (const object of this.objects.values()) {
      if (object.meta.kind !== "item") continue;
      if (object.meta.deleted) {
        trashedBytes += object.file?.bytes.length || 0;
        continue;
      }
      items++;
      if (!object.file) continue;
      files++;
      bytes += object.file.bytes.length;
    }
    return { bytes, files, items, trashedBytes };
  }

  /** The server's items whose title starts with this, with their state. */
  itemsTitled(prefix: string): {
    key: string;
    title: string;
    deleted: boolean;
    from: string;
    parentKey?: string;
    hasFile: boolean;
  }[] {
    return [...this.objects.values()]
      .filter(
        (o) =>
          o.meta.kind === "item" &&
          (o.meta as { title: string }).title.startsWith(prefix),
      )
      .map((o) => {
        const meta = o.meta as LibraryObjectMeta & {
          kind: "item";
          title: string;
          deleted: boolean;
          parentKey?: string;
        };
        return {
          key: meta.key,
          title: meta.title,
          deleted: meta.deleted,
          from: o.from,
          parentKey: meta.parentKey,
          hasFile: Boolean(o.file),
        };
      });
  }
  get serverVersion(): number {
    return this.version;
  }
  /** The current file of each sync attachment on the server, by key. */
  serverFiles(): {
    key: string;
    from: string;
    title: string;
    bytes: Uint8Array;
  }[] {
    return [...this.objects.values()]
      .filter((o) => o.file && o.meta.kind === "item")
      .map((o) => ({
        key: o.meta.key,
        from: o.from,
        title: (o.meta as { title: string }).title,
        bytes: o.file!.bytes,
      }));
  }
  readonly computers: Computer[] = [];

  constructor(readonly seed = 1) {
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), "llm-sync-harness-"));
  }

  async addComputer(
    name: string,
    options: { downloadMode?: "always" | "on-demand" } = {},
  ): Promise<Computer> {
    // The slot is taken before the computer starts: computers started
    // together finish starting in any order, and settle() visits them in
    // this list's order, so the order must not depend on start-up time.
    const slot = this.computers.length;
    this.computers.length = slot + 1;
    const computer = await Computer.start(name, this, options);
    this.computers[slot] = computer;
    return computer;
  }

  /** Zotero uploads what the computer changed in its library. */
  async upload(computer: Computer): Promise<void> {
    const changes = await computer.call<{
      objects: LibraryObjectMeta[];
      files: { key: string; bytes: Uint8Array; mtime: number }[];
    }>("exportLibraryChanges");
    for (const meta of changes.objects) {
      const known = this.objects.get(meta.key);
      this.objects.set(meta.key, {
        ...known,
        meta,
        version: ++this.version,
        from: computer.name,
      });
    }
    const versions: Record<string, number> = {};
    for (const file of changes.files) {
      const known = this.objects.get(file.key);
      if (!known) continue;
      const version = ++this.version;
      known.version = version;
      known.from = computer.name;
      known.file = { version, bytes: file.bytes, mtime: file.mtime };
      versions[file.key] = version;
      this.uploadedBytes.set(
        computer.name,
        (this.uploadedBytes.get(computer.name) || 0) + file.bytes.length,
      );
      this.uploadedFiles.set(
        computer.name,
        (this.uploadedFiles.get(computer.name) || 0) + 1,
      );
      const title = (known.meta as { title?: string }).title || "";
      this.uploadsByTitle.set(title, (this.uploadsByTitle.get(title) || 0) + 1);
    }
    await computer.call("markUploaded", { versions });
  }

  /**
   * Zotero downloads what changed on the server. With `from`, only objects
   * last written by those computers arrive, so arrivals can be staggered.
   */
  async download(
    computer: Computer,
    options: {
      from?: string[];
      withFiles?: boolean;
      /** Objects held back: they arrive with a later download. */
      except?: string[];
    } = {},
  ): Promise<void> {
    const withFiles =
      options.withFiles ?? computer.downloadMode !== "on-demand";
    const partial = Boolean(options.from || options.except?.length);
    const objects: LibraryObjectMeta[] = [];
    const files: {
      key: string;
      version: number;
      bytes?: Uint8Array;
      mtime: number;
    }[] = [];
    let newest = computer.seenVersion;
    for (const object of this.objects.values()) {
      if (object.version <= computer.seenVersion) continue;
      if (options.from && !options.from.includes(object.from)) continue;
      if (options.except?.includes(object.meta.key)) continue;
      if (object.from === computer.name) continue;
      objects.push(object.meta);
      if (object.file) {
        files.push({
          key: object.meta.key,
          version: object.file.version,
          bytes: withFiles ? object.file.bytes : undefined,
          mtime: object.file.mtime,
        });
      }
    }
    if (!partial) {
      newest = this.version;
      computer.seenVersion = newest;
    }
    await computer.call("importLibraryChanges", { objects, files });
  }

  /** A full Zotero sync: upload, then download everything. */
  async zoteroSync(computer: Computer): Promise<void> {
    await this.upload(computer);
    await this.download(computer);
  }

  /** Sets every computer's clock (each still moves on by itself after). */
  async setTime(at: number): Promise<void> {
    await Promise.all(
      this.computers
        .filter((c) => c.running)
        .map((c) => c.call("setClock", { at })),
    );
  }

  /**
   * One round on one computer, as Zotero and the plugin would do it: Zotero
   * syncs, the plugin runs a cycle, Zotero uploads what it wrote.
   */
  async round(computer: Computer): Promise<void> {
    await this.zoteroSync(computer);
    if (computer.syncOn) await computer.cycle();
    await this.upload(computer);
  }

  /**
   * Everything settles: rounds on every running computer until a whole pass
   * changes nothing on the server. Throws if it never settles.
   */
  async settle(maxPasses = 8): Promise<number> {
    for (let pass = 1; pass <= maxPasses; pass++) {
      const before = this.version;
      for (const computer of this.computers) {
        if (computer.running) await this.round(computer);
      }
      // A second look on each computer: what others wrote this pass arrives.
      if (this.version === before && pass > 1) return pass;
    }
    // Name what keeps changing: the records rewritten in one more pass.
    const before = await this.serverRecords();
    for (const computer of this.computers) {
      if (computer.running) await this.round(computer);
    }
    const after = await this.serverRecords();
    const changing = [...after]
      .filter(([id, text]) => before.get(id) !== text)
      .map(([id]) => id);
    throw new Error(
      `sync did not settle in ${maxPasses} passes; still changing: ${changing.join(", ")}`,
    );
  }

  /** Every record in the computers' current files, by "computer/section/id". */
  async serverRecords(): Promise<Map<string, string>> {
    const { parseSyncPackage } =
      await import("../../../src/services/sync/syncPackage");
    const records = new Map<string, string>();
    for (const file of this.serverFiles()) {
      const parsed = await parseSyncPackage(file.bytes);
      if (!parsed.ok) continue;
      for (const [section, texts] of parsed.sections) {
        for (const text of texts) {
          const record = JSON.parse(text) as { id: string };
          records.set(`${file.from}/${section}/${record.id}`, text);
        }
      }
    }
    return records;
  }

  /**
   * Rewrites the files a computer last uploaded, as another plugin version
   * would have written them (`edit` changes the parsed header). The server
   * gives them a new version, so the others download them again.
   */
  async rewriteFilesOf(
    computer: Computer,
    edit: (header: Record<string, unknown>) => void,
    /** Changes a section's records (parsed) in the file that has it. */
    editSection?: {
      id: string;
      edit: (records: Array<Record<string, any>>) => void;
    },
  ): Promise<void> {
    const { unzipSync, zipSync, strFromU8, strToU8 } = await import("fflate");
    for (const object of this.objects.values()) {
      if (!object.file || object.from !== computer.name) continue;
      const entries = unzipSync(object.file.bytes);
      const header = JSON.parse(strFromU8(entries["header.json"]));
      edit(header);
      entries["header.json"] = strToU8(JSON.stringify(header));
      const name = editSection && `sections/${editSection.id}.json`;
      if (name && entries[name]) {
        const section = JSON.parse(strFromU8(entries[name]));
        editSection!.edit(section.records);
        entries[name] = strToU8(JSON.stringify(section));
      }
      const version = ++this.version;
      object.version = version;
      object.file = {
        version,
        bytes: zipSync(entries),
        mtime: object.file.mtime + 1000,
      };
    }
  }

  /** Damages the file of an item on the server (its bytes change). */
  corruptFile(key: string): void {
    const object = this.objects.get(key);
    if (!object?.file) throw new Error(`no file for ${key}`);
    const bytes = object.file.bytes.slice();
    bytes[0] ^= 0xff;
    const version = ++this.version;
    object.version = version;
    object.file = { version, bytes, mtime: object.file.mtime + 1000 };
  }

  fileFor(key: string) {
    const object = this.objects.get(key);
    return object?.file
      ? {
          version: object.file.version,
          bytes: object.file.bytes,
          mtime: object.file.mtime,
        }
      : null;
  }

  async stop(): Promise<void> {
    await Promise.all(this.computers.map((computer) => computer.stop()));
    fs.rmSync(this.root, { recursive: true, force: true });
  }
}
