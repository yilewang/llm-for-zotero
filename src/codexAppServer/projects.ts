import { recordOrEmpty, trimmedString } from "../core/values";
import { getOrCreateCodexAppServerProcess } from "../utils/codexAppServerProcess";
import { resolveSharedCodexAppServerPath } from "./binaryPath";
import { isCodexMethodNotFound } from "./permissionProfiles";
import { CODEX_APP_SERVER_NATIVE_PROCESS_KEY } from "./runtimeCwd";

type CodexProject = { id: string; name: string };

/** null means the installed app-server lacks project support. */
export async function listCodexProjects(): Promise<CodexProject[] | null> {
  const proc = await getOrCreateCodexAppServerProcess(
    CODEX_APP_SERVER_NATIVE_PROCESS_KEY,
    { codexPath: resolveSharedCodexAppServerPath() },
  );
  const projects = new Map<string, CodexProject>();
  const cursors = new Set<string>();
  let cursor = "";
  do {
    let page: Record<string, unknown>;
    try {
      // A slow settings request must not interrupt a running chat.
      page = recordOrEmpty(
        await proc.sendRequest("project/list", cursor ? { cursor } : {}, 8000, {
          failProcessOnTimeout: false,
        }),
      );
    } catch (error) {
      if (isCodexMethodNotFound(error)) return null;
      throw error;
    }
    if (!Array.isArray(page.data))
      throw new Error("Invalid Codex project list");
    for (const value of page.data) {
      const project = recordOrEmpty(value);
      const id = trimmedString(project.id);
      const name = trimmedString(project.name);
      if (id && name) projects.set(id, { id, name });
    }
    cursor = trimmedString(page.nextCursor);
    if (cursor && cursors.has(cursor))
      throw new Error("Repeated Codex project cursor");
    cursors.add(cursor);
  } while (cursor);
  return [...projects.values()];
}
