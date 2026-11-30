/**
 * Equal Earth projection (Šavrič, Patterson & Jenny, 2018) and the small amount of
 * plane geometry the 2D map needs: rings in projection units, bounds and hit testing.
 *
 * Everything here is pure and runs without a DOM, so the projection can be tested directly.
 * Projection units: x grows east, y grows north, the world spans
 * x ∈ [-2.70663, 2.70663] and y ∈ [-1.31736, 1.31736] (aspect ratio 2.0546).
 */

const A1 = 1.340264;
const A2 = -0.081106;
const A3 = 0.000893;
const A4 = 0.003796;

const DEG = Math.PI / 180;
const SQRT3 = Math.sqrt(3);

/** Projects longitude/latitude in degrees to Equal Earth plane coordinates. */
export function equalEarth(lng: number, lat: number): [number, number] {
  const lambda = lng * DEG;
  const phi = Math.max(-90, Math.min(90, lat)) * DEG;
  const theta = Math.asin((SQRT3 / 2) * Math.sin(phi));
  const t2 = theta * theta;
  const t4 = t2 * t2;
  const t6 = t4 * t2;
  const t8 = t4 * t4;
  const denom = 9 * A4 * t8 + 7 * A3 * t6 + 3 * A2 * t2 + A1;
  const x = ((2 * SQRT3 * lambda * Math.cos(theta)) / (3 * denom));
  const y = theta * (A1 + A2 * t2 + A3 * t6 + A4 * t8);
  return [x, y];
}

/** Half width and half height of the projected world, in projection units. */
export const WORLD_HALF_WIDTH = equalEarth(180, 0)[0];
export const WORLD_HALF_HEIGHT = equalEarth(0, 90)[1];
export const WORLD_WIDTH = WORLD_HALF_WIDTH * 2;
export const WORLD_HEIGHT = WORLD_HALF_HEIGHT * 2;

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** One closed ring in projection units: [x0, y0, x1, y1, ...]. */
export type Ring = Float64Array;

export interface ProjectedCountry {
  iso: string;
  name: string;
  rings: Ring[];
  bounds: Bounds;
}

type Position = [number, number];

/** A Polygon is ring[]; a MultiPolygon is polygon[]. GeoJSON coordinates are nested arrays. */
function isPosition(value: unknown): value is Position {
  return Array.isArray(value) && typeof value[0] === 'number' && typeof value[1] === 'number';
}

function polygonsOf(coordinates: unknown): unknown[][] {
  if (!Array.isArray(coordinates) || coordinates.length === 0) return [];
  // Polygon: the first entry is a ring, so its first entry is a position.
  // MultiPolygon: the first entry is a polygon, so its first entry is a ring.
  const first = coordinates[0] as unknown;
  return Array.isArray(first) && isPosition(first[0])
    ? [coordinates]
    : (coordinates as unknown[][]);
}

/** Projects a ring and drops a repeated closing point (paths are closed when drawn). */
export function projectRing(coordinates: unknown): Ring | null {
  if (!Array.isArray(coordinates)) return null;
  const points: number[] = [];
  let lastX = Number.NaN;
  let lastY = Number.NaN;
  for (const position of coordinates) {
    if (!isPosition(position)) continue;
    const [x, y] = equalEarth(position[0], position[1]);
    // Adjacent duplicate vertices are common in Natural Earth; they add nothing to a fill.
    if (x === lastX && y === lastY) continue;
    points.push(x, y);
    lastX = x;
    lastY = y;
  }
  if (points.length >= 8) {
    // Closing duplicate of the first point.
    if (points[0] === points[points.length - 2] && points[1] === points[points.length - 1]) {
      points.length -= 2;
    }
  }
  return points.length >= 6 ? Float64Array.from(points) : null;
}

export interface GeoFeatureLike {
  properties: { iso: string; name: string };
  geometry: { type: 'Polygon' | 'MultiPolygon'; coordinates: unknown };
}

export function emptyBounds(): Bounds {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function extendBounds(bounds: Bounds, rings: Ring[]): Bounds {
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i += 2) {
      const x = ring[i];
      const y = ring[i + 1];
      if (x < bounds.minX) bounds.minX = x;
      if (x > bounds.maxX) bounds.maxX = x;
      if (y < bounds.minY) bounds.minY = y;
      if (y > bounds.maxY) bounds.maxY = y;
    }
  }
  return bounds;
}

/** Projects one Natural Earth country feature; null when it has no usable geometry. */
export function projectCountry(feature: GeoFeatureLike): ProjectedCountry | null {
  const rings: Ring[] = [];
  for (const polygon of polygonsOf(feature.geometry.coordinates)) {
    if (!Array.isArray(polygon)) continue;
    for (const coordinates of polygon) {
      const ring = projectRing(coordinates);
      if (ring) rings.push(ring);
    }
  }
  if (rings.length === 0) return null;
  const bounds = extendBounds(emptyBounds(), rings);
  return {
    iso: feature.properties.iso.toUpperCase(),
    name: feature.properties.name,
    rings,
    bounds,
  };
}

/** Even-odd test over every ring of a country: outer rings minus holes. */
export function pointInCountry(country: ProjectedCountry, x: number, y: number): boolean {
  const b = country.bounds;
  if (x < b.minX || x > b.maxX || y < b.minY || y > b.maxY) return false;
  let inside = false;
  for (const ring of country.rings) {
    for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
      const xi = ring[i];
      const yi = ring[i + 1];
      const xj = ring[j];
      const yj = ring[j + 1];
      if (yi > y !== yj > y) {
        const at = ((xj - xi) * (y - yi)) / (yj - yi) + xi;
        if (x < at) inside = !inside;
      }
    }
  }
  return inside;
}

/** Country under a projected point, tested back-to-front so small features win. */
export function countryAt(
  countries: readonly ProjectedCountry[],
  x: number,
  y: number,
): ProjectedCountry | null {
  for (let i = countries.length - 1; i >= 0; i -= 1) {
    if (pointInCountry(countries[i], x, y)) return countries[i];
  }
  return null;
}

/** Closed polyline for a meridian or parallel, sampled every `step` degrees. */
function parallel(lat: number, step: number): Ring {
  const points: number[] = [];
  for (let lng = -180; lng <= 180; lng += step) {
    const [x, y] = equalEarth(lng, lat);
    points.push(x, y);
  }
  return Float64Array.from(points);
}

function meridian(lng: number, step: number): Ring {
  const points: number[] = [];
  for (let lat = -90; lat <= 90; lat += step) {
    const [x, y] = equalEarth(lng, lat);
    points.push(x, y);
  }
  return Float64Array.from(points);
}

/** The graticule: parallels and meridians every `step` degrees (30 by default). */
export function graticule(step = 30): Ring[] {
  const lines: Ring[] = [];
  for (let lat = -90 + step; lat < 90; lat += step) lines.push(parallel(lat, 3));
  for (let lng = -180 + step; lng < 180; lng += step) lines.push(meridian(lng, 3));
  return lines;
}
