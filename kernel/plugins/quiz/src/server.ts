/**
 * Protocol question plugin (`airalogy.quiz`). Only the response travels in `record.data`.
 */

import {
  commandsManifest,
  definePlugin,
  officialManifest,
  OperationError,
  utilitySpec,
  widgetDef,
  type OperationContext,
  type PluginDefinition,
} from "@airalogy/plugin-sdk";
import {
  makeJsonSchemaValueValidator,
  type CoreTypeDescriptor,
} from "@airalogy/protocol-kernel";
import {
  gradeQuizAnswer,
  gradeScaleQuizLocally,
  isScaleQuizAnswerComplete,
  resolveQuizMaxScore,
  type GradeProvider,
  type QuizGradeResult,
} from "./grading.js";

function nonBlankStr(limit = 128): Record<string, unknown> {
  return { type: "string", minLength: 1, maxLength: limit, pattern: "\\S" };
}

function strictObj(
  properties: Record<string, unknown>,
  required: string[] = [],
): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    properties,
    required,
  };
}

export const QUIZ_TYPE_URI = "airalogy.quiz/question";
export const URI = QUIZ_TYPE_URI;

export const QUIZ_PARAMS_SCHEMA: Record<string, unknown> = strictObj({
  kind: {
    title: "Question type",
    type: "string",
    default: "true_false",
    enum: ["single", "multiple", "true_false", "blank", "open", "scale"],
  },
  options: {
    ...nonBlankStr(4000),
    title: "Choices or scale labels · one per line",
    format: "multiline",
  },
  answer: {
    ...nonBlankStr(4000),
    title: "Answer or keywords · one per line (visible to readers)",
    format: "multiline",
  },
  points: { type: "number", minimum: 0, maximum: 10_000 },
});

export const QUIZ_WIRE_SCHEMA: Record<string, unknown> = strictObj(
  {
    type_uri: { const: QUIZ_TYPE_URI },
    answer: {
      oneOf: [
        nonBlankStr(8000),
        {
          type: "array",
          minItems: 1,
          maxItems: 100,
          uniqueItems: true,
          items: nonBlankStr(4000),
        },
      ],
    },
  },
  ["type_uri", "answer"],
);

export const QUIZ_PARAM_RULES: ReadonlyArray<Record<string, unknown>> = [
  {
    rule: "delimited_tokens",
    field: "options",
    when: { kind: ["single", "multiple", "scale"] },
    separator_pattern: "[\\n|]",
    min_items: 2,
    max_items: 100,
    unique: true,
    message: "Enter 2–100 distinct choices, one per line.",
  },
  {
    rule: "delimited_tokens",
    field: "answer",
    when: { kind: ["scale"] },
    separator_pattern: "[\\n|]",
    max_items: 0,
    message: "Scale labels are scored from zero to full points. Leave the answer empty.",
  },
  {
    rule: "delimited_subset",
    field: "answer",
    of_field: "options",
    when: { kind: ["single"] },
    separator_pattern: "[\\n|]",
    max_items: 1,
    unique: true,
    message: "Answer keys must match distinct choices.",
  },
  {
    rule: "delimited_subset",
    field: "answer",
    of_field: "options",
    when: { kind: ["multiple"] },
    separator_pattern: "[\\n|]",
    unique: true,
    message: "Answer keys must match distinct choices.",
  },
  {
    rule: "delimited_tokens",
    field: "answer",
    when: { kind: ["true_false"] },
    separator_pattern: "[\\n|]",
    skip_if_empty: true,
    min_items: 1,
    max_items: 1,
    allowed_lower: ["true", "false"],
    message: "Use true or false as the answer.",
  },
];

const validateParamsSchema = makeJsonSchemaValueValidator(QUIZ_PARAMS_SCHEMA);
const validateWireSchema = makeJsonSchemaValueValidator(QUIZ_WIRE_SCHEMA);

