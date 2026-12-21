/**
 * Adapted from Airalogy SDK 0.19.0, airalogy/record/grading.py (Apache-2.0).
 * Deterministic grading engine for single/multiple choice, true/false, blank (normalized & numeric tolerance),
 * scale (sum + bands), and open (keyword rubric & optional external provider).
 */

export const DEFAULT_BLANK_NORMALIZE: readonly string[] = ["trim", "collapse_whitespace"];

export interface GradeProviderRequest {
  quiz: Record<string, unknown>;
  answer: unknown;
  config: Record<string, unknown> | null;
  max_score: number;
}

export type GradeProvider = (
  request: GradeProviderRequest,
) => Record<string, unknown> | null | undefined;

export interface QuizGradeResult extends Record<string, unknown> {
  quiz_id: string;
  earned_score: number;
  max_score: number;
  status: string;
  method: string;
  provider?: string | null;
  review_required?: boolean;
  feedback?: string | null;
  band?: Record<string, unknown> | null;
  blank_results?: Array<Record<string, unknown>>;
  rubric_results?: Array<Record<string, unknown>>;
  confidence?: number | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(Math.max(value, minimum), maximum);
}

function roundScore(value: number): number {
  const rounded = Math.round((value + Number.EPSILON) * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function fullwidthToHalfwidth(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0x3000) {
      out += " ";
    } else if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else {
      out += value[i]!;
    }
  }
  return out;
}

function normalizeText(value: string, rules?: readonly string[] | null): string {
  let normalized = value;
  for (const rule of rules ?? []) {
    if (rule === "trim") {
      normalized = normalized.trim();
    } else if (rule === "lowercase") {
      normalized = normalized.toLowerCase();
    } else if (rule === "collapse_whitespace") {
      normalized = normalized.replace(/\s+/g, " ");
    } else if (rule === "remove_spaces") {
      normalized = normalized.replace(/\s+/g, "");
    } else if (rule === "fullwidth_to_halfwidth") {
      normalized = fullwidthToHalfwidth(normalized);
    }
  }
  return normalized;
}

function parseNumberishValue(value: string, unit?: string | null): number | null {
  let normalized = fullwidthToHalfwidth(value).trim();
  if (!normalized) return null;

  if (unit) {
    const unitRe = new RegExp(`\\s*${escapeRegExp(unit)}\\s*$`, "i");
    normalized = normalized.replace(unitRe, "");
  }

  normalized = normalized.replaceAll(",", "").trim();
  if (!normalized) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function inferStatus(earnedScore: number, maxScore: number): string {
  if (maxScore <= 0) return "ungraded";
  if (earnedScore >= maxScore) return "correct";
  if (earnedScore <= 0) return "incorrect";
  return "partial";
}

function normalizeProviderResult(
  quiz: Record<string, unknown>,
  maxScore: number,
  fallbackMethod: string,
  fallbackProvider: string | null,
  result: unknown,
): QuizGradeResult {
  const quizId = String(quiz.id);
  if (!result) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "needs_review",
      method: fallbackMethod,
      provider: fallbackProvider,
      review_required: true,
      feedback: "A grading provider was requested but no result was returned.",
    };
  }

  if (!isPlainObject(result)) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "needs_review",
      method: fallbackMethod,
      provider: fallbackProvider,
      review_required: true,
      feedback: "A grading provider must return a structured result object.",
    };
  }

  const normalizedMax = isNumber(result.max_score) ? Number(result.max_score) : maxScore;
  const normalizedEarned = clamp(
    isNumber(result.earned_score) ? Number(result.earned_score) : 0.0,
    0.0,
    normalizedMax,
  );
  const normalizedStatus =
    typeof result.status === "string" && result.status
      ? result.status
      : inferStatus(normalizedEarned, normalizedMax);

  return {
    ...result,
    quiz_id: typeof result.quiz_id === "string" && result.quiz_id ? result.quiz_id : quizId,
    earned_score: roundScore(normalizedEarned),
    max_score: roundScore(normalizedMax),
    status: normalizedStatus,
    method: typeof result.method === "string" && result.method ? result.method : fallbackMethod,
    provider:
      typeof result.provider === "string" && result.provider ? result.provider : fallbackProvider,
    review_required: Boolean(
      "review_required" in result ? result.review_required : normalizedStatus === "needs_review",
    ),
  };
}

