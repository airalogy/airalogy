<script setup lang="ts">
import { computed } from "vue";
import type { ProtocolSummary } from "../../api.js";
import type { InlineTextSpan } from "../../utils/aimdNotebook.js";
import CopilotRefPill, { type AiralogyInlineRef } from "./CopilotRefPill.vue";
import type { CopilotStageTarget } from "./types.js";

const props = defineProps<{
  spans: InlineTextSpan[];
  protocols?: ProtocolSummary[];
  projectId?: string;
}>();

const emit = defineEmits<{
  (e: "stageTarget", target: CopilotStageTarget): void;
}>();

type RichToken =
  | { kind: "span"; span: InlineTextSpan }
  | { kind: "ref"; refItem: AiralogyInlineRef };

function buildDeepLink(viewId: string, params: Record<string, string | null | undefined>): string {
  const slug = viewId.replace(/^project_/, "").replaceAll("_", "-");
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v) sp.set(k, v);
  }
  const qs = sp.toString();
  return `#${slug}${qs ? `?${qs}` : ""}`;
}

const protocolMap = computed<Map<string, ProtocolSummary>>(() => {
  const m = new Map<string, ProtocolSummary>();
  for (const p of props.protocols ?? []) {
    if (p.protocol_id && !m.has(p.protocol_id)) {
      m.set(p.protocol_id, p);
    }
  }
  return m;
});

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const STRICT_ULID_REF_RE = /^(?:rec|snap|snp|art|proj|msg|thd|knw|ext)_[0-9a-hjkmnp-tv-z]{26}$/i;

const combinedRefRegex = computed<RegExp>(() => {
  const protoIds = [...protocolMap.value.keys()].sort((a, b) => b.length - a.length);
  const parts: string[] = ["(?:rec|snap|snp|art|proj|msg|thd|knw|ext)_[0-9a-hjkmnp-tv-z]{26}"];
  if (protoIds.length > 0) {
    const escaped = protoIds.map(escapeRegExp).join("|");
    parts.push(`(?:${escaped})(?:@[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z.-]+)?)?`);
  }
  return new RegExp(`(?<![A-Za-z0-9_/-])(${parts.join("|")})(?![A-Za-z0-9_/-])`, "g");
});

function resolveRef(token: string): AiralogyInlineRef | null {
  const pid = props.projectId || null;
  if (
    token.startsWith("rec_") ||
    token.startsWith("snap_") ||
    token.startsWith("snp_") ||
    token.startsWith("art_") ||
    token.startsWith("proj_") ||
    token.startsWith("msg_") ||
    token.startsWith("thd_") ||
    token.startsWith("knw_") ||
    token.startsWith("ext_")
  ) {
    if (!STRICT_ULID_REF_RE.test(token)) {
      return null;
    }
  }
  if (token.startsWith("rec_")) {
    return {
      kind: "record",
      raw: token,
      label: `Record ${token.slice(-8)}`,
      subtitle: token,
      badge: "RECORD",
      target: {
        view_id: "project_records",
        project_id: pid,
        record_id: token,
        deep_link: buildDeepLink("project_records", { project: pid, record: token }),
        label: `Record · ${token.slice(-8)}`,
      },
    };
  }
  if (token.startsWith("snap_") || token.startsWith("snp_")) {
    return {
      kind: "snapshot",
      raw: token,
      label: `Snapshot ${token.slice(-8)}`,
      subtitle: token,
      badge: "SNAPSHOT",
      target: {
        view_id: "project_records",
        project_id: pid,
        deep_link: buildDeepLink("project_records", { project: pid }),
        label: `Snapshot · ${token.slice(-8)}`,
      },
    };
  }
  if (token.startsWith("art_")) {
    return {
      kind: "artifact",
      raw: token,
      label: `Artifact ${token.slice(-8)}`,
      subtitle: `${token} · Preview in Evidence Drawer`,
      badge: "ARTIFACT",
      target: {
        view_id: "current",
        project_id: pid,
        evidence_ref: token,
        deep_link: buildDeepLink("project_files", { project: pid }),
        label: `Artifact · ${token.slice(-8)}`,
      },
    };
  }
  if (token.startsWith("msg_") || token.startsWith("thd_")) {
    const isThread = token.startsWith("thd_");
    return {
      kind: "mail",
      raw: token,
      label: `${isThread ? "Thread" : "Message"} ${token.slice(-8)}`,
      subtitle: `${token} · Preview in Evidence Drawer`,
      badge: "MAIL",
      target: {
        view_id: "current",
        project_id: pid,
        evidence_ref: token,
        deep_link: buildDeepLink("project_correspondence", { project: pid }),
        label: `Mail · ${token.slice(-8)}`,
      },
    };
  }
  if (token.startsWith("knw_")) {
    return {
      kind: "note",
      raw: token,
      label: `Note ${token.slice(-8)}`,
      subtitle: `${token} · Preview in Evidence Drawer`,
      badge: "NOTE",
      target: {
        view_id: "current",
        project_id: pid,
        evidence_ref: token,
        deep_link: buildDeepLink("project_knowledge", { project: pid }),
        label: `Note · ${token.slice(-8)}`,
      },
    };
  }
  if (token.startsWith("ext_")) {
    return {
      kind: "extraction",
      raw: token,
      label: `Extraction ${token.slice(-8)}`,
      subtitle: `${token} · Preview in Evidence Drawer`,
      badge: "EXTRACTION",
      target: {
        view_id: "current",
        project_id: pid,
        evidence_ref: token,
        deep_link: buildDeepLink("project_files", { project: pid }),
        label: `Extraction · ${token.slice(-8)}`,
      },
    };
  }
  if (token.startsWith("proj_")) {
    return {
      kind: "project",
      raw: token,
      label: `Project ${token.slice(-8)}`,
      subtitle: token,
      badge: "PROJECT",
      target: {
        view_id: "project_overview",
        project_id: token,
        deep_link: buildDeepLink("project_overview", { project: token }),
        label: `Project · ${token.slice(-8)}`,
      },
    };
  }

  const atIdx = token.indexOf("@");
  const protoId = atIdx === -1 ? token : token.slice(0, atIdx);
  const protoVer = atIdx === -1 ? null : token.slice(atIdx + 1);
  const proto = protocolMap.value.get(protoId);
  if (proto) {
    const version = protoVer || proto.version || null;
    return {
      kind: "protocol",
      raw: token,
      label: proto.title || proto.protocol_id,
      subtitle: version ? `${proto.protocol_id}@${version}` : proto.protocol_id,
      badge: "PROTOCOL",
      target: {
        view_id: "project_protocols",
        project_id: pid,
        protocol_id: proto.protocol_id,
        protocol_version: version,
        deep_link: buildDeepLink("project_protocols", {
          project: pid,
          protocol: proto.protocol_id,
          version,
        }),
        label: `Protocol · ${proto.protocol_id}${version ? `@${version}` : ""}`,
      },
    };
  }
  return null;
}

