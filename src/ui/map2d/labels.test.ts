import { describe, expect, test } from 'bun:test';
import { placeLabels, type LabelCandidate, type LabelPlacement } from './labels';

/** Deterministic stand-in for Canvas2D's measureText: 6 px per character. */
const measure = (text: string) => text.length * 6;

const view = { width: 400, height: 300 };
const options = { lineHeight: 13, paddingX: 4, gap: 9, margin: 6 };

function candidate(text: string, x: number, y: number, weight = 0): LabelCandidate {
  return { text, x, y, weight };
}

function overlaps(a: LabelPlacement, b: LabelPlacement): boolean {
  return (
    a.x - 4 < b.x + b.width + 4 &&
    a.x + a.width + 4 > b.x - 4 &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

describe('marker label layout', () => {
  test('a lone label sits centred above its marker', () => {
    const [label] = placeLabels([candidate('Berlin', 200, 150)], measure, view, options);
    expect(label.text).toBe('Berlin');
    expect(label.width).toBe(36);
    // Centred: the text box (6 px of padding each side) is centred on the marker.
    expect(label.x + label.width / 2).toBeCloseTo(200, 5);
    expect(label.y + label.height).toBeCloseTo(150 - 9, 5);
  });

  test('a label that would overlap a higher-priority one is skipped', () => {
    const labels = placeLabels(
      [candidate('Berlin', 200, 150, 2), candidate('Munich', 205, 150, 1)],
      measure,
      view,
      options,
    );
    expect(labels.map((label) => label.text)).toEqual(['Berlin']);
  });

  test('priority beats input order, and ties keep the input order', () => {
    const ordered = placeLabels(
      [candidate('Low', 200, 150, 0), candidate('High', 203, 150, 3)],
      measure,
      view,
      options,
    );
    expect(ordered.map((label) => label.text)).toEqual(['High']);

    const tied = placeLabels(
      [candidate('First', 200, 150, 1), candidate('Second', 202, 150, 1)],
      measure,
      view,
      options,
    );
    expect(tied.map((label) => label.text)).toEqual(['First']);
  });

  test('labels that do not overlap are all kept', () => {
    const labels = placeLabels(
      [candidate('West', 80, 150), candidate('Centre', 200, 150), candidate('East', 330, 150)],
      measure,
      view,
      options,
    );
    expect(labels).toHaveLength(3);
    for (let i = 0; i < labels.length; i += 1) {
      for (let j = i + 1; j < labels.length; j += 1) {
        expect(overlaps(labels[i], labels[j])).toBe(false);
      }
    }
  });

  test('a label slides inside the viewport instead of hanging off it', () => {
    const [left] = placeLabels([candidate('Oslo', 0, 150)], measure, view, options);
    expect(left.x).toBeGreaterThanOrEqual(options.margin);
    const [right] = placeLabels([candidate('Oslo', 400, 150)], measure, view, options);
    expect(right.x + right.width).toBeLessThanOrEqual(view.width - options.margin);
  });

  test('a marker near the top edge takes the space below it', () => {
    const [label] = placeLabels([candidate('Reykjavik', 200, 8)], measure, view, options);
    expect(label.y).toBe(8 + options.gap);
  });

  test('markers outside the viewport place no label', () => {
    const labels = placeLabels(
      [candidate('Above', 200, -40), candidate('Below', 200, 320)],
      measure,
      view,
      options,
    );
    expect(labels).toEqual([]);
  });

  test('empty text and zero-width measurements are ignored', () => {
    const labels = placeLabels(
      [candidate('   ', 200, 150), candidate('Hidden', 200, 150)],
      (text) => (text === 'Hidden' ? 0 : measure(text)),
      view,
      options,
    );
    expect(labels).toEqual([]);
  });

  test('no two accepted labels ever overlap, over a dense cluster', () => {
    const cluster: LabelCandidate[] = [];
    for (let i = 0; i < 40; i += 1) {
      cluster.push({
        text: `University ${i}`,
        x: 60 + (i % 8) * 35,
        y: 70 + Math.floor(i / 8) * 40,
        weight: i % 3,
      });
    }
    const labels = placeLabels(cluster, measure, view, options);
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.length).toBeLessThan(cluster.length);
    for (let i = 0; i < labels.length; i += 1) {
      for (let j = i + 1; j < labels.length; j += 1) {
        expect(overlaps(labels[i], labels[j])).toBe(false);
      }
    }
  });

  test('a label wider than the map is dropped instead of running off it', () => {
    const labels = placeLabels(
      [candidate('Universidad Nacional Autonoma de Mexico', 20, 150)],
      measure,
      { width: 120, height: 300 },
      options,
    );
    expect(labels).toEqual([]);
  });

  test('a degenerate view lays nothing out', () => {
    expect(placeLabels([candidate('Berlin', 0, 0)], measure, { width: 0, height: 0 }, options)).toEqual(
      [],
    );
  });
});