function getChoiceOptionPoints(config: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!config) return null;
  return isPlainObject(config.option_points) ? config.option_points : null;
}

function getChoiceScoringStrategy(config: Record<string, unknown> | null): string {
  const strategy = config?.strategy;
  if (typeof strategy === "string" && strategy && strategy !== "auto") {
    return strategy;
  }
  return getChoiceOptionPoints(config) ? "option_points" : "exact_match";
}

function normalizeTrueFalseAnswerKey(value: unknown): string | null {
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true" || normalized === "false") {
      return normalized;
    }
  }
  return null;
}

function optionTemplateHasFollowups(quizTemplate: Record<string, unknown>): boolean {
  const options = quizTemplate.options;
  if (!Array.isArray(options)) return false;
  return options.some(
    (opt) => isPlainObject(opt) && Array.isArray(opt.followups) && opt.followups.length > 0,
  );
}

function getOptionSelectedAnswer(quizTemplate: Record<string, unknown>, answer: unknown): unknown {
  if (optionTemplateHasFollowups(quizTemplate) && isPlainObject(answer)) {
    return answer.selected;
  }
  return answer;
}

function getScaleScoringStrategy(config: Record<string, unknown> | null): string {
  const strategy = config?.strategy;
  if (typeof strategy === "string" && strategy && strategy !== "auto") {
    return strategy;
  }
  return "sum";
}

function requestProviderGrade(
  quiz: Record<string, unknown>,
  answer: unknown,
  config: Record<string, unknown> | null,
  maxScore: number,
  fallbackMethod: string,
  gradingProvider?: GradeProvider | null,
): QuizGradeResult {
  const providerName =
    config && typeof config.provider === "string" ? config.provider : null;
  if (!gradingProvider) {
    return {
      quiz_id: String(quiz.id),
      earned_score: 0.0,
      max_score: maxScore,
      status: "needs_review",
      method: fallbackMethod,
      provider: providerName,
      review_required: true,
      feedback: "This quiz requires an external grading provider.",
    };
  }

  const providerResult = gradingProvider({
    quiz,
    answer,
    config,
    max_score: maxScore,
  });
  return normalizeProviderResult(
    quiz,
    maxScore,
    fallbackMethod,
    providerName,
    providerResult,
  );
}

