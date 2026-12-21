/**
 * AIMD Lab Notebook two-pass AST & 12-column semantic layout composer.
 *
 * Pass 1: Converts `protocol.ir.json` `document.blocks` into strict CommonMark-aligned
 *         block and inline AST nodes without breaking mid-sentence punctuation or overwriting
 *         explicit field labels.
 * Pass 2: Promotes consecutive compact widgets and key-value fields into responsive 12-column
 *         HTML CSS grids while honoring explicit `::: grid` / `::: card` / `::: callout` containers
 *         and `[fields.<id>.ui]` span hints.
 */

import type { WidgetLayoutDensity } from "@airalogy/spec";
import {
  parseInlineMarkdown,
  parseMarkdownReport,
  type InlineTextSpan,
  type ReportBlock,
} from "./markdownReport.js";
import { buildDraftPreviewIr } from "./isomorphicKernel.js";
import { groupStructuredNotebookNodes, isShortPureCaption } from "./aimdLayoutComposer.js";

export { buildDraftPreviewIr, parseInlineMarkdown, parseMarkdownReport, type InlineTextSpan, type ReportBlock };

export type FlowSegment =
  | { kind: "spans"; spans: InlineTextSpan[] }
  | { kind: "inline_var"; refId: string; precededByLabel?: boolean };

export interface FieldGridItem {
  label: string;
  refId: string;
  unitText?: string;
}

export interface RichVarItem {
  refId: string;
  caption?: string;
}

export interface WidgetGridItem {
  refId: string;
  caption?: string;
  span: 3 | 4 | 6 | 8 | 12;
}

export interface DetailsBlockItem {
  kind: "subheading" | "paragraph" | "bullet";
  spans: InlineTextSpan[];
}

export type NotebookNode =
  | { kind: "heading"; level: 1 | 2 | 3; text: string; anchorId: string }
  | { kind: "heading_step"; level: 1 | 2 | 3; refId: string; text: string; anchorId: string }
  | { kind: "details"; summary: string; items: DetailsBlockItem[] }
  | { kind: "callout"; title?: string; tone?: "info" | "warn" | "danger" | "neutral"; segments: FlowSegment[] }
  | { kind: "paragraph"; segments: FlowSegment[] }
  | { kind: "field_grid"; items: FieldGridItem[] }
  | { kind: "widget_grid"; items: WidgetGridItem[] }
  | { kind: "layout_grid"; cols: number; nodes: NotebookNode[] }
  | { kind: "layout_card"; title?: string; nodes: NotebookNode[] }
  | { kind: "layout_callout"; tone: "info" | "warn" | "danger" | "neutral"; title?: string; nodes: NotebookNode[] }
  | { kind: "bullet_list"; items: FlowSegment[][] }
  | { kind: "code_block"; lang: string; code: string }
  | { kind: "rich_var"; refId: string; caption?: string }
  | { kind: "media_grid"; items: RichVarItem[] }
  | { kind: "var_table"; refId: string }
  | { kind: "step"; refId: string }
  | { kind: "check"; refId: string }
  | { kind: "stage"; refId: string; anchorId: string }
  | { kind: "utility"; refId: string }
  | { kind: "extension_block"; refId: string };

export interface NotebookTocItem {
  anchorId: string;
  level: 1 | 2 | 3;
  text: string;
  stepId?: string;
}

export interface BuildNotebookOptions {
  getDensity?: (typeUri: string, varDef?: Record<string, any>) => WidgetLayoutDensity;
}

function defaultDensity(typeUri: string, varDef?: Record<string, any>): WidgetLayoutDensity {
  const ui = varDef?.ui as Record<string, unknown> | undefined;
  if (ui?.density === "inline" || ui?.density === "compact" || ui?.density === "panel") {
    return ui.density;
  }
  if (typeUri === "airalogy.core/file-ref" || typeUri === "airalogy.core/table" || typeUri === "airalogy.core/json-object") {
    return "panel";
  }
  if (typeUri === "airalogy.core/entity-ref" || typeUri === "airalogy.core/record-ref") {
    return "compact";
  }
  if (varDef?.kind === "scalar") return "compact";
  return "panel";
}

