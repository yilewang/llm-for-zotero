import { assert } from "chai";
import type { AgentEvent, AgentRunEventRecord } from "../src/agent/types";
import type { Message } from "../src/modules/contextPanel/types";
import type { WorkflowTestApi } from "../src/modules/contextPanel/workflowTestTypes";

/**
 * Streamed answer text in a run's activity list.
 *
 * Every runtime records its answer as many small `message_delta` events
 * (the built-in agent, Claude Code, Codex and Antigravity all do), and the
 * activity list is rebuilt from them when a conversation opens and on every
 * repaint while a turn streams. The rules that drop replayed text must hold,
 * and the rebuild must stay proportional to the text, not to text × chunks:
 * a recorded 1,158-chunk Claude Code turn used to take half a second per
 * rebuild.
 */
describe("workflow: streamed text in the activity list", function () {
  this.timeout(120000);
  let api: WorkflowTestApi;
  const runId = "workflow-streamed-text";

  before(function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
  });

  const toRecords = (payloads: AgentEvent[]): AgentRunEventRecord[] =>
    payloads.map((payload, index) => ({
      runId,
      seq: index + 1,
      eventType: payload.type,
      createdAt: 1000 + index,
      payload,
    }));
  const delta = (text: string): AgentEvent => ({ type: "message_delta", text });
  // Another event between two chunks keeps them apart in the activity list,
  // as the raw provider events in a recorded Claude Code run did.
  const between: AgentEvent = {
    type: "provider_event",
    providerType: "profiling",
    payload: {},
  };
  const apart = (...texts: string[]): AgentEvent[] =>
    texts.flatMap((text, index) =>
      index ? [between, delta(text)] : [delta(text)],
    );
  const toolCall = (callId: string): AgentEvent => ({
    type: "tool_call",
    callId,
    name: "paper_read",
    args: { itemKey: callId },
  });
  const toolResult = (callId: string): AgentEvent => ({
    type: "tool_result",
    callId,
    name: "paper_read",
    ok: true,
    actionReceipts: [],
    content: { text: "Evidence." },
  });
  const message = (streaming: boolean): Message => ({
    role: "assistant",
    text: "",
    timestamp: 2000,
    runMode: "agent",
    agentRunId: runId,
    modelProviderLabel: "Claude Code",
    ...(streaming ? { streaming: true } : {}),
  });
  const user: Message = { role: "user", text: "Question", timestamp: 1999 };
  // A later tool step keeps the text in the list as a passage between steps;
  // a lone trailing passage is the answer itself and is shown in the bubble.
  const laterStep = [toolCall("later"), toolResult("later")];
  const project = (payloads: AgentEvent[], streaming: boolean) =>
    api.projectAgentActivityText(
      toRecords([...payloads, ...laterStep]),
      message(streaming),
      user,
    );

  const cases: Array<{
    name: string;
    events: AgentEvent[];
    expected: string[];
  }> = [
    {
      name: "joins chunks into one passage",
      events: [toolCall("a"), toolResult("a"), ...apart("Hello", " world.")],
      expected: ["Hello world."],
    },
    {
      name: "drops a whole message sent again",
      events: [
        toolCall("a"),
        toolResult("a"),
        ...apart("The answer is ready.", "The answer is ready."),
      ],
      expected: ["The answer is ready."],
    },
    {
      name: "drops a long replayed tail",
      events: [
        toolCall("a"),
        toolResult("a"),
        ...apart(
          "Intro sentence.",
          " The second sentence is here.",
          "The second sentence is here.",
        ),
      ],
      expected: ["Intro sentence. The second sentence is here."],
    },
    {
      name: "keeps short tokens that repeat by chance",
      events: [toolCall("a"), toolResult("a"), ...apart("$a_{b}", "}", "$")],
      expected: ["$a_{b}}$"],
    },
    {
      name: "replaces the text with a cumulative resend",
      events: [
        toolCall("a"),
        toolResult("a"),
        ...apart("Partial", "Partial answer, now complete."),
      ],
      expected: ["Partial answer, now complete."],
    },
    {
      name: "keeps whitespace-only chunks",
      events: [
        toolCall("a"),
        toolResult("a"),
        ...apart("First paragraph.", "\n\n", "Second paragraph."),
      ],
      expected: ["First paragraph.\n\nSecond paragraph."],
    },
    {
      name: "hides a passage already shown before a tool call",
      events: [
        toolCall("a"),
        toolResult("a"),
        delta("Same passage."),
        toolCall("b"),
        toolResult("b"),
        delta("Same passage."),
        toolCall("c"),
        toolResult("c"),
        delta("A new passage."),
      ],
      expected: ["Same passage.", "A new passage."],
    },
    {
      // Agent activity keeps rolled-back text (preserveRolledBackText).
      name: "keeps rolled-back text in agent activity",
      events: [
        toolCall("a"),
        toolResult("a"),
        delta("Keep this. Drop"),
        { type: "message_rollback", length: 4, text: "Drop" },
        between,
        delta(" And continue."),
      ],
      expected: ["Keep this. Drop And continue."],
    },
  ];

  for (const streaming of [true, false]) {
    const path = streaming ? "live" : "completed";
    for (const testCase of cases) {
      it(`${path}: ${testCase.name}`, function () {
        const actual = project(testCase.events, streaming).inlineTexts;
        assert.deepEqual(actual, testCase.expected, JSON.stringify(actual));
      });
    }
  }

  // A long answer in 3,000 small chunks (about 30,000 characters), each kept
  // apart from the next, as in the recorded Claude Code turn.
  const longStream = (): { events: AgentEvent[]; text: string } => {
    const events: AgentEvent[] = [
      toolCall("a"),
      toolResult("a"),
      delta("Start."),
    ];
    let text = "Start.";
    for (let index = 0; index < 3000; index++) {
      const chunk = index % 40 === 20 ? "\n\n" : ` word${index % 1000}`;
      events.push(between, delta(chunk));
      text += chunk;
    }
    return { events, text };
  };

  it("completed: rebuilds a long streamed answer in proportion to its text", function () {
    const { events, text } = longStream();
    const result = project(events, false);
    assert.isBelow(result.ms, 150, `rebuild took ${Math.round(result.ms)} ms`);
    assert.deepEqual(result.inlineTexts, [text]);
  });

  it("live: each repaint of a long streamed answer stays cheap", function () {
    const { events, text } = longStream();
    const records = toRecords([...events, ...laterStep]);
    const live = message(true);
    let slowest = 0;
    let total = 0;
    let last: string[] = [];
    for (let end = 10; ; end = Math.min(end + 10, records.length)) {
      const result = api.projectAgentActivityText(
        records.slice(0, end),
        live,
        user,
      );
      slowest = Math.max(slowest, result.ms);
      total += result.ms;
      last = result.inlineTexts;
      if (end === records.length) break;
    }
    assert.isBelow(
      slowest,
      50,
      `slowest repaint took ${Math.round(slowest)} ms`,
    );
    assert.isBelow(total, 3000, `all repaints took ${Math.round(total)} ms`);
    assert.deepEqual(last, [text]);
  });
});