export function resolveQuizMaxScore(quizTemplate: Record<string, unknown>): number {
  const score = quizTemplate.score;
  if (isNumber(score) && score >= 0) {
    return roundScore(score);
  }

  const quizType = quizTemplate.type;
  if (quizType === "choice" || quizType === "true_false") {
    const grading = isPlainObject(quizTemplate.grading) ? quizTemplate.grading : null;
    const optionPoints = getChoiceOptionPoints(grading);
    const options = quizTemplate.options;
    if (optionPoints && Array.isArray(options) && options.length > 0) {
      const values: number[] = [];
      for (const option of options) {
        if (isPlainObject(option)) {
          const optionKey = option.key;
          if (typeof optionKey === "string" && isNumber(optionPoints[optionKey])) {
            values.push(Number(optionPoints[optionKey]));
          } else {
            values.push(0.0);
          }
        }
      }
      if (quizType === "true_false" || quizTemplate.mode === "single") {
        return roundScore(Math.max(0.0, ...values));
      }
      const posSum = values.reduce((acc, v) => (v > 0 ? acc + v : acc), 0.0);
      return roundScore(Math.max(posSum, 0.0));
    }
  }

  if (quizType === "blank") {
    const blanks = quizTemplate.blanks;
    if (Array.isArray(blanks) && blanks.length > 0) {
      return blanks.length;
    }
  }

  if (quizType === "scale") {
    const items = quizTemplate.items;
    const options = quizTemplate.options;
    if (Array.isArray(items) && items.length > 0 && Array.isArray(options) && options.length > 0) {
      let maxPerItem = 0.0;
      for (const opt of options) {
        if (isPlainObject(opt) && isNumber(opt.points)) {
          if (opt.points > maxPerItem) maxPerItem = opt.points;
        }
      }
      return roundScore(maxPerItem * items.length);
    }
  }

  if (quizType === "open") {
    const grading = isPlainObject(quizTemplate.grading) ? quizTemplate.grading : null;
    const rubricItems = grading?.rubric_items;
    if (Array.isArray(rubricItems) && rubricItems.length > 0) {
      let total = 0.0;
      for (const item of rubricItems) {
        if (isPlainObject(item) && isNumber(item.points)) {
          total += item.points;
        }
      }
      if (total > 0) {
        return roundScore(total);
      }
    }
  }

  return 1.0;
}

function isUnansweredQuizAnswer(quizTemplate: Record<string, unknown>, answer: unknown): boolean {
  if (answer === null || answer === undefined) return true;

  const quizType = quizTemplate.type;
  if (quizType === "choice") {
    const selected = getOptionSelectedAnswer(quizTemplate, answer);
    if (quizTemplate.mode === "single") {
      return typeof selected === "string" && !selected.trim();
    }
    if (quizTemplate.mode === "multiple") {
      return (
        Array.isArray(selected) &&
        !selected.some((item) => typeof item === "string" && Boolean(item.trim()))
      );
    }
    return false;
  }

  if (quizType === "true_false") {
    return typeof answer === "string" && !answer.trim();
  }

  if (quizType === "blank") {
    if (!isPlainObject(answer)) return false;
    return Object.values(answer).every((v) => typeof v !== "string" || !v.trim());
  }

  if (quizType === "scale") {
    if (!isPlainObject(answer)) return false;
    const stringValues = Object.values(answer).filter((v): v is string => typeof v === "string");
    return stringValues.length === 0 || stringValues.every((v) => !v.trim());
  }

  if (quizType === "open") {
    return typeof answer === "string" && !answer.trim();
  }

  return false;
}

function asScaleAnswerMap(answer: unknown): Record<string, string> | null {
  if (!isPlainObject(answer)) return null;
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(answer)) {
    if (typeof value === "string") {
      normalized[key] = value;
    }
  }
  return normalized;
}

export function isScaleQuizAnswerComplete(
  quizTemplate: Record<string, unknown>,
  answer: unknown,
): boolean {
  const items = quizTemplate.items;
  if (quizTemplate.type !== "scale" || !Array.isArray(items) || items.length === 0) {
    return false;
  }
  const answerMap = asScaleAnswerMap(answer);
  if (answerMap === null) return false;

  for (const item of items) {
    if (!isPlainObject(item)) return false;
    const itemKey = item.key;
    if (typeof itemKey !== "string" || !(answerMap[itemKey] ?? "").trim()) {
      return false;
    }
  }
  return true;
}

function resolveScaleBand(
  score: number,
  config: Record<string, unknown> | null,
): Record<string, unknown> | null {
  const bands = config?.bands;
  if (!Array.isArray(bands)) return null;
  for (const band of bands) {
    if (!isPlainObject(band)) continue;
    const minVal = band.min;
    const maxVal = band.max;
    if (isNumber(minVal) && isNumber(maxVal) && minVal <= score && score <= maxVal) {
      return { ...band };
    }
  }
  return null;
}

