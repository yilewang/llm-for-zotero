import { config } from "../../package.json";
import {
  betaUpdateListUrl,
  pluginRepoSlug,
  releaseListApiUrl,
  releasePageUrl,
  resetPluginUpdateNotesCache,
  versionFromTag,
  type AvailableUpdate,
  type PluginUpdateDeps,
  type ReleaseNotes,
} from "./pluginUpdate";

/**
 * Gecko and network adapters for the update indicator. Workflow tests
 * replace them through `setPluginUpdateDepsForTest`, so no test reaches
 * GitHub or AddonManager.
 */

const REQUEST_TIMEOUT_MS = 15000;

type AddonInstallLike = {
  version: string;
  install: () => unknown;
  addListener: (listener: object) => void;
  removeListener: (listener: object) => void;
};

async function checkForUpdate(): Promise<AvailableUpdate | null> {
  const { AddonManager } = ChromeUtils.importESModule(
    "resource://gre/modules/AddonManager.sys.mjs",
  ) as { AddonManager: any };
  const addon = await AddonManager.getAddonByID(config.addonID);
  if (!addon) return null;
  return new Promise<AvailableUpdate | null>((resolve, reject) => {
    let found: AddonInstallLike | null = null;
    addon.findUpdates(
      {
        onUpdateAvailable(_addon: unknown, install: AddonInstallLike) {
          found = install;
        },
        onNoUpdateAvailable() {},
        onUpdateFinished(_addon: unknown, error?: number) {
          if (found) resolve({ version: found.version, handle: found });
          else if (error) reject(new Error(`update check failed: ${error}`));
          else resolve(null);
        },
      },
      AddonManager.UPDATE_WHEN_USER_REQUESTED,
    );
  });
}

/** A beta found in the beta list: installed from its download link. */
type BetaDownload = { url: string; hash: string | null };

type BetaListEntry = {
  version?: unknown;
  update_link?: unknown;
  update_hash?: unknown;
  applications?: {
    zotero?: { strict_min_version?: unknown; strict_max_version?: unknown };
  };
};

function compareVersions(a: string, b: string): number {
  return Services.vc.compare(a, b);
}

function runsOnThisZotero(entry: BetaListEntry): boolean {
  const app = entry.applications?.zotero;
  const min =
    typeof app?.strict_min_version === "string" ? app.strict_min_version : "";
  const max =
    typeof app?.strict_max_version === "string" ? app.strict_max_version : "";
  const zotero = Zotero.version;
  if (min && compareVersions(zotero, min) < 0) return false;
  if (max && compareVersions(zotero, max) > 0) return false;
  return true;
}

/**
 * Zotero's own check reads only the stable list (every build points its
 * update address there), so betas are looked up here, in the list the
 * release tool writes for every release, beta or stable.
 */
