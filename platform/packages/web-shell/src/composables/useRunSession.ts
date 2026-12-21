import { computed, reactive, ref, watch } from "vue";

export interface RunContext {
  projectId: string;
  protocolId: string;
  protocolVersion: string;
  irDigest: string;
}

export interface EditingRevisionRef {
  record_id: string;
  revision: number;
  lifecycle_state: string;
  revision_digest: string;
}

export interface UseRunSessionOptions {
  protocolIr: () => Record<string, any>;
  authorSource?: () => object | undefined;
  mode: () => "preview" | "entry" | "archive";
  projectId: () => string | undefined;
  initialData: () => Record<string, any> | undefined;
  initialSteps: () => Record<string, { checked: boolean; annotation?: string | null; completed_at?: string | null }> | undefined;
  initialChecks: () => Record<string, { checked: boolean; annotation?: string | null }> | undefined;
  initialDerived: () => Record<string, any> | undefined;
  initialProvenance: () => Record<string, any> | undefined;
  initialArtifacts: () => Array<Record<string, any>> | undefined;
  initialExtensionData: () => Record<string, any> | undefined;
  editingRevision: () => EditingRevisionRef | null | undefined;
  recordMeta: () => Record<string, any> | null | undefined;
}

export function useRunSession(options: UseRunSessionOptions) {
  const resetListeners: Array<() => void> = [];
  function onSessionReset(cb: () => void) {
    resetListeners.push(cb);
  }

  const isReadonly = computed(() => options.mode() === "archive");

  const runContext = computed<RunContext>(() => {
    const ir = options.protocolIr() ?? {};
    return {
      projectId: String(options.projectId() ?? ""),
      protocolId: String(ir.protocol?.id ?? ""),
      protocolVersion: String(ir.protocol?.version ?? ""),
      irDigest: String(ir.ir_digest ?? ""),
    };
  });

  const irVars = computed(() => (options.protocolIr()?.fields?.vars ?? []) as Array<Record<string, any>>);
  const irSteps = computed(() => (options.protocolIr()?.fields?.steps ?? []) as Array<Record<string, any>>);
  const irChecks = computed(() => (options.protocolIr()?.fields?.checks ?? []) as Array<Record<string, any>>);
  const irExtBlocks = computed(
    () => (options.protocolIr()?.fields?.extension_blocks ?? []) as Array<Record<string, any>>,
  );
  const irAssigners = computed(() => (options.protocolIr()?.assigners?.nodes ?? []) as Array<Record<string, any>>);
  const irTopo = computed(() => (options.protocolIr()?.assigners?.topological_order ?? []) as string[]);

  const varsById = computed(() => new Map(irVars.value.map((v) => [String(v.id), v])));
  const stepsById = computed(() => new Map(irSteps.value.map((s) => [String(s.id), s])));
  const checksById = computed(() => new Map(irChecks.value.map((c) => [String(c.id), c])));
  const extBlocksById = computed(() => new Map(irExtBlocks.value.map((b) => [String(b.id), b])));

  const autoReadonlyTopIds = computed(() => {
    const s = new Set<string>();
    for (const n of irAssigners.value) {
      if (
        n.scope === "record" &&
        (n.trigger_mode === "auto_readonly" || (n.trigger_mode === "manual" && !n.allow_override))
      ) {
        for (const o of n.outputs ?? []) s.add(String(o));
      }
    }
    return s;
  });

  const autoReadonlyRowCols = computed(() => {
    const map = new Map<string, Set<string>>();
    for (const n of irAssigners.value) {
      if (
        n.scope === "row" &&
        n.table_id &&
        (n.trigger_mode === "auto_readonly" || (n.trigger_mode === "manual" && !n.allow_override))
      ) {
        const set = map.get(String(n.table_id)) ?? new Set<string>();
        for (const o of n.outputs ?? []) set.add(String(o).replace(/^row\./, ""));
        map.set(String(n.table_id), set);
      }
    }
    return map;
  });

  // Reactive notebook state — strictly isolated per 4-tuple RunContext + revision target
  const formData = reactive<Record<string, any>>({});
  const formSteps = reactive<Record<string, { checked: boolean; annotation: string }>>({});
  const formChecks = reactive<Record<string, { checked: boolean; annotation: string }>>({});
  const formExtensionData = reactive<Record<string, any>>({});
  const expandedNotes = reactive<Record<string, boolean>>({});
  const expandedCheckNotes = reactive<Record<string, boolean>>({});
  const reportEditMode = reactive<Record<string, boolean>>({});
  const formComment = ref("");
  const userOverridden = reactive<Record<string, boolean>>({});
  const overrideProvenance = reactive<Record<string, Record<string, any>>>({});
  const workerDerived = ref<Record<string, any>>({});
  const workerProvenance = ref<Record<string, any>>({});
  const workerArtifacts = ref<Array<Record<string, any>>>([]);
  const computedInputSnapshots = ref<Record<string, string>>({});

  function makeEmptyTableRow(tableField: Record<string, any>, rowId: string): Record<string, any> {
    const roCols = autoReadonlyRowCols.value.get(String(tableField.id)) ?? new Set<string>();
    const row: Record<string, any> = { _row_id: rowId };
    for (const col of tableField.columns ?? []) {
      if (roCols.has(col.id)) continue;
      if ("default" in col && col.default !== undefined) {
        row[col.id] = col.default;
      } else if (col.type_uri === "airalogy.core/boolean") {
        row[col.id] = false;
      } else if (
        col.type_uri === "airalogy.core/string" ||
        col.type_uri === "airalogy.core/datetime" ||
        col.type_uri === "airalogy.core/enum"
      ) {
        row[col.id] = "";
      } else {
        row[col.id] = null;
      }
    }
    return row;
  }

  function defaultValueForField(v: Record<string, any>): any {
    if ("default" in v && v.default !== undefined) return v.default;
    if (v.kind === "table") {
      const minRows =
        typeof v.min_rows === "number" && v.min_rows > 0 ? v.min_rows : options.mode() === "preview" ? 1 : 0;
      return Array.from({ length: minRows }, (_, i) =>
        makeEmptyTableRow(v, `row_${String(i + 1).padStart(2, "0")}`),
      );
    }
    if (v.type_uri === "airalogy.core/boolean") return false;
    if (
      v.type_uri === "airalogy.core/string" ||
      v.type_uri === "airalogy.core/datetime" ||
      v.type_uri === "airalogy.core/enum"
    ) {
      return "";
    }
    return null;
  }

  function hydrateState() {
    for (const k of Object.keys(formData)) delete formData[k];
    for (const k of Object.keys(formSteps)) delete formSteps[k];
    for (const k of Object.keys(formChecks)) delete formChecks[k];
    for (const k of Object.keys(formExtensionData)) delete formExtensionData[k];
    for (const k of Object.keys(userOverridden)) delete userOverridden[k];
    for (const k of Object.keys(overrideProvenance)) delete overrideProvenance[k];
    for (const k of Object.keys(reportEditMode)) delete reportEditMode[k];
    for (const k of Object.keys(expandedNotes)) delete expandedNotes[k];
    for (const k of Object.keys(expandedCheckNotes)) delete expandedCheckNotes[k];

    const initData = options.initialData();
    for (const v of irVars.value) {
      if (autoReadonlyTopIds.value.has(v.id)) continue;
      if (initData && v.id in initData) {
        const incoming = initData[v.id];
        formData[v.id] = Array.isArray(incoming)
          ? incoming.map((r) => ({ ...r }))
          : incoming && typeof incoming === "object"
            ? { ...incoming }
            : incoming;
      } else {
        formData[v.id] = defaultValueForField(v);
      }
    }

    const initSteps = options.initialSteps();
    for (const s of irSteps.value) {
      const init = initSteps?.[s.id];
      formSteps[s.id] = {
        checked: init ? Boolean(init.checked) : false,
        annotation: init?.annotation ?? "",
      };
      expandedNotes[s.id] = Boolean(init?.annotation);
    }

    const initChecks = options.initialChecks();
    for (const c of irChecks.value) {
      const init = initChecks?.[c.id];
      formChecks[c.id] = {
        checked: init ? Boolean(init.checked) : false,
        annotation: init?.annotation ?? "",
      };
      expandedCheckNotes[c.id] = Boolean(init?.annotation);
    }

    const initExt = options.initialExtensionData();
    for (const b of irExtBlocks.value) {
      if (initExt && b.id in initExt) {
        formExtensionData[b.id] = initExt[b.id];
      }
    }

    formComment.value = "";
    const initDerived = options.initialDerived();
    const initProv = options.initialProvenance();
    const initArts = options.initialArtifacts();
    workerDerived.value = initDerived ? { ...initDerived } : {};
    workerProvenance.value = initProv ? { ...initProv } : {};
    workerArtifacts.value = initArts ? initArts.map((a) => ({ ...a })) : [];
    computedInputSnapshots.value = {};

    // Restore user_override flags & provenance entries when resuming a draft or revising a record
    if (initProv && typeof initProv === "object") {
      for (const [targetPath, prov] of Object.entries(initProv)) {
        if (prov && typeof prov === "object" && prov.source === "user_override") {
          userOverridden[targetPath] = true;
          overrideProvenance[targetPath] = { ...prov };
        }
      }
    }

    for (const cb of resetListeners) {
      cb();
    }
  }

  // Preserve sample answers while editing a guide, including the handoff from
  // local preview to compiler IR. A different field definition starts fresh.
  // Real record sessions always use the full run context and revision.
  watch(
    () => {
      const source = options.mode() === "preview" ? options.authorSource?.() : undefined;
      const project = options.projectId();
      if (source) {
        const fields = new Map<string, string>();
        for (const v of irVars.value) {
          // Changing the suggestion menu does not change the answer type or reset a trial input.
          const params = Object.entries(v.params ?? {})
            .filter(([key]) => key !== "recent_values")
            .sort(([a], [b]) => a.localeCompare(b));
          fields.set(v.id, JSON.stringify([v.type_uri, v.type_version, params, v.default]));
        }
        return { source, project, fields };
      }
      return {
        project,
        context: runContext.value,
        mode: options.mode(),
        record: options.recordMeta()?.record_id,
        revision: options.recordMeta()?.revision,
        editing: options.editingRevision()?.record_id,
        editingRevision: options.editingRevision()?.revision,
      };
    },
    (next, prev) => {
      const retained: Record<string, unknown> = {};
      if (next.source && prev?.source === next.source && prev.project === next.project) {
        for (const [id, signature] of next.fields) {
          if (prev.fields.get(id) === signature && Object.hasOwn(formData, id)) retained[id] = formData[id];
        }
      }
      hydrateState();
      Object.assign(formData, retained);
    },
    { immediate: true },
  );

  return {
    isReadonly,
    runContext,
    irVars,
    irSteps,
    irChecks,
    irExtBlocks,
    irAssigners,
    irTopo,
    varsById,
    stepsById,
    checksById,
    extBlocksById,
    autoReadonlyTopIds,
    autoReadonlyRowCols,
    formData,
    formSteps,
    formChecks,
    formExtensionData,
    expandedNotes,
    expandedCheckNotes,
    reportEditMode,
    formComment,
    userOverridden,
    overrideProvenance,
    workerDerived,
    workerProvenance,
    workerArtifacts,
    computedInputSnapshots,
    makeEmptyTableRow,
    defaultValueForField,
    hydrateState,
    onSessionReset,
  };
}

export type RunSessionState = ReturnType<typeof useRunSession>;
