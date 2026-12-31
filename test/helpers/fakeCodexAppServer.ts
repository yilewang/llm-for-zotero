/**
 * A scripted Codex app server behind the stdio child surface, for workflow
 * tests that run real Codex turns through the panel without codex.
 *
 * It answers every request the plugin sends: `thread/start` opens a new
 * thread, `turn/start` streams the next scripted answer and completes the
 * turn, and any other method gets an empty result. Archiving follows codex
 * 0.167 (probed 2026-11-27): only the process that holds a thread may
 * archive it (another gets "already has an active writer"), and an archived
 * thread cannot be resumed. Its project metadata remains readable, as
 * observed on Codex 0.174. Every request is kept,
 * so a test can read what each turn sent (`requests`, `turnStarts`).
 */
import {
  createFakeStdioProcess,
  type FakeStdioProcess,
} from "./fakeStdioProcess";

export type FakeCodexRequest = {
  method: string;
  params: Record<string, unknown>;
};

export type FakeCodexAppServer = {
  /** A move made in Codex Desktop, outside the plugin. */
  setThreadProject: (threadId: string, projectId: string | null) => void;
  /** Starts a new app-server child; pass to the plugin's spawn seam. */
  launch: () => FakeStdioProcess;
  /** Every request the plugin sent, across children, in order. */
  requests: () => FakeCodexRequest[];
  /** The `turn/start` requests, in order. */
  turnStarts: () => FakeCodexRequest[];
  /** The text items of a `turn/start` input, joined. */
  turnText: (request: FakeCodexRequest) => string;
  /** How many children were launched. */
  launches: () => number;
  /** While true, `thread/archive` fails, as when codex cannot be reached. */
  setArchiveFails: (fails: boolean) => void;
  /** `thread/archive` answers after this many ms (0: at once). */
  setArchiveDelayMs: (ms: number) => void;
  /** While true, a started turn does not finish until `releaseTurns`. */
  setHoldTurns: (hold: boolean) => void;
  /** Finishes the turns held so far. */
  releaseTurns: () => void;
  /** Release a deliberately late missing-thread response after Stop. */
  releaseResumes: () => void;
  /** Finishes the turns held so far on this thread only. */
  releaseTurnsOf: (threadId: string) => void;
  /** While true, `turn/interrupt` fails, as when codex cannot take it. */
  setInterruptFails: (fails: boolean) => void;
  /** The next `count` thread starts fail, as when codex cannot start one. */
  failThreadStarts: (count: number) => void;
  /** `turn/interrupt` answers after this many ms (0: at once). */
  setInterruptDelayMs: (ms: number) => void;
  /** Requests of this method get no answer from now on, as when codex hangs on one. */
  withhold: (method: string) => void;
  /**
   * A started turn streams only the first `chars` characters of its answer
   * and then waits for `releaseTurns`; null streams whole answers again.
   */
  setPartialTurnChars: (chars: number | null) => void;
  /** Streams `part` as more text of every turn held partway through. */
  streamMore: (part: string) => void;
  /** Ends every launched app-server child, as when the connection drops. */
  disconnect: () => void;
};

const USER_AGENT = "codex_cli_rs/0.164.0 (Mac OS 15.0.0; arm64) workflow-test";

