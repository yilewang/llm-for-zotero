import type { SendQuestionOptions } from "./types";
import type { InputCapEffects } from "../../utils/modelInputCap";
import type { ModelInputTokenLimitSource } from "../../utils/modelInputCap";
import type { ContextAssemblyStrategy, MultiContextPlan } from "./types";

export type WorkflowTestSendInterceptor = (
  opts: SendQuestionOptions,
) => Promise<boolean | void> | boolean | void;

export type WorkflowTestFinalRequestSnapshot = {
  prompt: string;
  historyTexts: string[];
  /** The protocol the request would go out with. */
  providerProtocol: string;
  /** Roles of the messages sent after the input cap, system included. */
  finalMessageRoles: string[];
  combinedContext: string;
  strategy: ContextAssemblyStrategy;
  systemMessages: string[];
  inputCap: {
    limitTokens: number;
    limitSource: ModelInputTokenLimitSource;
    estimatedAfterTokens: number;
  };
  inputCapEffects: InputCapEffects;
  readStrategy?: MultiContextPlan["readStrategy"];
  coverageReceipt?: MultiContextPlan["coverageReceipt"];
  fullReadReceipt?: MultiContextPlan["fullReadReceipt"];
};

export type WorkflowTestFinalRequestInterceptor = (
  snapshot: WorkflowTestFinalRequestSnapshot,
) => Promise<boolean | void> | boolean | void;

/**
 * Makes opening a library chat fail, as a refused open does: true for the
 * conversation that must not open. Read where a library chat is opened
 * (`switchGlobalConversation`), so a history row and a runtime switch fail
 * alike.
 */
export type WorkflowTestConversationOpenFailure = (target: {
  system: string;
  conversationKey: number;
}) => boolean;

let conversationOpenFailure: WorkflowTestConversationOpenFailure | null = null;

export function setWorkflowTestConversationOpenFailure(
  fn: WorkflowTestConversationOpenFailure | null,
): void {
  conversationOpenFailure = fn;
}

export function getWorkflowTestConversationOpenFailure(): WorkflowTestConversationOpenFailure | null {
  return conversationOpenFailure;
}

let sendInterceptor: WorkflowTestSendInterceptor | null = null;
let finalRequestInterceptor: WorkflowTestFinalRequestInterceptor | null = null;
let sendSettledSequence = 0;

export function setWorkflowTestSendInterceptor(
  interceptor: WorkflowTestSendInterceptor | null,
): void {
  sendInterceptor = interceptor;
}

export function getWorkflowTestSendInterceptor(): WorkflowTestSendInterceptor | null {
  return sendInterceptor;
}

export function notifyWorkflowTestSendSettled(): void {
  sendSettledSequence += 1;
}

export function getWorkflowTestSendSettledSequence(): number {
  return sendSettledSequence;
}

export function setWorkflowTestFinalRequestInterceptor(
  interceptor: WorkflowTestFinalRequestInterceptor | null,
): void {
  finalRequestInterceptor = interceptor;
}

export function getWorkflowTestFinalRequestInterceptor(): WorkflowTestFinalRequestInterceptor | null {
  return finalRequestInterceptor;
}
