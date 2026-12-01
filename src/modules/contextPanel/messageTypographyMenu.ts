/**
 * The Advanced section of a chat composer's More ("⋯") menu, under its Text
 * size block: spacing presets (Compact, Default, Airy), a − value + stepper
 * for line, paragraph and word spacing, the message font, Reset all and a
 * link to Settings. It changes the message typography in panelTypography,
 * the same settings as Settings › Message typography.
 *
 * The section is folded when the menu opens; a dot on its row shows when a
 * setting differs from its default, so a change is never hidden.
 */

import {
  DEFAULT_MESSAGE_TYPOGRAPHY,
  getMessageTypography,
  MESSAGE_SPACING_PRESETS,
  MESSAGE_SPACING_RANGES,
  type MessageSpacingKey,
  setMessageTypography,
  stepMessageSpacing,
} from "./panelTypography";
import type { InlineAskPalette } from "./selectionPrompt/inlineAskPalette";
import { createReaderOverlayElementFactory } from "./selectionPrompt/readerOverlayShared";

const ATTR = "data-llm-composer-typography";
/** The menu's width while the section is open, so the rows line up. */
const OPEN_MENU_WIDTH_PX = 236;

export type MessageTypographyLabels = {
  advanced: string;
  changed: string;
  presets: Record<(typeof MESSAGE_SPACING_PRESETS)[number]["name"], string>;
  settings: Record<MessageSpacingKey, string>;
  increase: string;
  decrease: string;
  font: string;
  fonts: { system: string; serif: string; sansSerif: string; mono: string };
  resetAll: string;
  allSettings: string;
};

export type MessageTypographySection = {
  /** Shows the current settings; call after every change. */
  refresh: () => void;
};

const FONT_CHOICES = (labels: MessageTypographyLabels) => [
  { value: "", text: labels.fonts.system },
  { value: "serif", text: labels.fonts.serif },
  { value: "sans-serif", text: labels.fonts.sansSerif },
  { value: "monospace", text: labels.fonts.mono },
];

const formatValue = (key: MessageSpacingKey, value: number) =>
  key === "lineSpacing"
    ? `${value}%`
    : `${Number.isInteger(value) ? value : value.toFixed(1)} px`;

const isDefault = () => {
  const current = getMessageTypography();
  return (
    Object.keys(DEFAULT_MESSAGE_TYPOGRAPHY) as (keyof typeof current)[]
  ).every((key) => current[key] === DEFAULT_MESSAGE_TYPOGRAPHY[key]);
};

