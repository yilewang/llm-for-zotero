/**
 * Native steering acceptance fixture: only the model is scripted. While the
 * first model call runs, the fixture queues a message in the panel's real
 * composer and presses its Steer button (or, with `byKeys`, types it in the
 * composer, presses the send key to queue it and the steer key to steer
 * it); the runtime must hand it to the next model call, record it, and the
 * panel must show it in the activity.
 */
import { sendAgentTurn } from "./agentMode/agentEngine";
import { buildAgentEngineDepsForTests, getConversationKey } from "./chat";
import { getConversationWriteGeneration } from "../../shared/conversationWriteFence";
import { getAgentRunTrace } from "../../agent/store/traceStore";
import { AgentRuntime } from "../../agent/runtime";
import { AgentToolRegistry } from "../../agent/tools/registry";
import { ActionContractService } from "../../agent/contracts/actionContract";
import { ZoteroGateway } from "../../agent/services/zoteroGateway";
import type { AgentModelMessage } from "../../agent/types";
import {
  canSteerTurn,
  steerTurn,
  type TurnSteerResult,
} from "../../agent/steering/turnSteering";
import { readSendKey, readShortcut } from "../keyboardShortcuts";
import {
  buildQueuedFollowUpThreadKey,
  enqueueQueuedFollowUp,
  getQueuedFollowUps,
  setQueuedFollowUps,
} from "./queuedFollowUps";

export type SteeringReplayResult = {
  /** Whether the Steer button was enabled while the turn ran. */
  steerButtonEnabled: boolean;
  /** The queue bar's key hint and the Steer button's tooltip then. */
  queueHint: string;
  steerButtonTitle: string;
  /** Messages the second model call received, as plain text. */
  secondCallUserTexts: string[];
  /** What steering answered after the turn's last model call. */
  lateSteer: TurnSteerResult;
  steerableAfterTurn: boolean;
  queueAfterTurn: string[];
  runStatus?: string;
  storedSteerTexts: string[];
  renderedSteerTexts: string[];
  activitySummary?: string | null;
  messageText?: string;
};

function userTexts(messages: AgentModelMessage[]): string[] {
  return messages
    .filter((message) => message.role === "user")
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : message.content
            .map((part) => ("text" in part ? String(part.text) : ""))
            .join(""),
    );
}

/** The send key's press when it is Cmd/Ctrl+Enter, else plain Enter. */
function sendKeyInit(): KeyboardEventInit {
  return readSendKey() === "accelEnter" ? accelEnter({}) : { key: "Enter" };
}

/** The steer key's press, from the saved shortcut. */
function steerKeyInit(): KeyboardEventInit {
  const steer = readShortcut("steer");
  if (!steer) throw new Error("The steer key is off");
  const has = (name: string) => steer.modifiers.includes(name as never);
  const isMac = Boolean((Zotero as { isMac?: boolean }).isMac);
  return {
    key: "Enter",
    code: "Enter",
    metaKey: (isMac && has("Accel")) || (!isMac && has("Meta")),
    ctrlKey: (!isMac && has("Accel")) || (isMac && has("Ctrl")),
    altKey: has("Alt"),
    shiftKey: has("Shift"),
  };
}

function accelEnter(extra: KeyboardEventInit): KeyboardEventInit {
  const isMac = Boolean((Zotero as { isMac?: boolean }).isMac);
  return {
    key: "Enter",
    code: "Enter",
    ...(isMac ? { metaKey: true } : { ctrlKey: true }),
    ...extra,
  };
}

function pressKey(target: HTMLElement, init: KeyboardEventInit): void {
  const win = target.ownerDocument.defaultView;
  const Ctor = (win?.KeyboardEvent ?? KeyboardEvent) as typeof KeyboardEvent;
  target.dispatchEvent(
    new Ctor("keydown", { bubbles: true, cancelable: true, ...init }),
  );
}

async function waitFor(
  check: () => boolean,
  timeoutMs = 5_000,
): Promise<boolean> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) return false;
    await Zotero.Promise.delay(20);
  }
  return true;
}