function isInlineScalarVar(varDef: Record<string, any> | undefined): boolean {
  if (!varDef) return true;
  if (varDef.ui?.density === "inline") return true;
  if (varDef.ui?.density === "compact" || varDef.ui?.density === "panel") return false;
  if (varDef.type_uri && !String(varDef.type_uri).startsWith("airalogy.core/")) return false;
  if (varDef.kind === "table" || varDef.kind === "object") return false;
  if (varDef.type_uri === "airalogy.core/file-ref") return false;
  return true;
}

function extractLabelStems(label: string): string[] {
  const cleaned = label.trim();
  if (!cleaned) return [];
  const primary = cleaned.replace(/\s*[（(][^）)]*[）)]\s*/g, " ").trim();
  const stems = new Set<string>();
  if (primary.length >= 2) stems.add(primary.toLowerCase());
  const parenMatch = cleaned.match(/[（(]([^）)]+)[）)]/);
  if (parenMatch?.[1] && parenMatch[1].trim().length >= 3) {
    stems.add(parenMatch[1].trim().toLowerCase());
  }
  return Array.from(stems);
}

function isPrecededByContextLabel(prevText: string, varDef: Record<string, any> | undefined): boolean {
  const trimmed = prevText.trimEnd();
  if (!trimmed) return false;
  if (/[:：]\s*$/.test(trimmed)) return true;
  const rawLabel = typeof varDef?.label === "string" ? varDef.label : "";
  if (!rawLabel) return false;
  const tailWindow = trimmed.slice(-22).toLowerCase();
  for (const stem of extractLabelStems(rawLabel)) {
    if (tailWindow.includes(stem)) return true;
  }
  return false;
}

function slugifyHeading(text: string, idx: number): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-|-$/g, "");
  return `sec-${base || idx}`;
}

interface LayoutFrame {
  layout: "grid" | "card" | "callout";
  cols?: number;
  title?: string;
  tone?: "info" | "warn" | "danger" | "neutral";
  nodes: NotebookNode[];
}

