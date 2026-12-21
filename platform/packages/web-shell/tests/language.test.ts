import { describe, expect, it, vi } from "vitest";
import { createLanguageContext, DEFAULT_LANGUAGE, readingView } from "@airalogy/plugin-sdk-web";
import { sha256Utf8Hex } from "@airalogy/spec/jcs";
import { scopedLanguage } from "../src/composables/useLanguage.js";

describe("Display-only language contexts", () => {
  it("uses the same preferences across the two public Mendel labs and never guesses a member name", () => {
    const prefs = { ...DEFAULT_LANGUAGE, ui: "zh-CN", mode: "preferred", audience: "teaching", terms: "bilingual" } as const;
    const early = scopedLanguage(prefs, "mendel-genetics", "pisum_study");
    const modern = scopedLanguage(prefs, "pea-genomics-2025", "letters_to_mendel");
    const name = "Gregor Mendel（格雷戈尔·孟德尔）";
    for (const context of [early, modern]) {
      expect(context.display("member", name)).toBe("Gregor Mendel");
      expect(context.display("member", "New User")).toBe("New User");
      expect(context.t("Projects")).toBe("项目");
      expect(context.t("key", "Fallback")).toBe("Fallback");
      expect(context.t("key", "Fallback", { key: { "zh-CN": "自定义" } })).toBe("自定义");
    }
    const title = "那 32 株，您会记在哪一栏？";
    const parallel = scopedLanguage({ ...prefs, mode: "bilingual" }, "mendel-genetics", "pisum_study");
    expect(parallel.display("member", name)).toBe("格雷戈尔·孟德尔 · Gregor Mendel");
    expect(early.display("title", title)).toBe(title);
    expect(modern.display("title", title)).toContain("32 plants");
    expect(modern.display("literal", title)).toBe(title);
    expect(modern.display("title", title + "!")).toBe(title + "!");
    expect(modern.annotations("外显率")[0]?.label).toBe("penetrance · 外显率");
    expect(modern.annotations("外显率")[0]?.explanation).toContain("397");
    expect(early.annotations("外显率")).toHaveLength(0);
    expect(scopedLanguage({ ...prefs, familiar: ["zh-CN"] }, "pea-genomics-2025", "letters_to_mendel").display("title", title)).toBe(title);
    expect(scopedLanguage({ ...prefs, content: "zh-CN" }, "mendel-genetics", "pisum_study").display("lab", "Mendel Genetics Lab")).toBe("孟德尔遗传学实验室");
    expect(scopedLanguage(DEFAULT_LANGUAGE, "pea-genomics-2025", "letters_to_mendel").display("member", name)).toBe(name);
  });

  it("scopes the new genomics project separately from the letters in the same lab", () => {
    const prefs = { ...DEFAULT_LANGUAGE, mode: "preferred", terms: "bilingual", audience: "teaching" } as const;
    const journey = scopedLanguage(prefs, "pea-genomics-2025", "mendel_pea_g2p");
    const letters = scopedLanguage(prefs, "pea-genomics-2025", "letters_to_mendel");
    const passage = "纸页留好了。把信和那 32 株放在一起。下一封回信，就从这页开始。\n\n〔教学虚构 · 实验室内部通信〕";
    expect(journey.read("prose", passage).text).toContain("32 plants");
    expect(letters.read("prose", passage).origin).toBe("original");
    expect(journey.annotations("遗传标记")[0]?.label).toBe("genetic marker · 遗传标记");
    expect(letters.annotations("遗传标记")).toHaveLength(0);
  });

  it("binds a passage to its exact source, preserves the actual node and toggles locally", () => {
    const original = "32 / 397 plants";
    const node = document.createElement("p");
    node.textContent = original;
    const language = createLanguageContext({
      preferences: { ...DEFAULT_LANGUAGE, content: "zh-CN", mode: "bilingual" },
      catalogs: [{ entries: [{ field: "prose", source: "sha256:" + sha256Utf8Hex(original), translations: { "zh-CN": "32 / 397 株" } }] }],
    });
    const host = readingView(document, language, original, node);
    expect(host.querySelector("[data-translation=catalog]")?.textContent).toBe("32 / 397 株");
    expect(node.hidden).toBe(false);
    host.querySelector("button")!.click();
    expect(host.querySelector<HTMLElement>("[data-translation]")?.hidden).toBe(true);
    expect(node.textContent).toBe(original);
    expect(language.read("prose", "32 / 398 plants").origin).toBe("original");
  });

  it("offers no AI action when the reader keeps a familiar language or the text is too long", async () => {
    const original = "32 株";
    const provider = vi.fn();
    const language = createLanguageContext({
      preferences: { ...DEFAULT_LANGUAGE, mode: "preferred", familiar: ["zh-CN"], offerMachineTranslation: true },
      catalogs: [{ entries: [{ field: "prose", source: "sha256:" + sha256Utf8Hex(original), from: "zh-CN", translations: { en: "32 plants" } }] }],
      provider,
    });
    for (const value of [original, "a".repeat(8001)]) {
      const node = document.createElement("p");
      expect(readingView(document, language, value, node)).toBe(node);
      expect((await language.translate!(value)).origin).toBe("original");
    }
    expect(provider).not.toHaveBeenCalled();
  });

  it("deduplicates requests inside one reader, displays only plain text and recovers from an offline model", async () => {
    const provider = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("<script>bad()</script>");
    const options = { preferences: { ...DEFAULT_LANGUAGE, mode: "preferred" as const, offerMachineTranslation: true }, provider };
    const language = createLanguageContext(options);
    const p = document.createElement("p");
    p.textContent = "原文";
    const host = readingView(document, language, "原文", p);
    expect(provider).not.toHaveBeenCalled();
    expect((await language.translate!("原文")).origin).toBe("original");
    await Promise.all([language.translate!("原文"), language.translate!("原文")]);
    expect(provider).toHaveBeenCalledTimes(2);
    host.querySelector("button")!.click();
    await vi.waitFor(() => expect(host.querySelector("[data-translation=machine]")?.textContent).toContain("<script>"));
    expect(host.querySelector("script")).toBeNull();
    expect(p.textContent).toBe("原文");
    await createLanguageContext(options).translate!("原文");
    expect(provider).toHaveBeenCalledTimes(3);
    expect(createLanguageContext({ provider }).translate).toBeUndefined();
    const protectedContent = createLanguageContext({
      ...options, catalogs: [{ entries: [], protectedTerms: ["Mfa"] }], provider: async () => "mfa",
    });
    expect((await protectedContent.translate!("Mfa")).origin).toBe("original");
  });
});