export function gradeScaleQuizLocally(
  quizTemplate: Record<string, unknown>,
  answer: unknown,
): QuizGradeResult {
  const quizId = String(quizTemplate.id);
  const maxScore = resolveQuizMaxScore(quizTemplate);

  if (quizTemplate.type !== "scale") {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "error",
      method: "invalid_answer",
      feedback: "Local scale grading expects a scale quiz definition.",
    };
  }

  const items = quizTemplate.items;
  if (!Array.isArray(items) || items.length === 0) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "ungraded",
      method: "manual",
      feedback: "This scale does not define any items.",
    };
  }

  const options = quizTemplate.options;
  if (!Array.isArray(options) || options.length === 0) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "ungraded",
      method: "manual",
      feedback: "This scale does not define any answer options.",
    };
  }

  const answerMap = asScaleAnswerMap(answer);
  if (answerMap === null) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "error",
      method: "invalid_answer",
      feedback: "Scale grading expects a dict keyed by item key.",
    };
  }

  const optionPoints = new Map<string, number>();
  for (const option of options) {
    if (isPlainObject(option) && typeof option.key === "string") {
      optionPoints.set(option.key, isNumber(option.points) ? option.points : 0.0);
    }
  }

  const missingItems: string[] = [];
  for (const item of items) {
    if (!isPlainObject(item) || typeof item.key !== "string") continue;
    if (!(answerMap[item.key] ?? "").trim()) {
      missingItems.push(item.key);
    }
  }

  if (missingItems.length > 0) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "ungraded",
      method: "scale_sum",
      feedback: `This scale is incomplete (${items.length - missingItems.length} / ${items.length} item(s) answered).`,
    };
  }

  for (const item of items) {
    if (!isPlainObject(item) || typeof item.key !== "string") continue;
    const selectedKey = answerMap[item.key]!;
    if (!optionPoints.has(selectedKey)) {
      return {
        quiz_id: quizId,
        earned_score: 0.0,
        max_score: maxScore,
        status: "error",
        method: "invalid_answer",
        feedback: `Scale answer for ${quizId}.${item.key} must be one option key.`,
      };
    }
  }

  const grading = isPlainObject(quizTemplate.grading) ? quizTemplate.grading : {};
  const strategy = getScaleScoringStrategy(grading);
  if (strategy !== "sum") {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "error",
      method: "invalid_answer",
      feedback: `Unsupported scale grading strategy: ${strategy}.`,
    };
  }

  let total = 0.0;
  for (const item of items) {
    if (isPlainObject(item) && typeof item.key === "string") {
      total += optionPoints.get(answerMap[item.key]!) ?? 0.0;
    }
  }
  const earnedScore = roundScore(total);
  const band = resolveScaleBand(earnedScore, grading);
  return {
    quiz_id: quizId,
    earned_score: earnedScore,
    max_score: maxScore,
    status: "scored",
    method: "scale_sum",
    band,
  };
}

