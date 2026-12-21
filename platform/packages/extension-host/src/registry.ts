/**
 * Composable Extension Host registry (ADR-007 + ADR-008):
 * - Topological hard-dependency DAG + reverse-topological cascade disable
 * - Tier 1 zero-code declarative pack loading (pure plugin.manifest.json)
 * - Derived type (`extends` + `preset_params`) resolution up to depth 4
 * - Schema-validated declarative `extension_points`
 * - Protocol dependency verification & unified UI bootstrap payload
 */

import {
  Ajv2020 as Ajv2020Class,
  type Options as AjvOptions,
} from "ajv/dist/2020.js";
import addFormatsPlugin, { type FormatsPlugin } from "ajv-formats";
import { parse as parseToml } from "smol-toml";
import {
  definePlugin,
  OperationError,
  type ActiveAgentSkillEntry,
  type CleanupHandler,
  type CommitHandler,
  type ExtensionEntry,
  type ExtensionRegistryAPI,
  type OperationHandler,
  type PluginDefinition,
  type PrepareHandler,
  type PreviewHandler,
  type RemoteJobHandler,
} from "@airalogy/plugin-sdk";
import {
  CORE_TYPES,
  fieldToJsonSchema,
  makeJsonSchemaValueValidator,
  satisfiesVersionRange,
  TypeRegistry,
  validateFieldValue,
  type BlockValidatorFn,
  type CoreTypeDescriptor,
  type TabularDecodeFn,
  type TypeValidatorFn,
} from "@airalogy/protocol-kernel";
import { validateCommandManifest, validatePluginManifest } from "@airalogy/spec";

type Ajv2020Ctor = new (opts?: AjvOptions) => Ajv2020Class;
const Ajv2020: Ajv2020Ctor =
  (Ajv2020Class as unknown as { default?: Ajv2020Ctor }).default ?? Ajv2020Class;
const addFormats: FormatsPlugin =
  (addFormatsPlugin as unknown as { default?: FormatsPlugin }).default ??
  (addFormatsPlugin as unknown as FormatsPlugin);

export const MAX_TYPE_INHERITANCE_DEPTH = 4;

const CORE_BASE_PARAM_SCHEMAS: Record<string, Record<string, unknown>> = {
  "airalogy.core/string": {
    type: "object",
    additionalProperties: false,
    properties: {
      min_length: { type: "integer", minimum: 0 },
      max_length: { type: "integer", minimum: 1 },
      pattern: { type: "string" },
      format: { type: "string" },
    },
  },
  "airalogy.core/integer": {
    type: "object",
    additionalProperties: false,
    properties: { min: { type: "integer" }, max: { type: "integer" } },
  },
  "airalogy.core/decimal": {
    type: "object",
    additionalProperties: false,
    properties: { min: { type: "number" }, max: { type: "number" } },
  },
  "airalogy.core/boolean": {
    type: "object",
    additionalProperties: false,
    properties: { role: { type: "string" }, verdict: { type: "boolean" } },
  },
  "airalogy.core/datetime": { type: "object", additionalProperties: false, properties: {} },
  "airalogy.core/enum": {
    type: "object",
    additionalProperties: false,
    properties: { values: { type: "array", minItems: 1, items: { type: "string" } } },
  },
  "airalogy.core/file-ref": {
    type: "object",
    additionalProperties: false,
    properties: {
      accept: { type: "array", items: { type: "string" } },
      max_bytes: { type: "integer", minimum: 1 },
    },
  },
  "airalogy.core/entity-ref": {
    type: "object",
    additionalProperties: false,
    properties: {
      entity_type: { type: "string", minLength: 1 },
      entity_namespace: { type: "string", minLength: 1 },
    },
  },
  "airalogy.core/record-ref": {
    type: "object",
    additionalProperties: false,
    properties: { protocol_id: { type: "string", minLength: 1 } },
  },
  "airalogy.core/json-object": { type: "object", additionalProperties: false, properties: {} },
};

const CORE_BASE_FALLBACKS: Record<string, Record<string, unknown>> = {
  "airalogy.core/file-ref": { strategy: "file_card", template: "{{filename}} ({{media_type}})" },
  "airalogy.core/entity-ref": {
    strategy: "text_template",
    template: "entity:{{entity_type}}:{{entity_id}}",
  },
  "airalogy.core/record-ref": { strategy: "text_template", template: "record:{{record_id}}" },
};

function lexSort(values: Iterable<string>): string[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function stripLockedParamProperties(
  baseParamSchema: Record<string, unknown> | null | undefined,
  lockedKeys: Set<string>,
): Record<string, unknown> {
  if (!baseParamSchema) {
    return { type: "object", additionalProperties: false, properties: {} };
  }
  const cloned = structuredClone(baseParamSchema);
  const props = cloned.properties as Record<string, unknown> | undefined;
  if (props && typeof props === "object") {
    for (const k of lockedKeys) delete props[k];
  }
  if (Array.isArray(cloned.required)) {
    const remaining = (cloned.required as string[]).filter((r) => !lockedKeys.has(r));
    if (remaining.length > 0) cloned.required = remaining;
    else delete cloned.required;
  }
  return cloned;
}

function coreDerivedWireSchema(
  rootUri: string,
  presetParams: Record<string, unknown>,
): Record<string, unknown> {
  const field = {
    type_uri: rootUri,
    type_version: CORE_TYPES[rootUri]!.type_version ?? 1,
    params: presetParams,
  };
  const raw = fieldToJsonSchema(field);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!k.startsWith("x-airalogy-")) out[k] = v;
  }
  return out;
}

export interface RegisteredPlugin {
  readonly definition: PluginDefinition;
  enabled: boolean;
}

export interface ResolvedOperation {
  readonly pluginId: string;
  readonly spec: Record<string, unknown>;
  readonly handler: OperationHandler | null;
  readonly previewHandler: PreviewHandler | null;
  readonly prepareHandler: PrepareHandler | null;
  readonly commitHandler: CommitHandler | null;
  readonly cleanupHandler: CleanupHandler | null;
  readonly isTwoPhase: boolean;
}

export type IsolatedTypeValidatorRunner = (
  pluginId: string,
  typeUri: string,
  entrypoint: string,
  value: unknown,
  params: Record<string, unknown>,
  path: string,
) => string[];

export class ExtensionHost {
  private readonly plugins = new Map<string, RegisteredPlugin>();
  private readonly isolatedValidatorRunner: IsolatedTypeValidatorRunner | null;

  private readonly allowHostDefaults: boolean;

  constructor(options?: { isolatedValidatorRunner?: IsolatedTypeValidatorRunner | null; allowHostDefaults?: boolean }) {
    this.isolatedValidatorRunner = options?.isolatedValidatorRunner ?? null;
    this.allowHostDefaults = options?.allowHostDefaults ?? true;
  }

  /** Stage changes against independent activation flags, sharing immutable definitions. */
  fork(): ExtensionHost {
    const copy = new ExtensionHost({
      isolatedValidatorRunner: this.isolatedValidatorRunner,
      allowHostDefaults: this.allowHostDefaults,
    });
    for (const [id, entry] of this.plugins) copy.plugins.set(id, { ...entry });
    return copy;
  }

  extensionRegistryView(): ExtensionRegistryAPI {
    return {
      allowHostDefaults: this.allowHostDefaults,
      list: (pointId: string) => this.activeExtensions(pointId),
    };
  }