export function buildNotebookDocument(
  ir: Record<string, any>,
  options: BuildNotebookOptions = {},
): {
  nodes: NotebookNode[];
  toc: NotebookTocItem[];
} {
  const varsById = new Map<string, Record<string, any>>(
    ((ir.fields?.vars ?? []) as Array<Record<string, any>>).map((v) => [v.id, v]),
  );
  const stepsById = new Map<string, Record<string, any>>(
    ((ir.fields?.steps ?? []) as Array<Record<string, any>>).map((s) => [s.id, s]),
  );
  const rawBlocks = (ir.document?.blocks ?? []) as Array<Record<string, any>>;
  const resolveDensity = (varDef: Record<string, any> | undefined): WidgetLayoutDensity => {
    const uri = String(varDef?.type_uri ?? "");
    return options.getDensity ? options.getDensity(uri, varDef) : defaultDensity(uri, varDef);
  };

  if (rawBlocks.length === 0) {
    const fallbackNodes: NotebookNode[] = [
      { kind: "heading", level: 1, text: String(ir.protocol?.title ?? "Protocol"), anchorId: "sec-title" },
    ];
    for (const v of (ir.fields?.vars ?? []) as Array<Record<string, any>>) {
      if (v.kind === "table") fallbackNodes.push({ kind: "var_table", refId: v.id });
      else if (isInlineScalarVar(v)) {
        fallbackNodes.push({
          kind: "bullet_list",
          items: [
            [
              { kind: "spans", spans: [{ kind: "bold", text: `${v.label || v.id}: ` }] },
              { kind: "inline_var", refId: v.id, precededByLabel: true },
            ],
          ],
        });
      } else {
        fallbackNodes.push({ kind: "rich_var", refId: v.id });
      }
    }
    for (const s of (ir.fields?.steps ?? []) as Array<Record<string, any>>) {
      fallbackNodes.push({ kind: "step", refId: s.id });
    }
    for (const c of (ir.fields?.checks ?? []) as Array<Record<string, any>>) {
      fallbackNodes.push({ kind: "check", refId: c.id });
    }
    return { nodes: groupStructuredNotebookNodes(fallbackNodes, varsById, resolveDensity), toc: [] };
  }

  const rootNodes: NotebookNode[] = [];
  const frameStack: LayoutFrame[] = [];
  const toc: NotebookTocItem[] = [];

  const targetNodes = (): NotebookNode[] =>
    frameStack.length > 0 ? frameStack[frameStack.length - 1]!.nodes : rootNodes;

  let openMode: "none" | "paragraph" | "bullet" | "callout" = "none";
  let openSegments: FlowSegment[] = [];

  const flushOpen = () => {
    if (openMode === "none" || openSegments.length === 0) {
      openMode = "none";
      openSegments = [];
      return;
    }
    const list = targetNodes();
    if (openMode === "paragraph") {
      list.push({ kind: "paragraph", segments: openSegments });
    } else if (openMode === "callout") {
      list.push({ kind: "callout", segments: openSegments });
    } else if (openMode === "bullet") {
      const prev = list[list.length - 1];
      if (prev && prev.kind === "bullet_list") {
        prev.items.push(openSegments);
      } else {
        list.push({ kind: "bullet_list", items: [openSegments] });
      }
    }
    openMode = "none";
    openSegments = [];
  };

  const pushTextSegment = (text: string) => {
    if (!text) return;
    openSegments.push({ kind: "spans", spans: parseInlineMarkdown(text) });
  };

  for (const blk of rawBlocks) {
    if (blk.kind === "layout_open") {
      flushOpen();
      const layout = (blk.layout === "card" || blk.layout === "callout" ? blk.layout : "grid") as
        | "grid"
        | "card"
        | "callout";
      frameStack.push({
        layout,
        cols: typeof blk.cols === "number" ? blk.cols : undefined,
        title: typeof blk.title === "string" ? blk.title : undefined,
        tone: (blk.tone as LayoutFrame["tone"]) ?? "info",
        nodes: [],
      });
      continue;
    }

    if (blk.kind === "layout_close") {
      flushOpen();
      const closed = frameStack.pop();
      if (closed) {
        const grouped = groupStructuredNotebookNodes(closed.nodes, varsById, resolveDensity);
        if (closed.layout === "grid") {
          targetNodes().push({ kind: "layout_grid", cols: closed.cols ?? 2, nodes: grouped });
        } else if (closed.layout === "card") {
          targetNodes().push({ kind: "layout_card", title: closed.title, nodes: grouped });
        } else {
          targetNodes().push({
            kind: "layout_callout",
            tone: closed.tone ?? "info",
            title: closed.title,
            nodes: grouped,
          });
        }
      }
      continue;
    }

    if (blk.kind === "markdown") {
      const md = String(blk.markdown ?? "");
      if (md.startsWith("```")) {
        flushOpen();
        const lines = md.split("\n");
        const lang = lines[0]?.slice(3).trim() ?? "";
        const body = lines.slice(1, lines[lines.length - 1]?.trim() === "```" ? -1 : undefined).join("\n");
        targetNodes().push({ kind: "code_block", lang, code: body });
        continue;
      }

      const lines = md.split("\n");
      let inDetails = false;
      let detailsSummary = "Protocol Details";
      let detailsItems: DetailsBlockItem[] = [];

      const flushDetails = () => {
        if (!inDetails) return;
        targetNodes().push({ kind: "details", summary: detailsSummary, items: detailsItems });
        inDetails = false;
        detailsSummary = "Protocol Details";
        detailsItems = [];
      };

      for (let li = 0; li < lines.length; li++) {
        const line = lines[li] ?? "";
        const trimmed = line.trim();

        if (trimmed.toLowerCase() === "<details>") {
          flushOpen();
          inDetails = true;
          detailsSummary = "Protocol Details";
          detailsItems = [];
          continue;
        }
        if (trimmed.toLowerCase() === "</details>") {
          flushDetails();
          continue;
        }
        if (inDetails) {
          if (!trimmed) continue;
          const sm = trimmed.match(/^<summary>(.*?)<\/summary>$/i);
          if (sm) {
            detailsSummary = sm[1]!.trim() || "Protocol Details";
            continue;
          }
          const hm = trimmed.match(/^#{1,3}\s+(.+)$/);
          if (hm) {
            detailsItems.push({ kind: "subheading", spans: parseInlineMarkdown(hm[1]!.trim()) });
            continue;
          }
          const bm = trimmed.match(/^[-*]\s+(.*)$/);
          if (bm) {
            detailsItems.push({ kind: "bullet", spans: parseInlineMarkdown(bm[1]!.trim()) });
            continue;
          }
          detailsItems.push({ kind: "paragraph", spans: parseInlineMarkdown(trimmed) });
          continue;
        }

        if (!trimmed) {
          flushOpen();
          continue;
        }

        const summaryMatch = trimmed.match(/^<summary>(.*?)<\/summary>$/i);
        if (summaryMatch) {
          flushOpen();
          targetNodes().push({
            kind: "details",
            summary: summaryMatch[1]!.trim(),
            items: [],
          });
          continue;
        }

        const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
        if (headingMatch) {
          flushOpen();
          const level = Math.min(3, headingMatch[1]!.length) as 1 | 2 | 3;
          const text = headingMatch[2]!.trim();
          const anchorId = slugifyHeading(text, toc.length + 1);
          targetNodes().push({ kind: "heading", level, text, anchorId });
          if (level >= 2) {
            toc.push({ anchorId, level, text });
          }
          continue;
        }

        if (trimmed.startsWith(">")) {
          const content = trimmed.replace(/^>\s?/, "");
          if (openMode !== "callout") {
            flushOpen();
            openMode = "callout";
          } else {
            pushTextSegment(" ");
          }
          pushTextSegment(content);
          continue;
        }

        const bulletMatch = trimmed.match(/^[-*]\s+(.*)$/);
        if (bulletMatch) {
          flushOpen();
          openMode = "bullet";
          const bodyText = bulletMatch[1] ?? "";
          const gfmTask = bodyText.match(/^\[([ xX])\]\s+(.*)$/);
          if (gfmTask) {
            pushTextSegment(`${gfmTask[1]!.toLowerCase() === "x" ? "☑ " : "☐ "}${gfmTask[2] ?? ""}`);
          } else {
            pushTextSegment(bodyText);
          }
          continue;
        }

        const lastSeg = openSegments[openSegments.length - 1];
        const endsWithInlineVar = lastSeg?.kind === "inline_var";
        const lastWasKeyValue = endsWithInlineVar && Boolean(lastSeg.precededByLabel);
        const startsWithContinuationPunct = /^[,，.。;；:：、!?！？)）\]】》]/.test(trimmed);
        const looksLikeStandaloneFieldLabel =
          /[:：]\s*$/.test(trimmed) && !startsWithContinuationPunct && trimmed.length <= 48;

        if (openMode === "none") {
          openMode = "paragraph";
          pushTextSegment(trimmed);
        } else if (li === 0) {
          // Only start a new key-value row if the previous segment was itself a key-value pair (`Key: {{v}}`)
          // and this token is a short clean label — NEVER break a prose sentence like `，并录入指标：`.
          if ((openMode === "paragraph" || openMode === "bullet") && lastWasKeyValue && looksLikeStandaloneFieldLabel) {
            flushOpen();
            openMode = "paragraph";
            pushTextSegment(trimmed);
          } else {
            const needsSpace = !startsWithContinuationPunct;
            pushTextSegment(needsSpace ? ` ${trimmed}` : trimmed);
          }
        } else {
          if ((openMode === "paragraph" || openMode === "bullet") && (lastWasKeyValue || looksLikeStandaloneFieldLabel)) {
            flushOpen();
            openMode = "paragraph";
            pushTextSegment(trimmed);
          } else {
            pushTextSegment(` ${trimmed}`);
          }
        }
      }
      flushDetails();
      continue;
    }

    if (blk.kind === "var_slot") {
      const refId = String(blk.ref_id);
      const varDef = varsById.get(refId);
      if (isInlineScalarVar(varDef)) {
        if (openMode === "none") {
          openMode = "paragraph";
        }
        const prevSeg = openSegments[openSegments.length - 1];
        const prevText =
          prevSeg?.kind === "spans" ? prevSeg.spans.map((s) => s.text).join("") : "";
        const precededByLabel = isPrecededByContextLabel(prevText, varDef);
        openSegments.push({ kind: "inline_var", refId, precededByLabel });
      } else {
        // Promote only short pure captions (e.g. "Equilibration Timer:"), NEVER section intro prose
        let caption: string | undefined;
        if (
          (openMode === "paragraph" || openMode === "bullet") &&
          openSegments.length === 1 &&
          openSegments[0]?.kind === "spans" &&
          openSegments[0].spans.every((span) => span.kind !== "link" && span.kind !== "image")
        ) {
          const rawLabel = openSegments[0].spans.map((s) => s.text).join("").trim();
          if (isShortPureCaption(rawLabel)) {
            caption = rawLabel.replace(/[:：]\s*$/, "").trim();
            openMode = "none";
            openSegments = [];
          }
        }
        flushOpen();
        targetNodes().push({ kind: "rich_var", refId, caption });
      }
      continue;
    }

    flushOpen();
    if (blk.kind === "var_table_slot") {
      targetNodes().push({ kind: "var_table", refId: String(blk.ref_id) });
    } else if (blk.kind === "step_slot") {
      const refId = String(blk.ref_id);
      const stepDef = stepsById.get(refId);
      if (stepDef && typeof stepDef.heading_level === "number" && stepDef.heading_level >= 1) {
        const level = Math.min(3, Math.max(1, stepDef.heading_level)) as 1 | 2 | 3;
        const text = String(stepDef.title ?? refId);
        const anchorId = slugifyHeading(`${text}-${refId}`, toc.length + 1);
        targetNodes().push({ kind: "heading_step", level, refId, text, anchorId });
        if (level >= 2) {
          toc.push({ anchorId, level, text, stepId: refId });
        }
      } else {
        targetNodes().push({ kind: "step", refId });
      }
    } else if (blk.kind === "check_slot") {
      targetNodes().push({ kind: "check", refId: String(blk.ref_id) });
    } else if (blk.kind === "stage_slot") {
      const refId = String(blk.ref_id);
      const stages = (ir.stages as Array<Record<string, unknown>> | undefined) ?? [];
      const stageDef = stages.find((s) => String(s.id) === refId);
      const text = String(stageDef?.title ?? refId);
      const anchorId = slugifyHeading(`stage-${text}-${refId}`, toc.length + 1);
      targetNodes().push({ kind: "stage", refId, anchorId });
      toc.push({ anchorId, level: 2, text });
    } else if (blk.kind === "utility_slot") {
      targetNodes().push({ kind: "utility", refId: String(blk.ref_id) });
    } else if (blk.kind === "extension_block_slot") {
      targetNodes().push({ kind: "extension_block", refId: String(blk.ref_id) });
    }
  }

  flushOpen();
  while (frameStack.length > 0) {
    const dangling = frameStack.pop()!;
    const grouped = groupStructuredNotebookNodes(dangling.nodes, varsById, resolveDensity);
    if (dangling.layout === "grid") {
      targetNodes().push({ kind: "layout_grid", cols: dangling.cols ?? 2, nodes: grouped });
    } else if (dangling.layout === "card") {
      targetNodes().push({ kind: "layout_card", title: dangling.title, nodes: grouped });
    } else {
      targetNodes().push({
        kind: "layout_callout",
        tone: dangling.tone ?? "info",
        title: dangling.title,
        nodes: grouped,
      });
    }
  }

  return { nodes: groupStructuredNotebookNodes(rootNodes, varsById, resolveDensity), toc };
}