function splitLines(raw: string): string[] {
  return raw
    .split(/[\n|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function requireCond(condition: unknown, message: string, forbidden = false): asserts condition {
  if (!condition) {
    throw new OperationError(
      forbidden ? "insufficient_scope" : "invalid_input",
      message,
      { statusCode: forbidden ? 403 : 422 },
    );
  }
}

async function checkQuizProject(ctx: OperationContext, projectId: string): Promise<void> {
  const project = await ctx.host.coreRead.getProject(projectId);
  requireCond(project && project.org_id === ctx.orgId, "Project unavailable.", true);
}

export function buildQuizTemplate(
  params: Record<string, unknown>,
  key = "question",
): Record<string, unknown> {
  const schemaErrors = validateParamsSchema(params, {}, "params");
  if (schemaErrors.length > 0) {
    throw new Error(schemaErrors[0]!.replace(/^params:\s*/, ""));
  }

  const kind = typeof params.kind === "string" ? params.kind : "true_false";
  const choices = splitLines(typeof params.options === "string" ? params.options : "");
  const answers = splitLines(typeof params.answer === "string" ? params.answer : "");
  const points = typeof params.points === "number" ? params.points : 1;

  const t: Record<string, unknown> = { id: key, type: kind, score: points };

  if (kind === "single" || kind === "multiple" || kind === "scale") {
    if (choices.length < 2 || choices.length > 100 || new Set(choices).size !== choices.length) {
      throw new Error("Enter 2–100 distinct choices, one per line.");
    }
    t.options = choices.map((v, i) => ({
      key: v,
      points: (points * i) / (choices.length - 1),
    }));
    if (kind === "scale") {
      t.items = [{ key: "rating" }];
      if (answers.length > 0) {
        throw new Error(
          "Scale labels are scored from zero to full points. Leave the answer empty.",
        );
      }
    } else {
      t.type = "choice";
      t.mode = kind;
      if (answers.length > 0) {
        const choiceSet = new Set(choices);
        if (
          answers.some((a) => !choiceSet.has(a)) ||
          new Set(answers).size !== answers.length ||
          (kind === "single" && answers.length !== 1)
        ) {
          throw new Error("Answer keys must match distinct choices.");
        }
        t.answer = kind === "single" ? answers[0] : answers;
      }
    }
  } else if (kind === "true_false" && answers.length > 0) {
    const low = answers[0]!.toLowerCase();
    if (answers.length !== 1 || (low !== "true" && low !== "false")) {
      throw new Error("Use true or false as the answer.");
    }
    t.answer = low;
  } else if (kind === "blank" && answers.length > 0) {
    t.blanks = [{ key: "value", answer: answers[0] }];
    t.grading = { blanks: [{ key: "value", accepted_answers: answers }] };
  } else if (kind === "open" && answers.length > 0) {
    t.grading = {
      strategy: "keyword_rubric",
      rubric_items: answers.map((v, i) => ({
        id: String(i),
        keywords: [v],
        points: points / answers.length,
      })),
    };
  }

  return t;
}

export function validateQuizAnswer(
  value: unknown,
  params: Record<string, unknown>,
  path: string,
): string[] {
  let t: Record<string, unknown>;
  try {
    t = buildQuizTemplate(params);
  } catch (err) {
    return [`${path}: ${err instanceof Error ? err.message : String(err)}`];
  }

  if (validateWireSchema(value, {}, path).length > 0) {
    return [`${path}: invalid question response`];
  }

  const answer = (value as { answer: unknown }).answer;
  const options = Array.isArray(t.options)
    ? (t.options as Array<{ key: string }>).map((o) => o.key)
    : [];
  const optionSet = new Set(options);

  let valid: boolean;
  if (t.mode === "multiple") {
    valid =
      Array.isArray(answer) &&
      answer.every((item) => typeof item === "string" && optionSet.has(item));
  } else {
    valid = typeof answer === "string";
    if (valid && options.length > 0) {
      valid = optionSet.has(answer as string);
    }
    if (valid && t.type === "true_false") {
      valid = answer === "true" || answer === "false";
    }
  }
  return valid ? [] : [`${path}: invalid selection`];
}

export function gradeQuizField(
  params: Record<string, unknown>,
  value: unknown,
  key: string,
): QuizGradeResult {
  const t = buildQuizTemplate(params, key);
  if (value !== null && value !== undefined) {
    const errors = validateQuizAnswer(value, params, key);
    requireCond(errors.length === 0, errors.join("; "));
  }
  let answer: unknown =
    value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>).answer
      : null;
  if (answer !== null && answer !== undefined && (t.type === "scale" || t.type === "blank")) {
    answer = { [t.type === "scale" ? "rating" : "value"]: answer };
  }
  return gradeQuizAnswer(t, answer);
}

async function handleGradePreview(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await checkQuizProject(ctx, String(args.project_id));
  try {
    return gradeQuizField(
      (args.params as Record<string, unknown>) ?? {},
      args.value,
      "preview",
    );
  } catch (err) {
    if (err instanceof OperationError) throw err;
    requireCond(false, err instanceof Error ? err.message : String(err));
  }
}

async function handleGradeRecord(
  ctx: OperationContext,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  await checkQuizProject(ctx, String(args.project_id));
  const revision =
    typeof args.revision === "number" ? args.revision : undefined;
  const record = await ctx.host.coreRead.getRecord(
    String(ctx.projectId ?? args.project_id),
    String(args.record_id),
    revision,
  );
  requireCond(record && record.state === "committed", "Select a committed revision.");

  const ir = await ctx.host.coreRead.getProtocol(
    String(ctx.projectId ?? args.project_id),
    String(record.protocol_id),
    String(record.version),
  );
  requireCond(ir && ir.ir_digest === record.ir_digest, "Protocol unavailable or changed.");

  const fields = (ir.fields as { vars?: Array<Record<string, unknown>> } | undefined) ?? {};
  const recordData = (record.data as Record<string, unknown> | undefined) ?? {};
  const scores: QuizGradeResult[] = [];

  for (const field of fields.vars ?? []) {
    const key = String(field.id);
    if (field.type_uri === QUIZ_TYPE_URI) {
      scores.push(
        gradeQuizField(
          (field.params as Record<string, unknown> | undefined) ?? {},
          recordData[key] ?? null,
          key,
        ),
      );
    }
    const columns = (field.columns as Array<Record<string, unknown>> | undefined) ?? [];
    for (const col of columns) {
      if (col.type_uri === QUIZ_TYPE_URI) {
        const rows = Array.isArray(recordData[key])
          ? (recordData[key] as Array<Record<string, unknown>>)
          : [];
        const colId = String(col.id);
        for (const row of rows) {
          scores.push(
            gradeQuizField(
              (col.params as Record<string, unknown> | undefined) ?? {},
              row[colId] ?? null,
              `${key}.${String(row._row_id)}.${colId}`,
            ),
          );
        }
      }
    }
  }

  return {
    record_id: record.record_id,
    revision: record.revision,
    digest: record.digest,
    scores,
    earned: scores.reduce((acc, x) => acc + x.earned_score, 0),
    maximum: scores.reduce((acc, x) => acc + x.max_score, 0),
  };
}

export const PLUGIN_MANIFEST: Record<string, unknown> = officialManifest({
  slug: "quiz",
  name: "Quiz",
  description: "Question entry and deterministic scoring.",
  kind: "hybrid",
  layer: "domain",
  hostCaps: ["org:read", "records:read", "protocols:read"],
  domains: [
    {
      domain_id: "plugin:airalogy.quiz",
      title: "Quiz",
      description: "Question entry and deterministic scoring.",
    },
  ],
  types: [
    {
      type_uri: QUIZ_TYPE_URI,
      type_version: 1,
      title: "Quiz question",
      description: "Use the field label as the question.",
      param_schema: QUIZ_PARAMS_SCHEMA,
      wire_value_schema: QUIZ_WIRE_SCHEMA,
      validator: {
        entrypoint: "@airalogy/plugin-quiz:validateQuizAnswer",
        execution_mode: "in_process_pure",
      },
      serializers: {
        mcp_policy: { readable: true, writable: true, max_inline_bytes: 65_536 },
        tabular_codec: { supported: true, cell_format: "JSON response" },
      },
      widgets: widgetDef("@airalogy/plugin-quiz", { density: "panel" }),
      fallback: { strategy: "json_tree" },
    },
  ],
  utilities: [
    utilitySpec({
      utilityUri: "airalogy.quiz/self-check",
      version: 1,
      title: "SOP Self-Check Card",
      description: "Ephemeral benchtop training & SOP comprehension check without polluting record.data.",
      icon: "help-circle",
      category: "training",
      entryEsm: "@airalogy/plugin-quiz",
      configSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          prompt: { type: "string", maxLength: 500 },
          options: { type: "array", items: { type: "string" } },
          answer: { type: "string", maxLength: 300 },
        },
      },
      pinnable: true,
      multiInstance: false,
      topbarPillCapable: false,
    }),
  ],
  hasCommands: true,
});

