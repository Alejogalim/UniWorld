import { describe, expect, test } from 'bun:test';
import {
  countryAt,
  equalEarth,
  graticule,
  pointInCountry,
  projectCountry,
  WORLD_HALF_HEIGHT,
  WORLD_HALF_WIDTH,
} from './projection';

describe('Equal Earth projection', () => {
  test('the origin maps to the origin', () => {
    expect(equalEarth(0, 0)).toEqual([0, 0]);
  });

  test('longitude and latitude stay symmetric', () => {
    const east = equalEarth(60, 0)[0];
    const west = equalEarth(-60, 0)[0];
    expect(east).toBeGreaterThan(0);
    expect(west).toBeCloseTo(-east, 10);
    const north = equalEarth(0, 45)[1];
    const south = equalEarth(0, -45)[1];
    expect(north).toBeGreaterThan(0);
    expect(south).toBeCloseTo(-north, 10);
  });

  test('the world bounds match the published aspect ratio', () => {
    const [edgeX] = equalEarth(180, 0);
    expect(edgeX).toBeCloseTo(WORLD_HALF_WIDTH, 10);
    expect(WORLD_HALF_WIDTH).toBeCloseTo(2.7066, 3);
    expect(WORLD_HALF_HEIGHT).toBeCloseTo(1.3174, 3);
    // Equal Earth is about 2.05 times wider than tall (Šavrič et al., 2018).
    expect(WORLD_HALF_WIDTH / WORLD_HALF_HEIGHT).toBeCloseTo(2.0546, 3);
  });

  test('the projection mirrors across both axes', () => {
    const a = equalEarth(-10, 10);
    const b = equalEarth(10, 10);
    const c = equalEarth(10, -10);
    const d = equalEarth(-10, -10);
    expect(a[0]).toBeCloseTo(-b[0], 10);
    expect(a[1]).toBeCloseTo(-d[1], 10);
    expect(b[1]).toBeCloseTo(-c[1], 10);
    expect(a[1]).toBeCloseTo(b[1], 10);
  });
});

const square = (x0: number, y0: number, x1: number, y1: number): number[][] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];

function feature(rings: number[][][]): Parameters<typeof projectCountry>[0] {
  return {
    properties: { iso: 'xx', name: 'Test' },
    geometry: { type: 'Polygon', coordinates: rings },
  };
}

describe('country geometry', () => {
  test('projects a polygon and its bounds', () => {
    const country = projectCountry(feature([square(-10, -10, 10, 10)]));
    expect(country).not.toBeNull();
    expect(country!.iso).toBe('XX');
    expect(country!.rings).toHaveLength(1);
    expect(country!.bounds.minX).toBeLessThan(0);
    expect(country!.bounds.maxY).toBeGreaterThan(0);
    expect(pointInCountry(country!, 0, 0)).toBe(true);
    expect(pointInCountry(country!, 0.01, 0.01)).toBe(true);
  });

  test('holes are excluded when hit testing', () => {
    const country = projectCountry(
      feature([square(-80, -40, 80, 40), square(-20, -10, 20, 10)]),
    )!;
    const [inRingX, inRingY] = equalEarth(60, 25);
    const [inHoleX, inHoleY] = equalEarth(5, 2);
    expect(pointInCountry(country, inRingX, inRingY)).toBe(true);
    expect(pointInCountry(country, inHoleX, inHoleY)).toBe(false);
  });

  test('the country under a point is found through its bounds', () => {
    const left = projectCountry(feature([square(-40, -10, -10, 10)]))!;
    const right = projectCountry(feature([square(10, -10, 40, 10)]))!;
    const [insideRightX, insideRightY] = equalEarth(25, 0);
    expect(countryAt([left, right], insideRightX, insideRightY)?.iso).toBe('XX');
    expect(countryAt([left, right], 0, 0)).toBeNull();
  });

  test('a degenerate ring is dropped instead of drawn', () => {
    expect(projectCountry(feature([[[0, 0], [1, 1]]]))).toBeNull();
  });
});

describe('graticule', () => {
  test('draws parallels and meridians every 30 degrees', () => {
    const lines = graticule(30);
    // 5 parallels (between the poles) and 11 meridians (180 is the same edge twice).
    expect(lines).toHaveLength(16);
    for (const line of lines) expect(line.length).toBeGreaterThanOrEqual(6);
  });
});
