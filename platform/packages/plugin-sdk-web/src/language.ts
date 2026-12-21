import { DEFAULT_LANGUAGE, isLanguagePreferences, type LanguageLocale, type LanguagePreferences } from "@airalogy/spec/language";
import { sha256Utf8Hex } from "@airalogy/spec/jcs";

export type { LanguageLocale, LanguagePreferences };
export { DEFAULT_LANGUAGE };

export type Messages = Readonly<Record<string, Partial<Record<LanguageLocale, string>>>>;
export type DisplayField = "lab" | "project" | "member" | "title" | "description" | "prose" | "literal";
export interface Reading {
  readonly original: string;
  readonly text: string;
  readonly origin: "original" | "catalog" | "machine";
  readonly target?: LanguageLocale;
  /** Unknown prose only. Catalog matches and familiar languages do not need a model request. */
  readonly canTranslate?: boolean;
}
export interface GlossaryEntry {
  readonly labels: Readonly<Record<LanguageLocale, string>>;
  readonly teaching?: Partial<Record<LanguageLocale, string>>;
}
export interface LanguageCatalog {
  /** Short entries match exactly. Prose uses "sha256:" plus the UTF-8 source digest. */
  readonly entries: readonly {
    field: Exclude<DisplayField, "literal">;
    source: string;
    from?: LanguageLocale;
    translations: Partial<Record<LanguageLocale, string>>;
  }[];
  /** Case-sensitive names and symbols that must survive a model translation. */
  readonly protectedTerms?: readonly string[];
  readonly glossary?: Readonly<Record<string, GlossaryEntry>>;
}
export type TranslationProvider = (text: string, target: LanguageLocale) => Promise<string | null>;

/**
 * Use page.language or the widget host's language for display only. Keep identifiers,
 * editor values, command arguments and exported data bound to the original object.
 * An older host can omit this context. Render the source in that case.
 */
export interface LanguageContext {
  readonly preferences: LanguagePreferences;
  /** A missing message always falls back to the plugin's default. */
  t(key: string, fallback?: string, messages?: Messages): string;
  read(field: DisplayField, original: string): Reading;
  display(field: DisplayField, original: string): string;
  term(concept: string, original: string): { label: string; explanation?: string };
  annotations(original: string): { label: string; explanation?: string }[];
  /** Explicit, user-initiated plain text only. Absent without a project provider. */
  translate?: (original: string) => Promise<Reading>;
}

/** Instances and any in-memory results belong to one viewer, lab, project and preference snapshot. */
export function createLanguageContext(options: {
  preferences?: LanguagePreferences;
  messages?: Messages;
  catalogs?: readonly LanguageCatalog[];
  provider?: TranslationProvider;
} = {}): LanguageContext {
  const input = isLanguagePreferences(options.preferences) ? options.preferences : DEFAULT_LANGUAGE;
  const preferences = Object.freeze({ ...input, familiar: Object.freeze([...input.familiar]) });
  const { content, mode, ui, familiar } = preferences;
  const entries = new Map<string, LanguageCatalog["entries"][number]>();
  const glossary = new Map<string, GlossaryEntry>();
  const protectedTerms = new Set<string>();
  for (const catalog of options.catalogs ?? []) {
    for (const entry of catalog.entries) entries.set(entry.field + ":" + entry.source, entry);
    for (const token of catalog.protectedTerms ?? []) protectedTerms.add(token);
    for (const [key, value] of Object.entries(catalog.glossary ?? {})) glossary.set(key, value);
  }
  const provider = preferences.offerMachineTranslation ? options.provider : undefined;
  const source = (original: string): Reading => ({ original, text: original, origin: "original" });
  const read = (field: DisplayField, original: string): Reading => {
    if (!original || mode === "original" || field === "literal") return source(original);
    const entry = entries.get(field + ":" + (field === "prose" ? "sha256:" + sha256Utf8Hex(original) : original));
    if (!entry && provider && field === "prose" && original.trim() && original.length <= 8000) {
      return { ...source(original), canTranslate: true };
    }
    if (mode === "preferred" && entry?.from && familiar.includes(entry.from)) return source(original);
    const text = entry?.translations[content];
    return text && text !== original ? { original, text, origin: "catalog", target: content } : source(original);
  };
  const exactTerms = [...protectedTerms].filter(Boolean).map(token => new RegExp(
    "(?<![A-Za-z0-9_])" + token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![A-Za-z0-9_])", "g",
  ));
  const cache = new Map<string, Promise<Reading>>();
  const context: LanguageContext = {
    preferences,
    t(key, fallback = key, messages) {
      return messages?.[key]?.[ui] ?? options.messages?.[key]?.[ui] ?? fallback;
    },
    read,
    display(field, original) {
      if (field === "member" && mode === "bilingual") {
        const names = entries.get("member:" + original)?.translations;
        if (names?.en && names["zh-CN"]) return names["zh-CN"] + " · " + names.en;
      }
      const value = read(field, original);
      return value.origin !== "original" && mode === "bilingual" ? original + " · " + value.text : value.text;
    },
    term(concept, original) {
      const entry = glossary.get(concept);
      if (!entry) return { label: original };
      const preferred = entry.labels[content];
      const label = preferences.terms === "original" ? original : preferences.terms === "preferred" ? preferred :
        preferred + " · " + entry.labels[content === "en" ? "zh-CN" : "en"];
      return { label, explanation: preferences.audience === "teaching" ? entry.teaching?.[content] : undefined };
    },
    annotations(original) {
      if (preferences.terms === "original" && preferences.audience === "research") return [];
      const notes = [];
      for (const [key, entry] of glossary) {
        const match = Object.values(entry.labels).find(label => original.includes(label));
        if (!match) continue;
        const note = context.term(key, match);
        if (match !== note.label || note.explanation) notes.push(note);
      }
      return notes;
    },
    translate: !provider || mode === "original" ? undefined : async original => {
      const known = read("prose", original);
      if (!known.canTranslate) return known;
      const key = sha256Utf8Hex(original);
      const previous = cache.get(key);
      if (previous) return previous;
      const work = Promise.resolve().then(() => provider(original, content)).then((text): Reading =>
        text?.trim() && text !== original &&
          exactTerms.every(re => (original.match(re)?.length ?? 0) === (text.match(re)?.length ?? 0))
          ? { original, text, origin: "machine", target: content } : source(original),
      ).catch(() => source(original));
      cache.set(key, work);
      const value = await work;
      if (value.origin === "original") cache.delete(key);
      if (cache.size > 64) cache.delete(cache.keys().next().value!);
      return value;
    },
  };
  return Object.freeze(context);
}

