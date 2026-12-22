/**
 * The panel controls a request reads and writes, found in the panel body.
 */
export type PanelRequestUI = {
  inputBox: HTMLTextAreaElement | null;
  chatBox: HTMLDivElement | null;
  sendBtn: HTMLButtonElement | null;
  cancelBtn: HTMLButtonElement | null;
  status: HTMLElement | null;
  tokenUsageEl: HTMLElement | null;
};

export function getPanelRequestUI(body: Element): PanelRequestUI {
  return {
    inputBox: body.querySelector("#llm-input") as HTMLTextAreaElement | null,
    chatBox: body.querySelector("#llm-chat-box") as HTMLDivElement | null,
    sendBtn: body.querySelector("#llm-send") as HTMLButtonElement | null,
    cancelBtn: body.querySelector("#llm-cancel") as HTMLButtonElement | null,
    status: body.querySelector("#llm-status") as HTMLElement | null,
    tokenUsageEl: body.querySelector("#llm-token-usage") as HTMLElement | null,
  };
}

/**
 * Shows that an answer is running: Stop takes Send's place, and a light moves
 * along the composer's top edge (data-answering in zoteroPane.css).
 */
export function showRequestRunning(
  { sendBtn, cancelBtn }: Pick<PanelRequestUI, "sendBtn" | "cancelBtn">,
  running: boolean,
): void {
  if (sendBtn) sendBtn.style.display = running ? "none" : "";
  if (!cancelBtn) return;
  cancelBtn.style.display = running ? "" : "none";
  const composer = cancelBtn.closest(
    ".llm-input-section",
  ) as HTMLElement | null;
  if (composer) composer.dataset.answering = String(running);
}

/**
 * Sends the panel's message as its own Send button does: the composer draft
 * plus the selected-text chips and their questions.
 */
export function sendPanelMessage(body: Element): void {
  getPanelRequestUI(body).sendBtn?.click();
}