export const COMMAND_MANIFEST: Record<string, unknown> = commandsManifest("airalogy.quiz", [
  {
    id: "quiz.preview",
    title: "Check an example answer",
    description: "Check an example answer",
    target_level: "project",
    resource_domain: "plugin:airalogy.quiz",
    kind: "query",
    minimum_access: "read",
    input_schema: strictObj(
      {
        project_id: nonBlankStr(),
        params: QUIZ_PARAMS_SCHEMA,
        value: QUIZ_WIRE_SCHEMA,
      },
      ["project_id", "params", "value"],
    ),
    output_schema: { type: "object" },
    audit: { event_type: "quiz.preview", record_payload_digest: false },
    error_codes: ["insufficient_scope", "invalid_input", "revision_conflict"],
  },
  {
    id: "quiz.grade_record",
    title: "Grade the pinned questions in a committed record",
    description: "Grade the pinned questions in a committed record",
    target_level: "project",
    resource_domain: "plugin:airalogy.quiz",
    kind: "query",
    minimum_access: "read",
    required_domain_reads: ["protocols", "records"],
    input_schema: strictObj(
      {
        project_id: nonBlankStr(),
        record_id: nonBlankStr(),
        revision: { type: "integer", minimum: 1 },
      },
      ["project_id", "record_id"],
    ),
    output_schema: { type: "object" },
    audit: { event_type: "quiz.grade_record", record_payload_digest: false },
    error_codes: ["insufficient_scope", "invalid_input", "revision_conflict"],
  },
]);