/** Appends the section to `menu` (the Text size menu's node). */
export function appendMessageTypographySection(input: {
  doc: Document;
  menu: HTMLElement;
  palette: InlineAskPalette;
  labels: MessageTypographyLabels;
  openSettings: () => void;
}): MessageTypographySection {
  const { doc, menu, palette, labels } = input;
  const el = createReaderOverlayElementFactory(doc);
  let expanded = false;

  const hoverable = (button: HTMLButtonElement) => {
    button.addEventListener("mouseenter", () => {
      if (!button.disabled) button.style.background = palette.hover;
    });
    button.addEventListener("mouseleave", () => {
      button.style.background = "none";
    });
  };
  const act = (button: HTMLButtonElement, run: () => void) => {
    button.addEventListener("click", (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!button.disabled) run();
    });
  };
  const plainButton = (css: string[]) => {
    const button = el("button", [
      "margin:0",
      "border:none",
      "background:none",
      `color:${palette.fg}`,
      "font:inherit",
      "cursor:pointer",
      ...css,
    ]) as HTMLButtonElement;
    button.setAttribute("type", "button");
    return button;
  };

  const separator = el("div", [
    "height:1px",
    "margin:3px 4px",
    `background:${palette.menuBorder}`,
  ]);

  // The row that folds and unfolds the section.
  const toggle = plainButton([
    "display:flex",
    "align-items:center",
    "gap:6px",
    "width:100%",
    "padding:6px 10px",
    "border-radius:8px",
    "font-size:11.5px",
    "font-weight:600",
    "text-align:left",
  ]);
  toggle.setAttribute(`${ATTR}-toggle`, "true");
  toggle.setAttribute("aria-expanded", "false");
  const chevron = el("span", [
    "display:inline-block",
    "font-size:8px",
    "line-height:1",
    "transition:transform 120ms ease",
  ]);
  chevron.textContent = "▶";
  const toggleText = el("span", []);
  toggleText.textContent = labels.advanced;
  const changedDot = el("span", [
    "margin-left:auto",
    "width:6px",
    "height:6px",
    "border-radius:50%",
    `background:${palette.accent}`,
  ]);
  changedDot.setAttribute(`${ATTR}-changed`, "true");
  changedDot.setAttribute("title", labels.changed);
  toggle.append(chevron, toggleText, changedDot);
  hoverable(toggle);
  act(toggle, () => {
    expanded = !expanded;
    refresh();
  });

  const body = el("div", ["display:grid", "gap:2px", "padding:0 0 2px"]);
  body.setAttribute(`${ATTR}-body`, "true");

  // Presets, each drawn as two short paragraphs at its own spacing.
  const presetRow = el("div", [
    "display:grid",
    "grid-template-columns:repeat(3,1fr)",
    "gap:4px",
    "padding:2px 4px 4px",
  ]);
  const presetButtons = MESSAGE_SPACING_PRESETS.map((preset) => {
    const button = plainButton([
      "display:grid",
      "justify-items:center",
      "gap:4px",
      // Zotero caps buttons at one line's height; this one holds two rows.
      "height:auto",
      "min-height:0",
      "max-height:none",
      "appearance:none",
      "line-height:1.2",
      "padding:7px 2px 5px",
      "border-radius:8px",
      `border:1px solid ${palette.menuBorder}`,
      "font-size:10.5px",
    ]);
    button.setAttribute(`${ATTR}-preset`, preset.name);
    const picture = el("span", [
      "display:grid",
      `gap:${Math.round(preset.spacing.paragraphSpacing / 4)}px`,
      "width:28px",
    ]);
    for (let paragraph = 0; paragraph < 2; paragraph++) {
      const lines = el("span", [
        "display:grid",
        `gap:${Math.round(preset.spacing.lineSpacing / 50)}px`,
      ]);
      for (const width of ["100%", "64%"]) {
        lines.append(
          el("span", [
            "display:block",
            "height:2px",
            "border-radius:1px",
            `width:${width}`,
            "background:currentColor",
          ]),
        );
      }
      picture.append(lines);
    }
    const name = el("span", []);
    name.textContent = labels.presets[preset.name];
    button.append(picture, name);
    act(button, () => setMessageTypography(preset.spacing));
    return { preset, button };
  });
  presetRow.append(...presetButtons.map(({ button }) => button));

  // One − value + row per spacing setting.
  const keys: MessageSpacingKey[] = [
    "lineSpacing",
    "paragraphSpacing",
    "wordSpacing",
  ];
  const steppers = keys.map((key) => {
    const row = el("div", [
      "display:grid",
      "grid-template-columns:1fr auto auto auto",
      "align-items:center",
      "gap:2px",
      "padding:2px 4px 2px 10px",
    ]);
    const label = el("span", ["font-size:11.5px"]);
    label.textContent = labels.settings[key];
    const stepButton = (direction: 1 | -1) => {
      const button = plainButton([
        "width:24px",
        "height:24px",
        "padding:0",
        "border-radius:6px",
        "font-size:14px",
        "line-height:1",
      ]);
      button.setAttribute(`${ATTR}-step`, `${key}:${direction}`);
      button.setAttribute(
        "aria-label",
        `${direction > 0 ? labels.increase : labels.decrease} ${labels.settings[key]}`,
      );
      button.textContent = direction > 0 ? "+" : "−";
      hoverable(button);
      act(button, () => stepMessageSpacing(key, direction));
      return button;
    };
    const minus = stepButton(-1);
    const value = el("span", [
      "min-width:40px",
      "text-align:center",
      "font-size:11px",
      "font-variant-numeric:tabular-nums",
    ]);
    value.setAttribute(`${ATTR}-value`, key);
    const plus = stepButton(1);
    row.append(label, minus, value, plus);
    return { key, row, minus, value, plus };
  });

  // The message font: a few common families, plus the family set in
  // Settings when it is none of them.
  const fontRow = el("label", [
    "display:grid",
    "grid-template-columns:auto 1fr",
    "align-items:center",
    "gap:8px",
    "padding:3px 6px 3px 10px",
    "font-size:11.5px",
  ]);
  const fontLabel = el("span", []);
  fontLabel.textContent = labels.font;
  const fontSelect = el("select", [
    "min-width:0",
    "margin:0",
    "padding:3px 6px",
    "border-radius:6px",
    `border:1px solid ${palette.menuBorder}`,
    `background:${palette.fieldBg}`,
    `color:${palette.fg}`,
    "font:inherit",
    "font-size:11.5px",
  ]) as HTMLSelectElement;
  fontSelect.setAttribute(`${ATTR}-font`, "true");
  fontSelect.addEventListener("change", () => {
    setMessageTypography({ fontFamily: fontSelect.value });
  });
  fontRow.append(fontLabel, fontSelect);

  const footer = el("div", [
    "display:flex",
    "justify-content:space-between",
    "align-items:center",
    "padding:2px 4px 0",
  ]);
  const linkButton = (attr: string, text: string, run: () => void) => {
    const button = plainButton([
      "padding:5px 6px",
      "border-radius:6px",
      "font-size:11px",
    ]);
    button.setAttribute(attr, "true");
    button.textContent = text;
    hoverable(button);
    act(button, run);
    return button;
  };
  const resetAll = linkButton(`${ATTR}-reset`, labels.resetAll, () =>
    setMessageTypography(DEFAULT_MESSAGE_TYPOGRAPHY),
  );
  const allSettings = linkButton(
    `${ATTR}-settings`,
    labels.allSettings,
    input.openSettings,
  );
  footer.append(resetAll, allSettings);

  body.append(presetRow, ...steppers.map(({ row }) => row), fontRow, footer);
  menu.append(separator, toggle, body);
  // Room for the open section; the list scrolls past it.
  menu.style.maxHeight = "min(480px, 80vh)";

  const setEnabled = (button: HTMLButtonElement, enabled: boolean) => {
    button.disabled = !enabled;
    button.style.color = enabled ? palette.fg : palette.fill3;
    button.style.cursor = enabled ? "pointer" : "default";
    if (!enabled) button.style.background = "none";
  };

  const refresh = () => {
    const current = getMessageTypography();
    const atDefault = isDefault();
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    toggle.style.color = expanded ? palette.fg : palette.fill2;
    chevron.style.transform = expanded ? "rotate(90deg)" : "none";
    changedDot.style.display = !expanded && !atDefault ? "block" : "none";
    body.style.display = expanded ? "grid" : "none";
    menu.style.width = expanded ? `${OPEN_MENU_WIDTH_PX}px` : "";
    for (const { preset, button } of presetButtons) {
      const selected = (Object.keys(preset.spacing) as MessageSpacingKey[])
        .map((key) => preset.spacing[key] === current[key])
        .every(Boolean);
      button.setAttribute("aria-pressed", selected ? "true" : "false");
      button.style.borderColor = selected ? palette.accent : palette.menuBorder;
      button.style.background = selected ? palette.accentTint : "none";
    }
    for (const { key, minus, value, plus } of steppers) {
      const range = MESSAGE_SPACING_RANGES[key];
      const changed = current[key] !== range.defaultValue;
      value.textContent = formatValue(key, current[key]);
      value.style.color = changed ? palette.fg : palette.fill2;
      value.style.fontWeight = changed ? "600" : "400";
      setEnabled(minus, current[key] > range.min);
      setEnabled(plus, current[key] < range.max);
    }
    const choices = FONT_CHOICES(labels);
    if (!choices.some((choice) => choice.value === current.fontFamily)) {
      choices.push({ value: current.fontFamily, text: current.fontFamily });
    }
    fontSelect.replaceChildren(
      ...choices.map((choice) => {
        const option = el("option", []) as HTMLOptionElement;
        option.value = choice.value;
        option.textContent = choice.text;
        return option;
      }),
    );
    fontSelect.value = current.fontFamily;
    setEnabled(resetAll, !atDefault);
  };
  refresh();
  return { refresh };
}
