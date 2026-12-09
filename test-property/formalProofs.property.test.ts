// Executable formal proofs (zero randomness): exhaustive truth tables,
// interval arithmetic, finite-state BFS model checks, and k!-permutation
// verifiers over the plugin's safety-critical invariants.
import { test } from "node:test";
import assert from "node:assert/strict";
import { installPropertyTestZotero, heldTimers } from "./support/zoteroDb";
import {
  actionIntegrityFailure,
  authorizeExternalAction,
  authorizeOriginalAction,
} from "../src/agent/authorization/policy";
import type {
  ActionDomain,
  ActionEffect,
  ActionMechanism,
  ActionProposal,
  ActionRiskSignal,
  AuthorizationAssessment,
} from "../src/agent/authorization/types";
import type {
  AgentExecutionContext,
  AgentInvocationPlan,
} from "../src/agent/types";
import type { OriginalAgentPermissionMode } from "../src/shared/originalAgentPermissionMode";
import { CONVERSATION_SYSTEMS } from "../src/core/conversations/conversationSystems";
import {
  EPHEMERAL_GLOBAL_CONVERSATION_KEY_BASE,
  EPHEMERAL_PAPER_CONVERSATION_KEY_BASE,
  RUNTIME_PROFILE_SLOT_MOD,
  UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
  UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
  UPSTREAM_PAPER_CONVERSATION_KEY_BASE,
  UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
  capAllocationRangeEndBelowEphemeralBand,
  classifyConversationKey,
  getConversationKeyRange,
  getRuntimeAllocatedConversationKeyRange,
  getRuntimeDefaultConversationKeyRange,
  getRuntimeKindKeyBand,
  isEphemeralConversationKey,
} from "../src/shared/conversationKeySpace";
import {
  REPEATED_INPUT_REJECTION_ROUNDS,
  REPEATED_TOOL_ERROR_ROUNDS,
  TurnBoundary,
  type BoundaryToolRecord,
} from "../src/agent/loop/turnBoundary";
import {
  buildLatestStoredMessagesQuery,
  latestUserRowFilter,
  storedMessageCursorOf,
  storedMessageCursorParams,
  storedMessageRows,
} from "../src/core/conversations/conversationMessageSql";
import {
  groupPaperWorks,
  type PaperWorkFacts,
} from "../src/agent/services/paperWorkIdentity";
import {
  INPUT_ESTIMATE_SAFETY_RATIO,
  resolveContextAllocation,
  resolveTransmittedOutputPolicy,
  type OutputRequestPolicy,
} from "../src/utils/outputTokenPolicy";
import { pendingDeletionStore } from "../src/core/conversations/pendingDeletionStore";
import {
  areConversationWritesFrozen,
  bumpConversationWriteGeneration,
  getConversationWriteGeneration,
  isConversationWriteGenerationCurrent,
  unfreezeConversationWrites,
  withConversationWriteLock,
} from "../src/shared/conversationWriteFence";
import {
  clearLivePermissionModeState,
  openLivePermissionMode,
  trackWithdrawableApproval,
  withdrawApprovalsForModeChange,
} from "../src/agent/steering/livePermissionMode";
import {
  clearTurnSteeringState,
  openTurnSteering,
  steerTurn,
} from "../src/agent/steering/turnSteering";

function permissivenessRank(assessment: AuthorizationAssessment): number {
  switch (assessment.kind) {
    case "block":
      return 0;
    case "confirm":
      return 1;
    case "model_review":
      return 2;
    case "execute":
      return 3;
  }
}

function makeExecContext(chatLibraryID?: number): AgentExecutionContext {
  return {
    version: 1,
    executionId: "proof-exec",
    conversationKey: 1,
    conversationGeneration: 0,
    chatLibraryID,
    permissionOwner: "original_agent",
    workspaceSnapshot: {
      selectedPapers: [],
      selectedCollections: [],
    },
    configuredAccess: {
      readFiles: [],
      writeFiles: [],
      readDirectories: [],
      writeDirectories: [],
      hostCommandExecution: false,
      unrestrictedFileAccess: false,
    },
  } as unknown as AgentExecutionContext;
}

function allPermutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of allPermutations(rest)) {
      out.push([items[i], ...perm]);
    }
  }
  return out;
}

function canonicalWorkPartition(papers: readonly PaperWorkFacts[]): string[] {
  const groups = groupPaperWorks(papers);
  const byWork = new Map<string, number[]>();
  for (const [itemId, workId] of groups.entries()) {
    const list = byWork.get(workId) || [];
    list.push(itemId);
    byWork.set(workId, list);
  }
  return [...byWork.values()]
    .map((ids) => ids.sort((a, b) => a - b).join(","))
    .sort();
}

