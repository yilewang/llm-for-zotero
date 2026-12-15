import { appLogger } from "../../core/logging";
import { sanitizeText } from "../../utils/textSanitization";

export async function copyTextToClipboard(
  body: Element,
  text: string,
): Promise<void> {
  await tryCopyTextToClipboard(body, text);
}

/** Report an actual write to callers which show a success notification. */
export async function tryCopyTextToClipboard(
  body: Element,
  text: string,
): Promise<boolean> {
  const safeText = sanitizeText(text).trim();
  if (!safeText) return false;

  const win = body.ownerDocument?.defaultView as
    | (Window & { navigator?: Navigator })
    | undefined;
  if (win?.navigator?.clipboard?.writeText) {
    try {
      await win.navigator.clipboard.writeText(safeText);
      return true;
    } catch (err) {
      appLogger.debug("Clipboard API copy failed:", err);
    }
  }

  try {
    const helper = (
      globalThis as typeof globalThis & {
        Components?: {
          classes: Record<string, { getService: (iface: unknown) => unknown }>;
          interfaces: Record<string, unknown>;
        };
      }
    ).Components;
    const svc = helper?.classes?.[
      "@mozilla.org/widget/clipboardhelper;1"
    ]?.getService(helper.interfaces.nsIClipboardHelper) as
      | { copyString: (value: string) => void }
      | undefined;
    if (!svc) return false;
    svc.copyString(safeText);
    return true;
  } catch (err) {
    appLogger.warn("Clipboard fallback copy failed:", err);
    return false;
  }
}
