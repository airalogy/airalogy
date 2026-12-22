/** Account-wide reading choices. A locale never changes a stored field or identifier. */
export const LANGUAGE_LOCALES = ["en", "zh-CN"] as const;
export type LanguageLocale = (typeof LANGUAGE_LOCALES)[number];

export interface LanguagePreferences {
  readonly ui: LanguageLocale;
  readonly content: LanguageLocale;
  readonly mode: "original" | "preferred" | "bilingual";
  readonly familiar: readonly LanguageLocale[];
  readonly terms: "original" | "preferred" | "bilingual";
  readonly audience: "research" | "teaching";
  readonly offerMachineTranslation: boolean;
}

export const DEFAULT_LANGUAGE: LanguagePreferences = Object.freeze({
  ui: "en", content: "en", mode: "original", familiar: Object.freeze([]),
  terms: "original", audience: "research", offerMachineTranslation: false,
});

export function isLanguagePreferences(value: unknown): value is LanguagePreferences {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const p = value as Record<string, unknown>;
  const locale = (v: unknown) => LANGUAGE_LOCALES.some(l => v === l);
  return Object.keys(value).length === Object.keys(DEFAULT_LANGUAGE).length &&
    Object.keys(DEFAULT_LANGUAGE).every(key => Object.hasOwn(value, key)) &&
    locale(p.ui) && locale(p.content) &&
    (p.mode === "original" || p.mode === "preferred" || p.mode === "bilingual") &&
    (p.terms === "original" || p.terms === "preferred" || p.terms === "bilingual") &&
    (p.audience === "research" || p.audience === "teaching") &&
    typeof p.offerMachineTranslation === "boolean" &&
    Array.isArray(p.familiar) && p.familiar.length <= LANGUAGE_LOCALES.length &&
    p.familiar.every(locale) && new Set(p.familiar).size === p.familiar.length;
}
