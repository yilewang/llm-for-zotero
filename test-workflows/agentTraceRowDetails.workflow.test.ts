import { assert } from "chai";
import type { AgentEvent, AgentRunEventRecord } from "../src/agent/types";
import type { Message } from "../src/modules/contextPanel/types";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

/**
 * A step row's details (the tool's arguments and results, drawn as code) are
 * built when the reader opens the row. A finished run's rows start closed;
 * building all of them up front was most of the cost of opening a recorded
 * 55-step agent conversation. This holds for every runtime: the rows come
 * from the one shared activity renderer.
 */
describe("workflow: activity step details", function () {
  this.timeout(60000);
  type Mounted = ReturnType<WorkflowTestApi["mountAgentActivityTrace"]>;
  let api: WorkflowTestApi;
  const mounted: Mounted[] = [];
  // Open rows are remembered per run, so each test uses its own run.
  let runId = "";
  let runCounter = 0;

  before(function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
  });

  beforeEach(function () {
    runId = `workflow-row-details-${Date.now()}-${++runCounter}`;
  });

  afterEach(function () {
    for (const fixture of mounted.splice(0)) fixture.dispose();
  });

  const records = (
    steps: number,
    resultChars: number,
  ): AgentRunEventRecord[] => {
    const payloads: AgentEvent[] = [];
    for (let index = 0; index < steps; index++) {
      payloads.push(
        {
          type: "tool_call",
          callId: `call-${index}`,
          name: "paper_read",
          args: { itemKey: `item-${index}`, query: "evidence ".repeat(40) },
        },
        {
          type: "tool_result",
          callId: `call-${index}`,
          name: "paper_read",
          ok: true,
          actionReceipts: [],
          content: { text: "Recorded evidence. ".repeat(resultChars / 19) },
        },
      );
    }
    payloads.push({ type: "final", text: "The answer." });
    return payloads.map((payload, index) => ({
      runId,
      seq: index + 1,
      eventType: payload.type,
      createdAt: 1000 + index,
      payload,
    }));
  };
  const mount = () => {
    const message: Message = {
      role: "assistant",
      text: "The answer.",
      timestamp: 2000,
      runMode: "agent",
      agentRunId: runId,
    };
    const fixture = api.mountAgentActivityTrace(message);
    mounted.push(fixture);
    return fixture;
  };
  const closedRows = (root: HTMLElement) =>
    Array.from(
      root.querySelectorAll<HTMLDetailsElement>(
        ".llm-agent-process-action-expandable",
      ),
    ) as HTMLDetailsElement[];

  it("builds a closed row's details only when the row opens", async function () {
    const fixture = mount();
    fixture.render(records(3, 400));
    const rows = closedRows(fixture.root);
    assert.isAtLeast(rows.length, 1, fixture.root.innerHTML.slice(0, 400));
    for (const row of rows) {
      assert.isFalse(row.open);
      assert.notExists(row.querySelector(".llm-agent-process-details"));
    }
    const row = rows[0]!;
    const toggled = new Promise<void>((resolve) =>
      row.addEventListener("toggle", () => resolve(), { once: true }),
    );
    row.querySelector<HTMLElement>("summary")!.click();
    // Built in the click, before the row's native toggle opens it.
    assert.exists(
      row.querySelector(".llm-agent-process-details .llm-agent-trace-code"),
      "the opened row shows its tool details",
    );
    await toggled;
    assert.isTrue(row.open);
    // A repaint keeps the row open with its details, built once.
    fixture.render(records(3, 400));
    const repainted = closedRows(fixture.root)[0]!;
    assert.isTrue(repainted.open);
    assert.lengthOf(
      repainted.querySelectorAll(".llm-agent-process-details"),
      1,
    );
    // The other rows are still closed and unbuilt.
    for (const other of closedRows(fixture.root).slice(1))
      assert.notExists(other.querySelector(".llm-agent-process-details"));
  });

  it("builds details for a row opened from code", async function () {
    const fixture = mount();
    fixture.render(records(1, 200));
    const row = closedRows(fixture.root)[0]!;
    const toggled = new Promise<void>((resolve) =>
      row.addEventListener("toggle", () => resolve(), { once: true }),
    );
    row.open = true;
    await toggled;
    assert.exists(row.querySelector(".llm-agent-process-details"));
  });

  it("renders a long finished run without building its closed rows", function () {
    const fixture = mount();
    // About the shape of the recorded conversation: 55 steps, ~6 KB results.
    const events = records(55, 6000);
    const win = fixture.root.ownerDocument.defaultView!;
    const start = win.performance.now();
    fixture.render(events, { rebuild: true });
    const ms = win.performance.now() - start;
    assert.notExists(
      fixture.root.querySelector(".llm-agent-process-details"),
      "no closed row built its details",
    );
    assert.isBelow(ms, 100, `rendering took ${Math.round(ms)} ms`);
  });
});
