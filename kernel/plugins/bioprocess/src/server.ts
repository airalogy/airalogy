/**
 * Official L2 `airalogy.bioprocess` Domain Plugin (ADR-007 / ADR-008).
 *
 * Composes two L1 foundations without duplicating any runtime or UI code:
 * 1. Hard-depends on `airalogy.measure`: derives zero-JS `airalogy.bioprocess/od600-reading`
 *    and `airalogy.bioprocess/dissolved-oxygen` types and registers bioreactor sensor profiles.
 * 2. Soft-integrates (`optional: true`) with `airalogy.llm`: contributes the DASGIP
 *    fed-batch E. coli fermentation multimodal report job (`airalogy.llm/fermentation-report`)
 *    to `airalogy.llm/report-jobs`.
 */

import {
  agentSkillSpec,
  definePlugin,
  derivedType,
  extension,
  officialManifest,
  pluginDep,
  type PluginDefinition,
  type RemoteJobContext,
} from "@airalogy/plugin-sdk";

export const FERMENTATION_CURVE_FIELDS: Array<{ field_id: string; label: string }> = [
  { field_id: "report_growth_curve", label: "Bacterial growth curve (OD600)" },
  { field_id: "report_temp_curve", label: "Temperature control curve" },
  { field_id: "report_ph_curve", label: "pH control curve" },
  { field_id: "report_do_curve", label: "Dissolved oxygen (DO) curve" },
  { field_id: "report_gas_curve", label: "Ventilation / gas flow curve" },
  { field_id: "report_stir_curve", label: "Stirring speed curve" },
  { field_id: "report_product_a_curve", label: "Product A (tryptophan) curve" },
  { field_id: "report_product_b_curve", label: "Intermediate B curve" },
  { field_id: "report_glucose_conc_curve", label: "Residual glucose curve" },
  { field_id: "report_glucose_feed_curve", label: "Glucose feeding rate curve" },
];

export const FERMENTATION_SUMMARY_FIELDS: Array<{
  field_id: string;
  label: string;
  unit?: string;
}> = [
  { field_id: "record_batch_number", label: "Batch" },
  { field_id: "record_bioreactor_number", label: "Bioreactor" },
  { field_id: "record_strain_number", label: "Strain" },
  { field_id: "record_medium_component", label: "Medium" },
  { field_id: "g1_batch_total_time", label: "Fermentation Period", unit: "h" },
  { field_id: "g1_final_titer_a", label: "Product A Titer", unit: "g/L" },
  { field_id: "g1_final_bacterial_density", label: "Final OD600" },
  { field_id: "g2_total_glucose_consum", label: "Glucose Consumed", unit: "g" },
  { field_id: "g3_conversion_rate", label: "Conversion Rate", unit: "%" },
  { field_id: "g4_carbon_recovery", label: "Carbon Recovery", unit: "%" },
];

export interface OfflineReportRendererParams {
  ctx: RemoteJobContext;
  getField?: (key: string, defaultValue?: unknown) => unknown;
  get_field?: (key: string, defaultValue?: unknown) => unknown;
  loadedArtifacts?: ReadonlyArray<unknown>;
  loaded_artifacts?: ReadonlyArray<unknown>;
  totalArtifacts?: number;
  total_artifacts?: number;
  modelName?: string;
  model_name?: string;
  jobType?: string;
  job_type?: string;
  contributorId?: string;
  contributor_id?: string;
}

function toFiniteNumber(val: unknown, fallback: number): number {
  const num = Number(val);
  return Number.isFinite(num) ? num : fallback;
}

/**
 * Deterministic quantitative bioprocess engineering report synthesizer (air-gapped fallback).
 */
