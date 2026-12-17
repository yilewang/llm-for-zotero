import { assert } from "chai";
import type { AgentRunEventRecord } from "../src/agent/types";
import type { Message } from "../src/modules/contextPanel/types";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

describe("workflow: an approval card withdrawn by a mode change", function () {
  this.timeout(30000);
  type Mounted = ReturnType<WorkflowTestApi["mountAgentActivityTrace"]>;
  let mounted: Mounted | null = null;

  afterEach(function () {
    mounted?.dispose();
    mounted = null;
  });

  const events = (resolved: {
    approved: boolean;
    actionId?: string;
    data?: unknown;
  }): AgentRunEventRecord[] => {
    const runId = `workflow-withdrawn-${Date.now()}`;
    return [
      {
        runId,
        seq: 1,
        eventType: "confirmation_required",
        createdAt: 1000,
        payload: {
          type: "confirmation_required",
          requestId: "perm-1",
          action: {
            toolName: "Bash",
            title: "Allow Bash?",
            mode: "approval",
            confirmLabel: "Allow",
            cancelLabel: "Deny",
            fields: [],
          },
        },
      },
      {
        runId,
        seq: 2,
        eventType: "confirmation_resolved",
        createdAt: 1100,
        payload: {
          type: "confirmation_resolved",
          requestId: "perm-1",
          ...resolved,
        },
      },
    ];
  };

  const rowTexts = (records: AgentRunEventRecord[]): string[] => {
    const api = (Zotero as any).LLMForZotero.api
      .workflowTest as WorkflowTestApi;
    const message: Message = {
      role: "assistant",
      timestamp: 1000,
      text: "",
      runMode: "agent",
      modelProviderLabel: "Claude Code",
      agentRunId: records[0].runId,
    };
    const fixture = api.mountAgentActivityTrace(message);
    mounted = fixture;
    fixture.render(records);
    const rows = fixture.root.querySelectorAll(".llm-at-row");
    const texts: string[] = [];
    for (let i = 0; i < rows.length; i++)
      texts.push(String(rows[i]?.textContent || "").trim());
    return texts;
  };

  it("reads as a re-check under the new mode, not as a cancel", function () {
    const texts = rowTexts(
      events({
        approved: false,
        actionId: "permission_mode_changed",
        data: {
          permissionModeChange: { modeLabel: "Auto approval" },
          message: "Call the same tool again.",
        },
      }),
    );
    assert.include(texts, "↻Re-checking Bash under Auto approval");
    assert.notInclude(texts.join(" "), "Cancelled");
  });

  it("names the tool a Codex approval card was for", function () {
    const records = events({
      approved: true,
      actionId: "permission_mode_changed",
      data: {
        permissionModeChange: {
          modeLabel: "Approve for me",
          toolLabel: "library_update",
        },
      },
    });
    const required = records[0].payload as { action: { toolName: string } };
    required.action.toolName = "codex_native_approval";
    const texts = rowTexts(records);
    assert.include(texts, "↻Re-checking library_update under Approve for me");
  });

  it("still reads as a cancel when the user refused", function () {
    const texts = rowTexts(events({ approved: false, actionId: "cancel" }));
    assert.include(texts.join(" "), "Cancelled Bash");
  });
});