export function createFakeCodexAppServer(script: {
  /** The answers of successive turns; the last repeats. */
  answers: string[];
  /** One project per page. Omit for a server without project/list. */
  projects?: { id: string; name: string }[];
  /** The default remains a missing thread. Script recoverable failures separately. */
  resume?: (
    | "timeout"
    | "disconnect"
    | "empty"
    | "wrongThread"
    | "heldMissing"
    | "gone"
    | "ok"
  )[];
}): FakeCodexAppServer {
  const requests: FakeCodexRequest[] = [];
  const threadProjects = new Map<string, string | null>();
  // Each live thread and the child (app-server process) that writes it.
  const writers = new Map<string, FakeStdioProcess>();
  let threads = 0;
  let turns = 0;
  let launches = 0;
  let archiveFails = false;
  let archiveDelayMs = 0;
  let holdTurns = false;
  let failingThreadStarts = 0;
  const resumes = [...(script.resume || [])];
  const heldResumes: Array<() => void> = [];
  let interruptDelayMs = 0;
  let interruptFails = false;
  const withheld = new Set<string>();
  let partialTurnChars: number | null = null;
  const children: FakeStdioProcess[] = [];
  const partialTurns: Array<(part: string) => void> = [];
  const heldTurns: Array<{ threadId: string; finish: () => void }> = [];

  const answerFor = (index: number) =>
    script.answers[Math.min(index, script.answers.length - 1)] || "";

  const reply = (
    child: FakeStdioProcess,
    message: Record<string, unknown>,
  ): void => {
    const method = String(message.method || "");
    const id = message.id;
    const params = (message.params || {}) as Record<string, unknown>;
    if (id === undefined || !method) return; // a notification or a response
    requests.push({ method, params });
    if (withheld.has(method)) return;
    const respond = (result: unknown) => child.emit({ id, result });
    const fail = (message: string) =>
      child.emit({ id, error: { code: -32600, message } });
    switch (method) {
      case "initialize":
        respond({ userAgent: USER_AGENT });
        return;
      case "project/list": {
        const projects = script.projects;
        if (!projects) return fail("Method not found: project/list");
        const offset = Number(params.cursor || 0);
        return respond({
          data: projects.slice(offset, offset + 1),
          nextCursor: offset + 1 < projects.length ? String(offset + 1) : null,
        });
      }
      case "thread/read": {
        const id = String(params.threadId);
        if (!threadProjects.has(id)) return fail(`thread not loaded: ${id}`);
        return respond({
          thread: { id, projectId: threadProjects.get(id) ?? null },
        });
      }
      case "thread/start":
      case "thread/fork": {
        if (method === "thread/start" && failingThreadStarts > 0) {
          failingThreadStarts -= 1;
          fail("could not start a thread");
          return;
        }
        if (
          params.projectId &&
          script.projects &&
          !script.projects.some((p) => p.id === params.projectId)
        )
          return fail(`project not found: ${params.projectId}`);
        threads += 1;
        writers.set(`fake-thread-${threads}`, child);
        const projectId =
          script.projects && typeof params.projectId === "string"
            ? params.projectId
            : (threadProjects.get(String(params.threadId)) ?? null);
        threadProjects.set(`fake-thread-${threads}`, projectId);
        respond({
          thread: { id: `fake-thread-${threads}`, path: null, projectId },
          model: String(params.model || "gpt-fake"),
        });
        return;
      }
      case "thread/resume": {
        const threadId = String(params.threadId || "");
        switch (resumes.shift()) {
          case "timeout":
            return fail("temporary timeout");
          case "wrongThread":
            return fail("thread not found: some-other-thread");
          case "heldMissing":
            heldResumes.push(() =>
              fail(`no rollout found for thread id ${threadId}`),
            );
            return;
          case "disconnect":
            void child.kill();
            return;
          case "empty":
            return respond({});
          case "gone":
            threadProjects.delete(threadId);
            writers.delete(threadId);
            return fail(`no rollout found for thread id ${threadId}`);
          case "ok":
            writers.set(threadId, child);
            return respond({
              thread: {
                id: threadId,
                path: null,
                projectId: threadProjects.get(threadId) ?? null,
              },
              model: params.model,
            });
          default:
            return fail(`no rollout found for thread id ${threadId}`);
        }
      }
      case "thread/settings/update":
        respond({});
        child.emit({
          method: "thread/settings/updated",
          params: {
            threadId: params.threadId,
            approvalPolicy: params.approvalPolicy,
            approvalsReviewer: params.approvalsReviewer,
            activePermissionProfile: { id: params.permissions },
          },
        });
        return;
      case "turn/start": {
        const threadId = String(params.threadId || "");
        const turnId = `fake-turn-${++turns}`;
        const itemId = `fake-message-${turns}`;
        const text = answerFor(turns - 1);
        respond({ turn: { id: turnId, status: "inProgress" } });
        // After the response, as codex does: the turn's events.
        const begin = () => {
          child.emit({
            method: "turn/started",
            params: { threadId, turn: { id: turnId, status: "inProgress" } },
          });
          child.emit({
            method: "item/started",
            params: {
              threadId,
              turnId,
              item: { type: "agentMessage", id: itemId, text: "" },
            },
          });
        };
        const delta = (part: string) =>
          child.emit({
            method: "item/agentMessage/delta",
            params: { threadId, turnId, itemId, delta: part },
          });
        if (partialTurnChars !== null) {
          // The answer starts to stream and then stalls.
          const shown = text.slice(0, partialTurnChars);
          setTimeout(() => {
            begin();
            delta(shown);
          }, 20);
          partialTurns.push(delta);
          heldTurns.push({
            threadId,
            finish: () => {
              partialTurns.splice(partialTurns.indexOf(delta), 1);
              delta(text.slice(shown.length));
              child.emit({
                method: "item/completed",
                params: {
                  threadId,
                  turnId,
                  item: { type: "agentMessage", id: itemId, text },
                },
              });
              child.emit({
                method: "turn/completed",
                params: { threadId, turn: { id: turnId, status: "completed" } },
              });
            },
          });
          return;
        }
        const finish = () => {
          begin();
          delta(text);
          child.emit({
            method: "item/completed",
            params: {
              threadId,
              turnId,
              item: { type: "agentMessage", id: itemId, text },
            },
          });
          child.emit({
            method: "turn/completed",
            params: { threadId, turn: { id: turnId, status: "completed" } },
          });
        };
        if (holdTurns) heldTurns.push({ threadId, finish });
        else setTimeout(finish, 20);
        return;
      }
      case "thread/archive": {
        const threadId = String(params.threadId || "");
        const answer = () => {
          if (archiveFails) {
            fail("codex app-server is not answering");
            return;
          }
          const writer = writers.get(threadId);
          if (!writer) {
            fail(`no rollout found for thread id ${threadId}`);
            return;
          }
          if (writer !== child) {
            fail(`thread ${threadId} already has an active writer`);
            return;
          }
          writers.delete(threadId);
          respond({});
        };
        if (archiveDelayMs) setTimeout(answer, archiveDelayMs);
        else answer();
        return;
      }
      case "turn/interrupt":
        if (interruptFails) {
          fail("codex app-server could not interrupt the turn");
          return;
        }
        if (interruptDelayMs) setTimeout(() => respond({}), interruptDelayMs);
        else respond({});
        return;
      case "permissionProfile/list":
        // The built-in profiles a current codex lists.
        respond({
          data: [
            { id: ":read-only", description: "Read files only." },
            { id: ":workspace", description: "Write in the workspace." },
            { id: ":danger-full-access", description: "No sandbox." },
          ],
        });
        return;
      default:
        if (method.endsWith("/list")) {
          respond({ data: [] });
          return;
        }
        respond({});
    }
  };

  return {
    setThreadProject: (threadId, projectId) =>
      threadProjects.set(threadId, projectId),
    launch: () => {
      launches += 1;
      const child = createFakeStdioProcess();
      child.onSent((message) => reply(child, message));
      children.push(child);
      return child;
    },
    requests: () => [...requests],
    turnStarts: () =>
      requests.filter((request) => request.method === "turn/start"),
    turnText: (request) =>
      (Array.isArray(request.params.input) ? request.params.input : [])
        .map((item: { type?: unknown; text?: unknown }) =>
          item?.type === "text" && typeof item.text === "string"
            ? item.text
            : "",
        )
        .filter(Boolean)
        .join("\n"),
    launches: () => launches,
    setArchiveFails: (fails) => {
      archiveFails = fails;
    },
    setArchiveDelayMs: (ms) => {
      archiveDelayMs = ms;
    },
    setHoldTurns: (hold) => {
      holdTurns = hold;
    },
    releaseTurns: () => {
      for (const { finish } of heldTurns.splice(0)) finish();
    },
    releaseResumes: () => {
      for (const finish of heldResumes.splice(0)) finish();
    },
    releaseTurnsOf: (threadId) => {
      for (let i = heldTurns.length - 1; i >= 0; i -= 1) {
        if (heldTurns[i].threadId !== threadId) continue;
        const [{ finish }] = heldTurns.splice(i, 1);
        finish();
      }
    },
    setInterruptFails: (fails) => {
      interruptFails = fails;
    },
    failThreadStarts: (count) => {
      failingThreadStarts = count;
    },
    setInterruptDelayMs: (ms) => {
      interruptDelayMs = ms;
    },
    withhold: (method) => {
      withheld.add(method);
    },
    setPartialTurnChars: (chars) => {
      partialTurnChars = chars;
    },
    streamMore: (part) => {
      for (const delta of [...partialTurns]) delta(part);
    },
    disconnect: () => {
      for (const child of children.splice(0)) void child.kill();
    },
  };
}
