import { appLogger } from "../../../core/logging";
import { createElement, el } from "../../../utils/domHelpers";
import { t } from "../../../utils/i18n";
import {
  pollCopilotDeviceAuth,
  startCopilotDeviceFlow,
} from "../../../utils/llmClient";

/** A GitHub sign-in token, as the device login returns it. */
export const isCopilotToken = (token: string) =>
  token.trim().startsWith("ghu_");

/**
 * The GitHub Copilot sign-in buttons. `setToken` receives the token after a
 * login, and an empty one after a logout.
 */
export function createCopilotSignIn(params: {
  doc: Document;
  token: string;
  setToken: (token: string) => void;
}): HTMLElement {
  const { doc, token, setToken } = params;
  const signedIn = isCopilotToken(token);
  const element = createElement(doc, "div", "llm-pref-control");
  const status = createElement(doc, "span", "llm-pref-hint");
  status.setAttribute("role", "status");
  const report = (text: string, tone = "") => {
    status.textContent = text;
    status.dataset.tone = tone;
    status.hidden = !text;
  };
  report(signedIn ? t("Logged in to GitHub Copilot") : "", "good");

  const login = createElement(
    doc,
    "button",
    `llm-pref-button${signedIn ? "" : " llm-pref-button--primary"}`,
    {
      type: "button",
      textContent: signedIn ? t("Re-login") : t("Login with GitHub Copilot"),
    },
  );
  const logout = createElement(doc, "button", "llm-pref-button", {
    type: "button",
    textContent: t("Log out"),
  });
  logout.hidden = !signedIn;
  logout.addEventListener("click", () => setToken(""));
  const buttons = createElement(doc, "div", "llm-pref-line");
  buttons.append(login, logout);
  element.append(buttons, status);

  login.addEventListener("click", async () => {
    login.disabled = true;
    report(t("Requesting device code…"));
    let closeDialog: (() => void) | undefined;
    try {
      const device = await startCopilotDeviceFlow();
      report(`${t("Enter this code on GitHub:")} ${device.user_code}`);
      closeDialog = showDeviceCode(doc, device);
      openUrl(device.verification_uri);
      setToken(
        await pollCopilotDeviceAuth({
          deviceCode: device.device_code,
          interval: device.interval,
          expiresIn: device.expires_in,
        }),
      );
    } catch (error) {
      report(`✗ ${(error as Error).message}`, "bad");
    } finally {
      closeDialog?.();
      login.disabled = false;
    }
  });
  return element;
}

function openUrl(url: string): void {
  try {
    (Zotero as unknown as { launchURL?: (url: string) => void }).launchURL?.(
      url,
    );
  } catch (error) {
    appLogger.debug("LLM: could not open the GitHub login page", error);
  }
}

type ClipboardHelper = {
  kSuppressClearClipboard?: unknown;
  copyString(text: string, context?: unknown): void;
};

function copyText(text: string): void {
  try {
    const { classes, interfaces } = (
      globalThis as unknown as {
        Components: {
          classes: Record<
            string,
            { getService(iface: unknown): ClipboardHelper }
          >;
          interfaces: Record<string, unknown>;
        };
      }
    ).Components;
    const clipboard = classes[
      "@mozilla.org/widget/clipboardhelper;1"
    ].getService(interfaces.nsIClipboardHelper);
    clipboard.copyString(text, clipboard.kSuppressClearClipboard);
  } catch (error) {
    appLogger.debug("LLM: could not copy the GitHub device code", error);
  }
}

// The dialog mounts on the document's body, outside every panel the settings
// stylesheet reaches, so it carries its own styles.
function showDeviceCode(
  doc: Document,
  device: { user_code: string; verification_uri: string },
): () => void {
  const overlay = el(
    doc,
    "div",
    "position: fixed; inset: 0; z-index: 10000;" +
      " background: rgba(0,0,0,0.5);" +
      " display: flex; align-items: center; justify-content: center;",
  );
  const box = el(
    doc,
    "div",
    "background: var(--material-background, #fff); color: var(--fill-primary, #222);" +
      " border-radius: 12px; padding: 28px 36px; min-width: 340px; max-width: 420px;" +
      " box-shadow: 0 8px 32px rgba(0,0,0,0.25); text-align: center;" +
      " display: flex; flex-direction: column; gap: 16px; position: relative;",
  );
  const close = el(
    doc,
    "button",
    "position: absolute; top: 10px; right: 14px; background: none; border: none;" +
      " font-size: 20px; cursor: pointer; color: var(--fill-secondary, #888);" +
      " line-height: 1; padding: 2px 6px;",
    "×",
  );
  close.type = "button";
  close.title = t("Close");
  close.addEventListener("click", () => overlay.remove());
  const copy = el(
    doc,
    "button",
    "padding: 8px 20px; font-size: 13px; font-weight: 600;" +
      " background: var(--color-accent, #2563eb); color: #fff;" +
      " border: none; border-radius: 6px; cursor: pointer; white-space: nowrap;" +
      " align-self: center; line-height: 1.4;",
    t("Copy code & open GitHub"),
  );
  copy.type = "button";
  copy.addEventListener("click", () => {
    copyText(device.user_code);
    openUrl(device.verification_uri);
  });
  box.append(
    close,
    el(
      doc,
      "div",
      "font-size: 15px; font-weight: 600;",
      t("Enter this code on GitHub:"),
    ),
    el(
      doc,
      "div",
      "font-size: 32px; font-weight: 700;" +
        " font-family: monospace; padding: 12px 0;" +
        " background: var(--material-sidepane, #f4f4f4); border-radius: 8px;" +
        " user-select: all; cursor: text;" +
        " display: flex; justify-content: center;",
      device.user_code,
    ),
    copy,
    el(
      doc,
      "div",
      "font-size: 12px; color: var(--fill-secondary, #888);",
      t("Waiting for authorization…"),
    ),
  );
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) overlay.remove();
  });
  overlay.append(box);
  (doc.body ?? doc.documentElement)?.append(overlay);
  return () => overlay.remove();
}