/** Keep translations outside editable fields, render model output only as plain text. */
export function readingView(
  doc: Document, language: LanguageContext | undefined, original: string, originalNode: HTMLElement,
): HTMLElement {
  if (!language || !original.trim()) return originalNode;
  const reading = language.read("prose", original);
  const notes = language.annotations(original);
  const hasTranslation = reading.origin !== "original" || (reading.canTranslate && !!language.translate);
  if (!hasTranslation && !notes.length) return originalNode;
  const host = doc.createElement("div");
  const area = doc.createElement("div");
  host.append(area);
  if (notes.length) {
    const glossary = doc.createElement("div");
    glossary.className = "pp-card-meta";
    glossary.dataset.testid = "reading-glossary";
    glossary.append(language.t("Project glossary"));
    for (const note of notes) {
      const line = doc.createElement("div");
      line.textContent = [note.label, note.explanation].filter(Boolean).join(" · ");
      glossary.append(line);
    }
    host.append(glossary);
  }
  if (!hasTranslation) {
    area.append(originalNode);
    return host;
  }
  const controls = doc.createElement("div");
  controls.className = "pp-actions-inline";
  const caption = doc.createElement("span");
  caption.className = "pp-card-meta";
  caption.setAttribute("aria-live", "polite");
  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.className = "pp-btn-sm";
  const translated = doc.createElement("div");
  translated.style.lineHeight = "1.65";
  controls.style.marginBlock = "8px";
  translated.style.whiteSpace = "pre-wrap";
  translated.style.overflowWrap = "anywhere";
  const t = language.t;
  const show = (value: Reading) => {
    translated.textContent = value.text;
    translated.lang = language.preferences.content;
    translated.dataset.translation = value.origin;
    const parallel = language.preferences.mode === "bilingual";
    const draw = (onlyOriginal: boolean) => {
      originalNode.hidden = !onlyOriginal && !parallel;
      translated.hidden = onlyOriginal;
      caption.textContent = onlyOriginal ? t("Original") :
        value.origin === "machine" ? t("AI translation · Unreviewed") : t("Translation");
      toggle.textContent = onlyOriginal ? (parallel ? t("Show both") : t("Show translation")) : t("Show original");
      toggle.onclick = () => draw(!onlyOriginal);
    };
    draw(false);
    area.replaceChildren(originalNode, controls, translated);
  };
  controls.append(caption, toggle);
  if (reading.origin !== "original") show(reading);
  else {
    area.append(originalNode, controls);
    toggle.textContent = t("Send text to project AI for translation");
    toggle.onclick = async () => {
      toggle.disabled = true;
      caption.textContent = t("Translating…");
      const result = await language.translate!(original);
      toggle.disabled = false;
      if (result.origin === "original") caption.textContent = t("Translation unavailable. Showing original.");
      else show(result);
    };
  }
  return host;
}
