import { computed, inject, provide, shallowRef, watch, type InjectionKey, type Ref } from "vue";
import {
  createLanguageContext, DEFAULT_LANGUAGE, type LanguageCatalog, type LanguageContext, type LanguagePreferences,
} from "@airalogy/plugin-sdk-web";
import { invokeCommand, type ProjectSummary, type UiBootstrapPayload } from "../api.js";
import { messages } from "../language/messages.js";

export const TRANSLATE_OPERATION = "llm.translate_text";

// These packs ship to every browser. Only public teaching examples belong here.
interface PublicPack {
  lab: LanguageCatalog;
  projects: Record<string, LanguageCatalog>;
}
const packs = import.meta.glob<PublicPack>("../../../../examples/languages/*.json", { eager: true, import: "default" });
function pack(slug?: string) {
  return slug ? packs["../../../../examples/languages/" + slug + ".json"] : undefined;
}

export function scopedLanguage(preferences: LanguagePreferences, lab?: string, project?: string, projectId?: string) {
  const bundle = pack(lab);
  const local = project && bundle && Object.hasOwn(bundle.projects, project) ? bundle.projects[project] : undefined;
  return createLanguageContext({
    preferences, messages,
    catalogs: [...(bundle ? [bundle.lab] : []), ...(local ? [local] : [])],
    provider: preferences.offerMachineTranslation && projectId ? async (text, target) => {
      const { result } = await invokeCommand<{ status: string; text?: string }>(
        TRANSLATE_OPERATION, { project_id: projectId, text, target },
      );
      return result?.status === "machine" ? result.text ?? null : null;
    } : undefined,
  });
}

const languageKey: InjectionKey<Readonly<Ref<LanguageContext>>> = Symbol("language");

export function provideLanguage(bootstrap: Ref<UiBootstrapPayload | null>, selected: Ref<ProjectSummary | null>) {
  // Keep the same context across routine background refreshes. Invalidate on any scope change.
  const scope = computed(() => {
    const b = bootstrap.value;
    const p = selected.value;
    const viewer = b?.auth?.user?.user_id;
    const org = b?.organization.id;
    const project = viewer && p?.org_id === org ? p : null;
    return {
      viewer, org, lab: viewer ? b?.organization.slug : undefined,
      projectId: project?.project_id, project: project?.slug,
      preferences: b?.language ?? DEFAULT_LANGUAGE,
      enabled: b?.plugins.some(x => x.id === "airalogy.llm" && x.enabled),
    };
  });
  const current = shallowRef<LanguageContext>(scopedLanguage(DEFAULT_LANGUAGE));
  watch(() => JSON.stringify(scope.value), () => {
    const { lab, projectId, project, preferences, enabled } = scope.value;
    current.value = scopedLanguage(preferences, lab, project, enabled ? projectId : undefined);
  }, { immediate: true, flush: "sync" });
  provide(languageKey, current);
  watch(() => current.value.preferences.ui, ui => {
    if (typeof document !== "undefined") document.documentElement.lang = ui;
  }, { immediate: true });
  return current;
}

export function useLanguage() {
  return inject(languageKey, computed(() => scopedLanguage(DEFAULT_LANGUAGE)));
}

export function provideWindowLanguage(preferences: Ref<LanguagePreferences | undefined>) {
  const inherited = useLanguage();
  const context = computed(() => preferences.value ? scopedLanguage(preferences.value) : inherited.value);
  provide(languageKey, context);
  return context;
}

export function labLabel(context: LanguageContext, lab: { name: string; slug?: string }) {
  return scopedLanguage(context.preferences, lab.slug).display("lab", lab.name);
}