  private static pluginDeps(manifest: Record<string, unknown>): Array<Record<string, unknown>> {
    const deps = manifest.dependencies as Record<string, unknown> | undefined;
    return Array.isArray(deps?.plugins) ? (deps.plugins as Array<Record<string, unknown>>) : [];
  }

  private static hardDepIds(manifest: Record<string, unknown>): string[] {
    return ExtensionHost.pluginDeps(manifest)
      .filter((d) => !d.optional)
      .map((d) => String(d.id));
  }

  private computeTopologicalOrder(pluginMap: Map<string, RegisteredPlugin>): string[] {
    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const pid of pluginMap.keys()) {
      inDegree.set(pid, 0);
      dependents.set(pid, []);
    }
    for (const [pid, entry] of pluginMap.entries()) {
      for (const depId of ExtensionHost.hardDepIds(entry.definition.manifest)) {
        if (pluginMap.has(depId)) {
          inDegree.set(pid, (inDegree.get(pid) ?? 0) + 1);
          dependents.get(depId)!.push(pid);
        }
      }
    }

    const ready = lexSort([...inDegree.entries()].filter(([, d]) => d === 0).map(([k]) => k));
    const ordered: string[] = [];
    while (ready.length > 0) {
      const curr = ready.shift()!;
      ordered.push(curr);
      for (const child of dependents.get(curr) ?? []) {
        const nextDeg = (inDegree.get(child) ?? 0) - 1;
        inDegree.set(child, nextDeg);
        if (nextDeg === 0) {
          let idx = 0;
          while (idx < ready.length && ready[idx]! < child) idx += 1;
          ready.splice(idx, 0, child);
        }
      }
    }

