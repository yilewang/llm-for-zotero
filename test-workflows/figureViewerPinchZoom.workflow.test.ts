import { assert } from "chai";
import { attachFigurePanZoom } from "../src/modules/contextPanel/figureViewer";

const HTML_NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";

describe("workflow: figure view pinch zoom", function () {
  this.timeout(15000);

  let stage: HTMLElement | null = null;
  afterEach(function () {
    stage?.remove();
    stage = null;
  });

  function mount() {
    const win = Zotero.getMainWindow();
    const doc = win.document;
    stage = doc.createElementNS(HTML_NS, "div") as HTMLElement;
    stage.setAttribute(
      "style",
      "position: fixed; left: 0; top: 0; width: 400px; height: 300px; overflow: hidden;",
    );
    const svg = doc.createElementNS(SVG_NS, "svg") as SVGElement;
    svg.setAttribute("viewBox", "0 0 1000 750");
    stage.appendChild(svg);
    (doc.documentElement as Element).appendChild(stage);
    const panZoom = attachFigurePanZoom({
      stage,
      image: svg,
      naturalSize: () => ({ width: 1000, height: 750 }),
      stateRoot: stage,
    });
    const wheel = (deltaY: number, ctrlKey: boolean) => {
      const rect = stage!.getBoundingClientRect();
      stage!.dispatchEvent(
        new win.WheelEvent("wheel", {
          deltaY,
          ctrlKey,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
          bubbles: true,
          cancelable: true,
        }),
      );
    };
    return { panZoom, wheel };
  }

  it("grows the picture as much as the fingers spread", function () {
    const { panZoom, wheel } = mount();
    const fitted = panZoom.scale();
    // Gecko sends a pinch as Control + wheel with deltaY = -100 × ln(spread).
    for (let i = 0; i < 10; i += 1) wheel(-10, true);
    assert.closeTo(panZoom.scale() / fitted, Math.E, 1e-6);
    // Pinching back by the same amount returns to the same size.
    for (let i = 0; i < 10; i += 1) wheel(10, true);
    assert.closeTo(panZoom.scale() / fitted, 1, 1e-6);
  });

  it("keeps a Control + mouse-wheel notch to a bounded step", function () {
    const { panZoom, wheel } = mount();
    const fitted = panZoom.scale();
    wheel(-100, true);
    assert.closeTo(panZoom.scale() / fitted, Math.exp(0.25), 1e-6);
  });

  it("leaves plain scrolling at its earlier speed", function () {
    const { panZoom, wheel } = mount();
    const fitted = panZoom.scale();
    wheel(-20, false);
    assert.closeTo(panZoom.scale() / fitted, Math.exp(0.04), 1e-6);
  });
});
