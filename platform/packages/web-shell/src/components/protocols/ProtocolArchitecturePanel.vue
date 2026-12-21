<script setup lang="ts">
import { computed } from "vue";
import { FileCode2 } from "@lucide/vue";

const props = defineProps<{
  protocolIr: Record<string, any>;
}>();

const irVars = computed(() => ((props.protocolIr?.fields as any)?.vars ?? []) as Array<Record<string, any>>);
const irSteps = computed(() => ((props.protocolIr?.fields as any)?.steps ?? []) as Array<Record<string, any>>);
const irChecks = computed(() => ((props.protocolIr?.fields as any)?.checks ?? []) as Array<Record<string, any>>);
const irAssigners = computed(() => ((props.protocolIr?.assigners as any)?.nodes ?? []) as Array<Record<string, any>>);
const irTopo = computed(() => ((props.protocolIr?.assigners as any)?.topological_order ?? []) as string[]);
</script>

<template>
  <div class="proto-arch-stack" data-testid="proto-architecture-panel">
    <section v-if="irAssigners.length > 0" class="card">
      <div class="card-header">
        <h3>Computation Pipeline ({{ irAssigners.length }})</h3>
        <code class="digest-chip">order: {{ irTopo.join(" → ") || "none" }}</code>
      </div>
      <div class="proto-dag-grid">
        <div v-for="(node, nIdx) in irAssigners" :key="node.id" class="proto-dag-card">
          <div class="row-actions" style="justify-content: space-between; margin-bottom: 6px">
            <div class="row-actions" style="gap: 6px">
              <span class="eln-step-num tabular">{{ String(nIdx + 1).padStart(2, "0") }}</span>
              <strong class="mono">{{ node.id }}</strong>
            </div>
            <span class="badge badge-warm mono">{{ node.runtime.kind }}</span>
          </div>
          <div class="mono muted" style="font-size: 11.5px; margin-bottom: 6px">
            {{ node.scope }} · {{ node.trigger_mode }}
            <template v-if="node.runtime.profile"> · uv:{{ node.runtime.profile }}</template>
            <template v-if="node.runtime.queue"> · queue:{{ node.runtime.queue }}</template>
          </div>
          <div class="mono" style="font-size: 12px">
            [{{ (node.inputs ?? []).join(", ") }}] → <strong>[{{ (node.outputs ?? []).join(", ") }}]</strong>
          </div>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <h3>Declared Variables ({{ irVars.length }})</h3>
        <code class="digest-chip">{{ protocolIr.ir_digest }}</code>
      </div>
      <div class="data-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Field ID</th>
              <th>Kind</th>
              <th>Type URI</th>
              <th>Required</th>
              <th>Params / Columns</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="v in irVars" :key="v.id">
              <td>
                <strong class="mono">{{ v.id }}</strong>
                <div class="muted">{{ v.label }}</div>
              </td>
              <td><span class="badge badge-neutral">{{ v.kind }}</span></td>
              <td><span class="mono" style="white-space: nowrap">{{ v.type_uri }}</span></td>
              <td>{{ v.required ? "Required" : "Optional" }}</td>
              <td class="mono muted">
                <template v-if="v.kind === 'table'">
                  {{ (v.columns || []).map((c: any) => `${c.id}:${c.type_uri.split('/')[1]}`).join(", ") }}
                </template>
                <template v-else>
                  {{ Object.keys(v.params || {}).length ? JSON.stringify(v.params) : "—" }}
                </template>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <section v-if="irSteps.length + irChecks.length > 0" class="card">
      <div class="grid-2">
        <div>
          <h4 style="margin-top: 0">Executable Steps ({{ irSteps.length }})</h4>
          <div v-if="irSteps.length === 0" class="muted">No steps declared.</div>
          <div v-for="s in irSteps" :key="s.id" class="proto-arch-item">
            <span class="eln-step-num tabular">{{ String(s.ordinal).padStart(2, "0") }}</span>
            <strong>{{ s.title }}</strong>
            <span class="mono muted">({{ s.id }})</span>
            <span v-if="s.heading_level" class="badge badge-neutral">H{{ s.heading_level }}</span>
            <span v-if="s.required_check" class="badge badge-warn">Required</span>
          </div>
        </div>
        <div>
          <h4 style="margin-top: 0">QC Gates ({{ irChecks.length }})</h4>
          <div v-if="irChecks.length === 0" class="muted">No checks declared.</div>
          <div v-for="c in irChecks" :key="c.id" class="proto-arch-item">
            <strong>{{ c.title }}</strong>
            <span class="mono muted">({{ c.id }})</span>
            <span v-if="c.required" class="badge badge-warn">Required</span>
          </div>
        </div>
      </div>
    </section>

    <details class="eln-details">
      <summary class="eln-details-summary">
        <FileCode2 :size="14" />
        <span>Inspect Compiled protocol.ir.json (RFC 8785 JCS)</span>
      </summary>
      <div style="padding: 12px 14px; background: #ffffff">
        <pre class="code-block" style="margin-top: 0">{{ JSON.stringify(protocolIr, null, 2) }}</pre>
      </div>
    </details>
  </div>
</template>
