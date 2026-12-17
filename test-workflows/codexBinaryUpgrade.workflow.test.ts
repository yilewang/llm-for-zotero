import { assert } from "chai";
import {
  destroyCachedCodexAppServerProcess,
  getOrCreateCodexAppServerProcess,
  type CodexAppServerProcess,
} from "../src/utils/codexAppServerProcess";
import { getRuntimePlatformInfo } from "../src/utils/runtimePlatform";

/**
 * The plugin keeps one Codex app-server running for the whole Zotero
 * session. When the user upgrades Codex on disk, that old process keeps
 * running but starts the new install's helper programs (such as
 * `codex-code-mode-host`) beside its original path. The versions disagree,
 * so every tool call in code mode fails. The next request for the process
 * must notice the changed binary and start the new one, without killing a
 * turn that is still running on the old one.
 */
describe("workflow: Codex upgraded on disk while its app-server runs", function () {
  this.timeout(30000);

  const info = getRuntimePlatformInfo();
  const cacheKey = "codex_binary_upgrade_test";
  let root = "";
  let codexPath = "";
  const opened: CodexAppServerProcess[] = [];

  /**
   * A fake `codex app-server`: answers each request with the given version
   * in its user agent, which is all `initialize` needs.
   */
  async function installFakeCodex(version: string) {
    const script = [
      "#!/bin/sh",
      "while IFS= read -r line; do",
      `  id=$(printf '%s' "$line" | sed -n 's/.*"id":\\([0-9][0-9]*\\).*/\\1/p')`,
      `  [ -n "$id" ] && printf '{"id":%s,"result":{"userAgent":"fake_codex/${version}"}}\\n' "$id"`,
      "done",
      "",
    ].join("\n");
    await IOUtils.writeUTF8(codexPath, script);
    await IOUtils.setPermissions(codexPath, 0o755);
  }

  async function open(): Promise<CodexAppServerProcess> {
    const proc = await getOrCreateCodexAppServerProcess(cacheKey, {
      codexPath,
    });
    if (!opened.includes(proc)) opened.push(proc);
    return proc;
  }

  /** onClose calls its listener at once for a closed connection. */
  async function isClosed(proc: CodexAppServerProcess): Promise<boolean> {
    let closed = false;
    proc.onClose(() => (closed = true))();
    return closed;
  }

  beforeEach(async function () {
    if (info.platform === "windows") this.skip();
    root = PathUtils.join(
      PathUtils.tempDir,
      `llm-codex-upgrade-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    await IOUtils.makeDirectory(PathUtils.join(root, "bin"), {
      createAncestors: true,
    });
    codexPath = PathUtils.join(root, "bin", "codex");
    await installFakeCodex("0.167.0");
  });

  afterEach(async function () {
    for (const proc of opened.splice(0)) {
      destroyCachedCodexAppServerProcess(cacheKey, proc, { codexPath });
      await proc.destroyAndWait().catch(() => undefined);
    }
    if (root)
      await IOUtils.remove(root, { recursive: true, ignoreAbsent: true });
    root = "";
  });

  it("keeps the running process while the binary is unchanged", async function () {
    const first = await open();
    assert.strictEqual(await open(), first);
    assert.isFalse(await isClosed(first));
  });

  it("starts the upgraded binary and stops the old process when it is idle", async function () {
    const old = await open();
    await installFakeCodex("0.172.0-upgraded");

    const fresh = await open();
    assert.notStrictEqual(fresh, old, "the upgraded binary gets a new process");
    assert.isTrue(await isClosed(old), "the idle old process is stopped");
    assert.strictEqual(await open(), fresh, "the new process is reused");
  });

  it("lets a running turn finish on the old process before stopping it", async function () {
    const old = await open();
    const releaseTurn = old.holdActiveTurn();
    await installFakeCodex("0.172.0-upgraded");

    const fresh = await open();
    assert.notStrictEqual(fresh, old);
    assert.isFalse(
      await isClosed(old),
      "the old process stays while its turn runs",
    );
    releaseTurn();
    assert.isTrue(await isClosed(old), "and stops once that turn ends");
  });
});
