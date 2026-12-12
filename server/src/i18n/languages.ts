/**
 * Server-side language registry.
 *
 * To add a language in the future:
 *  1. Add its code to SUPPORTED_LANGUAGES.
 *  2. Map the countries that should default to it in COUNTRY_LANGUAGE.
 *  3. Add the matching client dictionary + entry in client/src/i18n.tsx.
 */
export const SUPPORTED_LANGUAGES = ['en', 'ar'] as const;
export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE: SupportedLanguage = 'en';

/** Arab League member states (plus Western Sahara). */
const ARAB_COUNTRIES = [
  'AE', 'BH', 'KM', 'DJ', 'DZ', 'EG', 'EH', 'IQ', 'JO', 'KW',
  'LB', 'LY', 'MA', 'MR', 'OM', 'PS', 'QA', 'SA', 'SD', 'SO',
  'SY', 'TN', 'YE',
] as const;

const COUNTRY_LANGUAGE: Record<string, SupportedLanguage> = {};
for (const code of ARAB_COUNTRIES) COUNTRY_LANGUAGE[code] = 'ar';

export function isSupportedLanguage(value: unknown): value is SupportedLanguage {
  return typeof value === 'string' && (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}

/** Arab countries get Arabic; every other country starts in English. */
export function languageForCountry(country: string | null | undefined): SupportedLanguage {
  const code = String(country ?? '').trim().toUpperCase();
  return (code && COUNTRY_LANGUAGE[code]) || DEFAULT_LANGUAGE;
}