function gradeChoiceQuiz(
  quizTemplate: Record<string, unknown>,
  answer: unknown,
  maxScore: number,
): QuizGradeResult {
  const quizId = String(quizTemplate.id);
  const config = isPlainObject(quizTemplate.grading) ? quizTemplate.grading : {};
  const strategy = getChoiceScoringStrategy(config);
  const optionPoints = getChoiceOptionPoints(config);
  const selectedAnswer = getOptionSelectedAnswer(quizTemplate, answer);

  if (quizTemplate.mode === "single") {
    if (typeof selectedAnswer !== "string") {
      return {
        quiz_id: quizId,
        earned_score: 0.0,
        max_score: maxScore,
        status: "error",
        method: "invalid_answer",
        feedback: "Choice(single) grading expects a string option key.",
      };
    }

    if (strategy === "option_points") {
      const rawScore =
        optionPoints && isNumber(optionPoints[selectedAnswer])
          ? Number(optionPoints[selectedAnswer])
          : 0.0;
      const earnedScore = roundScore(clamp(rawScore, 0.0, maxScore));
      return {
        quiz_id: quizId,
        earned_score: earnedScore,
        max_score: maxScore,
        status: inferStatus(earnedScore, maxScore),
        method: "option_points",
      };
    }

    const officialAnswer = quizTemplate.answer;
    if (officialAnswer === undefined || officialAnswer === null) {
      return {
        quiz_id: quizId,
        earned_score: 0.0,
        max_score: maxScore,
        status: "ungraded",
        method: "manual",
        feedback: "This choice quiz does not define an answer key.",
      };
    }

    const correct = typeof officialAnswer === "string" && selectedAnswer === officialAnswer;
    return {
      quiz_id: quizId,
      earned_score: correct ? maxScore : 0.0,
      max_score: maxScore,
      status: correct ? "correct" : "incorrect",
      method: "exact_match",
    };
  }

  if (!Array.isArray(selectedAnswer)) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "error",
      method: "invalid_answer",
      feedback: "Choice(multiple) grading expects a list of option keys.",
    };
  }

  const selected = new Set<string>(
    selectedAnswer.filter((item): item is string => typeof item === "string"),
  );

  if (strategy === "option_points") {
    let rawScore = 0.0;
    for (const item of selected) {
      if (optionPoints && isNumber(optionPoints[item])) {
        rawScore += Number(optionPoints[item]);
      }
    }
    const earnedScore = roundScore(clamp(rawScore, 0.0, maxScore));
    return {
      quiz_id: quizId,
      earned_score: earnedScore,
      max_score: maxScore,
      status: inferStatus(earnedScore, maxScore),
      method: "option_points",
      feedback:
        rawScore !== earnedScore
          ? `Selected option scores totaled ${roundScore(rawScore)} before score limits were applied.`
          : null,
    };
  }

  const officialAnswer = quizTemplate.answer;
  if (officialAnswer === undefined || officialAnswer === null) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "ungraded",
      method: "manual",
      feedback: "This choice quiz does not define an answer key.",
    };
  }

  const expected = new Set<string>(
    Array.isArray(officialAnswer)
      ? officialAnswer.filter((item): item is string => typeof item === "string")
      : [],
  );

  if (strategy === "partial_credit") {
    let correctSelections = 0;
    let wrongSelections = 0;
    for (const item of selected) {
      if (expected.has(item)) correctSelections += 1;
      else wrongSelections += 1;
    }
    const denominator = expected.size || 1;
    const rawFraction = (correctSelections - wrongSelections) / denominator;
    const earnedScore = roundScore(clamp(rawFraction, 0.0, 1.0) * maxScore);
    return {
      quiz_id: quizId,
      earned_score: earnedScore,
      max_score: maxScore,
      status: inferStatus(earnedScore, maxScore),
      method: "partial_credit",
      feedback:
        earnedScore > 0 && earnedScore < maxScore
          ? `Matched ${correctSelections} correct option(s) with ${wrongSelections} wrong selection(s).`
          : null,
    };
  }

  let exactMatch = selected.size === expected.size;
  if (exactMatch) {
    for (const item of expected) {
      if (!selected.has(item)) {
        exactMatch = false;
        break;
      }
    }
  }
  return {
    quiz_id: quizId,
    earned_score: exactMatch ? maxScore : 0.0,
    max_score: maxScore,
    status: exactMatch ? "correct" : "incorrect",
    method: "exact_match",
  };
}

