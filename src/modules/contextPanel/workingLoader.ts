/**
 * The moving mark in front of "Working": a rose curve traced by a fading
 * trail of dots. Its phase comes from when the run started, so a redraw of
 * the chat never restarts it.
 */
const ROSE_LOADER_SVG_NS = "http://www.w3.org/2000/svg";

function mountLoader(host: HTMLElement, startedAt: number): void {
  const doc = host.ownerDocument;
  if (!doc) return;
  const win = doc.defaultView;
  if (!win) return;

  const svg = doc.createElementNS(
    ROSE_LOADER_SVG_NS,
    "svg",
  ) as unknown as SVGSVGElement;
  svg.setAttribute("viewBox", "0 0 100 100");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("llm-rose-loader-svg");

  const group = doc.createElementNS(
    ROSE_LOADER_SVG_NS,
    "g",
  ) as unknown as SVGGElement;
  const path = doc.createElementNS(
    ROSE_LOADER_SVG_NS,
    "path",
  ) as unknown as SVGPathElement;
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  path.setAttribute("stroke-width", "4.4");
  path.setAttribute("opacity", "0.1");
  group.appendChild(path);

  const particleCount = 85;
  const trailSpan = 0.34;
  const durationMs = 4600;
  const rotationDurationMs = 28000;
  const pulseDurationMs = 4200;
  const spiralR = 5.0;
  const spiralr = 1.0;
  const spiralScale = 2.2;
  const spiralBreath = 0.45;
  const spirald = 3.0;
  const particles = Array.from({ length: particleCount }, () => {
    const circle = doc.createElementNS(
      ROSE_LOADER_SVG_NS,
      "circle",
    ) as unknown as SVGCircleElement;
    circle.setAttribute("fill", "currentColor");
    group.appendChild(circle);
    return circle;
  });

  svg.appendChild(group);
  host.replaceChildren(svg);

  const normalizeProgress = (progress: number) => ((progress % 1) + 1) % 1;
  const getDetailScale = (elapsedMs: number) => {
    const pulseProgress = (elapsedMs % pulseDurationMs) / pulseDurationMs;
    const pulseAngle = pulseProgress * Math.PI * 2;
    return 0.52 + ((Math.sin(pulseAngle + 0.55) + 1) / 2) * 0.48;
  };
  const getRotation = (elapsedMs: number) =>
    -((elapsedMs % rotationDurationMs) / rotationDurationMs) * 360;
  const getPoint = (progress: number, detailScale: number) => {
    const t = progress * Math.PI * 2;
    const d = spirald + detailScale * 0.25;
    const baseX =
      (spiralR - spiralr) * Math.cos(t) +
      d * Math.cos(((spiralR - spiralr) / spiralr) * t);
    const baseY =
      (spiralR - spiralr) * Math.sin(t) -
      d * Math.sin(((spiralR - spiralr) / spiralr) * t);
    const scale = spiralScale + detailScale * spiralBreath;
    return {
      x: 50 + baseX * scale,
      y: 50 + baseY * scale,
    };
  };
  const buildPath = (detailScale: number, steps = 480) => {
    let d = "";
    for (let index = 0; index <= steps; index += 1) {
      const point = getPoint(index / steps, detailScale);
      d += `${index === 0 ? "M" : "L"} ${point.x.toFixed(2)} ${point.y.toFixed(2)} `;
    }
    return d.trim();
  };

  let rafId = 0;
  const render = () => {
    if (!host.isConnected) {
      if (rafId) win.cancelAnimationFrame(rafId);
      return;
    }
    const elapsedMs = Date.now() - startedAt;
    const progress = (elapsedMs % durationMs) / durationMs;
    const detailScale = getDetailScale(elapsedMs);
    group.setAttribute(
      "transform",
      `rotate(${getRotation(elapsedMs).toFixed(3)} 50 50)`,
    );
    path.setAttribute("d", buildPath(detailScale));
    for (let index = 0; index < particles.length; index += 1) {
      const tailOffset = index / Math.max(1, particleCount - 1);
      const point = getPoint(
        normalizeProgress(progress - tailOffset * trailSpan),
        detailScale,
      );
      const fade = Math.pow(1 - tailOffset, 0.56);
      const particle = particles[index]!;
      particle.setAttribute("cx", point.x.toFixed(2));
      particle.setAttribute("cy", point.y.toFixed(2));
      particle.setAttribute("r", (0.9 + fade * 2.7).toFixed(2));
      particle.setAttribute("opacity", (0.04 + fade * 0.96).toFixed(3));
    }
    rafId = win.requestAnimationFrame(render);
  };

  rafId = win.requestAnimationFrame(render);
}

export function createWorkingLoader(
  doc: Document,
  startedAt: number,
): HTMLElement {
  const loader = doc.createElement("span");
  loader.className = "llm-rose-loader llm-rose-loader-inline";
  loader.setAttribute("aria-hidden", "true");
  mountLoader(loader, startedAt);
  return loader;
}