const QUIZ_TYPE_DESCRIPTOR: CoreTypeDescriptor = {
  type_uri: QUIZ_TYPE_URI,
  kind: "object",
  tabular_supported: true,
  format_hint: "JSON",
  type_version: 1,
  validator: validateQuizAnswer,
  tabular_encode: (v) => JSON.stringify(v),
  tabular_decode: (raw) => JSON.parse(raw),
  wire_schema: QUIZ_WIRE_SCHEMA,
  param_schema: QUIZ_PARAMS_SCHEMA,
  param_rules: QUIZ_PARAM_RULES,
  validate_params: (params) => {
    buildQuizTemplate(params);
  },
};

export function createPlugin(): PluginDefinition {
  return definePlugin({
    manifest: PLUGIN_MANIFEST,
    commandManifest: COMMAND_MANIFEST,
    typeDescriptors: {
      [QUIZ_TYPE_URI]: QUIZ_TYPE_DESCRIPTOR,
    },
    handlers: {
      "quiz.preview": handleGradePreview,
      "quiz.grade_record": handleGradeRecord,
    },
  });
}

export {
  buildQuizTemplate as template,
  gradeQuizAnswer,
  gradeQuizField as grade,
  gradeScaleQuizLocally,
  isScaleQuizAnswerComplete,
  resolveQuizMaxScore,
  validateQuizAnswer as validate,
  type GradeProvider,
  type QuizGradeResult,
};