export async function exerciseSteeringReplay(
  panel: {
    body: HTMLElement;
    item: Zotero.Item;
  },
  options: { steerDuringOnlyCall?: boolean; byKeys?: boolean } = {},
): Promise<SteeringReplayResult> {
  const { body, item } = panel;
  const key = getConversationKey(item);
  const deps = buildAgentEngineDepsForTests(
    item,
    "upstream",
    getConversationWriteGeneration(key),
  );
  const registry = new AgentToolRegistry(
    new ActionContractService(new ZoteroGateway()),
  );
  registry.register(
    deps.getAgentRuntime().getToolDefinition("library_search")!,
  );
  const threadKey = buildQueuedFollowUpThreadKey({
    conversationSystem: "upstream",
    conversationKey: key,
  });
  const steeredText = "Focus on the methods section only.";
  const answer = "Here is the methods-only summary.";
  const call = {
    id: "steer-search",
    name: "library_search",
    arguments: { entity: "items", mode: "list" },
  };
  let steerButtonEnabled = false;
  let queueHint = "";
  let steerButtonTitle = "";
  let secondCallUserTexts: string[] = [];
  let lateSteer: Promise<TurnSteerResult> | null = null;
  const runtime = new AgentRuntime({
    registry,
    adapterFactory: () => {
      let round = 0;
      return {
        supportsTools: () => true,
        getCapabilities: () => ({
          streaming: true,
          toolCalls: true,
          multimodal: false,
          fileInputs: false,
          reasoning: false,
        }),
        runStep: async (params) => {
          round += 1;
          if (round === 1) {
            // The user sends a message mid-turn and presses Steer.
            const input = body.querySelector<HTMLTextAreaElement>("#llm-input");
            if (options.byKeys && input) {
              input.value = steeredText;
              pressKey(input, sendKeyInit());
            } else {
              enqueueQueuedFollowUp(threadKey, steeredText);
            }
            const button = () =>
              body.querySelector<HTMLButtonElement>(".llm-queued-input-steer");
            await waitFor(() => Boolean(button() && !button()!.disabled));
            steerButtonEnabled = Boolean(button() && !button()!.disabled);
            queueHint =
              body.querySelector(".llm-queued-input-hint")?.textContent || "";
            steerButtonTitle = button()?.title || "";
            if (options.byKeys && input) {
              // An empty draft: the steer key steers the oldest queued one.
              pressKey(input, steerKeyInit());
            } else {
              button()?.click();
            }
            if (options.steerDuringOnlyCall) {
              return {
                kind: "final" as const,
                text: answer,
                assistantMessage: {
                  role: "assistant" as const,
                  content: answer,
                },
              };
            }
            return {
              kind: "tool_calls" as const,
              calls: [call],
              assistantMessage: {
                role: "assistant" as const,
                content: "",
                tool_calls: [call],
              },
            };
          }
          secondCallUserTexts = userTexts(params.messages);
          // Sent during the last model call: the turn ends before any
          // further call could take it.
          lateSteer = steerTurn(key, "Too late for this turn.");
          return {
            kind: "final" as const,
            text: answer,
            assistantMessage: { role: "assistant" as const, content: answer },
          };
        },
      };
    },
  });
  deps.getAgentRuntime = () => runtime;
  try {
    await sendAgentTurn(
      { body, item, question: "Summarise this paper for me." },
      deps,
    );
    const late = await (lateSteer ??
      Promise.resolve<TurnSteerResult>({
        status: "rejected",
        reason: "no_active_turn",
      }));
    const message = deps.chatHistory.get(key)?.at(-1);
    const trace = await getAgentRunTrace(message?.agentRunId || "");
    if (options.steerDuringOnlyCall) {
      // The undelivered message goes back to the queue, which sends it once
      // the turn has let go of the conversation.
      await waitFor(
        () =>
          !getQueuedFollowUps(threadKey).some((entry) => entry.steering) &&
          !getQueuedFollowUps(threadKey).length,
        3_000,
      );
    } else {
      await waitFor(() => Boolean(body.querySelector(".llm-agent-steering")));
    }
    return {
      steerButtonEnabled,
      queueHint,
      steerButtonTitle,
      secondCallUserTexts,
      lateSteer: late,
      steerableAfterTurn: canSteerTurn(key),
      queueAfterTurn: getQueuedFollowUps(threadKey).map((entry) => entry.text),
      runStatus: trace.run?.status,
      storedSteerTexts: trace.events.flatMap((event) =>
        event.payload.type === "user_steering" ? [event.payload.text] : [],
      ),
      renderedSteerTexts: Array.from(
        body.querySelectorAll(".llm-agent-steering-text"),
      ).map((node) => node?.textContent || ""),
      activitySummary: body.querySelector(".llm-agent-activity-summary")
        ?.textContent,
      messageText: message?.text,
    };
  } finally {
    setQueuedFollowUps(threadKey, []);
  }
}
