/**
 * One simulated computer: a worker thread that runs the plugin's real chat
 * stores, repository and sync engine on top of the Zotero stand-in.
 *
 * The test talks to it with commands (see `commands` below) through
 * computerHandle.ts. Every command runs one at a time, in order.
 */
import { parentPort, workerData } from "node:worker_threads";
import {
  addPaper,
  crashAtStatement,
  recordStatements,
  threadCpuMs,
  timeWorker,
  workerCpuMs,
  workerMs,
  paperIdOf,
  paperKeyOf,
  recordSearches,
  allItems,
  exportLibraryChanges,
  getPref,
  heldTimerCount,
  importLibraryChanges,
  installZoteroStandIn,
  loadSyncWorker,
  logs,
  markUploaded,
  setClock,
  setFileFetcher,
  setPref,
  type LibraryObjectMeta,
} from "./zoteroStandIn";

type Init = {
  name: string;
  root: string;
  zoteroUserId: number;
  downloadMode?: "always" | "on-demand";
};

const init = workerData as Init;
installZoteroStandIn(init);

const PREFIX = "extensions.zotero.llmforzotero.";
setPref(`${PREFIX}syncComputerName`, init.name);

// Plugin modules load only after the stand-in is in place.
const { setAppLogSink } = await import("../../../src/core/logging");
setAppLogSink((level, args) => {
  logs.push({
    level,
    text: args
      .map((arg) =>
        arg instanceof Error
          ? `${arg.message}\n${arg.stack || ""}`
          : typeof arg === "string"
            ? arg
            : JSON.stringify(arg),
      )
      .join(" "),
  });
});

const chatStore = await import("../../../src/utils/chatStore");
const { initUsageStore } = await import("../../../src/utils/usageStore");
const { initClaudeCodeStore } = await import("../../../src/claudeCode/store");
const { initCodexAppServerStore } =
  await import("../../../src/codexAppServer/store");
const { initAntigravityStore } =
  await import("../../../src/antigravity/storage");
const { pendingDeletionStore } =
  await import("../../../src/core/conversations/pendingDeletionStore");
const syncSectionModule =
  await import("../../../src/services/sync/syncSection");
const engine = await import("../../../src/services/sync/syncEngine");
const chatSectionModule =
  await import("../../../src/services/sync/sections/chatSection");
const { settingsSyncSection } =
  await import("../../../src/services/sync/sections/settingsSection");

await chatStore.initChatStore();
await initUsageStore();
await initClaudeCodeStore();
await initCodexAppServerStore();
await initAntigravityStore();
await pendingDeletionStore.init();
await loadSyncWorker();

/** Chats whose turn is "running" here, by conversation key. */
const runningTurns = new Set<number>();
chatSectionModule.setChatImportHooks({
  isTurnRunning: (key) => runningTurns.has(key),
  beforeWrite: async ({ conversationKey }) =>
    !runningTurns.has(conversationKey),
  afterWrite: async () => undefined,
});
syncSectionModule.registerSyncSection(chatSectionModule.chatSyncSection);
syncSectionModule.registerSyncSection(settingsSyncSection);
// Skills: folders under the plugin's data folder, synced as files.
syncSectionModule.registerSyncSection(
  (await import("../../../src/agent/skills/skillSync")).skillsSyncSection,
);

const fetchWaiters = new Map<
  string,
  (file: { version: number; bytes: Uint8Array; mtime: number } | null) => void
>();
setFileFetcher(
  (key) =>
    new Promise((resolve) => {
      fetchWaiters.set(key, resolve);
      parentPort!.postMessage({ event: "fetch", key });
    }),
);

const actions = await import("./userActions");

