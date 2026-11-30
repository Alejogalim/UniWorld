import type { RefObject } from 'react';
import type { Continent, UiLang } from '@/core/contracts';
import type { GeoView } from './geo';

/** A result university drawn as a marker on the map. */
export interface MapMarker {
  lat: number;
  lng: number;
  /** University name, used for the marker's accessible label. */
  label?: string;
}

/**
 * The contract both map renderers implement: the 3D globe and the 2D Equal Earth map.
 * The Finder passes identical props to either one, so the Finder's own logic never
 * branches on the active mode.
 */
export interface MapViewProps {
  /** ISO codes of the selected countries. */
  selected: Set<string>;
  highlightContinent: Continent | null;
  onToggleCountry: (iso: string) => void;
  /** Changes identity to request a camera move. */
  flyTo: GeoView | null;
  /** Country to focus from the list; null clears the label and any list focus. */
  focusCountry: string | null;
  /** Raw list hover, applied immediately so the map stops turning before the camera tween starts. */
  listHover: boolean;
  /** Result universities to mark on the map. */
  markers?: MapMarker[];
  /** Fill the parent (full-bleed background) instead of drawing a square. */
  fill?: boolean;
  /** Keep the map centred on this element instead of the canvas (the Finder map runs under the rail). */
  centerOn?: RefObject<HTMLElement | null>;
  theme: 'light' | 'dark';
  /** Interface language, used for country names in labels. */
  uiLang?: UiLang;
}
