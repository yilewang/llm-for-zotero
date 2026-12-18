import { HTML_NS } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";

/** The chat's menu. The main window opens it from the chat's title, with
 * Rename or Show in library and the actions the narrow chat column folds
 * away. Torn-off windows open it from More and always keep their
 * conversation actions here. */
export function bindStandaloneHeaderMenu(options: {
  root: HTMLElement;
  button: HTMLElement;
  leader: boolean;
  pin: HTMLButtonElement;
  progress: HTMLButtonElement;
  exportButton: HTMLButtonElement;
  /** The chat's Rename action, or null when the chat on screen has none. */
  rename?: () => (() => void) | null;
  /** Shows the chat's paper in the library, or null without a paper. */
  showInLibrary?: () => (() => void) | null;
  canOpenWindow: () => boolean;
  openWindow: () => void;
  exportChat: () => void;
  closeExport: () => void;
  deleteLabel: () => string;
  deleteChat: () => void;
}): void {
  const { root, button, leader, pin, progress, exportButton } = options;
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const menu = doc.createElementNS(HTML_NS, "div") as HTMLDivElement;
  menu.className = "llm-standalone-more-menu";
  if (!leader) menu.classList.add("llm-follower-more-menu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", leader ? t("Chat options") : button.title);
  menu.style.display = "none";
  root.append(menu);

  const close = () => {
    menu.style.display = "none";
    button.setAttribute("aria-expanded", "false");
  };
  const addItem = (
    action: string,
    label: string,
    run: () => void,
    checked?: boolean,
  ) => {
    const item = doc.createElementNS(HTML_NS, "button") as HTMLButtonElement;
    item.className = "llm-standalone-more-item";
    item.type = "button";
    item.dataset.action = action;
    item.setAttribute(
      "role",
      checked === undefined ? "menuitem" : "menuitemcheckbox",
    );
    if (checked !== undefined)
      item.setAttribute("aria-checked", String(checked));
    item.textContent = label;
    item.addEventListener("click", () => {
      close();
      button.focus();
      run();
    });
    menu.append(item);
    return item;
  };
  const show = () => {
    options.closeExport();
    menu.replaceChildren();
    const rename = options.rename?.();
    if (rename) addItem("rename", t("Rename"), rename);
    const showInLibrary = options.showInLibrary?.();
    if (showInLibrary)
      addItem("show-in-library", t("Show in library"), showInLibrary);
    if (leader && !pin.hidden && !pin.getBoundingClientRect().width)
      addItem(
        "pin",
        pin.title,
        () => pin.click(),
        pin.getAttribute("aria-pressed") === "true",
      );
    const applies = progress.style.display !== "none";
    if (!leader || (applies && !progress.getBoundingClientRect().width)) {
      addItem(
        "task-progress",
        t("Task progress"),
        () => progress.click(),
        applies && progress.getAttribute("aria-pressed") === "true",
      ).disabled = !applies;
    }
    if (!leader || !exportButton.getBoundingClientRect().width)
      addItem("export", t("Export"), options.exportChat);
    if (leader && options.canOpenWindow())
      addItem(
        "open-in-new-window",
        t("Open in New Window"),
        options.openWindow,
      );
    if (menu.querySelector("button")) {
      const line = doc.createElementNS(HTML_NS, "div");
      line.className = "llm-standalone-menu-separator";
      line.setAttribute("role", "separator");
      menu.append(line);
    }
    addItem("delete", options.deleteLabel(), options.deleteChat);
    const rect = button.getBoundingClientRect();
    if (leader) {
      // Under the title, from its left edge.
      menu.style.left = `${Math.round(rect.left)}px`;
      menu.style.right = "auto";
    } else {
      menu.style.right = `${Math.max(8, Math.round(win.innerWidth - rect.right))}px`;
    }
    menu.style.top = `${Math.round(rect.bottom + 4)}px`;
    menu.style.display = "flex";
    button.setAttribute("aria-expanded", "true");
    menu.querySelector<HTMLButtonElement>("button:enabled")?.focus();
  };
  button.addEventListener("click", () =>
    menu.style.display === "none" ? show() : close(),
  );
  // The main window's title is a span with the button role: Enter and Space
  // open it as they open a button.
  if (button.localName !== "button") {
    button.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      button.click();
    });
  }
  doc.addEventListener("mousedown", (event) => {
    const target = event.target as Node;
    if (!menu.contains(target) && !button.contains(target)) close();
  });
  doc.addEventListener("keydown", (event: KeyboardEvent) => {
    if (menu.style.display === "none") return;
    if (event.key === "Escape") {
      close();
      button.focus();
      event.preventDefault();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const items = Array.from(
        menu.querySelectorAll("button:enabled"),
      ) as HTMLButtonElement[];
      const current = items.indexOf(doc.activeElement as HTMLButtonElement);
      items[
        (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
          items.length
      ]?.focus();
      event.preventDefault();
    }
  });
  menu.addEventListener("focusout", (event: FocusEvent) => {
    if (
      event.relatedTarget &&
      event.relatedTarget !== button &&
      !menu.contains(event.relatedTarget as Node)
    )
      close();
  });
  win.addEventListener("resize", close);
}