const commands: Record<string, (args: any) => Promise<unknown>> = {
  async setClock({ at }: { at: number }) {
    setClock(at);
  },
  createGlobalChat: () => actions.createGlobalChat(),
  createPaperChat: (args) => actions.createPaperChat(args),
  async addPaper({ title, key }: { title: string; key?: string }) {
    const id = await addPaper(title, key);
    return { id, key: paperKeyOf(id) };
  },
  async paperId({ key }: { key: string }) {
    return paperIdOf(key);
  },
  /** Starts recording the statements run, or stops and returns them. */
  async recordStatements({ on }: { on: boolean }) {
    return recordStatements(on);
  },
  /** The computer stops dead at the n-th statement matching the pattern. */
  async crashAt({ pattern, after }: { pattern: string; after?: number }) {
    crashAtStatement(pattern, after);
  },
  sendTurn: (args) => actions.sendTurn(args),
  retryLastAnswer: (args) => actions.retryLastAnswer(args),
  editLastQuestion: (args) => actions.editLastQuestion(args),
  deleteTurn: (args) => actions.deleteTurn(args),
  truncateAfter: (args) => actions.truncateAfter(args),
  deleteChat: (args) => actions.deleteChat(args),
  trimLikeOlderVersion: (args) => actions.trimLikeOlderVersion(args),
  readByPages: (args) => actions.readByPages(args),
  readWhole: (args) => actions.readWhole(args),
  storedMessages: ({ key }) => actions.storedMessages(key),
  highlight: (args) => actions.highlight(args),
  seedCodexThread: () => actions.seedCodexThread(),
  readCodexThread: () => actions.readCodexThread(),
  timedPageReads: (args) => actions.timedPageReads(args),
  renameChat: (args) => actions.renameChat(args),
  renameBeforeSyncTitle: (args) => actions.renameBeforeSyncTitle(args),
  writeSkill: (args) => actions.writeSkill(args),
  skillChangedAt: () => actions.skillChangedAt(),
  readSkill: (args) => actions.readSkill(args),
  setSkillFileExecutable: (args) => actions.setSkillFileExecutable(args),
  skillExecutables: (args) => actions.skillExecutables(args),
  fillChats: (args) => actions.fillChats(args),
  forkAt: (args) => actions.forkAt(args),
  sendPicture: (args) => actions.sendPicture(args),
  sendGeneratedImage: (args) => actions.sendGeneratedImage(args),
  sendOldUpload: (args) => actions.sendOldUpload(args),
  sendFigureAnswer: (args) => actions.sendFigureAnswer(args),
  figureRecipes: () => actions.figureRecipes(),
  addPdf: (args) => actions.addPdf(args),
  addLocalCrop: (args) => actions.addLocalCrop(args),
  overwriteLocalCrop: (args) => actions.overwriteLocalCrop(args),
  showFigures: (args) => actions.showFigures(args),
  noteFigures: (args) => actions.noteFigures(args),
  saveFromEarlierFigures: (args) => actions.saveFromEarlierFigures(args),
  removeFile: (args) => actions.removeFile(args),
  cleanUpFiles: () => actions.cleanUpFiles(),
  pictures: () => actions.pictures(),
  pictureCaptions: () => actions.pictureCaptions(),
  /**
   * One cycle, timed: its length, and the longest time the thread went
   * without a turn for other work (a timer checking every millisecond).
   */
  async timedCycle(args: { profile?: string } = {}) {
    const inspector = await import("node:inspector/promises");
    const session = args.profile ? new inspector.Session() : null;
    if (session) {
      session.connect();
      await session.post("Profiler.enable");
      await session.post("Profiler.setSamplingInterval", { interval: 200 });
      await session.post("Profiler.start");
    }
    // The engine's own clean-up pauses (garbage collection) in this
    // thread, so a long stall shows whether it was the sync code or GC.
    const { PerformanceObserver } = await import("node:perf_hooks");
    let largestGcMs = 0;
    // How long the sync code held the thread: the most CPU time the thread
    // spent between two turns, or a garbage-collection pause if longer (GC
    // helper threads can do the work while this one waits). Unlike the
    // longest stall, a busy machine that stops scheduling the thread does
    // not count, so this is what the speed budget judges.
    let longestHeld = 0;
    let largestGcKind = "";
    // node:perf_hooks constants.NODE_PERFORMANCE_GC_*
    const gcKinds: Record<number, string> = {
      1: "minor",
      4: "major",
      8: "incremental",
      16: "weak callbacks",
    };
    const gcWatch = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.duration > longestHeld) longestHeld = entry.duration;
        if (entry.duration > largestGcMs) {
          largestGcMs = entry.duration;
          const kind = (entry as { detail?: { kind?: number } }).detail?.kind;
          largestGcKind = gcKinds[kind ?? 0] || `kind ${kind}`;
        }
      }
    });
    gcWatch.observe({ entryTypes: ["gc"] });
    let last = performance.now();
    let lastWorker = workerMs();
    let longest = 0;
    // The thread's own CPU time over the longest stall: near the stall,
    // the thread ran code all along; far below it, the thread was waiting
    // (the machine ran something else), not held by the sync code. The
    // worker's and the database's CPU time is left out, as their time is.
    const cpuMs = () => threadCpuMs() - workerCpuMs();
    let lastCpu = cpuMs();
    let longestCpu = 0;
    let watching = true;
    // The time between two turns, less the time the sync worker took (a
    // thread of its own in Zotero).
    const watch = () => {
      const at = performance.now();
      const worker = workerMs();
      const cpu = cpuMs();
      const stall = at - last - (worker - lastWorker);
      const held = Math.max(0, cpu - lastCpu);
      if (stall > longest) {
        longest = stall;
        longestCpu = held;
      }
      if (held > longestHeld) longestHeld = held;
      last = at;
      lastWorker = worker;
      lastCpu = cpu;
      if (watching) setTimeout(watch, 1);
    };
    setTimeout(watch, 1);
    timeWorker(true);
    const start = performance.now();
    await engine.syncNow("timed");
    timeWorker(false);
    const ms = performance.now() - start;
    watching = false;
    watch();
    if (session) {
      const { profile } = (await session.post("Profiler.stop")) as never as {
        profile: unknown;
      };
      (await import("node:fs")).writeFileSync(
        args.profile!,
        JSON.stringify(profile),
      );
      session.disconnect();
    }
    // Entries arrive on a later turn: let them in before reading.
    await new Promise((resolve) => setTimeout(resolve, 0));
    gcWatch.disconnect();
    return {
      ms,
      longestStallMs: longest,
      longestStallCpuMs: longestCpu,
      longestHeldMs: longestHeld,
      largestGcMs,
      largestGcKind,
      status: engine.getSyncStatus(),
    };
  },
  autoTitleChat: (args) => actions.autoTitleChat(args),
  chatDeletedOn: (args) => actions.chatDeletedOn(args),
  keepChat: (args) => actions.keepChat(args),
  async computerId() {
    return engine.getComputerId();
  },
  listChats: () => actions.listChats(),
  async appendMessage({
    key,
    role,
    text,
    timestamp,
  }: {
    key: number;
    role: "user" | "assistant";
    text: string;
    timestamp: number;
  }) {
    await chatStore.appendMessage(key, { role, text, timestamp } as never);
  },
  async turnSyncOn() {
    await engine.turnSyncOn({ data: true, mineru: false, apiKeys: false });
    return engine.getSyncStatus();
  },
  async turnSyncOff() {
    engine.turnSyncOff();
  },
  async cycle({ reason }: { reason?: string } = {}) {
    await engine.syncNow(reason || "test");
    return engine.getSyncStatus();
  },
  async status() {
    return engine.getSyncStatus();
  },
  async exportLibraryChanges() {
    return exportLibraryChanges();
  },
  async markUploaded({ versions }: { versions: Record<string, number> }) {
    markUploaded(versions);
  },
  async importLibraryChanges({
    objects,
    files,
  }: {
    objects: LibraryObjectMeta[];
    files: {
      key: string;
      version: number;
      bytes?: Uint8Array;
      mtime: number;
    }[];
  }) {
    importLibraryChanges(objects, files);
  },
  async fetched({
    key,
    file,
  }: {
    key: string;
    file: { version: number; bytes: Uint8Array; mtime: number } | null;
  }) {
    fetchWaiters.get(key)?.(file);
    fetchWaiters.delete(key);
  },
  async setRunning({ key, running }: { key: number; running: boolean }) {
    if (running) runningTurns.add(key);
    else runningTurns.delete(key);
  },
  async logs({
    since = 0,
    levels,
  }: { since?: number; levels?: string[] } = {}) {
    return logs
      .slice(since)
      .filter((entry) => !levels || levels.includes(entry.level));
  },
  async info() {
    return {
      computerId: engine.getComputerId(),
      heldTimers: heldTimerCount(),
    };
  },
  async setPref({ name, value }: { name: string; value: unknown }) {
    setPref(`${PREFIX}${name}`, value);
  },
  async setSyncChoice({
    choice,
    value,
  }: {
    choice: "data" | "mineru" | "apiKeys";
    value: boolean;
  }) {
    engine.setSyncChoice(choice, value);
  },
  /** The backups here, newest first: their reason and folder. */
  async backups() {
    return (await engine.listSyncBackups()).map(({ folder, reason, at }) => ({
      folder,
      reason,
      at,
    }));
  },
  async restoreBackup({ folder }: { folder: string }) {
    await engine.restoreSyncBackup(folder);
  },
  async keysEnabled() {
    return engine.isSyncApiKeysEnabled();
  },
  async pref({ name }: { name: string }) {
    return getPref(name);
  },
  /** Saves the model provider entries, as the Settings page does. */
  async setProviders({ groups }: { groups: unknown[] }) {
    const providers = await import("../../../src/utils/modelProviders");
    providers.setModelProviderGroups(groups as any);
  },
  async providers() {
    const providers = await import("../../../src/utils/modelProviders");
    return providers.getModelProviderGroups();
  },
  /**
   * Plays a newer plugin version on this computer: it rewrites this
   * computer's own data file in the next format and remembers that write,
   * as it would, before this version is installed again.
   */
  async rewriteOwnFileAsNewerPlugin() {
    const files = await import("../../../src/services/sync/zoteroSyncFiles");
    const pkg = await import("../../../src/services/sync/syncPackage");
    const { unzipSync, zipSync, strFromU8, strToU8 } = await import("fflate");
    const fs = await import("node:fs");
    const name = `${PREFIX}syncOwnFile`;
    const state = JSON.parse(String(getPref(name)));
    const path = await files.syncItemFilePath(
      files.getSyncItemByKey(state.itemKey)!,
    );
    if (!path) throw new Error("no own file");
    const entries = unzipSync(new Uint8Array(fs.readFileSync(path)));
    const header = JSON.parse(strFromU8(entries["header.json"]));
    header.format = pkg.SYNC_PACKAGE_FORMAT + 1;
    entries["header.json"] = strToU8(JSON.stringify(header));
    const bytes = zipSync(entries);
    fs.writeFileSync(path, bytes);
    const checksum = await pkg.sha256Hex(bytes);
    setPref(
      name,
      JSON.stringify({
        ...state,
        format: pkg.SYNC_PACKAGE_FORMAT + 1,
        checksum,
        stamp: await files.syncFileStamp(path),
        recent: [checksum, ...(state.recent || [])],
      }),
    );
    return { path, format: header.format as number };
  },
  /**
   * Plays another plugin version on this computer, from its start: it
   * syncs data of `version` and notes that, as the plugin does at startup.
   */
  async runAsPluginVersion({ version }: { version: number }) {
    const dataVersion =
      await import("../../../src/services/sync/syncDataVersion");
    dataVersion.runningSyncDataVersion.value = version;
    await dataVersion.noteSyncDataVersion();
  },
  /** The columns of the chat stores' message and chat tables, by table. */
  async chatTableColumns() {
    const tables = ((await Zotero.DB.columnQueryAsync(
      `SELECT name FROM sqlite_master WHERE type = 'table'
       AND (name LIKE 'llm\\_for\\_zotero\\_%messages' ESCAPE '\\'
         OR name LIKE 'llm\\_for\\_zotero\\_%conversations' ESCAPE '\\')
       ORDER BY name`,
    )) || []) as string[];
    const columns: Record<string, string[]> = {};
    for (const table of tables) {
      const rows = ((await Zotero.DB.queryAsync(
        `PRAGMA table_info(${table})`,
      )) || []) as Array<{ name: string }>;
      columns[table] = rows.map((row) => row.name).sort();
    }
    return columns;
  },
  /** Records the library searches made, or stops and returns them. */
  async searches({ on }: { on: boolean }) {
    return recordSearches(on);
  },
  /** The chat picture items here, trashed or not. */
  async pictureItems() {
    const files = await import("../../../src/services/sync/zoteroSyncFiles");
    return allItems()
      .filter((item) =>
        files.hashFromChatPictureTitle(String(item.getField("title") || "")),
      )
      .map((item) => ({
        key: item.key as string,
        hash: files.hashFromChatPictureTitle(String(item.getField("title"))),
        deleted: Boolean(item.deleted),
        parentKey: item.parentKey as string,
        fileName: item.fileName as string,
      }));
  },
  /** The user moves this computer's chat pictures parent to the trash. */
  async trashOwnPicturesParent() {
    const files = await import("../../../src/services/sync/zoteroSyncFiles");
    const state = JSON.parse(String(getPref(`${PREFIX}syncPictures`) || "{}"));
    const parent = files.getChatPicturesParent(state.parentKey || "");
    if (!parent) throw new Error("no pictures parent");
    await files.trashSyncItem(parent);
    return parent.key;
  },
  /**
   * Plays the first format 2 build: this computer's pictures file ("Sync
   * files") in the collection, remembered as its own. Returns its key.
   */
  async makeLegacyFilesItem() {
    const files = await import("../../../src/services/sync/zoteroSyncFiles");
    const fs = await import("node:fs");
    const own = JSON.parse(String(getPref(`${PREFIX}syncOwnFile`)));
    const collection = await files.ensureSyncCollection(own.collectionKey);
    const temp = files.newSyncFileTempPath();
    fs.writeFileSync(temp, "old pictures file");
    const item = await files.createSyncItem(
      temp,
      `[LLM for Zotero] Sync files – ${init.name}`,
      collection!,
    );
    setPref(`${PREFIX}syncOwnFilesFile`, JSON.stringify({ itemKey: item.key }));
    return item.key;
  },
  /** The format in the header of a sync file here. */
  async fileFormat({ path }: { path: string }) {
    const { unzipSync, strFromU8 } = await import("fflate");
    const fs = await import("node:fs");
    const entries = unzipSync(new Uint8Array(fs.readFileSync(path)));
    return JSON.parse(strFromU8(entries["header.json"])).format;
  },
};

let queue: Promise<void> = Promise.resolve();
parentPort!.on(
  "message",
  (message: { id: number; cmd: string; args: unknown }) => {
    // A file arriving for a download the cycle asked for must not wait for
    // that cycle to end.
    if (message.cmd === "fetched") void runCommand(message);
    else queue = queue.then(() => runCommand(message));
  },
);

async function runCommand(message: { id: number; cmd: string; args: unknown }) {
  const handler = commands[message.cmd];
  try {
    if (!handler) throw new Error(`Unknown command ${message.cmd}`);
    const result = await handler(message.args);
    parentPort!.postMessage({ id: message.id, result });
  } catch (err) {
    parentPort!.postMessage({
      id: message.id,
      error:
        err instanceof Error ? `${err.message}\n${err.stack}` : String(err),
    });
  }
}
parentPort!.postMessage({ event: "ready" });
