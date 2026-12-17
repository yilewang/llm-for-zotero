import { assert } from "chai";
import {
  normalizeClaudePermissionMode,
  DEFAULT_CLAUDE_PERMISSION_MODE,
} from "../src/shared/claudePermissionMode";
import { buildClaudePermissionOption } from "../src/shared/permissionOptions";
import { reconcileClaudePermissionMode } from "../src/claudeCode/permissionModes";
import { getAntigravityPermissionModePref } from "../src/antigravity/prefs";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

const CODEX_ASK = {
  boundary: { kind: "profile", profileId: ":workspace" },
  approvalOverride: { policy: "on-request", reviewer: "user" },
};
const CODEX_APPROVE = {
  boundary: { kind: "profile", profileId: ":workspace" },
  approvalOverride: { policy: "on-request", reviewer: "auto_review" },
};
const CODEX_FULL = {
  boundary: { kind: "profile", profileId: ":danger-full-access" },
  approvalOverride: { policy: "never", reviewer: "user" },
};

function api(): WorkflowTestApi {
  const value = (Zotero as any).LLMForZotero?.api?.workflowTest;
  assert.isOk(value, "workflow test API should be installed");
  return value as WorkflowTestApi;
}

const P = "extensions.zotero.llmforzotero.";

describe("workflow: permission defaults", function () {
  describe("Claude Code", function () {
    it("ships Auto, and an unset or unknown value reads as Auto", function () {
      assert.equal(DEFAULT_CLAUDE_PERMISSION_MODE, "auto");
      assert.equal(normalizeClaudePermissionMode(""), "auto");
      assert.equal(normalizeClaudePermissionMode("nonsense"), "auto");
      assert.equal(normalizeClaudePermissionMode(" plan "), "plan");
    });

    it("falls back to Accept edits, not Default, when Auto is disabled", function () {
      const options = [
        buildClaudePermissionOption({ id: "default" }),
        buildClaudePermissionOption({ id: "acceptEdits" }),
        buildClaudePermissionOption({ id: "auto", available: false }),
      ];
      const result = reconcileClaudePermissionMode({
        selectedId: "auto",
        options,
      });
      assert.equal(result.selectedId, "acceptEdits");
      assert.match(result.warning || "", /reset to Accept edits/);
    });
  });

  describe("Antigravity", function () {
    it("reads Auto when nothing is saved", function () {
      const key = `${P}antigravityPermissionMode`;
      const previous = Zotero.Prefs.get(key, true);
      Zotero.Prefs.clear(key, true);
      try {
        assert.equal(getAntigravityPermissionModePref(), "auto");
      } finally {
        if (previous !== undefined) Zotero.Prefs.set(key, previous, true);
      }
    });
  });

  describe("Codex", function () {
    it("uses Approve for me when nothing is saved and auto-review is on", function () {
      const result = api().resolveCodexPermissionDefault({
        guardianApprovalEnabled: true,
      });
      assert.equal(result.selectedKey, "codex:preset:approve");
      assert.deepEqual(result.executionState, CODEX_APPROVE);
    });

    it("uses Ask for approval when nothing is saved and auto-review is off", function () {
      const result = api().resolveCodexPermissionDefault({
        guardianApprovalEnabled: false,
      });
      assert.equal(result.selectedKey, "codex:preset:ask");
      assert.deepEqual(result.executionState, CODEX_ASK);
    });

    it("keeps a saved choice", function () {
      const result = api().resolveCodexPermissionDefault({
        guardianApprovalEnabled: true,
        savedState: JSON.stringify(CODEX_FULL),
      });
      assert.equal(result.selectedKey, "codex:preset:full");
      assert.deepEqual(result.executionState, CODEX_FULL);
    });
  });
});
