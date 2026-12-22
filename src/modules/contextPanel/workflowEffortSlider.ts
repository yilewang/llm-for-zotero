/** The optional Auto button precedes the manual stops. */
export function effortStops(root: ParentNode) {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      ".llm-model-picker-rail:not([hidden]) [data-effort-value]:not([hidden])",
    ),
  ) as HTMLElement[];
}

export function effortSelected(stop: HTMLElement) {
  const rail = stop.closest(".llm-model-picker-rail")!;
  const wand = rail.querySelector("button[data-effort-value]");
  if (wand?.getAttribute("aria-pressed") === "true") return stop === wand;
  return (
    stop !== wand &&
    Array.from(rail.querySelectorAll(".llm-model-picker-stop")).indexOf(
      stop,
    ) ===
      rail.querySelector<HTMLInputElement>("input[type=range]")?.valueAsNumber
  );
}

export function setEffortStop(stop: HTMLElement, finish = true) {
  const track = stop.closest<HTMLElement>(".llm-model-picker-rail")!;
  const slider = track.querySelector<HTMLInputElement>("input[type=range]")!;
  const view = slider.ownerDocument.defaultView!;
  if (stop.matches("button")) {
    if (!effortSelected(stop)) stop.click();
  } else {
    slider.focus();
    slider.valueAsNumber = effortStops(track)
      .filter((node) => !node.matches("button"))
      .indexOf(stop);
    for (const type of ["input", "change"])
      slider.dispatchEvent(new view.Event(type, { bubbles: true }));
  }
  if (finish)
    slider.dispatchEvent(
      new view.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
}