    if (ordered.length !== pluginMap.size) {
      const cycleNodes = lexSort([...pluginMap.keys()].filter((k) => !ordered.includes(k)));
      throw new Error(`Circular hard plugin dependency detected involving: ${JSON.stringify(cycleNodes)}`);
    }
    return ordered;
  }

  topologicalOrder(): string[] {
    return this.computeTopologicalOrder(this.plugins);
  }

  private validateExtensionContributionAgainstPoint(
    contributorId: string,
    ext: Record<string, unknown>,
    pointSpec: Record<string, unknown>,
  ): void {
    const schema = pointSpec.schema;
    if (!schema || typeof schema !== "object") return;
    const ajv = new Ajv2020({ allErrors: true, strict: false });
    addFormats(ajv);
    const validate = ajv.compile(schema as Record<string, unknown>);
    if (!validate(ext.data) && validate.errors && validate.errors.length > 0) {
      const first = validate.errors[0]!;
      const path = first.instancePath ? first.instancePath.replace(/^\//, "").replaceAll("/", ".") : "$";
      throw new OperationError(
        "invalid_extension_contribution",
        `Plugin '${contributorId}' extension '${String(ext.id)}' for point '${String(ext.point)}' failed schema validation at ${path}: ${first.message ?? "invalid"}`,
        { statusCode: 422 },
      );
    }
  }

  private validatePluginExtensionsForActivation(pluginId: string): void {
    const entry = this.plugins.get(pluginId)!;
    const manifest = entry.definition.manifest;
    const activePoints = this.activeExtensionPoints();
    for (const ep of (manifest.extension_points as Array<Record<string, unknown>> | undefined) ?? []) {
      activePoints[String(ep.id)] = { ...ep, owner_plugin_id: pluginId };
    }

    const contributes = (manifest.contributes as Record<string, unknown> | undefined) ?? {};
    for (const ext of (contributes.extensions as Array<Record<string, unknown>> | undefined) ?? []) {
      const pointSpec = activePoints[String(ext.point)];
      if (pointSpec) {
        this.validateExtensionContributionAgainstPoint(pluginId, ext, pointSpec);
      }
    }

    const ownedPoints = new Map<string, Record<string, unknown>>();
    for (const ep of (manifest.extension_points as Array<Record<string, unknown>> | undefined) ?? []) {
      ownedPoints.set(String(ep.id), ep);
    }
    if (ownedPoints.size > 0) {
      for (const otherId of lexSort(this.plugins.keys())) {
        if (otherId === pluginId) continue;
        const other = this.plugins.get(otherId)!;
        if (!other.enabled) continue;
        const otherContributes =
          (other.definition.manifest.contributes as Record<string, unknown> | undefined) ?? {};
        for (const ext of (otherContributes.extensions as Array<Record<string, unknown>> | undefined) ??
          []) {
          const ep = ownedPoints.get(String(ext.point));
          if (ep) {
            this.validateExtensionContributionAgainstPoint(otherId, ext, ep);
          }
        }
      }
    }
  }

  /**
   * Tier 1 Zero-Code Pack registration directly from a declarative `plugin.manifest.json`.
   */
  registerDeclarativePack(
    manifest: Record<string, unknown>,
    options?: { enabled?: boolean },
  ): void {
    this.registerPlugin(definePlugin({ manifest }), options);
  }

  registerPlugin(plugin: PluginDefinition, options?: { enabled?: boolean }): void {
    const enabled = options?.enabled ?? plugin.enabledByDefault ?? true;
    const manifestIssues = validatePluginManifest(plugin.manifest);
    if (manifestIssues.length > 0) {
      const msg = manifestIssues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).join("; ");
      throw new Error(`Invalid plugin manifest for '${plugin.pluginId}': ${msg}`);
    }

    if (plugin.commandManifest) {
      const cmdIssues = validateCommandManifest(plugin.commandManifest);
      if (cmdIssues.length > 0) {
        const msg = cmdIssues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).join("; ");
        throw new Error(`Invalid command manifest for '${plugin.pluginId}': ${msg}`);
      }
      if (plugin.commandManifest.plugin_id !== plugin.pluginId) {
        throw new Error(
          `Command manifest plugin_id '${String(plugin.commandManifest.plugin_id)}' does not match plugin '${plugin.pluginId}'`,
        );
      }
      const handlers = plugin.handlers ?? {};
      const prepareHandlers = plugin.prepareHandlers ?? {};
      const commitHandlers = plugin.commitHandlers ?? {};
      for (const op of (plugin.commandManifest.operations as Array<Record<string, unknown>>) ?? []) {
        const oid = String(op.id);
        const hasSingle = oid in handlers;
        const hasTwoPhase = oid in prepareHandlers && oid in commitHandlers;
        if (!hasSingle && !hasTwoPhase) {
          throw new Error(
            `Plugin '${plugin.pluginId}' declared operation '${oid}' without a handler or prepare/commit pair`,
          );
        }
      }
    }

    if (this.plugins.has(plugin.pluginId)) {
      throw new Error(`Plugin '${plugin.pluginId}' is already registered`);
    }

    const candidateMap = new Map(this.plugins);
    candidateMap.set(plugin.pluginId, { definition: plugin, enabled });
    this.computeTopologicalOrder(candidateMap);

    this.plugins.set(plugin.pluginId, { definition: plugin, enabled });
    if (enabled) {
      try {
        this.validatePluginExtensionsForActivation(plugin.pluginId);
        this.extensionPages();
      } catch (exc) {
        this.plugins.delete(plugin.pluginId);
        throw exc;
      }
    }
  }

  /**
   * Register a batch of plugins in any order, then activate them in topological order
   * (leaving plugins with unsatisfied hard dependencies disabled rather than crashing host startup).
   */
  registerManyTopologically(plugins: ReadonlyArray<PluginDefinition>): string[] {
    const added: string[] = [];
    for (const p of plugins) {
      if (this.plugins.has(p.pluginId)) continue;
      this.registerPlugin(p, { enabled: false });
      added.push(p.pluginId);
    }
    const addedSet = new Set(added);
    for (const pid of this.topologicalOrder()) {
      if (!addedSet.has(pid) || this.plugins.get(pid)?.definition.enabledByDefault === false) continue;
      try {
        this.enablePlugin(pid);
      } catch (exc) {
        if (exc instanceof OperationError) {
          this.plugins.get(pid)!.enabled = false;
        } else {
          throw exc;
        }
      }
    }
    return added;
  }

  enablePlugin(pluginId: string): void {
    const entry = this.plugins.get(pluginId);
    if (!entry) {
      throw new OperationError("plugin_not_found", `Unknown plugin '${pluginId}'`, {
        statusCode: 404,
      });
    }
    const manifest = entry.definition.manifest;
    const pluginVer = String(manifest.version);

    for (const dep of ExtensionHost.pluginDeps(manifest)) {
      const depId = String(dep.id);
      const depRange = String(dep.version_range);
      const isOptional = Boolean(dep.optional);
      const depEntry = this.plugins.get(depId);
      if (depId === "airalogy.core" && !depEntry) {
        if (!satisfiesVersionRange("1.0.0", depRange)) {
          throw new OperationError(
            "incompatible_plugin_dependency",
            `Cannot enable plugin '${pluginId}': core runtime version '1.0.0' does not satisfy '${depRange}'.`,
            { statusCode: 409 },
          );
        }
        continue;
      }
      if (!depEntry || !depEntry.enabled) {
        if (isOptional) continue;
        throw new OperationError(
          "missing_plugin_dependency",
          `Cannot enable plugin '${pluginId}': required dependency '${depId}' (${depRange}) is missing or disabled.`,
          { statusCode: 409 },
        );
      }
      const depVer = String(depEntry.definition.manifest.version);
      if (!satisfiesVersionRange(depVer, depRange)) {
        throw new OperationError(
          "incompatible_plugin_dependency",
          `Cannot enable plugin '${pluginId}': dependency '${depId}' version '${depVer}' does not satisfy '${depRange}'.`,
          { statusCode: 409 },
        );
      }
    }

    for (const otherId of lexSort(this.plugins.keys())) {
      if (otherId === pluginId) continue;
      const otherEntry = this.plugins.get(otherId)!;
      if (!otherEntry.enabled) continue;
      for (const dep of ExtensionHost.pluginDeps(otherEntry.definition.manifest)) {
        if (String(dep.id) === pluginId && !satisfiesVersionRange(pluginVer, String(dep.version_range))) {
          throw new OperationError(
            "incompatible_plugin_dependency",
            `Cannot enable plugin '${pluginId}' (${pluginVer}): active plugin '${otherId}' requires '${String(dep.version_range)}'.`,
            { statusCode: 409 },
          );
        }
      }
    }

    this.validatePluginExtensionsForActivation(pluginId);
    entry.enabled = true;
    try {
      this.extensionPages();
    } catch (error) {
      entry.enabled = false;
      throw error;
    }
  }

  private activeHardDependents(pluginId: string): string[] {
    const dependents: string[] = [];
    for (const otherId of lexSort(this.plugins.keys())) {
      if (otherId === pluginId) continue;
      const other = this.plugins.get(otherId)!;
      if (!other.enabled) continue;
      if (ExtensionHost.hardDepIds(other.definition.manifest).includes(pluginId)) {
        dependents.push(otherId);
      }
    }
    return dependents;
  }

  disablePlugin(pluginId: string, options?: { cascade?: boolean }): string[] {
    const entry = this.plugins.get(pluginId);
    if (!entry) {
      throw new OperationError("plugin_not_found", `Unknown plugin '${pluginId}'`, {
        statusCode: 404,
      });
    }
    if (pluginId === "airalogy.core") {
      throw new OperationError("cannot_disable_core", "Core plugin 'airalogy.core' cannot be disabled.", {
        statusCode: 400,
      });
    }
    const directDependents = this.activeHardDependents(pluginId);
    if (directDependents.length > 0 && !options?.cascade) {
      throw new OperationError(
        "plugin_has_active_dependents",
        `Cannot disable plugin '${pluginId}' while dependent plugins are enabled: ${JSON.stringify(directDependents)}.`,
        { statusCode: 409, details: { plugin_id: pluginId, dependents: directDependents } },
      );
    }

    const disabledIds: string[] = [];
    if (options?.cascade && directDependents.length > 0) {
      const closure = new Set<string>();
      const queue = [...directDependents];
      while (queue.length > 0) {
        const curr = queue.shift()!;
        if (closure.has(curr)) continue;
        closure.add(curr);
        queue.push(...this.activeHardDependents(curr));
      }
      for (const pid of [...this.topologicalOrder()].reverse()) {
        if (closure.has(pid) && this.plugins.get(pid)?.enabled) {
          this.plugins.get(pid)!.enabled = false;
          disabledIds.push(pid);
        }
      }
    }
    entry.enabled = false;
    disabledIds.push(pluginId);
    return disabledIds;
  }

  getPlugin(pluginId: string): RegisteredPlugin | undefined {
    return this.plugins.get(pluginId);
  }

  isEnabled(pluginId: string): boolean {
    return Boolean(this.plugins.get(pluginId)?.enabled);
  }

  canPluginInvoke(callerPluginId: string, targetPluginId: string): boolean {
    if (!this.isEnabled(targetPluginId)) return false;
    if (callerPluginId === "airalogy.core" || callerPluginId === targetPluginId) return true;
    const caller = this.plugins.get(callerPluginId);
    const target = this.plugins.get(targetPluginId);
    if (!caller || !target || !caller.enabled) return false;

    for (const dep of ExtensionHost.pluginDeps(caller.definition.manifest)) {
      if (String(dep.id) === targetPluginId) return true;
    }
    const callerPoints = new Set(
      ((caller.definition.manifest.extension_points as Array<Record<string, unknown>> | undefined) ??
        []).map((ep) => String(ep.id)),
    );
    if (callerPoints.size > 0) {
      const tContribs =
        (target.definition.manifest.contributes as Record<string, unknown> | undefined) ?? {};
      for (const ext of (tContribs.extensions as Array<Record<string, unknown>> | undefined) ?? []) {
        if (callerPoints.has(String(ext.point))) return true;
      }
    }
    return false;
  }

  activeExtensionPoints(): Record<string, Record<string, unknown>> {
    const points: Record<string, Record<string, unknown>> = {};
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      for (const ep of (entry.definition.manifest.extension_points as
        | Array<Record<string, unknown>>
        | undefined) ?? []) {
        points[String(ep.id)] = { ...structuredClone(ep), owner_plugin_id: pid };
      }
    }
    return points;
  }

  activeExtensions(pointId?: string): ExtensionEntry[] {
    const points = this.activeExtensionPoints();
    const results: ExtensionEntry[] = [];
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      const contribs = (entry.definition.manifest.contributes as Record<string, unknown>) ?? {};
      for (const ext of (contribs.extensions as Array<Record<string, unknown>> | undefined) ?? []) {
        const targetPoint = String(ext.point);
        if (pointId !== undefined && targetPoint !== pointId) continue;
        if (!(targetPoint in points)) continue;
        results.push({
          point: targetPoint,
          id: String(ext.id),
          plugin_id: pid,
          data: structuredClone(ext.data as Record<string, unknown>),
        });
      }
    }
    return results.sort((a, b) => {
      if (a.point !== b.point) return a.point < b.point ? -1 : 1;
      if (a.plugin_id !== b.plugin_id) return a.plugin_id < b.plugin_id ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
  }

  activeExtensionsByPoint(): Record<string, ExtensionEntry[]> {
    const grouped: Record<string, ExtensionEntry[]> = {};
    for (const pt of lexSort(Object.keys(this.activeExtensionPoints()))) {
      grouped[pt] = [];
    }
    for (const item of this.activeExtensions()) {
      if (!grouped[item.point]) grouped[item.point] = [];
      grouped[item.point]!.push(item);
    }
    return grouped;
  }

  listPlugins(): Array<Record<string, unknown>> {
    const dependentsIndex = new Map<string, Array<Record<string, unknown>>>();
    for (const pid of this.plugins.keys()) dependentsIndex.set(pid, []);
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      for (const dep of ExtensionHost.pluginDeps(entry.definition.manifest)) {
        const depId = String(dep.id);
        dependentsIndex.get(depId)?.push({
          id: pid,
          optional: Boolean(dep.optional),
          enabled: entry.enabled,
        });
      }
    }

    return lexSort(this.plugins.keys()).map((pid) => {
      const entry = this.plugins.get(pid)!;
      const m = entry.definition.manifest;
      const contribs = (m.contributes as Record<string, unknown>) ?? {};
      const cmds = entry.definition.commandManifest;
      let layer = m.layer as string | undefined;
      if (!layer) {
        if (pid === "airalogy.core") layer = "core";
        else if (m.kind === "compat") layer = "compat";
        else if (Array.isArray(m.extension_points) && m.extension_points.length > 0) {
          layer = "foundation";
        } else layer = "domain";
      }

      const components: Array<Record<string, unknown>> = [];
      for (const item of (contribs.types as Array<Record<string, unknown>> | undefined) ?? []) {
        const uri = String(item.type_uri);
        if (uri.startsWith("airalogy.core/")) continue;
        components.push({
          uri,
          kind: "type",
          title: item.title,
          ...(item.extends ? { extends: item.extends } : {}),
        });
      }
      for (const item of (contribs.aimd_blocks as Array<Record<string, unknown>> | undefined) ?? []) {
        const uri = String(item.block_uri);
        if (uri.startsWith("airalogy.core/")) continue;
        components.push({ uri, kind: "block", title: item.title });
      }

      return {
        id: pid,
        version: m.version,
        name: m.name,
        description: m.description ?? "",
        icon: typeof m.icon === "string" ? m.icon : null,
        kind: m.kind,
        layer,
        trust_tier: m.trust_tier,
        enabled: entry.enabled,
        storage_schema:
          (m.storage as Record<string, unknown> | undefined)?.postgres_schema ?? null,
        dependencies: ExtensionHost.pluginDeps(m).map((d) => ({
          id: String(d.id),
          version_range: String(d.version_range),
          optional: Boolean(d.optional),
          enabled: this.isEnabled(String(d.id)),
        })),
        dependents: dependentsIndex.get(pid) ?? [],
        extension_points: (
          (m.extension_points as Array<Record<string, unknown>> | undefined) ?? []
        ).map((ep) => ({
          id: String(ep.id),
          title: String(ep.title),
          description: String(ep.description ?? ""),
        })),
        contributed_extensions: (
          (contribs.extensions as Array<Record<string, unknown>> | undefined) ?? []
        ).map((ext) => ({
          point: String(ext.point),
          id: String(ext.id),
        })),
        contributions: {
          pages: ((contribs.menus as Array<Record<string, unknown>> | undefined) ?? []).map(
            (menu) => menu.label,
          ),
          has_routes: Boolean(contribs.routes),
          operation_count: ((cmds?.operations as Array<unknown> | undefined) ?? []).length,
          job_count: ((contribs.jobs as Array<unknown> | undefined) ?? []).length,
          extension_point_count: ((m.extension_points as Array<unknown> | undefined) ?? []).length,
          extension_count: ((contribs.extensions as Array<unknown> | undefined) ?? []).length,
          components,
        },
      };
    });
  }

  activeOperations(): Array<Record<string, unknown>> {
    const ops: Array<Record<string, unknown>> = [];
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled || !entry.definition.commandManifest) continue;
      for (const op of (entry.definition.commandManifest.operations as Array<
        Record<string, unknown>
      >) ?? []) {
        ops.push({ ...op, _plugin_id: pid });
      }
    }
    return ops.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
  }

  resolveOperationEntry(operationId: string): ResolvedOperation {
    for (const [pid, entry] of this.plugins.entries()) {
      if (!entry.enabled || !entry.definition.commandManifest) continue;
      for (const op of (entry.definition.commandManifest.operations as Array<
        Record<string, unknown>
      >) ?? []) {
        if (op.id === operationId) {
          const prepareHandler = entry.definition.prepareHandlers?.[operationId] ?? null;
          const commitHandler = entry.definition.commitHandlers?.[operationId] ?? null;
          return {
            pluginId: pid,
            spec: op,
            handler: entry.definition.handlers?.[operationId] ?? null,
            previewHandler: entry.definition.previewHandlers?.[operationId] ?? null,
            prepareHandler,
            commitHandler,
            cleanupHandler: entry.definition.cleanupHandlers?.[operationId] ?? null,
            isTwoPhase: Boolean(prepareHandler && commitHandler),
          };
        }
      }
    }
    throw new OperationError(
      "operation_not_found",
      `Operation '${operationId}' is not available (unknown or owning plugin is disabled).`,
      { statusCode: 404 },
    );
  }

  // A data pack can only parameterize a page supplied by its extension point owner.
  private extensionPages() {
    const ids = new Set<string>(),
      paths = new Set<string>();
    const result: { menu: Record<string, unknown>; route: Record<string, unknown> }[] = [];
    for (const { enabled, definition } of this.plugins.values()) {
      if (!enabled) continue;
      const c = definition.manifest.contributes as
        | {
            menus?: { id: string; route_path: string }[];
            routes?: { web_routes?: { path: string }[] };
          }
        | undefined;
      for (const m of c?.menus ?? []) {
        ids.add(m.id);
        paths.add(m.route_path);
      }
      for (const route of c?.routes?.web_routes ?? []) paths.add(route.path);
    }
    for (const [pid, { enabled, definition }] of this.plugins) {
      if (!enabled) continue;
      for (const [point, factory] of Object.entries(definition.projectPageFactories ?? {})) {
        const points = definition.manifest.extension_points as { id: string }[] | undefined;
        if (definition.manifest.trust_tier === "third_party_worker" || !points?.some((p) => p.id === point)) {
          throw new OperationError(
            "invalid_page_factory",
            "Project pages require a trusted renderer that owns the extension point.",
            { statusCode: 422 },
          );
        }
        for (const p of factory.pages(this.activeExtensions(point))) {
          const id = "project_" + p.slug,
            path = "/projects/:projectId/" + p.slug;
          if (!/^[a-z][a-z0-9_]{1,47}$/.test(p.slug) || ids.has(id) || paths.has(path)) {
            throw new OperationError(
              "invalid_extension_page",
              "Unknown or duplicate project page: " + p.slug,
              { statusCode: 409 },
            );
          }
          ids.add(id);
          paths.add(path);
          result.push({
            menu: {
              id,
              plugin_id: pid,
              slot: "project.sidebar",
              group: "operations",
              label: p.label,
              label_zh: p.label_zh,
              icon: p.icon,
              order: p.order,
              route_path: path,
            },
            route: {
              path,
              plugin_id: pid,
              menu_id: id,
              entry_esm: factory.entry,
              required_domain: factory.domain,
              contract: "dom-mount-v1",
            },
          });
        }
      }
    }
    return result;
  }

  activeMenus(slot?: string): Array<Record<string, unknown>> {
    const menus: Array<Record<string, unknown>> = [];
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      const contribs = (entry.definition.manifest.contributes as Record<string, unknown>) ?? {};
      for (const menu of (contribs.menus as Array<Record<string, unknown>> | undefined) ?? []) {
        if (!slot || menu.slot === slot) {
          menus.push({ ...menu, plugin_id: pid });
        }
      }
    }
    if (!slot || slot === "project.sidebar") menus.push(...this.extensionPages().map((p) => p.menu));
    return menus.sort((a, b) => {
      const oa = Number(a.order ?? 0);
      const ob = Number(b.order ?? 0);
      if (oa !== ob) return oa - ob;
      return String(a.id) < String(b.id) ? -1 : 1;
    });
  }

  activeDomains(): Array<Record<string, unknown>> {
    const domains: Array<Record<string, unknown>> = [
      {
        domain_id: "org",
        title: "Organization",
        description: "Discover and create projects within the organization.",
        plugin_id: "airalogy.core",
      },
      {
        domain_id: "protocols",
        title: "Protocols",
        description: "Read, compile, preview, and publish immutable Protocol versions.",
        plugin_id: "airalogy.core",
      },
      {
        domain_id: "records",
        title: "Records & Artifacts",
        description: "Query, import, revise, and snapshot scientific Records and file attachments.",
        plugin_id: "airalogy.core",
      },
    ];
    const seen = new Set(domains.map((d) => String(d.domain_id)));
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      const perms = (entry.definition.manifest.permissions as Record<string, unknown>) ?? {};
      for (const dom of (perms.contributed_domains as Array<Record<string, unknown>> | undefined) ??
        []) {
        const did = String(dom.domain_id);
        if (!seen.has(did)) {
          seen.add(did);
          domains.push({ ...dom, plugin_id: pid });
        }
      }
    }
    return domains;
  }

  private buildOwnValidator(options: {
    pluginId: string;
    typeUri: string;
    isThirdParty: boolean;
    tm: Record<string, unknown> | undefined;
    desc: CoreTypeDescriptor | undefined;
    wireSchema: Record<string, unknown> | null;
  }): TypeValidatorFn | null {
    const valMeta = (options.tm?.validator as Record<string, unknown> | undefined) ?? {};
    const execMode = String(valMeta.execution_mode ?? "in_process_pure");
    const entrypoint = typeof valMeta.entrypoint === "string" ? valMeta.entrypoint : null;
    if (
      this.isolatedValidatorRunner &&
      entrypoint &&
      (options.isThirdParty || execMode !== "in_process_pure")
    ) {
      const runner = this.isolatedValidatorRunner;
      return (value, params, path) =>
        runner(options.pluginId, options.typeUri, entrypoint, value, params, path);
    }
    if (options.desc?.validator) return options.desc.validator;
    if (options.wireSchema && (!options.tm || !options.tm.extends)) {
      return makeJsonSchemaValueValidator(options.wireSchema);
    }
    return null;
  }

  private resolveActiveTypes(): [
    Record<string, CoreTypeDescriptor>,
    Record<string, Record<string, unknown>>,
  ] {
    const rawItems = new Map<
      string,
      [string, RegisteredPlugin, Record<string, unknown> | undefined, CoreTypeDescriptor | undefined]
    >();
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      const contribs = (entry.definition.manifest.contributes as Record<string, unknown>) ?? {};
      const typeManifests = new Map<string, Record<string, unknown>>();
      for (const t of (contribs.types as Array<Record<string, unknown>> | undefined) ?? []) {
        typeManifests.set(String(t.type_uri), t);
      }
      const customDescs = entry.definition.typeDescriptors ?? {};
      const allUris = lexSort(new Set([...typeManifests.keys(), ...Object.keys(customDescs)]));
      for (const uri of allUris) {
        if (uri in CORE_TYPES && pid === "airalogy.core") continue;
        rawItems.set(uri, [pid, entry, typeManifests.get(uri), customDescs[uri]]);
      }
    }

    const resolvedDescriptors: Record<string, CoreTypeDescriptor> = { ...CORE_TYPES };
    const resolvedManifests: Record<string, Record<string, unknown>> = {};
    const coreEntry = this.plugins.get("airalogy.core");
    if (coreEntry?.enabled) {
      const coreContribs = (coreEntry.definition.manifest.contributes as Record<string, unknown>) ?? {};
      for (const t of (coreContribs.types as Array<Record<string, unknown>> | undefined) ?? []) {
        resolvedManifests[String(t.type_uri)] = { ...structuredClone(t), plugin_id: "airalogy.core" };
      }
    }

    const visiting: string[] = [];

    const resolveUri = (uri: string, depth = 0): void => {
      if (
        uri in resolvedDescriptors &&
        (uri in CORE_TYPES || uri in resolvedManifests || !rawItems.has(uri))
      ) {
        return;
      }
      const raw = rawItems.get(uri);
      if (!raw) {
        throw new OperationError(
          "missing_base_type",
          `Derived type references unknown or disabled parent type '${uri}'.`,
          { statusCode: 422 },
        );
      }
      if (visiting.includes(uri)) {
        throw new OperationError(
          "type_inheritance_cycle",
          `Circular type inheritance detected: ${[...visiting, uri].join(" -> ")}`,
          { statusCode: 422 },
        );
      }
      if (depth > MAX_TYPE_INHERITANCE_DEPTH) {
        throw new OperationError(
          "type_inheritance_too_deep",
          `Type inheritance chain for '${uri}' exceeds maximum depth ${MAX_TYPE_INHERITANCE_DEPTH}.`,
          { statusCode: 422 },
        );
      }

      visiting.push(uri);
      try {
        const [pid, entry, tm, customDesc] = raw;
        const isThirdParty = entry.definition.manifest.trust_tier === "third_party_worker";
        const parentUri = typeof tm?.extends === "string" ? tm.extends : null;

        if (!parentUri) {
          const tver = Number(tm?.type_version ?? customDesc?.type_version ?? 1);
          const wireSchema = customDesc?.wire_schema
            ? structuredClone(customDesc.wire_schema)
            : tm?.wire_value_schema && typeof tm.wire_value_schema === "object"
              ? structuredClone(tm.wire_value_schema as Record<string, unknown>)
              : null;
          const paramSchema = customDesc?.param_schema
            ? structuredClone(customDesc.param_schema)
            : tm?.param_schema && typeof tm.param_schema === "object"
              ? structuredClone(tm.param_schema as Record<string, unknown>)
              : null;
          const validatorFn = this.buildOwnValidator({
            pluginId: pid,
            typeUri: uri,
            isThirdParty,
            tm,
            desc: customDesc,
            wireSchema,
          });
          if (customDesc) {
            resolvedDescriptors[uri] = {
              ...customDesc,
              type_version: tver,
              wire_schema: wireSchema,
              param_schema: paramSchema,
              validator: validatorFn,
              root_type_uri: uri,
            };
          } else {
            const serializers = (tm!.serializers as Record<string, unknown>) ?? {};
            const tab = (serializers.tabular_codec as Record<string, unknown>) ?? {};
            const wireType = wireSchema?.type;
            const inferredKind =
              wireType === "string" ||
              wireType === "integer" ||
              wireType === "number" ||
              wireType === "boolean"
                ? "scalar"
                : "object";
            resolvedDescriptors[uri] = {
              type_uri: uri,
              kind: inferredKind,
              tabular_supported: Boolean(tab.supported),
              format_hint: (tab.cell_format as string | null | undefined) ?? null,
              validator: validatorFn,
              type_version: tver,
              wire_schema: wireSchema,
              param_schema: paramSchema,
              root_type_uri: uri,
            };
          }
          if (tm) {
            resolvedManifests[uri] = {
              ...structuredClone(tm),
              plugin_id: pid,
              root_type_uri: uri,
            };
          }
          return;
        }

        resolveUri(parentUri, depth + 1);
        const parentDesc = resolvedDescriptors[parentUri]!;
        const parentManifest = resolvedManifests[parentUri];
        const rootUri = parentDesc.root_type_uri ?? parentUri;
        const isCoreRooted = rootUri in CORE_TYPES;

        const mergedPresets: Record<string, unknown> = {
          ...(parentDesc.preset_params ?? {}),
          ...(tm?.preset_params && typeof tm.preset_params === "object"
            ? structuredClone(tm.preset_params as Record<string, unknown>)
            : {}),
        };

        let wireSchema: Record<string, unknown>;
        if (customDesc?.wire_schema) {
          wireSchema = structuredClone(customDesc.wire_schema);
        } else if (tm?.wire_value_schema && typeof tm.wire_value_schema === "object") {
          wireSchema = structuredClone(tm.wire_value_schema as Record<string, unknown>);
        } else if (isCoreRooted) {
          wireSchema = coreDerivedWireSchema(rootUri, mergedPresets);
        } else if (parentDesc.wire_schema) {
          wireSchema = structuredClone(parentDesc.wire_schema);
          const props = wireSchema.properties as Record<string, Record<string, unknown>> | undefined;
          if (props?.type_uri && "const" in props.type_uri) {
            props.type_uri = { const: uri };
          }
        } else {
          wireSchema = { type: "object" };
        }

        let paramSchema: Record<string, unknown>;
        if (customDesc?.param_schema) {
          paramSchema = structuredClone(customDesc.param_schema);
        } else if (tm?.param_schema && typeof tm.param_schema === "object") {
          paramSchema = structuredClone(tm.param_schema as Record<string, unknown>);
        } else {
          const basePs = parentDesc.param_schema ?? CORE_BASE_PARAM_SCHEMAS[rootUri];
          paramSchema = stripLockedParamProperties(basePs, new Set(Object.keys(mergedPresets)));
        }

        const childOwnValidator = this.buildOwnValidator({
          pluginId: pid,
          typeUri: uri,
          isThirdParty,
          tm,
          desc: customDesc,
          wireSchema: tm?.wire_value_schema ? wireSchema : null,
        });
        const wsProps = wireSchema.properties as Record<string, Record<string, unknown>> | undefined;
        const reboundPluginObjectTag = !isCoreRooted && wsProps?.type_uri?.const === uri;
        const parentValidator = parentDesc.validator ?? null;
        const capturedPresets = structuredClone(mergedPresets);

        const chainedValidator: TypeValidatorFn = (value, params, path) => {
          const effectiveParams = { ...capturedPresets, ...(params ?? {}) };
          const errs: string[] = [];
          if (isCoreRooted) {
            errs.push(
              ...validateFieldValue(
                value,
                { type_uri: rootUri, params: effectiveParams, nullable: false },
                path,
                { registry: null, strictPlugins: false },
              ),
            );
          } else if (parentValidator) {
            let valForParent = value;
            if (reboundPluginObjectTag) {
              if (!value || typeof value !== "object" || Array.isArray(value)) {
                return [`${path}: expected ${uri} object, got ${typeof value}`];
              }
              const obj = value as Record<string, unknown>;
              if (obj.type_uri !== uri) {
                errs.push(`${path}: type_uri must be '${uri}'`);
              }
              valForParent = { ...obj, type_uri: parentUri };
            }
            errs.push(...parentValidator(valForParent, effectiveParams, path));
          }
          if (errs.length === 0 && childOwnValidator) {
            errs.push(...childOwnValidator(value, effectiveParams, path));
          }
          return errs;
        };

        const tabEnc = customDesc?.tabular_encode ?? parentDesc.tabular_encode ?? null;
        const rawTabDec = customDesc?.tabular_decode ?? parentDesc.tabular_decode ?? null;
        const tabDec: TabularDecodeFn | null =
          rawTabDec && reboundPluginObjectTag
            ? (rawCell: string) => {
                const decoded = rawTabDec(rawCell);
                if (decoded && typeof decoded === "object" && !Array.isArray(decoded)) {
                  const rec = decoded as Record<string, unknown>;
                  if ("type_uri" in rec) return { ...rec, type_uri: uri };
                }
                return decoded;
              }
            : rawTabDec;

        const tabOverride = (tm?.serializers as Record<string, unknown> | undefined)
          ?.tabular_codec as Record<string, unknown> | undefined;
        const tabularSupported =
          tabOverride && "supported" in tabOverride
            ? Boolean(tabOverride.supported)
            : parentDesc.tabular_supported;
        const formatHint =
          tabOverride && "cell_format" in tabOverride
            ? (tabOverride.cell_format as string | null)
            : (parentDesc.format_hint ?? null);
        const paramRules = [
          ...(parentDesc.param_rules ?? []),
          ...(customDesc?.param_rules ?? []),
        ];
        const tver = Number(tm?.type_version ?? customDesc?.type_version ?? 1);

        resolvedDescriptors[uri] = {
          type_uri: uri,
          kind: parentDesc.kind,
          tabular_supported: tabularSupported,
          format_hint: formatHint,
          validator: chainedValidator,
          tabular_encode: tabEnc,
          tabular_decode: tabDec,
          type_version: tver,
          wire_schema: wireSchema,
          param_schema: paramSchema,
          param_rules: paramRules,
          validate_params: customDesc?.validate_params ?? parentDesc.validate_params ?? null,
          base_type_uri: parentUri,
          root_type_uri: rootUri,
          preset_params: Object.keys(mergedPresets).length > 0 ? mergedPresets : null,
        };

        if (tm) {
          const inheritedFb = tm.fallback
            ? structuredClone(tm.fallback)
            : structuredClone(
                parentManifest?.fallback ?? CORE_BASE_FALLBACKS[rootUri] ?? { strategy: "json_tree" },
              );
          const inheritedSerializers = tm.serializers
            ? structuredClone(tm.serializers)
            : structuredClone(
                parentManifest?.serializers ?? {
                  mcp_policy: { readable: true, writable: true, max_inline_bytes: 65536 },
                  tabular_codec: { supported: tabularSupported, cell_format: formatHint },
                },
              );
          const parentWidgetOwner =
            parentManifest?.widgets || parentUri in CORE_TYPES
              ? parentUri
              : (parentManifest?.inherited_widget_from ?? rootUri);
          const effectiveDensity =
            tm.density ??
            (tm.widgets as Record<string, unknown> | undefined)?.density ??
            parentManifest?.density ??
            (parentManifest?.widgets as Record<string, unknown> | undefined)?.density;

          const resolvedM: Record<string, unknown> = {
            ...structuredClone(tm),
            plugin_id: pid,
            extends: parentUri,
            base_type_uri: parentUri,
            root_type_uri: rootUri,
            preset_params: structuredClone(mergedPresets),
            wire_value_schema: structuredClone(wireSchema),
            param_schema: structuredClone(paramSchema),
            serializers: inheritedSerializers,
            fallback: inheritedFb,
          };
          if (effectiveDensity) resolvedM.density = effectiveDensity;
          if (!tm.widgets) resolvedM.inherited_widget_from = parentWidgetOwner;
          resolvedManifests[uri] = resolvedM;
        }
      } finally {
        visiting.pop();
      }
    };

    for (const uri of lexSort(rawItems.keys())) {
      resolveUri(uri);
    }

    const extraDescriptors: Record<string, CoreTypeDescriptor> = {};
    for (const [k, v] of Object.entries(resolvedDescriptors)) {
      if (!(k in CORE_TYPES)) extraDescriptors[k] = v;
    }
    return [extraDescriptors, resolvedManifests];
  }

  activeTypeRegistry(): TypeRegistry {
    const [extra] = this.resolveActiveTypes();
    return new TypeRegistry(extra, { strict: true });
  }

  activeTypeManifests(): Record<string, Record<string, unknown>> {
    const [, manifests] = this.resolveActiveTypes();
    return manifests;
  }

  verifyProtocolDependencies(ir: Record<string, unknown>, manifestToml?: string | null): void {
    const activeTypes = this.activeTypeManifests();
    const activeBlocks = this.activeAimdBlocks();
    const requiredPluginRanges = new Map<string, string[]>();
    const addReq = (pid: string, rng: string) => {
      const list = requiredPluginRanges.get(pid) ?? [];
      list.push(rng);
      requiredPluginRanges.set(pid, list);
    };

    const req = (ir.requires as Record<string, unknown> | undefined) ?? {};
    for (const reqType of (req.types as Array<Record<string, unknown>> | undefined) ?? []) {
      const uri = String(reqType.type_uri);
      const vRange = String(reqType.version_range);
      if (uri in CORE_TYPES) {
        const desc = CORE_TYPES[uri]!;
        if (!satisfiesVersionRange(desc.type_version ?? 1, vRange)) {
          throw new OperationError(
            "incompatible_type_version",
            `Core type '${uri}' version ${desc.type_version ?? 1} does not satisfy required range '${vRange}'.`,
            { statusCode: 422 },
          );
        }
        continue;
      }
      const tm = activeTypes[uri];
      if (!tm) {
        const ownerGuess = uri.split("/", 1)[0]!;
        throw new OperationError(
          "missing_or_disabled_plugin",
          `Protocol requires type '${uri}', whose plugin '${ownerGuess}' is missing or disabled.`,
          { statusCode: 422 },
        );
      }
      const tver = Number(tm.type_version ?? 1);
      if (!satisfiesVersionRange(tver, vRange)) {
        throw new OperationError(
          "incompatible_type_version",
          `Plugin type '${uri}' version ${tver} does not satisfy required range '${vRange}'.`,
          { statusCode: 422 },
        );
      }
      addReq(String(tm.plugin_id), "*");
    }

    for (const reqBlock of (req.blocks as Array<Record<string, unknown>> | undefined) ?? []) {
      const buri = String(reqBlock.block_uri);
      const vRange = String(reqBlock.version_range);
      const bm = activeBlocks[buri];
      if (!bm) {
        const ownerGuess = buri.split("/", 1)[0]!;
        throw new OperationError(
          "missing_or_disabled_plugin",
          `Protocol requires AIMD block '${buri}', whose plugin '${ownerGuess}' is missing or disabled.`,
          { statusCode: 422 },
        );
      }
      const bver = Number(bm.block_version ?? 1);
      if (!satisfiesVersionRange(bver, vRange)) {
        throw new OperationError(
          "incompatible_block_version",
          `AIMD block '${buri}' version ${bver} does not satisfy required range '${vRange}'.`,
          { statusCode: 422 },
        );
      }
      addReq(String(bm.plugin_id), "*");
    }

    if (manifestToml) {
      const parsedToml = parseToml(manifestToml) as Record<string, unknown>;
      const rawPlugins = (parsedToml.requires as Record<string, unknown> | undefined)?.plugins;
      if (Array.isArray(rawPlugins)) {
        for (const item of rawPlugins) {
          if (item && typeof item === "object" && "id" in item) {
            const rec = item as Record<string, unknown>;
            addReq(String(rec.id), String(rec.version_range ?? "*"));
          }
        }
      } else if (rawPlugins && typeof rawPlugins === "object") {
        for (const [pid, rng] of Object.entries(rawPlugins as Record<string, unknown>)) {
          addReq(pid, String(rng));
        }
      }
    }

    const visited = new Set<string>();
    const queue = [...requiredPluginRanges.keys()];
    while (queue.length > 0) {
      const pid = queue.shift()!;
      if (visited.has(pid)) continue;
      visited.add(pid);
      const entry = this.plugins.get(pid);
      if (!entry) continue;
      for (const dep of ExtensionHost.pluginDeps(entry.definition.manifest)) {
        if (dep.optional) continue;
        const depId = String(dep.id);
        addReq(depId, String(dep.version_range));
        if (!visited.has(depId)) queue.push(depId);
      }
    }

    for (const pid of lexSort(requiredPluginRanges.keys())) {
      const ranges = requiredPluginRanges.get(pid)!;
      const entry = this.plugins.get(pid);
      if (pid === "airalogy.core" && !entry) {
        for (const rng of ranges) {
          if (!satisfiesVersionRange("1.0.0", rng)) {
            throw new OperationError(
              "incompatible_plugin_version",
              `Core runtime version '1.0.0' does not satisfy required range '${rng}'.`,
              { statusCode: 422 },
            );
          }
        }
        continue;
      }
      if (!entry || !entry.enabled) {
        throw new OperationError(
          "missing_or_disabled_plugin",
          `Required plugin '${pid}' is not installed or is currently disabled.`,
          { statusCode: 422 },
        );
      }
      const pVer = String(entry.definition.manifest.version);
      for (const rng of ranges) {
        if (!satisfiesVersionRange(pVer, rng)) {
          throw new OperationError(
            "incompatible_plugin_version",
            `Installed plugin '${pid}' version '${pVer}' does not satisfy required range '${rng}'.`,
            { statusCode: 422 },
          );
        }
      }
    }
  }

  activeJobHandlersWithOwners(): Map<
    string,
    { handler: RemoteJobHandler; pluginId: string; manifest: Record<string, unknown> }
  > {
    const resolved = new Map<
      string,
      { handler: RemoteJobHandler; pluginId: string; manifest: Record<string, unknown> }
    >();
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      for (const [jobType, handler] of Object.entries(entry.definition.jobHandlers ?? {})) {
        resolved.set(jobType, { handler, pluginId: pid, manifest: entry.definition.manifest });
      }
      for (const [pointId, factory] of Object.entries(entry.definition.jobFactories ?? {})) {
        for (const ext of this.activeExtensions(pointId)) {
          const built = factory(ext);
          if (!built) continue;
          const pairs = Array.isArray(built[0])
            ? (built as ReadonlyArray<[string, RemoteJobHandler]>)
            : [built as [string, RemoteJobHandler]];
          for (const [jobType, handler] of pairs) {
            resolved.set(jobType, { handler, pluginId: pid, manifest: entry.definition.manifest });
          }
        }
      }
    }
    return resolved;
  }

  activeWebRoutes(): Array<Record<string, unknown>> {
    const routes: Array<Record<string, unknown>> = [];
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      const contribs = (entry.definition.manifest.contributes as Record<string, unknown>) ?? {};
      const menuByPath = new Map<string, string>();
      for (const m of (contribs.menus as Array<Record<string, unknown>> | undefined) ?? []) {
        menuByPath.set(String(m.route_path), String(m.id));
      }
      const webRoutes =
        ((contribs.routes as Record<string, unknown> | undefined)?.web_routes as Array<
          Record<string, unknown>
        >) ?? [];
      for (const route of webRoutes) {
        routes.push({
          ...route,
          plugin_id: pid,
          menu_id: menuByPath.get(String(route.path)) ?? null,
        });
      }
    }
    routes.push(...this.extensionPages().map((p) => p.route));
    return routes;
  }

  activeAimdBlocks(): Record<string, Record<string, unknown>> {
    const blocks: Record<string, Record<string, unknown>> = {};
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      const contribs = (entry.definition.manifest.contributes as Record<string, unknown>) ?? {};
      for (const block of (contribs.aimd_blocks as Array<Record<string, unknown>> | undefined) ??
        []) {
        blocks[String(block.block_uri)] = { ...block, plugin_id: pid };
      }
    }
    return blocks;
  }

  activeBlockValidators(): Record<string, BlockValidatorFn> {
    const validators: Record<string, BlockValidatorFn> = {};
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      Object.assign(validators, entry.definition.blockValidators ?? {});
    }
    return validators;
  }

  /**
   * Aggregate structured `contributes.agent_skills` from active plugins.
   * Fail-closed anti-Prompt-Injection default: `third_party_worker` skills are excluded
   * unless `options.includeThirdParty === true`, and always tagged `untrusted_third_party_hint: true`.
   */
  activeAgentSkills(options?: {
    includeThirdParty?: boolean;
    readableDomains?: ReadonlySet<string>;
    pluginId?: string;
  }): ActiveAgentSkillEntry[] {
    const includeThirdParty = Boolean(options?.includeThirdParty);
    const out: ActiveAgentSkillEntry[] = [];
    for (const pid of lexSort(this.plugins.keys())) {
      if (options?.pluginId && pid !== options.pluginId) continue;
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      const manifest = entry.definition.manifest;
      const trustTier = String(manifest.trust_tier ?? "official_isolated");
      const isThirdParty = trustTier === "third_party_worker";
      if (isThirdParty && !includeThirdParty) continue;

      if (options?.readableDomains) {
        const perms = (manifest.permissions as Record<string, unknown> | undefined) ?? {};
        const contributedDomains =
          (perms.contributed_domains as Array<{ domain_id?: string }> | undefined) ?? [];
        if (contributedDomains.length > 0) {
          const anyReadable = contributedDomains.some(
            (d) => typeof d.domain_id === "string" && options.readableDomains!.has(d.domain_id),
          );
          if (!anyReadable) continue;
        }
      }

      const contribs = (manifest.contributes as Record<string, unknown> | undefined) ?? {};
      const skills = (contribs.agent_skills as Array<Record<string, unknown>> | undefined) ?? [];
      for (const sk of skills) {
        out.push({
          id: String(sk.id),
          title: String(sk.title),
          summary: String(sk.summary),
          ...(typeof sk.when_to_use === "string" ? { when_to_use: sk.when_to_use } : {}),
          ...(Array.isArray(sk.recommended_operations)
            ? { recommended_operations: sk.recommended_operations.map(String) }
            : {}),
          ...(Array.isArray(sk.aimd_snippets)
            ? {
                aimd_snippets: sk.aimd_snippets.map((sn) => {
                  const s = sn as Record<string, unknown>;
                  return {
                    title: String(s.title ?? "Snippet"),
                    ...(typeof s.aimd === "string" ? { aimd: s.aimd } : {}),
                    ...(typeof s.toml === "string" ? { toml: s.toml } : {}),
                  };
                }),
              }
            : {}),
          guidance_markdown: String(sk.guidance_markdown ?? ""),
          plugin_id: pid,
          plugin_name: String(manifest.name ?? pid),
          plugin_version: String(manifest.version ?? "1.0.0"),
          layer: String(manifest.layer ?? "domain"),
          trust_tier: trustTier,
          untrusted_third_party_hint: isThirdParty,
        });
      }
    }
    return out;
  }

  /**
   * Returns active pure zero-code declarative packs (Tier-1 / L3 packs safe to bundle inside `.aira` capsules).
   */
  activeDeclarativePacks(): Array<Record<string, unknown>> {
    const packs: Array<Record<string, unknown>> = [];
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      const m = entry.definition.manifest;
      const hasCodeHandlers =
        Object.keys(entry.definition.handlers ?? {}).length > 0 ||
        Object.keys(entry.definition.jobHandlers ?? {}).length > 0 ||
        Boolean(entry.definition.workerEntryPath) ||
        Boolean(entry.definition.sqlMigrations?.length);
      const contribs = (m.contributes as Record<string, unknown> | undefined) ?? {};
      const hasRoutes = Boolean(
        ((contribs.routes as Record<string, unknown> | undefined)?.web_routes as unknown[] | undefined)?.length,
      );
      if (m.layer === "pack" && !hasCodeHandlers && !hasRoutes && !m.storage) {
        packs.push(structuredClone(m));
      }
    }
    return packs;
  }

  activeUtilities(): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const pid of lexSort(this.plugins.keys())) {
      const entry = this.plugins.get(pid)!;
      if (!entry.enabled) continue;
      const contribs = (entry.definition.manifest.contributes as Record<string, unknown> | undefined) ?? {};
      const utils = (contribs.utilities as Array<Record<string, unknown>> | undefined) ?? [];
      for (const u of utils) {
        const uri = String(u.utility_uri);
        out[uri] = {
          ...structuredClone(u),
          plugin_id: pid,
          plugin_name: String(entry.definition.manifest.name ?? pid),
        };
      }
    }
    return out;
  }

  uiBootstrapPayload(): Record<string, unknown> {
    return {
      plugins: this.listPlugins(),
      menus: {
        project_sidebar: this.activeMenus("project.sidebar"),
        org_sidebar: this.activeMenus("org.sidebar"),
        settings_nav: this.activeMenus("settings.nav"),
      },
      web_routes: this.activeWebRoutes().map(route => ({
        ...route, plugin_version: this.plugins.get(String(route.plugin_id))?.definition.manifest.version,
      })),
      permission_domains: this.activeDomains(),
      types: this.activeTypeManifests(),
      utilities: this.activeUtilities(),
      aimd_blocks: this.activeAimdBlocks(),
      extensions: this.activeExtensionsByPoint(),
    };
  }
}
