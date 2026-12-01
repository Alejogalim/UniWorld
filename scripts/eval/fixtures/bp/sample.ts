/**
 * The Finder eval sample: 12 Bachelorsportal countries with CountryRules plus 8 more countries
 * without them. Shared by the recorder and the offline eval so both ask the same questions.
 */
export const SAMPLE_COUNTRIES = [
  'DE', 'SE', 'FI', 'FR', 'NL', 'GB', 'IE', 'ES', 'IT', 'CA', 'US', 'AU',
  'AT', 'CH', 'DK', 'NO', 'PL', 'PT', 'CZ', 'BE',
] as const;

/** The discipline every recorded fixture was fetched with. */
export const SAMPLE_FIELD = 'Computer Science';
