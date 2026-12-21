import type { WidgetLayoutDensity } from "@airalogy/spec";
import type { FieldGridItem, FlowSegment, NotebookNode, RichVarItem } from "./aimdNotebook.js";

function segmentsToPlainText(segs: FlowSegment[]): string {
  return segs
    .map((s) => (s.kind === "spans" ? s.spans.map((sp) => sp.text).join("") : ""))
    .join("")
    .trim();
}

export function isShortPureCaption(raw: string): boolean {
  const txt = raw.trim();
  if (!txt) return false;
  if (/[。，；！？,]/.test(txt)) return false;
  if (
    /^(请|注意|说明|提示|以下|本节|本步骤|根据|完成|按|Please\b|Note\b|Complete\b|Enter\b|Fill\b|Select\b|Record\b)/i.test(
      txt,
    )
  ) {
    return false;
  }
  const visualLen = Array.from(txt).reduce(
    (sum, ch) => sum + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1),
    0,
  );
  if (visualLen > 44) return false;
  return /[:：]\s*$/.test(txt) || /^upload\b/i.test(txt);
}

function extractFieldGridItem(node: NotebookNode): FieldGridItem | null {
  if (node.kind !== "paragraph") return null;
  const varIndices = node.segments
    .map((s, idx) => (s.kind === "inline_var" ? idx : -1))
    .filter((idx) => idx >= 0);
  if (varIndices.length !== 1) return null;
  const vIdx = varIndices[0]!;
  const varSeg = node.segments[vIdx];
  if (!varSeg || varSeg.kind !== "inline_var") return null;

  const beforeText = segmentsToPlainText(node.segments.slice(0, vIdx));
  const afterText = segmentsToPlainText(node.segments.slice(vIdx + 1));

  if (!beforeText || !/[:：]\s*$/.test(beforeText)) return null;
  if (afterText.length > 24) return null;

  const label = beforeText.replace(/[:：]\s*$/, "").trim();
  if (!label || label.length > 88) return null;

  return {
    label,
    refId: varSeg.refId,
    unitText: afterText || undefined,
  };
}

function computeWidgetSpan(
  varDef: Record<string, any> | undefined,
  groupSize: number,
  allScalars: boolean,
): 3 | 4 | 6 | 8 | 12 {
  const explicit = varDef?.ui?.span;
  if (explicit === 3 || explicit === 4 || explicit === 6 || explicit === 8 || explicit === 12) {
    return explicit;
  }
  if (allScalars && groupSize >= 3) return 4;
  return 6;
}

/** Pass 2: Promotes key-value pairs, file figures, and consecutive compact widgets into responsive 12-col HTML grids. */
export function groupStructuredNotebookNodes(
  nodes: NotebookNode[],
  varsById: Map<string, Record<string, any>>,
  resolveDensity: (varDef: Record<string, any> | undefined) => WidgetLayoutDensity,
): NotebookNode[] {
  const normalized: NotebookNode[] = [];
  for (let k = 0; k < nodes.length; k++) {
    const cur = nodes[k]!;
    const nxt = nodes[k + 1];
    if (
      cur.kind === "paragraph" &&
      nxt?.kind === "rich_var" &&
      !nxt.caption &&
      cur.segments.every((s) => s.kind === "spans")
    ) {
      const txt = segmentsToPlainText(cur.segments);
      if (isShortPureCaption(txt)) {
        normalized.push({ ...nxt, caption: txt.replace(/[:：]\s*$/, "").trim() });
        k++;
        continue;
      }
    }
    normalized.push(cur);
  }

  const out: NotebookNode[] = [];
  let i = 0;
  while (i < normalized.length) {
    const cur = normalized[i]!;

    const firstField = extractFieldGridItem(cur);
    if (firstField) {
      const items: FieldGridItem[] = [firstField];
      let j = i + 1;
      while (j < normalized.length) {
        const nextField = extractFieldGridItem(normalized[j]!);
        if (!nextField) break;
        items.push(nextField);
        j++;
      }
      out.push({ kind: "field_grid", items });
      i = j;
      continue;
    }

    if (cur.kind === "rich_var" && varsById.get(cur.refId)?.type_uri === "airalogy.core/file-ref") {
      const mediaItems: RichVarItem[] = [{ refId: cur.refId, caption: cur.caption }];
      let j = i + 1;
      while (j < normalized.length) {
        const nxt = normalized[j]!;
        if (nxt.kind === "rich_var" && varsById.get(nxt.refId)?.type_uri === "airalogy.core/file-ref") {
          mediaItems.push({ refId: nxt.refId, caption: nxt.caption });
          j++;
        } else {
          break;
        }
      }
      if (mediaItems.length >= 2) {
        out.push({ kind: "media_grid", items: mediaItems });
        i = j;
        continue;
      }
    }

    if (cur.kind === "rich_var" && resolveDensity(varsById.get(cur.refId)) === "compact") {
      const compactRun: Array<{ refId: string; caption?: string; varDef?: Record<string, any> }> = [
        { refId: cur.refId, caption: cur.caption, varDef: varsById.get(cur.refId) },
      ];
      let j = i + 1;
      while (j < normalized.length) {
        const nxt = normalized[j]!;
        if (nxt.kind === "rich_var" && resolveDensity(varsById.get(nxt.refId)) === "compact") {
          compactRun.push({ refId: nxt.refId, caption: nxt.caption, varDef: varsById.get(nxt.refId) });
          j++;
        } else {
          break;
        }
      }
      if (compactRun.length >= 2) {
        const allScalars = compactRun.every((item) => item.varDef?.kind === "scalar");
        out.push({
          kind: "widget_grid",
          items: compactRun.map((item) => ({
            refId: item.refId,
            caption: item.caption,
            span: computeWidgetSpan(item.varDef, compactRun.length, allScalars),
          })),
        });
        i = j;
        continue;
      }
    }

    out.push(cur);
    i++;
  }
  return out;
}