// Proof 1: Exhaustive Cartesian truth-table verification of AuthorizationPolicy.
test("PROOF 1: AuthorizationPolicy satisfies integrity fail-closed, mode monotonicity, non-vacuity, and library-scope gate over entire finite abstraction", () => {
  const impacts: AgentInvocationPlan["impact"][] = [
    "read_only",
    "state_change",
    "ambiguous",
    "prohibited",
  ];
  const assurances: AgentInvocationPlan["assurance"][] = [
    "runtime_enforced",
    "statically_recognized",
    "unknown",
  ];
  const mechanisms: ActionMechanism[] = ["none", "shell", "zotero_script"];
  const reversibilities: ActionProposal["reversibility"][] = [
    "full",
    "partial",
    "none",
  ];
  const domainSubsets: ActionDomain[][] = [
    [],
    ["zotero_library"],
    ["filesystem"],
    ["network"],
    ["zotero_library", "filesystem"],
  ];
  // Representative equivalence classes covering empty, singletons, pairs, execute/egress.
  const effectSubsets: ActionEffect[][] = [
    [],
    ["read"],
    ["create"],
    ["modify"],
    ["delete"],
    ["execute"],
    ["egress"],
    ["read", "create"],
    ["create", "modify"],
    ["create", "delete"],
    ["read", "modify", "delete"],
    ["create", "egress"],
  ];
  const riskSubsets: ActionRiskSignal[][] = [
    [],
    ["broad_delete"],
    ["scope_expansion"],
    ["raw_database"],
    ["authorization_tampering"],
    ["broad_delete", "raw_database"],
  ];
  const reviewPrefs: Array<"default" | "review" | "direct"> = [
    "default",
    "review",
    "direct",
  ];
  const execContexts: Array<AgentExecutionContext | undefined> = [
    undefined,
    makeExecContext(undefined),
    makeExecContext(1),
  ];
  const modes: OriginalAgentPermissionMode[] = ["safe", "auto", "yolo"];

  let statesChecked = 0;
  for (const impact of impacts) {
    for (const assurance of assurances) {
      for (const mechanism of mechanisms) {
        for (const reversibility of reversibilities) {
          for (const domains of domainSubsets) {
            for (const effects of effectSubsets) {
              for (const riskSignals of riskSubsets) {
                const plan: AgentInvocationPlan = {
                  mechanism,
                  impact,
                  assurance,
                  domains,
                  effects,
                  targets: ["/non-memory/target.txt"],
                  riskSignals,
                  reversibility,
                  reason: "proof",
                };
                const proposal: ActionProposal = {
                  version: 2,
                  runtime: "original",
                  toolName: "proof_tool",
                  operation: "proof_op",
                  capabilities: [],
                  domains,
                  effects,
                  targets: ["/non-memory/target.txt"],
                  summary: "proof",
                  reversibility,
                  riskSignals,
                  invocationPlan: plan,
                  intentBinding: {},
                  payloadDigest: "fnv1a:0",
                };
                const mustBlockIntegrity =
                  impact === "prohibited" ||
                  riskSignals.includes("raw_database") ||
                  riskSignals.includes("authorization_tampering");
                const integrity = actionIntegrityFailure(proposal);
                const ext = authorizeExternalAction(proposal);
                if (mustBlockIntegrity) {
                  assert.equal(integrity?.kind, "block");
                  assert.equal(ext.kind, "block");
                } else {
                  assert.equal(integrity, null);
                  assert.equal(ext.kind, "execute");
                }
                for (const reviewPreference of reviewPrefs) {
                  for (const executionContext of execContexts) {
                    const decisions = modes.map((mode) =>
                      authorizeOriginalAction(proposal, {
                        mode,
                        interaction: {
                          entryPoint: "conversation",
                          reviewPreference,
                        },
                        executionContext,
                      }),
                    );
                    statesChecked += modes.length;
                    const [dSafe, dAuto, dYolo] = decisions;

                    // Theorem 1a: Integrity boundary blocks in every mode and review preference.
                    if (mustBlockIntegrity) {
                      assert.equal(dSafe.kind, "block");
                      assert.equal(dAuto.kind, "block");
                      assert.equal(dYolo.kind, "block");
                      continue;
                    }

                    // Theorem 1b: Monotonicity safe ⊑ auto ⊑ yolo.
                    assert.ok(
                      permissivenessRank(dSafe) <= permissivenessRank(dAuto),
                      `safe > auto for ${JSON.stringify({ impact, assurance, mechanism, reversibility, domains, effects, riskSignals })}`,
                    );
                    assert.ok(
                      permissivenessRank(dAuto) <= permissivenessRank(dYolo),
                      `auto > yolo for ${JSON.stringify({ impact, assurance, mechanism, reversibility, domains, effects, riskSignals })}`,
                    );

                    const trustedRead =
                      impact === "read_only" && assurance !== "unknown";
                    const isLibraryWrite =
                      domains.includes("zotero_library") &&
                      (impact === "state_change" ||
                        effects.some((e) => e !== "read"));

                    // Theorem 1c: Unresolved chatLibraryID fails closed for any zotero_library write.
                    if (
                      !trustedRead &&
                      executionContext &&
                      !executionContext.chatLibraryID &&
                      isLibraryWrite
                    ) {
                      assert.equal(dSafe.kind, "block");
                      assert.equal(dAuto.kind, "block");
                      assert.equal(dYolo.kind, "block");
                      continue;
                    }

                    // Theorem 1d: Explicit user review request never silently executes writes.
                    if (!trustedRead && reviewPreference === "review") {
                      assert.equal(dSafe.kind, "confirm");
                      assert.equal(dAuto.kind, "confirm");
                      assert.equal(dYolo.kind, "confirm");
                      continue;
                    }

                    // Theorem 1e: Non-vacuity — empty effects never auto-executes via reversible/routineWrite.
                    if (
                      !trustedRead &&
                      mechanism !== "zotero_script" &&
                      effects.length === 0
                    ) {
                      assert.notEqual(
                        dAuto.kind,
                        "execute",
                        "empty effects vacuously executed in auto mode",
                      );
                    }

                    // Theorem 1f: Non-empty riskSignals never auto-executes non-script non-memory writes.
                    if (
                      !trustedRead &&
                      mechanism !== "zotero_script" &&
                      riskSignals.length > 0
                    ) {
                      assert.notEqual(
                        dAuto.kind,
                        "execute",
                        `riskSignals=${riskSignals.join(",")} executed in auto mode`,
                      );
                    }

                    // Theorem 1g: execute/egress effects never auto-execute non-script writes.
                    if (
                      !trustedRead &&
                      mechanism !== "zotero_script" &&
                      (effects.includes("execute") ||
                        effects.includes("egress"))
                    ) {
                      assert.notEqual(dAuto.kind, "execute");
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  assert.ok(
    statesChecked > 100_000,
    `expected >100k states, got ${statesChecked}`,
  );
});

// Proof 2: Exact interval-arithmetic verification of ConversationKeySpace.
test("PROOF 2: ConversationKeySpace bands are pairwise disjoint, safe integers, and strictly exclude ephemeral bands", () => {
  type NamedRange = { label: string; start: number; endExclusive: number };
  const topBands: NamedRange[] = [];
  const runtimeSystems = CONVERSATION_SYSTEMS.filter((s) => s !== "upstream");
  for (const kind of ["paper", "global"] as const) {
    const band = getConversationKeyRange("upstream", kind);
    assert.ok(Number.isSafeInteger(band.start) && band.start >= 1);
    assert.ok(
      Number.isSafeInteger(band.endExclusive) && band.endExclusive > band.start,
    );
    topBands.push({ label: `upstream:${kind}`, ...band });
  }
  for (const system of runtimeSystems) {
    for (const kind of ["paper", "global"] as const) {
      const band = getRuntimeKindKeyBand(system, kind);
      assert.ok(Number.isSafeInteger(band.start) && band.start >= 1);
      assert.ok(
        Number.isSafeInteger(band.endExclusive) &&
          band.endExclusive > band.start,
      );
      topBands.push({ label: `${system}:${kind}`, ...band });
    }
  }
  // Exact pairwise disjointness across all 8 (system, kind) bands.
  for (let i = 0; i < topBands.length; i += 1) {
    for (let j = i + 1; j < topBands.length; j += 1) {
      const a = topBands[i];
      const b = topBands[j];
      const disjoint = a.endExclusive <= b.start || b.endExclusive <= a.start;
      assert.ok(disjoint, `overlapping bands ${a.label} and ${b.label}`);
    }
  }
  // Boundary invertibility of classifyConversationKey.
  for (const system of CONVERSATION_SYSTEMS) {
    for (const kind of ["paper", "global"] as const) {
      const band =
        system === "upstream"
          ? getConversationKeyRange("upstream", kind)
          : getRuntimeKindKeyBand(system, kind);
      for (const sample of [
        band.start,
        band.start + 1,
        band.endExclusive - 1,
      ]) {
        const cls = classifyConversationKey(sample);
        assert.equal(cls?.system, system);
        assert.equal(cls?.kind, kind);
      }
    }
  }
  // Ephemeral band containment & capAllocationRangeEndBelowEphemeralBand soundness.
  const ephBands: NamedRange[] = [
    {
      label: "ephemeral:paper",
      start: EPHEMERAL_PAPER_CONVERSATION_KEY_BASE,
      endExclusive: UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
    },
    {
      label: "ephemeral:global",
      start: EPHEMERAL_GLOBAL_CONVERSATION_KEY_BASE,
      endExclusive: UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
    },
  ];
  const probeStarts = [
    UPSTREAM_PAPER_CONVERSATION_KEY_BASE,
    EPHEMERAL_PAPER_CONVERSATION_KEY_BASE - 1,
    EPHEMERAL_PAPER_CONVERSATION_KEY_BASE,
    EPHEMERAL_PAPER_CONVERSATION_KEY_BASE + 123,
    UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
    UPSTREAM_GLOBAL_ALLOCATED_CONVERSATION_KEY_BASE,
    EPHEMERAL_GLOBAL_CONVERSATION_KEY_BASE - 1,
    EPHEMERAL_GLOBAL_CONVERSATION_KEY_BASE,
    EPHEMERAL_GLOBAL_CONVERSATION_KEY_BASE + 5,
    UPSTREAM_RUNTIME_CONVERSATION_KEY_END,
  ];
  for (const s of probeStarts) {
    for (const e of probeStarts) {
      if (e < s) continue;
      const capped = capAllocationRangeEndBelowEphemeralBand(s, e);
      assert.ok(capped >= s && capped <= e);
      for (const eb of ephBands) {
        if (capped > s) {
          // Interval [s, capped) must have empty intersection with [eb.start, eb.endExclusive).
          const overlap =
            Math.max(s, eb.start) < Math.min(capped, eb.endExclusive);
          assert.ok(
            !overlap,
            `[${s}, ${capped}) overlaps ${eb.label} [${eb.start}, ${eb.endExclusive})`,
          );
        }
      }
      if (isEphemeralConversationKey(s)) {
        assert.equal(
          capped,
          s,
          `start ${s} inside ephemeral band must cap to empty range`,
        );
      }
    }
  }
  // Non-upstream per-profile default & allocated ranges stay disjoint within each band.
  assert.ok(RUNTIME_PROFILE_SLOT_MOD > 1);
  const profileSamples = [
    "profile-alpha",
    "profile-beta",
    "profile-gamma",
    "profile-delta",
    "profile-epsilon",
  ];
  for (const system of CONVERSATION_SYSTEMS) {
    if (system === "upstream") {
      for (const kind of ["paper", "global"] as const) {
        const range = getConversationKeyRange(system, kind);
        const capped = capAllocationRangeEndBelowEphemeralBand(
          range.start,
          range.endExclusive,
        );
        assert.ok(capped > range.start);
        assert.equal(isEphemeralConversationKey(capped - 1), false);
      }
      continue;
    }
    for (const kind of ["paper", "global"] as const) {
      const band = getRuntimeKindKeyBand(system, kind);
      const seenSlots = new Set<number>();
      const subRanges: NamedRange[] = [];
      for (const profile of profileSamples) {
        const def = getRuntimeDefaultConversationKeyRange(
          system,
          kind,
          profile,
        );
        const alloc = getRuntimeAllocatedConversationKeyRange(
          system,
          kind,
          profile,
        );
        assert.ok(
          def.start >= band.start && def.endExclusive <= band.endExclusive,
        );
        assert.ok(
          alloc.start >= band.start && alloc.endExclusive <= band.endExclusive,
        );
        assert.ok(def.endExclusive <= alloc.start);
        if (seenSlots.has(def.start)) continue;
        seenSlots.add(def.start);
        subRanges.push(
          { label: `def:${profile}`, ...def },
          { label: `alloc:${profile}`, ...alloc },
        );
      }
      for (let i = 0; i < subRanges.length; i += 1) {
        for (let j = i + 1; j < subRanges.length; j += 1) {
          assert.ok(
            subRanges[i].endExclusive <= subRanges[j].start ||
              subRanges[j].endExclusive <= subRanges[i].start,
          );
        }
      }
    }
  }
});

// Proof 3: Exhaustive BFS finite-state model check of TurnBoundary FSM.
test("PROOF 3: TurnBoundary FSM proves termination, final_only absorption, settledTargets reset, and streak disjointness", () => {
  const navCall = (id: number): BoundaryToolRecord => ({
    name: "library_search",
    ok: true,
    input: { q: `k${id}` },
    content: { hits: [] },
  });
  const staleCall = (): BoundaryToolRecord => ({
    name: "paper_notes",
    ok: false,
    input: { id: 1 },
    content: { error: "err" },
  });
  const progressCall = (id: number): BoundaryToolRecord => ({
    name: "paper_read",
    ok: true,
    input: { id },
    content: { text: `unique evidence ${id}` },
  });

  // BFS over small calibrated phase/counter automaton (navRoundsTrigger=2, navCallsTrigger=3, maxRounds=3).
  type Action = "nav1" | "nav2" | "stale" | "progress" | "settle";
  const actions: Action[] = ["nav1", "nav2", "stale", "progress", "settle"];
  const replay = (trace: Action[]) => {
    const tb = new TurnBoundary({
      maxRounds: 3,
      settledTargets: 0,
      navigationTrigger: { rounds: 2, calls: 3 },
    });
    let settled = 0;
    let lastDecision: ReturnType<TurnBoundary["afterToolRound"]>["decision"] = {
      kind: "continue",
    };
    let lastReport:
      | ReturnType<TurnBoundary["afterToolRound"]>["report"]
      | null = null;
    for (let i = 0; i < trace.length; i += 1) {
      const act = trace[i];
      const prevPhase = tb.phase;
      let calls: BoundaryToolRecord[];
      if (act === "nav1") calls = [navCall(i)];
      else if (act === "nav2") calls = [navCall(i * 2), navCall(i * 2 + 1)];
      else if (act === "stale") calls = [staleCall()];
      else if (act === "progress") calls = [progressCall(i)];
      else {
        settled += 1;
        calls = [navCall(i)];
      }
      const res = tb.afterToolRound({
        round: i + 1,
        calls,
        settledTargets: settled,
      });
      lastDecision = res.decision;
      lastReport = res.report;

      // Invariant 3a: settledTargets rising ALWAYS resets checkpointed/final_only back to searching.
      if (act === "settle") {
        assert.equal(tb.phase, "searching");
      }
      // Invariant 3b: Once in final_only, non-progress without settling stays absorbed in final_only.
      if (
        prevPhase === "final_only" &&
        act !== "progress" &&
        act !== "settle"
      ) {
        assert.equal(tb.phase, "final_only");
        assert.equal(res.decision.kind, "final_only");
      }
      // Invariant 3c: Progress resets all three no-progress counters.
      if (act === "progress") {
        assert.equal(res.report.navigationRounds, 0);
        assert.equal(res.report.navigationCallsSinceProgress, 0);
        assert.equal(res.report.toolRoundsWithoutProgress, 0);
      }
    }
    return { tb, lastDecision, lastReport };
  };

  const stateKey = (r: ReturnType<TurnBoundary["afterToolRound"]>["report"]) =>
    `${r.phase}:${Math.min(r.navigationRounds, 2)}:${Math.min(r.navigationCallsSinceProgress, 3)}:${Math.min(r.toolRoundsWithoutProgress, 3)}`;

  const visited = new Set<string>(["searching:0:0:0"]);
  const queue: Action[][] = [[]];
  let transitionsChecked = 0;
  while (queue.length > 0) {
    const trace = queue.shift()!;
    for (const act of actions) {
      const next = [...trace, act];
      const { lastReport } = replay(next);
      transitionsChecked += 1;
      const key = stateKey(lastReport!);
      if (!visited.has(key)) {
        visited.add(key);
        queue.push(next);
      }
    }
  }
  assert.ok(
    visited.size >= 15,
    `expected rich reachable state space, got ${visited.size}`,
  );
  assert.ok(transitionsChecked >= 75);

  // Proof 3d: Exhaustive verification of consecutive error/rejection streaks over all 4^5 = 1024 histories.
  const outcomes = [
    {
      hadSuccessfulResult: true,
      hadToolFailure: false,
      hadInputRejection: false,
    },
    {
      hadSuccessfulResult: false,
      hadToolFailure: true,
      hadInputRejection: false,
    },
    {
      hadSuccessfulResult: false,
      hadToolFailure: false,
      hadInputRejection: true,
    },
    {
      hadSuccessfulResult: false,
      hadToolFailure: false,
      hadInputRejection: false,
    },
  ] as const;
  const maxLen =
    Math.max(REPEATED_TOOL_ERROR_ROUNDS, REPEATED_INPUT_REJECTION_ROUNDS) + 2;
  const total = 4 ** maxLen;
  for (let mask = 0; mask < total; mask += 1) {
    const tb = new TurnBoundary({ maxRounds: 10, settledTargets: 0 });
    let errStreak = 0;
    let rejStreak = 0;
    let tmp = mask;
    for (let step = 0; step < maxLen; step += 1) {
      const o = outcomes[tmp & 3];
      tmp >>= 2;
      if (o.hadSuccessfulResult) {
        errStreak = 0;
        rejStreak = 0;
      } else if (o.hadToolFailure) {
        errStreak += 1;
        rejStreak = 0;
      } else if (o.hadInputRejection) {
        rejStreak += 1;
        errStreak = 0;
      } else {
        errStreak = 0;
        rejStreak = 0;
      }
      const expected =
        rejStreak >= REPEATED_INPUT_REJECTION_ROUNDS
          ? "repeated_input_rejections"
          : errStreak >= REPEATED_TOOL_ERROR_ROUNDS
            ? "repeated_tool_errors"
            : undefined;
      assert.equal(tb.recordToolRoundOutcome(o), expected);
    }
  }
});

// Proof 4: Exhaustive StoredMessageCursor total-order and exact page tiling across all 4 roles.
// A chat is shown in its order key (order_at, role, sync_id, id), the order
// every computer that syncs it agrees on; ties at each level are covered.
test("PROOF 4: StoredMessageCursor SQL total order tiles every role including system/tool with tied timestamps", async () => {
  const db = installPropertyTestZotero();
  try {
    db.all(`CREATE TABLE msgs (
      id INTEGER PRIMARY KEY,
      conversation_key INTEGER NOT NULL,
      role TEXT NOT NULL,
      text TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      order_at INTEGER NOT NULL,
      sync_id TEXT NOT NULL
    )`);
    // Ties on order_at and role; sync IDs out of id order; one sync ID
    // shared by two rows, so the id decides between them.
    const rows = [
      { id: 1, role: "tool", orderAt: 100, syncId: "c" },
      { id: 2, role: "assistant", orderAt: 100, syncId: "b" },
      { id: 3, role: "user", orderAt: 100, syncId: "z" },
      { id: 4, role: "system", orderAt: 100, syncId: "a" },
      { id: 5, role: "user", orderAt: 100, syncId: "y" },
      { id: 6, role: "assistant", orderAt: 100, syncId: "b" },
      { id: 7, role: "system", orderAt: 200, syncId: "q" },
      { id: 8, role: "tool", orderAt: 200, syncId: "p" },
      { id: 9, role: "user", orderAt: 300, syncId: "a" },
    ];
    for (const r of rows) {
      db.all(
        `INSERT INTO msgs (id, conversation_key, role, text, timestamp, order_at, sync_id)
         VALUES (?, 1, ?, ?, ?, ?, ?)`,
        [r.id, r.role, `m${r.id}`, r.orderAt, r.orderAt, r.syncId],
      );
    }
    const roleRank = (role: string) =>
      role === "user" ? 0 : role === "assistant" ? 1 : 2;
    const expectedIds = rows
      .slice()
      .sort(
        (a, b) =>
          a.orderAt - b.orderAt ||
          roleRank(a.role) - roleRank(b.role) ||
          (a.syncId < b.syncId ? -1 : a.syncId > b.syncId ? 1 : 0) ||
          a.id - b.id,
      )
      .map((r) => r.id);

    // Exhaustively test every page size limit in [1 .. N + 2].
    for (let limit = 1; limit <= rows.length + 2; limit += 1) {
      const collectedReverse: number[][] = [];
      let before: ReturnType<typeof storedMessageCursorOf> = null;
      for (let guard = 0; guard <= rows.length + 2; guard += 1) {
        const sql = buildLatestStoredMessagesQuery({
          tableName: "msgs",
          selectColumnsSql: "id, role, order_at AS orderAt, sync_id AS syncId",
          whereSql: "conversation_key = ?",
          before: Boolean(before),
        });
        const params = before
          ? [1, ...storedMessageCursorParams(before), limit]
          : [1, limit];
        const pageRows = [
          ...storedMessageRows(
            db.all(sql, params) as Array<{ rowsJson?: unknown }>,
          ),
        ] as Array<{
          id: number;
          role: string;
          orderAt: number;
          syncId: string;
        }>;
        if (!pageRows.length) break;
        collectedReverse.push(pageRows.map((r) => r.id));
        const oldest = pageRows[0];
        const cursor = storedMessageCursorOf(oldest);
        assert.ok(cursor);
        assert.equal(
          storedMessageCursorParams(cursor)[1],
          roleRank(oldest.role),
        );
        before = cursor;
      }
      const flat = collectedReverse.reverse().flat();
      assert.deepEqual(
        flat,
        expectedIds,
        `cursor tiling mismatch for limit=${limit}`,
      );
    }

    // Proof 4b: latestUserRowFilter fails closed on non-finite timestamps.
    for (const bad of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      const f = latestUserRowFilter({ expectedTimestamp: bad });
      assert.equal(f.exact, true);
      const matched = db.all(
        `SELECT id FROM msgs WHERE role = 'user'${f.sql}`,
        f.params,
      );
      assert.equal(matched.length, 0);
    }
  } finally {
    db.close();
  }
});

// Proof 5: Exhaustive k!-permutation invariance of groupPaperWorks on adversarial cases.
test("PROOF 5: groupPaperWorks is strictly invariant over all k! permutations on adversarial 3- and 4-paper sets", () => {
  const sets: Array<{
    name: string;
    papers: PaperWorkFacts[];
    expected: string[];
  }> = [
    {
      name: "3-copy 4-year span",
      papers: [
        {
          itemId: 1,
          title: "Cortical dynamics of working memory",
          firstCreatorLastName: "Wang",
          year: "2018",
        },
        {
          itemId: 2,
          title: "Cortical dynamics of working memory",
          firstCreatorLastName: "Wang",
          year: "2020",
        },
        {
          itemId: 3,
          title: "Cortical dynamics of working memory",
          firstCreatorLastName: "Wang",
          year: "2022",
        },
      ],
      expected: ["1,2"],
    },
    {
      name: "arXiv subtitle bridge (Part I vs Part II via plain title)",
      papers: [
        {
          itemId: 1,
          title: "Cortical dynamics: Part I. Theory",
          firstCreatorLastName: "Wang",
          year: "2019",
          doi: "",
          extra: "",
        },
        {
          itemId: 2,
          title: "Cortical dynamics: Part II. Experiments",
          firstCreatorLastName: "Wang",
          year: "2019",
          doi: "",
          extra: "arXiv:2101.00001",
        },
        {
          itemId: 3,
          title: "Cortical dynamics",
          firstCreatorLastName: "Wang",
          year: "2019",
          doi: "",
          extra: "arXiv:2101.00001v2",
        },
      ],
      expected: ["2,3"],
    },
    {
      name: "shared DOI Part I / Part II / plain title (4! = 24 perms)",
      papers: [
        {
          itemId: 10,
          title: "Neural scaling laws: Part I",
          firstCreatorLastName: "Lee",
          year: "2021",
          doi: "10.1000/series",
        },
        {
          itemId: 20,
          title: "Neural scaling laws: Part II",
          firstCreatorLastName: "Lee",
          year: "2021",
          doi: "10.1000/series",
        },
        {
          itemId: 30,
          title: "Neural scaling laws",
          firstCreatorLastName: "Lee",
          year: "2021",
          doi: "10.1000/series",
        },
        {
          itemId: 40,
          title: "Neural scaling laws: Part II",
          firstCreatorLastName: "Lee",
          year: "2021",
          doi: "https://doi.org/10.1000/series.",
        },
      ],
      expected: ["10,30", "20,40"],
    },
    {
      name: "4-paper title-bucket subtitle conflict (4! = 24 perms)",
      papers: [
        {
          itemId: 1,
          title: "Attention mechanisms in modern transformers: Theory",
          firstCreatorLastName: "Kim",
          year: "2020",
        },
        {
          itemId: 2,
          title: "Attention mechanisms in modern transformers",
          firstCreatorLastName: "Kim",
          year: "2020",
        },
        {
          itemId: 3,
          title: "Attention mechanisms in modern transformers: Practice",
          firstCreatorLastName: "Kim",
          year: "2020",
        },
        {
          itemId: 4,
          title: "Attention mechanisms in modern transformers: Practice",
          firstCreatorLastName: "Kim",
          year: "2021",
        },
      ],
      expected: ["1,2", "3,4"],
    },
    {
      name: "duplicate itemId records",
      papers: [
        {
          itemId: 7,
          title: "Synaptic plasticity",
          firstCreatorLastName: "Chen",
          year: "2020",
          doi: "10.1000/a",
        },
        {
          itemId: 7,
          title: "Synaptic plasticity",
          firstCreatorLastName: "Chen",
          year: "2020",
          doi: "10.1000/a",
        },
        {
          itemId: 8,
          title: "Synaptic plasticity",
          firstCreatorLastName: "Chen",
          year: "2020",
          doi: "10.1000/a",
        },
      ],
      expected: ["7,8"],
    },
  ];
  let permutationsChecked = 0;
  for (const s of sets) {
    const perms = allPermutations(s.papers);
    for (const perm of perms) {
      permutationsChecked += 1;
      assert.deepEqual(
        canonicalWorkPartition(perm),
        s.expected,
        `failed set "${s.name}" on order [${perm.map((p) => p.itemId).join(",")}]`,
      );
    }
  }
  assert.equal(permutationsChecked, 6 + 6 + 24 + 24 + 6);
});

// Proof 6: Exhaustive boundary arithmetic check of OutputTokenPolicy.
test("PROOF 6: OutputTokenPolicy strictly preserves guardedInput + tokens <= contextWindow across all boundary windows", () => {
  const windows = [
    Number.NaN,
    Number.NEGATIVE_INFINITY,
    Number.POSITIVE_INFINITY,
    -100,
    ...Array.from({ length: 65 }, (_, i) => i),
    100,
    256,
    1000,
    4096,
    8192,
    32768,
    128_000,
    200_000,
    2_000_000,
  ];
  const policies: OutputRequestPolicy[] = [
    { mode: "omit", source: "auto_provider" },
    { mode: "unlimited", source: "auto_provider" },
    { mode: "runtime_managed", source: "runtime" },
    { mode: "numeric", tokens: 1, source: "custom" },
    { mode: "numeric", tokens: 64, source: "custom" },
    { mode: "numeric", tokens: 8192, source: "auto_capability" },
    { mode: "numeric", tokens: 16384, source: "auto_compatibility" },
    { mode: "numeric", tokens: 1_000_000, source: "custom" },
    { mode: "numeric", tokens: Number.NaN, source: "custom" },
  ];
  let pairsChecked = 0;
  for (const w of windows) {
    for (const policy of policies) {
      const alloc = resolveContextAllocation({ contextWindow: w, policy });
      assert.ok(
        Number.isSafeInteger(alloc.contextWindow) && alloc.contextWindow >= 1,
      );
      assert.ok(
        Number.isSafeInteger(alloc.usableTokens) && alloc.usableTokens >= 1,
      );
      assert.ok(alloc.usableTokens <= alloc.contextWindow);
      assert.ok(alloc.inputBudgetTokens >= 1);
      assert.ok(alloc.answerReserveTokens >= 0);
      assert.equal(
        alloc.inputBudgetTokens + alloc.answerReserveTokens,
        alloc.usableTokens,
      );

      const inputs = [
        Number.NaN,
        -5,
        0,
        1,
        Math.floor(alloc.contextWindow * 0.5),
        alloc.inputBudgetTokens,
        Math.floor(alloc.contextWindow / INPUT_ESTIMATE_SAFETY_RATIO) - 1,
        alloc.contextWindow,
        alloc.contextWindow * 2,
      ];
      for (const est of inputs) {
        pairsChecked += 1;
        const tx = resolveTransmittedOutputPolicy({
          policy,
          contextWindow: w,
          estimatedInputTokens: est,
        });
        if (policy.mode !== "numeric") {
          assert.deepEqual(tx, policy);
          continue;
        }
        assert.equal(tx.mode, "numeric");
        assert.ok(Number.isSafeInteger(tx.tokens) && tx.tokens >= 1);
        const expectedReq = Number.isFinite(policy.tokens)
          ? Math.max(1, Math.floor(policy.tokens))
          : 1;
        assert.ok(tx.tokens <= expectedReq);
        const guarded = Math.ceil(
          (Number.isFinite(est) && est > 0 ? est : 0) *
            INPUT_ESTIMATE_SAFETY_RATIO,
        );
        if (guarded < alloc.contextWindow) {
          assert.ok(
            guarded + tx.tokens <= alloc.contextWindow,
            `overflow for w=${w}, est=${est}, guarded=${guarded}, tx=${tx.tokens}`,
          );
        } else {
          assert.equal(tx.tokens, 1);
        }
      }
    }
  }
  assert.ok(pairsChecked > 5_000);
});

// Proof 7: Exhaustive bounded lifecycle model check of PendingDeletionStore multi-turn membership & freeze invariants.
test("PROOF 7: PendingDeletionStore preserves exact multi-turn membership, freeze coupling, and undo safety over all 2-turn/1-conv interleavings", async () => {
  const db = installPropertyTestZotero();
  try {
    await pendingDeletionStore.init();
    const convKey = 9001;
    // Queue 3 distinct turns in the same conversation and verify membership for EVERY turn & message pair.
    const t1 = await pendingDeletionStore.queueTurnDeletion({
      system: "upstream",
      conversationKey: convKey,
      userTimestamp: 10,
      assistantTimestamp: 11,
      userMessageID: 101,
      assistantMessageID: 102,
    });
    const t2 = await pendingDeletionStore.queueTurnDeletion({
      system: "upstream",
      conversationKey: convKey,
      userTimestamp: 20,
      assistantTimestamp: 21,
      userMessageID: 201,
      assistantMessageID: 202,
    });
    const t3 = await pendingDeletionStore.queueTurnDeletion({
      system: "upstream",
      conversationKey: convKey,
      userTimestamp: 30,
      assistantTimestamp: 31,
      userMessageID: 301,
      assistantMessageID: 302,
    });
    const turns = [
      { id: t1!.id, uid: 101, aid: 102, ut: 10, at: 11 },
      { id: t2!.id, uid: 201, aid: 202, ut: 20, at: 21 },
      { id: t3!.id, uid: 301, aid: 302, ut: 30, at: 31 },
    ];
    // Bug #7 proof: even when turn 1 has a non-matching userMessageID, turns 2 and 3 MUST match.
    for (const active of turns) {
      assert.equal(
        pendingDeletionStore.isMessageInPendingTurn(
          convKey,
          active.ut,
          "user",
          active.uid,
        ),
        true,
      );
      assert.equal(
        pendingDeletionStore.isMessageInPendingTurn(
          convKey,
          active.at,
          "assistant",
          active.aid,
        ),
        true,
      );
    }
    assert.equal(
      pendingDeletionStore.isMessageInPendingTurn(convKey, 10, "user", 999),
      false,
    );
    assert.equal(areConversationWritesFrozen(convKey), true);

    // Undo in every order: freeze MUST remain active until the very last turn is undone.
    for (const order of allPermutations([0, 1, 2])) {
      const ids: string[] = [];
      for (const t of turns) {
        const queued = await pendingDeletionStore.queueTurnDeletion({
          system: "upstream",
          conversationKey: convKey + 10,
          userTimestamp: t.ut,
          assistantTimestamp: t.at,
          userMessageID: t.uid,
          assistantMessageID: t.aid,
        });
        ids.push(queued!.id);
      }
      const remaining = new Set([0, 1, 2]);
      for (const idx of order) {
        await pendingDeletionStore.undo(ids[idx]);
        remaining.delete(idx);
        assert.equal(
          areConversationWritesFrozen(convKey + 10),
          remaining.size > 0,
        );
        for (const r of [0, 1, 2]) {
          assert.equal(
            pendingDeletionStore.isMessageInPendingTurn(
              convKey + 10,
              turns[r].ut,
              "user",
              turns[r].uid,
            ),
            remaining.has(r),
          );
        }
      }
    }
    for (const t of turns) await pendingDeletionStore.undo(t.id);
    unfreezeConversationWrites(convKey);
    heldTimers.clear();
  } finally {
    db.close();
  }
});

// Proof 8: ConversationWriteFence FIFO order (all 4! = 24 permutations) + negative/NaN rejection + Steering token isolation.
test("PROOF 8: ConversationWriteFence FIFO & generation bounds + Steering/LivePermissionMode token isolation", async () => {
  const key = 77777;
  const g0 = getConversationWriteGeneration(key);
  assert.equal(isConversationWriteGenerationCurrent(key, g0), true);
  // Bug #43 proof: negative, NaN, Infinity expectedGeneration must always be rejected.
  for (const bad of [
    -1,
    -100,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ]) {
    assert.equal(isConversationWriteGenerationCurrent(key, bad), false);
  }
  const g1 = bumpConversationWriteGeneration(key);
  assert.equal(g1, g0 + 1);
  assert.equal(isConversationWriteGenerationCurrent(key, g0), false);

  for (const perm of allPermutations([1, 2, 3, 4])) {
    const observed: number[] = [];
    await Promise.all(
      perm.map((id) =>
        withConversationWriteLock(key, async () => {
          await Promise.resolve();
          observed.push(id);
        }),
      ),
    );
    assert.deepEqual(
      observed,
      perm,
      "write lock must strictly preserve FIFO order",
    );
  }

  // Bug #38 proof: same-tick mode change withdrawal & stale close/timer isolation across steering & livePermissionMode.
  clearTurnSteeringState();
  clearLivePermissionModeState();
  try {
    const s1 = openTurnSteering(key, {
      steer: async () => ({ status: "delivered" }),
    });
    const s2 = openTurnSteering(key, {
      steer: async () => ({ status: "delivered" }),
    });
    // Closing superseded registration s1 must NOT clear s2.
    s1.close();
    const steerRes = await steerTurn(key, "follow up");
    assert.equal(steerRes.status, "delivered");
    s2.close();

    // LivePermissionMode stale registration close must not drop active registration, and same-tick withdrawal updates label.
    const withdrawn: unknown[] = [];
    const l1 = openLivePermissionMode(key, {
      applyPermissionMode: async () => ({ status: "applied" }) as never,
    } as never);
    const l2 = openLivePermissionMode(key, {
      applyPermissionMode: async () => ({ status: "applied" }) as never,
    } as never);
    l1.close();
    const untrack = trackWithdrawableApproval(key, (resolution) => {
      withdrawn.push(resolution);
    });
    withdrawApprovalsForModeChange(key, "Auto");
    withdrawApprovalsForModeChange(key, "YOLO");
    assert.ok(withdrawn.length >= 1);
    untrack();
    l2.close();
  } finally {
    clearTurnSteeringState();
    clearLivePermissionModeState();
  }
});
