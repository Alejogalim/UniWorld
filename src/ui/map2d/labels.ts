/**
 * Marker label placement for the 2D map.
 *
 * Pure layout, no DOM: the map measures text with the canvas it already draws on and passes the
 * widths in, so this module is testable on its own and the draw loop stays a single pass — no
 * layout reads, no measurement of live elements, nothing that could block a pan or a zoom.
 *
 * The rule is cartographic: every label wants the space above its marker; the highest-priority
 * label takes it first, and a label whose box would overlap one already placed is skipped rather
 * than moved. Moving a lower-priority label to a second-choice spot would make the map's labels
 * jump around between draws; skipping is stable from one draw to the next.
 */

export interface LabelCandidate {
  text: string;
  /** Marker anchor in CSS px. */
  x: number;
  y: number;
  /** Higher wins an overlap. Ties keep the input order, which is the caller's rank order. */
  weight: number;
}

export interface LabelPlacement {
  text: string;
  /** Left edge of the text (not its collision box), CSS px. */
  x: number;
  /** Top edge of the text, CSS px. */
  y: number;
  /** Text width in CSS px, as measured. */
  width: number;
  /** Text line height in CSS px. */
  height: number;
}

export interface LabelLayoutOptions {
  /** Text line height, CSS px. It is also the height of the collision box. */
  lineHeight: number;
  /** Horizontal breathing room added around the text for collision, CSS px. */
  paddingX?: number;
  /** Distance from the marker anchor to the nearer text edge, CSS px. */
  gap?: number;
  /** Keep labels this far inside the viewport's edges, CSS px. */
  margin?: number;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Places as many labels as fit: ordered by priority, centred above each marker, clamped inside
 * the viewport, and skipped when their box overlaps a label already accepted.
 */
export function placeLabels(
  candidates: readonly LabelCandidate[],
  measure: (text: string) => number,
  view: { width: number; height: number },
  options: LabelLayoutOptions,
): LabelPlacement[] {
  const lineHeight = options.lineHeight;
  const paddingX = options.paddingX ?? 0;
  const gap = options.gap ?? 0;
  const margin = options.margin ?? 0;
  if (!(view.width > 0 && view.height > 0) || !(lineHeight > 0)) return [];

  const ordered = candidates
    .map((candidate, index) => ({ candidate, index }))
    .sort((a, b) => b.candidate.weight - a.candidate.weight || a.index - b.index)
    .map((entry) => entry.candidate);

  const placements: LabelPlacement[] = [];
  const occupied: Box[] = [];
  const minX = margin;
  const minY = margin;
  const maxY = view.height - margin;

  for (const candidate of ordered) {
    const text = candidate.text.trim();
    if (!text) continue;
    const width = measure(text);
    if (!(width > 0)) continue;

    // The collision box includes the halo of space the text needs on either side.
    const boxWidth = width + paddingX * 2;
    const boxHeight = lineHeight;
    // A label wider than the whole map would run off both edges: the marker alone is honest.
    if (boxWidth > view.width - margin * 2) continue;
    // A label near the right or left edge slides in instead of leaving the map.
    const freeX = view.width - margin - boxWidth;
    const x = freeX < minX ? minX : Math.min(freeX, Math.max(minX, candidate.x - boxWidth / 2));

    // Above the marker by default; below when the marker is too close to the top edge.
    let y = candidate.y - gap - boxHeight;
    if (y < minY) y = candidate.y + gap;
    if (y < minY || y + boxHeight > maxY) continue;

    const box: Box = { x0: x, y0: y, x1: x + boxWidth, y1: y + boxHeight };
    const overlaps = occupied.some(
      (other) =>
        box.x0 < other.x1 && box.x1 > other.x0 && box.y0 < other.y1 && box.y1 > other.y0,
    );
    if (overlaps) continue;
    occupied.push(box);
    placements.push({ text, x: x + paddingX, y, width, height: boxHeight });
  }

  return placements;
}
