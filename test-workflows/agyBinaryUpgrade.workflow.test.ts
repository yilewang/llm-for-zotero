import { assert } from "chai";
import type { AcpClient } from "../src/antigravity/acpClient";
import {
  destroyAllAgyClients,
  getOrStartAgyClient,
  holdAgyProcess,
  type AgyLaunchOptions,
} from "../src/antigravity/agyProcess";
import { getRuntimePlatformInfo } from "../src/utils/runtimePlatform";

/**
 * The plugin keeps an agy process running for the whole Zotero session,
 * like the Codex app-server. After the user upgrades agy on disk, the old
 * process would keep running against the new install's files. The next
 * request for the client must start the new agy, without stopping a turn
 * that is still running on the old one.
 */
describe("workflow: agy upgraded on disk while it runs", function () {
  this.timeout(30000);

  const info = getRuntimePlatformInfo();
  let root = "";
  let launch: AgyLaunchOptions;

  /**
   * A fake `agy acp`: answers `initialize` with the given version and every
   * other request (the readiness `session/list`) with no sessions.
   */
  async function installFakeAgy(version: string) {
    const script = [
      "#!/bin/sh",
      "while IFS= read -r line; do",
      `  id=$(printf '%s' "$line" | sed -n 's/.*"id":\\([0-9][0-9]*\\).*/\\1/p')`,
      '  [ -n "$id" ] || continue',
      '  case "$line" in',
      `    *'"method":"initialize"'*) printf '{"jsonrpc":"2.0","id":%s,"result":{"protocolVersion":1,"agentInfo":{"name":"agy","version":"${version}"}}}\\n' "$id" ;;`,
      `    *) printf '{"jsonrpc":"2.0","id":%s,"result":{"sessions":[]}}\\n' "$id" ;;`,
      "  esac",
      "done",
      "",
    ].join("\n");
    await IOUtils.writeUTF8(launch.agyPath!, script);
    await IOUtils.setPermissions(launch.agyPath!, 0o755);
  }

  /** onClose calls its listener at once for a closed connection. */
  function isClosed(client: AcpClient): boolean {
    let closed = false;
    client.onClose(() => (closed = true))();
    return closed;
  }

  beforeEach(async function () {
    if (info.platform === "windows") this.skip();
    root = PathUtils.join(
      PathUtils.tempDir,
      `llm-agy-upgrade-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    const configDir = PathUtils.join(root, "profile");
    await IOUtils.makeDirectory(PathUtils.join(root, "bin"), {
      createAncestors: true,
    });
    await IOUtils.makeDirectory(configDir, { createAncestors: true });
    launch = {
      cwd: root,
      skipPermissions: false,
      agyPath: PathUtils.join(root, "bin", "agy"),
      profile: {
        configDir,
        dataDirFromConfigDir: "data",
        dataDir: PathUtils.join(configDir, "data"),
        configSignature: "upgrade-test",
      },
    };
    await installFakeAgy("99.1.0");
  });

  afterEach(async function () {
    await destroyAllAgyClients();
    if (root)
      await IOUtils.remove(root, { recursive: true, ignoreAbsent: true });
    root = "";
  });

  it("keeps the running agy while the binary is unchanged", async function () {
    const first = await getOrStartAgyClient(launch);
    assert.strictEqual(await getOrStartAgyClient(launch), first);
    assert.isFalse(isClosed(first));
  });

  it("starts the upgraded agy and stops the idle old one", async function () {
    const old = await getOrStartAgyClient(launch);
    await installFakeAgy("99.2.0-upgraded");

    const fresh = await getOrStartAgyClient(launch);
    assert.notStrictEqual(fresh, old, "the upgraded agy gets a new process");
    assert.equal(
      fresh.getInitializeResult().agentInfo?.version,
      "99.2.0-upgraded",
    );
    assert.isTrue(isClosed(old), "the idle old process is stopped");
    assert.strictEqual(await getOrStartAgyClient(launch), fresh);
  });

  it("keeps the old agy until the turn running on it ends", async function () {
    const releaseTurn = holdAgyProcess(launch);
    const old = await getOrStartAgyClient(launch);
    await installFakeAgy("99.2.0-upgraded");

    const fresh = await getOrStartAgyClient(launch);
    assert.notStrictEqual(fresh, old);
    assert.isFalse(isClosed(old), "the old process stays while its turn runs");
    releaseTurn();
    assert.isTrue(isClosed(old), "and stops once that turn ends");
    assert.isFalse(isClosed(fresh));
  });
});