const INTERNAL_VIEW_MAP: Record<
  string,
  { view_id: string; kind: AiralogyInlineRef["kind"]; badge: string; defaultLabel: string }
> = {
  projects: { view_id: "projects", kind: "project", badge: "WORKSPACE", defaultLabel: "Projects" },
  overview: { view_id: "project_overview", kind: "project", badge: "OVERVIEW", defaultLabel: "Overview" },
  protocols: { view_id: "project_protocols", kind: "protocol", badge: "PROTOCOL", defaultLabel: "Protocols" },
  records: { view_id: "project_records", kind: "record", badge: "RECORD", defaultLabel: "Records" },
  approvals: { view_id: "approvals", kind: "module", badge: "GOVERNANCE", defaultLabel: "Approval Inbox" },
  admin: { view_id: "admin", kind: "module", badge: "ADMIN", defaultLabel: "Organization Admin" },
  settings: { view_id: "admin", kind: "module", badge: "ADMIN", defaultLabel: "Organization Admin" },
  account: { view_id: "account", kind: "module", badge: "PERSONAL", defaultLabel: "Personal Settings" },
  plugins: { view_id: "plugins", kind: "module", badge: "PLUGINS", defaultLabel: "Plugins" },
  tokens: { view_id: "tokens", kind: "module", badge: "ACCESS KEYS", defaultLabel: "Access Keys" },
  analysis: { view_id: "project_analysis", kind: "module", badge: "LAB MODULE", defaultLabel: "Analysis" },
  files: { view_id: "project_files", kind: "module", badge: "RESEARCH", defaultLabel: "Files" },
  knowledge: { view_id: "project_knowledge", kind: "module", badge: "LAB MODULE", defaultLabel: "Knowledge" },
  mail: { view_id: "project_correspondence", kind: "module", badge: "LAB MODULE", defaultLabel: "Mail" },
  correspondence: { view_id: "project_correspondence", kind: "module", badge: "LAB MODULE", defaultLabel: "Mail" },
  meetings: { view_id: "project_meetings", kind: "module", badge: "LAB MODULE", defaultLabel: "Meetings" },
  timeline: { view_id: "project_timeline", kind: "module", badge: "RESEARCH", defaultLabel: "Calendar" },
  inventory: { view_id: "project_inventory", kind: "module", badge: "LAB MODULE", defaultLabel: "Inventory" },
  finance: { view_id: "project_finance", kind: "module", badge: "LAB MODULE", defaultLabel: "Finance" },
  workflows: { view_id: "project_workflows", kind: "module", badge: "LAB MODULE", defaultLabel: "Workflows" },
  measure: { view_id: "project_measure", kind: "module", badge: "INSTRUMENTS", defaultLabel: "Instruments" },
  instruments: { view_id: "project_measure", kind: "module", badge: "INSTRUMENTS", defaultLabel: "Instruments" },
  "acme-ph": { view_id: "acme_ph_calibrations", kind: "module", badge: "INSTRUMENTS", defaultLabel: "pH Calibrations" },
  "ph-calibrations": { view_id: "acme_ph_calibrations", kind: "module", badge: "INSTRUMENTS", defaultLabel: "pH Calibrations" },
  "ai-gateway": { view_id: "project_ai_gateway", kind: "module", badge: "INTEGRATION", defaultLabel: "AI Gateway" },
  "deepseek-api": { view_id: "project_deepseek_api", kind: "module", badge: "INTEGRATION", defaultLabel: "DeepSeek" },
  magpie: { view_id: "project_magpie", kind: "module", badge: "INTEGRATION", defaultLabel: "Magpie" },
  "new-api": { view_id: "project_new_api", kind: "module", badge: "INTEGRATION", defaultLabel: "New API" },
  "legacy-import": { view_id: "project_legacy_import", kind: "module", badge: "INTEGRATION", defaultLabel: "Legacy Import" },
};