function gradeTrueFalseQuiz(
  quizTemplate: Record<string, unknown>,
  answer: unknown,
  maxScore: number,
): QuizGradeResult {
  const quizId = String(quizTemplate.id);
  const config = isPlainObject(quizTemplate.grading) ? quizTemplate.grading : {};
  const strategy = getChoiceScoringStrategy(config);
  if (strategy !== "exact_match" && strategy !== "option_points") {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "error",
      method: "invalid_answer",
      feedback: `Unsupported true_false grading strategy: ${strategy}.`,
    };
  }

  const selectedKey = normalizeTrueFalseAnswerKey(
    getOptionSelectedAnswer(quizTemplate, answer),
  );
  if (selectedKey === null) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "error",
      method: "invalid_answer",
      feedback:
        "True/false grading expects a boolean, true/false string, or structured answer with selected.",
    };
  }

  const optionPoints = getChoiceOptionPoints(config);
  if (strategy === "option_points") {
    const rawScore =
      optionPoints && isNumber(optionPoints[selectedKey])
        ? Number(optionPoints[selectedKey])
        : 0.0;
    const earnedScore = roundScore(clamp(rawScore, 0.0, maxScore));
    return {
      quiz_id: quizId,
      earned_score: earnedScore,
      max_score: maxScore,
      status: inferStatus(earnedScore, maxScore),
      method: "option_points",
    };
  }

  const officialAnswer = quizTemplate.answer;
  if (officialAnswer === undefined || officialAnswer === null) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "ungraded",
      method: "manual",
      feedback: "This true_false quiz does not define an answer key.",
    };
  }

  const expectedKey = normalizeTrueFalseAnswerKey(officialAnswer);
  if (expectedKey === null) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "error",
      method: "invalid_answer",
      feedback: "True/false answer key must be a boolean or true/false string.",
    };
  }

  const correct = selectedKey === expectedKey;
  return {
    quiz_id: quizId,
    earned_score: correct ? maxScore : 0.0,
    max_score: maxScore,
    status: correct ? "correct" : "incorrect",
    method: "exact_match",
  };
}

interface NormalizedBlankRule {
  key: string;
  normalize: readonly string[];
  accepted_answers: unknown[];
  numeric: Record<string, unknown> | null;
}

function normalizeBlankRule(
  blank: Record<string, unknown>,
  configRule: Record<string, unknown> | undefined,
): NormalizedBlankRule {
  const normalizeRules = configRule?.normalize;
  const acceptedAnswers = configRule?.accepted_answers;
  return {
    key: String(blank.key),
    normalize:
      Array.isArray(normalizeRules) && normalizeRules.length > 0
        ? (normalizeRules as string[])
        : DEFAULT_BLANK_NORMALIZE,
    accepted_answers:
      Array.isArray(acceptedAnswers) && acceptedAnswers.length > 0
        ? acceptedAnswers
        : [blank.answer],
    numeric: isPlainObject(configRule?.numeric) ? configRule.numeric : null,
  };
}

function matchBlankValue(
  value: string,
  rule: NormalizedBlankRule,
): { matched: boolean; method: string; matched_value?: string } {
  if (rule.numeric) {
    const unit = typeof rule.numeric.unit === "string" ? rule.numeric.unit : null;
    const parsedValue = parseNumberishValue(value, unit);
    const tolerance = isNumber(rule.numeric.tolerance) ? rule.numeric.tolerance : 0.0;
    const target = Number(rule.numeric.target);
    if (parsedValue !== null && Math.abs(parsedValue - target) <= tolerance) {
      return {
        matched: true,
        method: "numeric_tolerance",
        matched_value: String(rule.numeric.target),
      };
    }
  }

  const normalizeRules =
    rule.normalize.length > 0 ? rule.normalize : DEFAULT_BLANK_NORMALIZE;
  const normalizedValue = normalizeText(value, normalizeRules);
  for (const candidate of rule.accepted_answers) {
    if (
      typeof candidate === "string" &&
      normalizedValue === normalizeText(candidate, normalizeRules)
    ) {
      return {
        matched: true,
        method: "normalized_match",
        matched_value: candidate,
      };
    }
  }
  return { matched: false, method: "normalized_match" };
}

