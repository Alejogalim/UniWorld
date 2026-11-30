import type { ResolvedTheme } from '@/app/theme';

/** The colour set the 2D map draws with. Values are read from the app's CSS tokens. */
export interface MapPalette {
  ocean: string;
  land: string;
  /** Land of countries where verification is shallow: blended toward the ocean (the Globe's dimming). */
  landDim: string;
  landEdge: string;
  graticule: string;
  hairline: string;
  ink: string;
  signal: string;
  signalDeep: string;
  /** Ember glow under selected countries (rgba, already transparent). */
  glow: string;
  /** The world's rim: the 2D counterpart of the globe's atmosphere. */
  atmosphere: string;
  atmosphereGlow: string;
  panel: string;
  markerHalo: string;
}

function parseHex(hex: string): [number, number, number] {
  const value = hex.trim().replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  const n = parseInt(full.slice(0, 6), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

export function shade(hex: string, factor: number): string {
  return mix(hex, '#000000', 1 - factor);
}

/** Linear blend of two #rrggbb colours; t = 0 keeps a, t = 1 gives b. */
export function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = parseHex(a);
  const [br, bg, bb] = parseHex(b);
  const channel = (ca: number, cb: number) => Math.round(ca + (cb - ca) * t);
  return (
    '#' +
    [channel(ar, br), channel(ag, bg), channel(ab, bb)]
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
  );
}

/** rgba() from an #rrggbb colour and an alpha. */
export function alpha(hex: string, a: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

/** Reads the live theme tokens, so the flat map matches the globe exactly. */
export function readMapPalette(theme: ResolvedTheme): MapPalette {
  const styles = getComputedStyle(document.documentElement);
  const token = (name: string) => styles.getPropertyValue(name).trim();
  const ocean = token('--globe-ocean');
  const land = token('--land');
  const hairline = token('--hairline');
  const ink = token('--foreground');
  const signal = token('--signal');
  const ember = token('--ember-1');
  return {
    ocean,
    land,
    // Same treatment as the globe: unsupported land is blended 65% toward the ocean.
    landDim: mix(land, ocean, 0.55),
    landEdge: theme === 'dark' ? mix(land, ocean, 0.25) : shade(land, 0.82),
    graticule: theme === 'dark' ? mix(ocean, hairline, 0.55) : hairline,
    hairline,
    ink,
    signal,
    signalDeep: token('--signal-deep'),
    glow: alpha(ember, theme === 'dark' ? 0.62 : 0.42),
    atmosphere: theme === 'dark' ? mix(ocean, ember, 0.85) : mix(ocean, ember, 0.35),
    atmosphereGlow: alpha(ember, theme === 'dark' ? 0.3 : 0.16),
    panel: token('--panel'),
    markerHalo: alpha(signal, theme === 'dark' ? 0.24 : 0.16),
  };
}

