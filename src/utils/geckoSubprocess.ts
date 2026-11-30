import { getRuntimePlatformInfo } from "./runtimePlatform";

/**
 * Minimal view of Firefox's Subprocess module, the only way a Zotero plugin
 * can start a program on the user's computer.
 */
export type GeckoSubprocessPipe = {
  readString?: () => Promise<string>;
  write?: (data: string) => Promise<number>;
  close?: (force?: boolean) => Promise<void>;
};

export type GeckoSubprocessProcess = {
  pid?: number;
  stdin?: GeckoSubprocessPipe;
  stdout?: GeckoSubprocessPipe;
  stderr?: GeckoSubprocessPipe;
  wait?: () => Promise<{ exitCode?: number }>;
  kill?: (timeoutMs?: number) => Promise<{ exitCode?: number }>;
};

export type GeckoSubprocessCallOptions = {
  command: string;
  arguments?: string[];
  environment?: Record<string, string>;
  environmentAppend?: boolean;
  workdir?: string;
  stderr?: "ignore" | "stdout" | "pipe";
};

export type GeckoSubprocess = {
  call: (
    options: GeckoSubprocessCallOptions,
  ) => Promise<GeckoSubprocessProcess>;
};

export function loadGeckoSubprocess(): GeckoSubprocess {
  const CU = (globalThis as any).ChromeUtils;
  let Subprocess: any;
  if (CU?.importESModule) {
    try {
      const mod = CU.importESModule(
        "resource://gre/modules/Subprocess.sys.mjs",
      );
      Subprocess = mod.Subprocess || mod.default || mod;
    } catch {
      /* fall back to the legacy module */
    }
  }
  if (!Subprocess?.call && CU?.import) {
    try {
      const mod = CU.import("resource://gre/modules/Subprocess.jsm");
      Subprocess = mod.Subprocess || mod;
    } catch {
      /* reported below */
    }
  }
  if (!Subprocess?.call) {
    throw new Error(
      "Subprocess module not available in this Zotero environment",
    );
  }
  return Subprocess as GeckoSubprocess;
}

/** Reads a pipe to its end. Read errors end the read. */
export async function readGeckoSubprocessPipe(
  pipe: GeckoSubprocessPipe | undefined,
): Promise<string> {
  let out = "";
  try {
    while (pipe?.readString) {
      const chunk = await pipe.readString();
      if (!chunk) break;
      out += chunk;
    }
  } catch {
    /* the process went away */
  }
  return out;
}

/** How long bridge lookups such as `command -v node` may take. */
export const GECKO_LOOKUP_TIMEOUT_MS = 15_000;

/**
 * Runs a short command and returns its output, or null when it fails. With
 * `timeoutMs`, a command that has not finished by then is killed and the
 * result is null.
 */
export async function runGeckoSubprocessForOutput(
  Subprocess: GeckoSubprocess,
  options: GeckoSubprocessCallOptions,
  timeoutMs?: number,
): Promise<string | null> {
  let proc: GeckoSubprocessProcess | undefined;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    const run = (async (): Promise<string | null> => {
      proc = await Subprocess.call({ stderr: "stdout", ...options });
      const [output, result] = await Promise.all([
        readGeckoSubprocessPipe(proc.stdout),
        proc.wait?.() ?? Promise.resolve({ exitCode: 0 }),
      ]);
      if (typeof result?.exitCode === "number" && result.exitCode !== 0) {
        return null;
      }
      return output;
    })();
    if (!timeoutMs || timeoutMs <= 0) return await run;
    // A killed command makes `run` settle later; its result is not used.
    run.catch(() => undefined);
    const timedOut = new Promise<null>((resolve) => {
      timeoutId = setTimeout(() => resolve(null), timeoutMs);
    });
    const result = await Promise.race([run, timedOut]);
    if (result === null && timeoutId !== undefined) {
      // Kill a command that is still running; a finished one ignores it.
      await proc?.kill?.(500).catch(() => undefined);
    }
    return result;
  } catch {
    return null;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

/** Kill the given PIDs, ignoring individual failures. */
export async function killPids(
  pids: number[],
  Subprocess: GeckoSubprocess,
): Promise<void> {
  const uniquePids = Array.from(
    new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 1)),
  );
  if (!uniquePids.length) return;
  const platform = getRuntimePlatformInfo();
  const command =
    platform.platform === "windows"
      ? `taskkill /F ${uniquePids.map((pid) => `/PID ${pid}`).join(" ")}`
      : `kill -9 ${uniquePids.join(" ")}`;
  await runGeckoSubprocessForOutput(
    Subprocess,
    {
      command: platform.shellPath,
      arguments: [platform.shellFlag, command],
    },
    5000,
  );
}

/**
 * Parse lines of `ParentProcessId ProcessId` into a map from child PID to parent PID.
 */
export function parseProcessParentMap(output: string): Map<number, number> {
  const parentMap = new Map<number, number>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length >= 2) {
      const ppid = Number.parseInt(parts[0], 10);
      const pid = Number.parseInt(parts[1], 10);
      if (Number.isInteger(pid) && Number.isInteger(ppid) && pid > 0) {
        parentMap.set(pid, ppid);
      }
    }
  }
  return parentMap;
}

/**
 * Check if candidatePid is rootPid or a descendant of rootPid using parentMap.
 */
export function isDescendantPid(
  candidatePid: number,
  rootPid: number,
  parentMap: Map<number, number>,
): boolean {
  if (candidatePid === rootPid) return true;
  let current = candidatePid;
  const visited = new Set<number>();
  while (current > 1 && !visited.has(current)) {
    visited.add(current);
    const ppid = parentMap.get(current);
    if (ppid === undefined || ppid === null) break;
    if (ppid === rootPid) return true;
    current = ppid;
  }
  return false;
}

export async function getProcessParentMap(
  Subprocess: GeckoSubprocess,
): Promise<Map<number, number>> {
  const platform = getRuntimePlatformInfo();
  const command =
    platform.platform === "windows"
      ? `wmic process get ParentProcessId,ProcessId 2>nul || powershell -NoProfile -Command "Get-CimInstance Win32_Process | ForEach-Object { \\"$($_.ParentProcessId) $($_.ProcessId)\\" }"`
      : `ps -A -o ppid,pid`;
  const output = await runGeckoSubprocessForOutput(
    Subprocess,
    {
      command: platform.shellPath,
      arguments: [platform.shellFlag, command],
    },
    5000,
  );
  if (!output) return new Map();
  return parseProcessParentMap(output);
}

/** The processes below `rootPid` in `parentMap`, not `rootPid` itself. */
export function listDescendantPids(
  rootPid: number,
  parentMap: Map<number, number>,
): number[] {
  return [...parentMap.keys()].filter(
    (pid) => pid !== rootPid && isDescendantPid(pid, rootPid, parentMap),
  );
}

/**
 * Stops a process and every process it started. Killing only the shell a
 * command runs in leaves its children running, re-parented to the system.
 * The tree is read before the kill, while the children still name their
 * parent; a process that detaches itself from the tree is not reached.
 */
export async function terminateGeckoProcessTree(
  Subprocess: GeckoSubprocess,
  proc: GeckoSubprocessProcess,
): Promise<void> {
  const rootPid = proc.pid;
  const descendants =
    typeof rootPid === "number" && rootPid > 1
      ? listDescendantPids(rootPid, await getProcessParentMap(Subprocess))
      : [];
  try {
    await proc.kill?.();
  } catch {
    /* already gone */
  }
  await killPids(descendants, Subprocess);
}