function gradeBlankQuizDeterministic(
  quizTemplate: Record<string, unknown>,
  answer: unknown,
  maxScore: number,
): QuizGradeResult {
  const quizId = String(quizTemplate.id);
  const blanks = quizTemplate.blanks;
  if (!Array.isArray(blanks) || blanks.length === 0) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "ungraded",
      method: "manual",
      feedback: "This blank quiz does not define blank answers.",
    };
  }

  if (!isPlainObject(answer)) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "error",
      method: "invalid_answer",
      feedback: "Blank grading expects a dict keyed by blank key.",
    };
  }

  const grading = isPlainObject(quizTemplate.grading) ? quizTemplate.grading : {};
  const configRules = Array.isArray(grading.blanks) ? grading.blanks : [];
  const ruleMap = new Map<string, Record<string, unknown>>();
  for (const rule of configRules) {
    if (isPlainObject(rule) && typeof rule.key === "string") {
      ruleMap.set(rule.key, rule);
    }
  }

  const scorePerBlank = maxScore / blanks.length;
  const blankResults: Array<Record<string, unknown>> = [];
  let earnedScore = 0.0;

  for (const blank of blanks) {
    if (!isPlainObject(blank) || typeof blank.key !== "string") continue;
    const rawValue = answer[blank.key];
    const value = typeof rawValue === "string" ? rawValue : "";
    const rule = normalizeBlankRule(blank, ruleMap.get(blank.key));
    const matched = matchBlankValue(value, rule);
    const blankScore = matched.matched ? scorePerBlank : 0.0;
    earnedScore += blankScore;
    blankResults.push({
      key: blank.key,
      earned_score: roundScore(blankScore),
      max_score: roundScore(scorePerBlank),
      status: matched.matched ? "correct" : "incorrect",
      method: matched.method,
      matched_value: matched.matched ? (matched.matched_value ?? null) : null,
      feedback: matched.matched ? null : "Answer did not match the accepted responses.",
    });
  }

  const normalizedEarned = roundScore(earnedScore);
  const correctCount = blankResults.filter((item) => item.status === "correct").length;
  const method = blankResults.some((item) => item.method === "numeric_tolerance")
    ? "numeric_tolerance"
    : "normalized_match";

  return {
    quiz_id: quizId,
    earned_score: normalizedEarned,
    max_score: maxScore,
    status: inferStatus(normalizedEarned, maxScore),
    method,
    blank_results: blankResults,
    feedback:
      correctCount === blanks.length
        ? null
        : `${correctCount} / ${blanks.length} blank(s) matched.`,
  };
}

function findKeywordEvidence(answer: string, keywords: string[]): string | null {
  const lowered = normalizeText(answer, [
    "fullwidth_to_halfwidth",
    "lowercase",
    "collapse_whitespace",
  ]);
  for (const keyword of keywords) {
    const normalizedKeyword = normalizeText(keyword, [
      "fullwidth_to_halfwidth",
      "lowercase",
      "collapse_whitespace",
    ]);
    if (!normalizedKeyword) continue;
    const index = lowered.indexOf(normalizedKeyword);
    if (index >= 0) {
      return answer.slice(index, Math.min(answer.length, index + keyword.length + 24)).trim();
    }
  }
  return null;
}

