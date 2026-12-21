<script setup lang="ts">
import { computed, reactive } from "vue";
import { evaluateExpr, type ExprNode } from "@airalogy/spec/expr";
import type { WidgetMode } from "@airalogy/spec/types";
import type { FallbackSpec, WidgetRegistry } from "@airalogy/plugin-sdk-web";
import WidgetSlot from "./WidgetSlot.vue";

interface IrVarField {
  id: string;
  kind: "scalar" | "object" | "table";
  label?: string;
  type_uri: string;
  params: Record<string, unknown>;
}

interface IrAssignerNode {
  id: string;
  scope: "record" | "row";
  trigger_mode: "auto_readonly" | "auto_initial" | "manual";
  outputs: string[];
  runtime: { kind: string; outputs_ast?: Record<string, ExprNode> };
}

const props = withDefaults(
  defineProps<{
    protocolIr: {
      protocol: { id: string; version: string; title: string };
      fields: { vars: IrVarField[] };
      assigners: { nodes: IrAssignerNode[]; topological_order: string[] };
    };
    initialData?: Record<string, unknown>;
    registry: WidgetRegistry;
    typeFallbacks?: Record<string, FallbackSpec>;
    mode?: WidgetMode;
  }>(),
  {
    initialData: () => ({}),
    typeFallbacks: () => ({}),
    mode: "editor",
  },
);

const dataState = reactive<Record<string, unknown>>({ ...props.initialData });

const readonlyDerivedIds = computed(() => {
  const ids = new Set<string>();
  for (const node of props.protocolIr.assigners.nodes) {
    if (node.scope === "record" && node.trigger_mode === "auto_readonly") {
      for (const out of node.outputs) ids.add(out);
    }
  }
  return ids;
});

const derivedState = computed<Record<string, unknown>>(() => {
  const derived: Record<string, unknown> = {};
  const byId = new Map(props.protocolIr.assigners.nodes.map((n) => [n.id, n]));
  for (const aid of props.protocolIr.assigners.topological_order) {
    const node = byId.get(aid);
    if (!node || node.scope !== "record" || node.runtime.kind !== "expr-v1" || !node.runtime.outputs_ast) {
      continue;
    }
    const ctx = { ...dataState, ...derived };
    for (const out of node.outputs) {
      const ast = node.runtime.outputs_ast[out];
      if (!ast) continue;
      try {
        derived[out] = evaluateExpr(ast, ctx);
      } catch {
        derived[out] = null;
      }
    }
  }
  return derived;
});
</script>

<template>
  <section class="protocol-record-view">
    <header>
      <h3>{{ protocolIr.protocol.title }}</h3>
      <small>{{ protocolIr.protocol.id }}@{{ protocolIr.protocol.version }}</small>
    </header>
    <div v-for="field in protocolIr.fields.vars" :key="field.id" class="field-item" :data-field-id="field.id">
      <label>{{ field.label || field.id }}</label>
      <WidgetSlot
        v-if="readonlyDerivedIds.has(field.id)"
        :registry="registry"
        :type-uri="field.type_uri"
        mode="readonly"
        :readonly="true"
        :model-value="derivedState[field.id]"
        :params="field.params"
        :fallback="typeFallbacks[field.type_uri]"
      />
      <WidgetSlot
        v-else
        :registry="registry"
        :type-uri="field.type_uri"
        :mode="mode"
        :model-value="dataState[field.id]"
        :params="field.params"
        :fallback="typeFallbacks[field.type_uri]"
        @update:model-value="(val) => (dataState[field.id] = val)"
      />
    </div>
  </section>
</template>