async function checkForBeta(
  runningVersion: string,
): Promise<AvailableUpdate | null> {
  const slug = pluginRepoSlug();
  if (!slug) throw new Error("repository URL is not a GitHub URL");
  const xhr = await Zotero.HTTP.request("GET", betaUpdateListUrl(slug), {
    responseType: "text",
    successCodes: false,
    timeout: REQUEST_TIMEOUT_MS,
  });
  if (xhr.status !== 200) throw new Error(`GitHub returned ${xhr.status}`);
  const data = JSON.parse(xhr.responseText || "null") as {
    addons?: Record<string, { updates?: BetaListEntry[] } | undefined>;
  } | null;
  const updates = data?.addons?.[config.addonID]?.updates;
  if (!Array.isArray(updates)) throw new Error("bad beta list JSON");
  let best: { version: string; download: BetaDownload } | null = null;
  for (const entry of updates) {
    if (!entry || typeof entry !== "object") continue;
    const version = typeof entry.version === "string" ? entry.version : "";
    const url = typeof entry.update_link === "string" ? entry.update_link : "";
    if (!version || !/^https:\/\//i.test(url)) continue;
    if (compareVersions(version, runningVersion) <= 0) continue;
    if (!runsOnThisZotero(entry)) continue;
    if (best && compareVersions(version, best.version) <= 0) continue;
    const hash =
      typeof entry.update_hash === "string" && entry.update_hash
        ? entry.update_hash
        : null;
    best = { version, download: { url, hash } };
  }
  return best ? { version: best.version, handle: best.download } : null;
}

function installUpdate(
  update: AvailableUpdate,
  onFailed: () => void,
): () => void {
  if (update.beta) return installBeta(update, onFailed);
  return startInstall(update.handle as AddonInstallLike, onFailed);
}

/**
 * A beta has no AddonInstall until the user confirms: one is made from the
 * download link (checked against the list's hash), then installed the same
 * way as a stable update.
 */
function installBeta(
  update: AvailableUpdate,
  onFailed: () => void,
): () => void {
  const download = update.handle as BetaDownload;
  let removed = false;
  let remove: (() => void) | null = null;
  const { AddonManager } = ChromeUtils.importESModule(
    "resource://gre/modules/AddonManager.sys.mjs",
  ) as { AddonManager: any };
  void (
    AddonManager.getInstallForURL(download.url, {
      hash: download.hash ?? undefined,
      version: update.version,
      telemetryInfo: { source: "plugin" },
    }) as Promise<AddonInstallLike>
  ).then(
    (install) => {
      if (removed) {
        // The window closed after the user confirmed: install anyway, as a
        // stable update would, with nobody left to report a failure to.
        (install.install() as Promise<unknown> | undefined)?.catch?.(() => {});
        return;
      }
      try {
        remove = startInstall(install, onFailed);
      } catch {
        onFailed();
      }
    },
    () => {
      if (!removed) onFailed();
    },
  );
  return () => {
    removed = true;
    remove?.();
  };
}

function startInstall(
  install: AddonInstallLike,
  onFailed: () => void,
): () => void {
  const listener = {
    onDownloadFailed: onFailed,
    onDownloadCancelled: onFailed,
    onInstallFailed: onFailed,
    onInstallCancelled: onFailed,
  };
  install.addListener(listener);
  const remove = () => {
    try {
      install.removeListener(listener);
    } catch {
      // The install may already be gone.
    }
  };
  try {
    // Failure comes from the listeners. The promise is created once per
    // AddonInstall and stays rejected after a failure, so it cannot report
    // a retry; it is only observed here to avoid an unhandled rejection.
    const result = install.install();
    if (result && typeof (result as Promise<unknown>).catch === "function") {
      (result as Promise<unknown>).catch(() => {});
    }
  } catch (err) {
    remove();
    throw err;
  }
  return remove;
}

async function fetchReleases(
  page: number,
  perPage: number,
): Promise<ReleaseNotes[]> {
  const slug = pluginRepoSlug();
  if (!slug) throw new Error("repository URL is not a GitHub URL");
  const xhr = await Zotero.HTTP.request(
    "GET",
    releaseListApiUrl(slug, page, perPage),
    {
      headers: { Accept: "application/vnd.github+json" },
      responseType: "text",
      successCodes: false,
      timeout: REQUEST_TIMEOUT_MS,
    },
  );
  if (xhr.status !== 200) throw new Error(`GitHub returned ${xhr.status}`);
  const data = JSON.parse(xhr.responseText || "null") as unknown;
  if (!Array.isArray(data)) throw new Error("bad release JSON");
  const releases: ReleaseNotes[] = [];
  for (const entry of data as Array<Record<string, unknown> | null>) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.draft === true || entry.prerelease === true) continue;
    const tag = typeof entry.tag_name === "string" ? entry.tag_name : "";
    const version = versionFromTag(tag);
    if (!version) continue;
    releases.push({
      version,
      body: typeof entry.body === "string" ? entry.body : "",
      publishedAt:
        typeof entry.published_at === "string" ? entry.published_at : "",
      htmlUrl:
        typeof entry.html_url === "string" && entry.html_url
          ? entry.html_url
          : releasePageUrl(slug, version),
    });
  }
  return releases;
}

const realDeps: PluginUpdateDeps = {
  checkForUpdate,
  checkForBeta,
  installUpdate,
  fetchReleases,
};

// The test build never touches the network unless a test injects fakes.
const inertDeps: PluginUpdateDeps = {
  checkForUpdate: async () => null,
  checkForBeta: async () => null,
  installUpdate: () => {},
  fetchReleases: async () => {
    throw new Error("release notes are disabled in the test build");
  },
};

let injectedDeps: PluginUpdateDeps | null = null;

export function getPluginUpdateDeps(): PluginUpdateDeps {
  if (injectedDeps) return injectedDeps;
  return __env__ === "test" ? inertDeps : realDeps;
}

export function setPluginUpdateDepsForTest(
  deps: PluginUpdateDeps | null,
): void {
  injectedDeps = deps;
  resetPluginUpdateNotesCache();
}