function gradeOpenQuizKeywordRubric(
  quizTemplate: Record<string, unknown>,
  answer: unknown,
  maxScore: number,
): QuizGradeResult {
  const quizId = String(quizTemplate.id);
  if (typeof answer !== "string") {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "error",
      method: "invalid_answer",
      feedback: "Open-question grading expects a string answer.",
    };
  }

  const grading = isPlainObject(quizTemplate.grading) ? quizTemplate.grading : {};
  const rubricItems = grading.rubric_items;
  if (!Array.isArray(rubricItems) || rubricItems.length === 0) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "needs_review",
      method: "manual",
      review_required: true,
      feedback: "Keyword rubric grading requires grading.rubric_items.",
    };
  }

  const rubricResults: Array<Record<string, unknown>> = [];
  let earnedScore = 0.0;
  let matchedCount = 0;

  for (const item of rubricItems) {
    if (!isPlainObject(item)) continue;
    const rawKeywords = Array.isArray(item.keywords) ? item.keywords : [];
    const keywords = rawKeywords.filter(
      (kw): kw is string => typeof kw === "string" && Boolean(kw.trim()),
    );
    const evidence = keywords.length > 0 ? findKeywordEvidence(answer, keywords) : null;
    const matched = Boolean(evidence);
    const points = isNumber(item.points) ? item.points : 0.0;
    if (matched) {
      earnedScore += points;
      matchedCount += 1;
    }
    rubricResults.push({
      id: item.id,
      earned_score: matched ? points : 0.0,
      max_score: points,
      matched,
      evidence,
      feedback: matched ? null : (item.desc ?? null),
    });
  }

  const normalizedEarned = roundScore(clamp(earnedScore, 0.0, maxScore));
  const confidence = rubricItems.length > 0 ? matchedCount / rubricItems.length : null;
  const reviewRequired =
    isNumber(grading.require_review_below) &&
    confidence !== null &&
    confidence < grading.require_review_below;

  const missingIds: string[] = [];
  for (const item of rubricItems) {
    if (!isPlainObject(item)) continue;
    const matchedResult = rubricResults.find(
      (res) => res.id === item.id && Boolean(res.matched),
    );
    if (!matchedResult) {
      missingIds.push(String(item.id));
    }
  }

  return {
    quiz_id: quizId,
    earned_score: normalizedEarned,
    max_score: maxScore,
    status: inferStatus(normalizedEarned, maxScore),
    method: "keyword_rubric",
    rubric_results: rubricResults,
    confidence,
    review_required: reviewRequired,
    feedback:
      missingIds.length === 0 ? null : `Missing rubric items: ${missingIds.join(", ")}.`,
  };
}

export function gradeQuizAnswer(
  quizTemplate: Record<string, unknown>,
  answer: unknown,
  gradingProvider?: GradeProvider | null,
): QuizGradeResult {
  const quizId = String(quizTemplate.id);
  const maxScore = resolveQuizMaxScore(quizTemplate);
  const quizType = quizTemplate.type;

  if (isUnansweredQuizAnswer(quizTemplate, answer)) {
    return {
      quiz_id: quizId,
      earned_score: 0.0,
      max_score: maxScore,
      status: "ungraded",
      method: "manual",
    };
  }

  if (quizType === "choice") {
    return gradeChoiceQuiz(quizTemplate, answer, maxScore);
  }

  if (quizType === "true_false") {
    return gradeTrueFalseQuiz(quizTemplate, answer, maxScore);
  }

  if (quizType === "blank") {
    const grading = isPlainObject(quizTemplate.grading) ? quizTemplate.grading : {};
    if (grading.strategy === "llm") {
      return requestProviderGrade(
        quizTemplate,
        answer,
        grading,
        maxScore,
        "llm",
        gradingProvider,
      );
    }
    return gradeBlankQuizDeterministic(quizTemplate, answer, maxScore);
  }

  if (quizType === "scale") {
    return gradeScaleQuizLocally(quizTemplate, answer);
  }

  const grading = isPlainObject(quizTemplate.grading) ? quizTemplate.grading : {};
  const strategy = typeof grading.strategy === "string" ? grading.strategy : "manual";
  if (strategy === "keyword_rubric") {
    return gradeOpenQuizKeywordRubric(quizTemplate, answer, maxScore);
  }
  if (strategy === "llm" || strategy === "llm_rubric") {
    return requestProviderGrade(
      quizTemplate,
      answer,
      grading,
      maxScore,
      "llm",
      gradingProvider,
    );
  }
  return {
    quiz_id: quizId,
    earned_score: 0.0,
    max_score: maxScore,
    status: "needs_review",
    method: "manual",
    review_required: true,
    feedback: "This open question requires manual or provider-based grading.",
  };
}