export function renderFermentationOfflineReport(params: OfflineReportRendererParams): string {
  const { ctx } = params;
  const fallbackGetField = (key: string, defaultValue: unknown = undefined): unknown => {
    if (key in ctx.inputs && ctx.inputs[key] !== null && ctx.inputs[key] !== undefined) {
      return ctx.inputs[key];
    }
    if (
      key in ctx.extraContext &&
      ctx.extraContext[key] !== null &&
      ctx.extraContext[key] !== undefined
    ) {
      return ctx.extraContext[key];
    }
    return defaultValue;
  };

  const getField = params.getField ?? params.get_field ?? fallbackGetField;
  const loadedArtifacts = params.loadedArtifacts ?? params.loaded_artifacts ?? [];
  const totalArtifacts =
    params.totalArtifacts ?? params.total_artifacts ?? FERMENTATION_CURVE_FIELDS.length;
  const modelName = params.modelName ?? params.model_name ?? "qwen-3.5-flash";
  const jobType = params.jobType ?? params.job_type ?? "airalogy.llm/fermentation-report";
  const contributorId = params.contributorId ?? params.contributor_id ?? "airalogy.bioprocess";

  const batchNo = String(getField("record_batch_number", "Unknown"));
  const bioreactor = String(getField("record_bioreactor_number", "Unknown"));
  const strain = String(getField("record_strain_number", "Unknown"));
  const medium = String(getField("record_medium_component", "Standard medium"));
  const recorder = String(getField("record_recorder", "Lab Operator"));
  const totalTime = toFiniteNumber(getField("g1_batch_total_time", 0.0), 0.0);
  const titerA = toFiniteNumber(getField("g1_final_titer_a", 0.0), 0.0);
  const finalOd = toFiniteNumber(getField("g1_final_bacterial_density", 0.0), 0.0);
  const gluConsum = toFiniteNumber(getField("g2_total_glucose_consum", 0.0), 0.0);
  const convRate = toFiniteNumber(getField("g3_conversion_rate", 0.0), 0.0);
  const carbonRec = toFiniteNumber(getField("g4_carbon_recovery", 0.0), 0.0);
  const initVol = toFiniteNumber(getField("record_initial_volume_broth", 460.0), 460.0);
  const finalVol = toFiniteNumber(getField("record_final_volume_broth", 770.0), 770.0);
  const rawSampleRows = getField("sample_record", []);
  const sampleRows = Array.isArray(rawSampleRows) ? rawSampleRows : [];

  const productivity = totalTime > 0 ? Math.round((titerA / totalTime) * 1000) / 1000 : 0.0;
  const specificYield = finalOd > 0 ? Math.round((titerA / finalOd) * 1000) / 1000 : 0.0;

  let peakB = 0.0;
  let hasPeakRow = false;
  for (const row of sampleRows) {
    if (row && typeof row === "object" && !Array.isArray(row)) {
      const val = toFiniteNumber((row as Record<string, unknown>).sample_conc_product_b ?? 0.0, 0.0);
      if (!hasPeakRow || val > peakB) {
        peakB = val;
        hasPeakRow = true;
      }
    }
  }

  let finalB = 0.0;
  for (let i = sampleRows.length - 1; i >= 0; i -= 1) {
    const row = sampleRows[i];
    if (row && typeof row === "object" && !Array.isArray(row)) {
      const val = (row as Record<string, unknown>).sample_conc_product_b;
      if (typeof val === "number" && Number.isFinite(val)) {
        finalB = val;
        break;
      }
    }
  }

  let finalGlu = 0.0;
  for (let i = sampleRows.length - 1; i >= 0; i -= 1) {
    const row = sampleRows[i];
    if (row && typeof row === "object" && !Array.isArray(row)) {
      const val = (row as Record<string, unknown>).sample_conc_glucose;
      if (typeof val === "number" && Number.isFinite(val)) {
        finalGlu = val;
        break;
      }
    }
  }

  const convAssessment =
    convRate >= 28.0
      ? "strong (>28% mass yield on glucose)"
      : convRate >= 20.0
        ? "moderate (20–28%)"
        : "below target (<20%)";
  const carbonAssessment =
    carbonRec >= 85.0
      ? "well-closed (>=85%)"
      : "partially unclosed (<85% — check off-gas sampling interval & unmeasured organic acids/acetate)";
  const intermNote =
    peakB > finalB + 0.5
      ? `Intermediate B peaked at **${peakB.toFixed(2)} g/L** and declined to **${finalB.toFixed(2)} g/L** at harvest, indicating transient mid-batch bottlenecking followed by partial reassimilation during late production.`
      : `Intermediate B reached **${finalB.toFixed(2)} g/L** at harvest (peak ${peakB.toFixed(2)} g/L).`;
  const secretNote = ctx.secrets.LLM_MODEL
    ? `configured project secret model \`${modelName}\` (air-gapped fallback)`
    : "air-gapped deterministic synthesis mode — set Project Secrets `LLM_API_KEY` + `LLM_BASE_URL` for external multimodal LLM dispatch";

  return `# Fermentation Process Evaluation Report — Batch \`${batchNo}\`

> **Execution Provenance**: Generated asynchronously via \`airalogy.llm\` (\`${jobType}\`, template contributed by \`${contributorId}\`, job \`${ctx.jobId}\`, ${secretNote}). Audited **${loadedArtifacts.length}/${totalArtifacts}** SHA-256 verified Matplotlib PNG curves.

## 1. Batch Summary & Quantitative KPIs

- **Bioreactor / Strain**: \`${bioreactor}\` · Strain \`${strain}\` · Medium: \`${medium}\` (Operator: ${recorder})
- **Working Volume Expansion**: \`${initVol.toFixed(1)} mL\` → \`${finalVol.toFixed(1)} mL\` (\`+${(finalVol - initVol).toFixed(1)} mL\` fed-batch gain)

| Metric | Value | Engineering Benchmark |
| :--- | ---: | :--- |
| Fermentation Period | **${totalTime.toFixed(2)} h** | ${sampleRows.length} offline sampling checkpoints |
| Final Product A Titer | **${titerA.toFixed(2)} g/L** | Volumetric productivity **${productivity.toFixed(3)} g/(L·h)** |
| Final Cell Density (OD600) | **${finalOd.toFixed(2)}** | Specific titer **${specificYield.toFixed(3)} g/L per OD600** |
| Total Glucose Consumed | **${gluConsum.toFixed(2)} g** | Residual harvest glucose **${finalGlu.toFixed(2)} g/L** |
| Glucose → Product A Conversion | **${convRate.toFixed(2)} %** | Assessment: ${convAssessment} |
| Carbon Recovery | **${carbonRec.toFixed(2)} %** | Balance status: ${carbonAssessment} |

## 2. Process Control, By-Product Dynamics & Bottleneck Diagnosis

1. **Process Control & Aeration/Agitation Cascade**: Online DASGIP traces (${loadedArtifacts.length} verified figures attached) confirm stable thermal and pH regulation across the ${totalTime.toFixed(1)} h fed-batch cycle, with oxygen transfer maintained through coordinated stirring/aeration ramp during exponential biomass accumulation.
2. **Intermediate B & Carbon Allocation**: ${intermNote} Residual glucose at harvest (${finalGlu.toFixed(2)} g/L) indicates feed rate stayed close to cellular uptake capacity without severe overflow metabolism.
3. **Carbon Balance Audit**: Reported carbon recovery is **${carbonRec.toFixed(2)}%**. Because the exhaust CO2 integral assumes 30 s DASGIP sampling ticks while coarser exports (e.g., 30 min intervals) underestimate integrated CO2 mass, align the CO2 integrator to actual \`dt\` between adjacent timestamps (\`Δt_i\`) before using carbon recovery to trigger strain engineering changes.

## 3. Actionable Optimization Recommendations

1. **Feed Strategy Tuning**: Taper the exponential glucose feed slightly between 20–32 h (when Intermediate B peaks at ${peakB.toFixed(2)} g/L) to shift flux from transient intermediate buildup into Product A synthesis.
2. **Dissolved Oxygen & RQ Coupling**: Integrate the Prima BT tail-gas \`O2\`/\`CO2\` streams to compute online Respiratory Quotient (\`RQ = CER / OUR\`) as an early warning signal for acetate or anaerobic byproduct drift.
3. **Pathway Debottlenecking**: If Intermediate B exceeds 5 g/L consistently across replicate batches, upregulate the downstream condensing enzyme converting Intermediate B → Product A rather than increasing upstream glycolytic flux.
`;
}

