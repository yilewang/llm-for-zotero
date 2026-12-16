/**
 * Zoom speed shared by the Mermaid / SVG windows and the large figure view,
 * so a wheel turn or a pinch zooms the same amount in all of them.
 */

/** What + and − add or take away (25 percentage points). */
export const ZOOM_BUTTON_STEP = 0.25;
const WHEEL_ZOOM_DELTA_MAX = 24;
const WHEEL_ZOOM_SENSITIVITY = 0.002;
/**
 * A trackpad pinch reaches the page as a wheel event with Control held and
 * `deltaY = -100 × M`, where the fingers scaled by `e^M` since the last event
 * (Gecko's PinchGestureInput::ComputeDeltaY). Dividing by 100 makes the
 * picture grow exactly as much as the fingers spread.
 */
const PINCH_ZOOM_SENSITIVITY = 0.01;
/**
 * Bounds one Control + mouse-wheel notch (about 100 pixels on Windows and
 * Linux) to about 28%. A pinch event stays far below it.
 */
const PINCH_ZOOM_DELTA_MAX = 25;

/**
 * The scale after one wheel event. Only `deltaY` and `ctrlKey` are read: in
 * Gecko, reading `deltaMode` first turns a trackpad's pixel deltas into tiny
 * line deltas.
 */
export function getWheelZoomScale(
  scale: number,
  event: Pick<WheelEvent, "deltaY" | "ctrlKey">,
): number {
  const [limit, sensitivity] = event.ctrlKey
    ? [PINCH_ZOOM_DELTA_MAX, PINCH_ZOOM_SENSITIVITY]
    : [WHEEL_ZOOM_DELTA_MAX, WHEEL_ZOOM_SENSITIVITY];
  const boundedDelta = Math.min(limit, Math.max(-limit, event.deltaY));
  return scale * Math.exp(-boundedDelta * sensitivity);
}
