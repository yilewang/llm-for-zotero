import { HTML_NS } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";

/** The main window folds actions into More as the chat column narrows.
 * Torn-off windows always keep their conversation actions here. */
export function bindStandaloneHeaderMenu(options: {
  root: HTMLElement;
  button: HTMLButtonElement;
  leader: boolean;
  pin: HTMLButtonElement;
  progress: HTMLButtonElement;
  exportButton: HTMLButtonElement;
  chatTitle: HTMLElement;
  canOpenWindow: () => boolean;
  openWindow: () => void;
  exportChat: () => void;
  closeExport: () => void;
  deleteLabel: () => string;
  deleteChat: () => void;
}): void {
  const { root, button, leader, pin, progress, exportButton, chatTitle } =
    options;
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const menu = doc.createElementNS(HTML_NS, "div") as HTMLDivElement;
  menu.className = "llm-standalone-more-menu";
  if (!leader) menu.classList.add("llm-follower-more-menu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", button.title);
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
    if (
      leader &&
      !chatTitle.hidden &&
      !chatTitle.getBoundingClientRect().width &&
      chatTitle.textContent
    ) {
      const label = doc.createElementNS(HTML_NS, "div");
      label.className = "llm-standalone-more-title";
      label.textContent = chatTitle.textContent;
      menu.append(label);
    }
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
    menu.style.right = `${Math.max(8, Math.round(win.innerWidth - rect.right))}px`;
    menu.style.top = `${Math.round(rect.bottom + 4)}px`;
    menu.style.display = "flex";
    button.setAttribute("aria-expanded", "true");
    menu.querySelector<HTMLButtonElement>("button:enabled")?.focus();
  };
  button.addEventListener("click", () =>
    menu.style.display === "none" ? show() : close(),
  );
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