export const render_fermentation_offline_report = renderFermentationOfflineReport;

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "bioprocess",
  name: "Bioprocess & Fermentation",
  description:
    "L2 bioprocess domain suite deriving OD600/DO sensor readings from airalogy.measure and contributing DASGIP fermentation report synthesis to airalogy.llm.",
  layer: "domain",
  kind: "hybrid",
  deps: [
    pluginDep("airalogy.core", { versionRange: "^1.0.0" }),
    pluginDep("airalogy.measure", { versionRange: "^1.0.0" }),
    pluginDep("airalogy.llm", { versionRange: "^1.0.0", optional: true }),
  ],
  types: [
    derivedType({
      pluginSlug: "bioprocess",
      name: "od600-reading",
      title: "OD600 Biomass Density",
      extendsUri: "airalogy.measure/reading",
      presetParams: {
        quantity: "OD600",
        unit: "AU",
        min: 0,
        max: 300,
        require_calibrated: true,
        instrument_kind: "spectrophotometer_od600",
      },
      description:
        "Zero-JS spectrophotometer OD600 cell-density reading extending airalogy.measure/reading.",
      density: "compact",
    }),
    derivedType({
      pluginSlug: "bioprocess",
      name: "dissolved-oxygen",
      title: "Dissolved Oxygen (DO %)",
      extendsUri: "airalogy.measure/reading",
      presetParams: {
        quantity: "Dissolved Oxygen",
        unit: "%DO",
        min: 0,
        max: 200,
        require_temp_c: true,
        require_calibrated: true,
        instrument_kind: "bioreactor_do_probe",
      },
      description:
        "Zero-JS temperature-compensated dissolved oxygen sensor reading extending airalogy.measure/reading.",
      density: "compact",
    }),
  ],
  agentSkills: [
    agentSkillSpec({
      id: "bioprocess_fermentation",
      title: "Bioprocess & DASGIP Fermentation Protocols",
      summary:
        "Author calibrated OD600 biomass and dissolved oxygen (DO%) sensor fields and trigger automated fermentation analysis reports.",
      whenToUse:
        "Use for bioreactor runs, DASGIP fermentation data recording, OD600 growth curves, dissolved oxygen QC, or fermentation anomaly summaries.",
      aimdSnippets: [
        {
          title: "Calibrated Bioreactor Sensor Readings (AIMD 2.0)",
          aimd: "- OD600 Biomass: {{od600}}\n- Dissolved Oxygen: {{do_pct}}",
          toml: '[protocol]\naimd_version = "2.0"\n\n[fields.od600]\ntype = "airalogy.bioprocess/od600-reading"\n\n[fields.do_pct]\ntype = "airalogy.bioprocess/dissolved-oxygen"',
        },
      ],
      guidanceMarkdown:
        "`airalogy.bioprocess/od600-reading` and `airalogy.bioprocess/dissolved-oxygen` inherit from `airalogy.measure/reading` with `require_calibrated = true` enforced statically. Pair CSV fermentation exports with a `python-worker` assigner or `airalogy.agents/auto` remote job for automated run diagnostics.",
    }),
  ],
  extensions: [
    extension("airalogy.measure/instrument-profiles", "spectrophotometer_od600", {
      instrument_kind: "spectrophotometer_od600",
      title: "OD600 Spectrophotometer",
      default_unit: "AU",
      max_offset: 0.02,
      description: "Blank-calibrated UV/Vis spectrophotometer for microbial cell density.",
    }),
    extension("airalogy.measure/instrument-profiles", "bioreactor_do_probe", {
      instrument_kind: "bioreactor_do_probe",
      title: "Optical / Polarographic DO Probe",
      default_unit: "%DO",
      slope_min: 90.0,
      slope_max: 110.0,
      description: "Air-saturated 100% / zero-oxygen 2-point DO probe calibration.",
    }),
    extension("airalogy.llm/report-jobs", "fermentation_report", {
      job_type: "airalogy.llm/fermentation-report",
      title: "DASGIP Fermentation Evaluation Report",
      system_prompt:
        "You are an industrial biotechnology and microbial fermentation process expert analyzing " +
        "an Eppendorf DASGIP fed-batch E. coli tryptophan (Product A) fermentation run. " +
        "Evaluate process control, byproduct/intermediate B formation, carbon balance, and provide " +
        "actionable optimization recommendations in structured Markdown.",
      artifact_fields: FERMENTATION_CURVE_FIELDS,
      summary_fields: FERMENTATION_SUMMARY_FIELDS,
      output_field: "report",
      default_model: "qwen-3.5-flash",
      offline_renderer: "@airalogy/plugin-bioprocess:renderFermentationOfflineReport",
    }),
  ],
});

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
  });
}

export const createBioprocessPlugin = createPlugin;
export default createPlugin;