function parseInternalHashLink(href: string, label: string): AiralogyInlineRef | null {
  const trimmed = href.trim();
  if (!trimmed.startsWith("#") && !trimmed.startsWith("/#")) return null;
  const normalized = trimmed.startsWith("/#") ? trimmed.slice(1) : trimmed;
  const clean = normalized.replace(/^#\/?/, "");
  const qIdx = clean.indexOf("?");
  const slug = (qIdx === -1 ? clean : clean.slice(0, qIdx)).toLowerCase();
  if (!slug || !/^[a-z][a-z0-9_-]{1,52}$/.test(slug)) return null;
  const sp = new URLSearchParams(qIdx === -1 ? "" : clean.slice(qIdx + 1));
  const info = INTERNAL_VIEW_MAP[slug];
  if (!info) return null;
  const projectId = sp.get("project") ?? props.projectId ?? null;
  const protocolId = sp.get("protocol");
  const version = sp.get("version");
  const recordId = sp.get("record");
  const displayLabel = label.trim() || protocolId || recordId || info.defaultLabel;
  return {
    kind: info.kind,
    raw: normalized,
    label: displayLabel,
    subtitle: `Open ${info.defaultLabel} in workbench`,
    badge: info.badge,
    target: {
      view_id: info.view_id,
      project_id: projectId,
      protocol_id: protocolId,
      protocol_version: version,
      record_id: recordId,
      deep_link: normalized,
      label: displayLabel,
    },
  };
}

const tokens = computed<RichToken[]>(() => {
  const out: RichToken[] = [];
  const rx = combinedRefRegex.value;

  for (const sp of props.spans) {
    if (sp.kind === "link" && sp.href) {
      const hashRef = parseInternalHashLink(sp.href, sp.text);
      if (hashRef) {
        out.push({ kind: "ref", refItem: hashRef });
        continue;
      }
      out.push({ kind: "span", span: sp });
      continue;
    }

    if (sp.kind === "code" || sp.kind === "bold_code") {
      const exact = resolveRef(sp.text.trim());
      if (exact) {
        out.push({ kind: "ref", refItem: exact });
        continue;
      }
      out.push({ kind: "span", span: sp });
      continue;
    }

    if (
      sp.kind === "text" ||
      sp.kind === "bold" ||
      sp.kind === "italic" ||
      sp.kind === "strike"
    ) {
      rx.lastIndex = 0;
      let lastIdx = 0;
      let m: RegExpExecArray | null;
      while ((m = rx.exec(sp.text)) !== null) {
        const matched = m[1]!;
        const refItem = resolveRef(matched);
        if (!refItem) continue;
        if (m.index > lastIdx) {
          out.push({
            kind: "span",
            span: { kind: sp.kind, text: sp.text.slice(lastIdx, m.index) },
          });
        }
        out.push({ kind: "ref", refItem });
        lastIdx = m.index + m[0].length;
      }
      if (lastIdx === 0) {
        out.push({ kind: "span", span: sp });
      } else if (lastIdx < sp.text.length) {
        out.push({
          kind: "span",
          span: { kind: sp.kind, text: sp.text.slice(lastIdx) },
        });
      }
      continue;
    }

    out.push({ kind: "span", span: sp });
  }
  return out;
});
</script>

<template>
  <template v-for="(tk, idx) in tokens" :key="idx">
    <CopilotRefPill
      v-if="tk.kind === 'ref'"
      :item="tk.refItem"
      @stage-target="emit('stageTarget', $event)"
    />
    <strong v-else-if="tk.span.kind === 'bold'">{{ tk.span.text }}</strong>
    <code v-else-if="tk.span.kind === 'code'" class="eln-inline-code">{{ tk.span.text }}</code>
    <code v-else-if="tk.span.kind === 'bold_code'" class="eln-inline-code"><strong>{{ tk.span.text }}</strong></code>
    <em v-else-if="tk.span.kind === 'italic'">{{ tk.span.text }}</em>
    <del v-else-if="tk.span.kind === 'strike'">{{ tk.span.text }}</del>
    <a
      v-else-if="tk.span.kind === 'link' && tk.span.href"
      :href="tk.span.href"
      class="eln-inline-link"
      :target="/^https?:/i.test(tk.span.href) ? '_blank' : undefined"
      :rel="/^https?:/i.test(tk.span.href) ? 'noopener noreferrer' : undefined"
    >{{ tk.span.text }}</a>
    <template v-else>{{ tk.span.text }}</template>
  </template>
</template>
