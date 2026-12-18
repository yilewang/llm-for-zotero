/**
 * Helpers for Codex installed from the Microsoft Store (the Codex / ChatGPT
 * desktop app). Such an install lives in a versioned package folder,
 *
 *   C:\Program Files\WindowsApps\OpenAI.Codex_<version>_<arch>__<publisher>\
 *
 * and the Store deletes the old folder when it updates the app. A saved
 * path therefore stops existing after every update. These helpers recognise
 * such a path and ask the Appx package repository (`Get-AppxPackage`) for
 * the folder installed now, which works for a normal user even though the
 * WindowsApps folder itself cannot be listed.
 */

export const WINDOWS_STORE_CODEX_PACKAGE_NAME = "OpenAI.Codex";
export const WINDOWS_STORE_CODEX_RELATIVE_PATH = "app\\resources\\codex.exe";

export type WindowsStoreCodexPath = {
  /** Package name without the version, e.g. `OpenAI.Codex`. */
  packageName: string;
  /** The executable's path inside the package folder. */
  relativePath: string;
};

const WINDOWS_STORE_PACKAGE_PATH_RE =
  /^[a-z]:[\\/]program files[\\/]windowsapps[\\/]([^\\/]+)[\\/](.+)$/i;
const WINDOWS_PACKAGE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

/**
 * The package name and relative executable of a WindowsApps package path,
 * or null when the path is not inside one. Handles both `\` and `/`.
 */
export function parseWindowsStoreCodexPath(
  path: string,
): WindowsStoreCodexPath | null {
  const trimmed = typeof path === "string" ? path.trim() : "";
  const match = trimmed.match(WINDOWS_STORE_PACKAGE_PATH_RE);
  if (!match) return null;
  const packageFullName = match[1] || "";
  const relativePath = (match[2] || "").replace(/\//g, "\\");
  const separator = packageFullName.indexOf("_");
  if (separator <= 0 || !relativePath) return null;
  const packageName = packageFullName.slice(0, separator);
  if (!WINDOWS_PACKAGE_NAME_RE.test(packageName)) return null;
  return { packageName, relativePath };
}

/**
 * PowerShell that prints the install folders of a package, newest version
 * first. Built-ins only; no execution-policy dependency for `-Command`.
 */
export function buildWindowsStoreCodexLookupScript(
  packageName: string,
): string {
  if (!WINDOWS_PACKAGE_NAME_RE.test(packageName)) {
    throw new Error(`Invalid Windows package name: ${packageName}`);
  }
  return (
    `Get-AppxPackage -Name '${packageName}' ` +
    "| Sort-Object { [version]$_.Version } -Descending " +
    "| ForEach-Object { $_.InstallLocation }"
  );
}

/**
 * Absolute install locations from the lookup script's stdout. Other lines
 * (warnings, empty lines) are ignored; duplicates are dropped.
 */
export function parseWindowsStoreCodexInstallLocations(
  output: string,
): string[] {
  const seen = new Set<string>();
  const locations: string[] = [];
  for (const rawLine of String(output || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!/^[a-z]:[\\/].+$/i.test(line)) continue;
    const normalized = line.replace(/\//g, "\\").replace(/\\+$/, "");
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    locations.push(normalized);
  }
  return locations;
}

export function joinWindowsStoreCodexExecutable(
  installLocation: string,
  relativePath: string,
): string {
  const base = installLocation.replace(/[\\/]+$/, "");
  const relative = relativePath.replace(/^[\\/]+/, "");
  return `${base}\\${relative}`;
}
