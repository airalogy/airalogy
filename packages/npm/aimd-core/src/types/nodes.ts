import type { PhrasingContent } from "mdast"
import type { AimdQuizGradingConfig } from "./grading"

/**
 * Core AIMD Node Types
 * 
 * These types represent the parsed AIMD syntax nodes.
 * Business-specific types should remain in the application layer.
 */

/**
 * AIMD field types
 */
export type AimdFieldType =
  | "var"
  | "var_table"
  | "quiz"
  | "step"
  | "check"
  | "task"
  | "ref_step"
  | "ref_var"
  | "ref_fig"
  | "ref_media"
  | "cite"
  | "fig"
  | "media"
  | "refs"

/**
 * AIMD scopes
 */
export type AimdScope =
  | "var"
  | "var_table"
  | "quiz"
  | "step"
  | "check"
  | "task"
  | "ref_step"
  | "ref_var"
  | "ref_fig"
  | "ref_media"
  | "cite"
  | "fig"
  | "media"
  | "refs"

/**
 * AIMD quiz metadata
 */
export type AimdQuizType = "choice" | "true_false" | "blank" | "open" | "scale"
export type AimdQuizMode = "single" | "multiple"
export type AimdStepTimerMode = "elapsed" | "countdown" | "both"
export type AimdScaleDisplay = "matrix" | "list"
export type AimdQuizFollowupType = "str" | "int" | "float" | "bool"

export type AimdCriticMarkupKind =
  | "addition"
  | "deletion"
  | "substitution"
  | "comment"
  | "highlight"

export type AimdCriticMarkupNodeType =
  | "criticAddition"
  | "criticDeletion"
  | "criticSubstitution"
  | "criticComment"
  | "criticHighlight"

export type AimdCriticMarkupChild = PhrasingContent | AimdCriticMarkupNode

export interface AimdCriticMarkupBaseNode {
  type: Exclude<AimdCriticMarkupNodeType, "criticSubstitution">
  kind: Exclude<AimdCriticMarkupKind, "substitution">
  raw: string
  value: string
  children: AimdCriticMarkupChild[]
}

export interface AimdCriticAdditionNode extends AimdCriticMarkupBaseNode {
  type: "criticAddition"
  kind: "addition"
}

export interface AimdCriticDeletionNode extends AimdCriticMarkupBaseNode {
  type: "criticDeletion"
  kind: "deletion"
}

export interface AimdCriticCommentNode extends AimdCriticMarkupBaseNode {
  type: "criticComment"
  kind: "comment"
}

export interface AimdCriticHighlightNode extends AimdCriticMarkupBaseNode {
  type: "criticHighlight"
  kind: "highlight"
}

export interface AimdCriticSubstitutionNode {
  type: "criticSubstitution"
  kind: "substitution"
  raw: string
  value: string
  oldValue: string
  newValue: string
  oldChildren: AimdCriticMarkupChild[]
  newChildren: AimdCriticMarkupChild[]
}

export type AimdCriticMarkupNode =
  | AimdCriticAdditionNode
  | AimdCriticDeletionNode
  | AimdCriticSubstitutionNode
  | AimdCriticCommentNode
  | AimdCriticHighlightNode

export interface AimdQuizFollowupField {
  key: string
  type: AimdQuizFollowupType
  required: boolean
  title?: string
  description?: string
  unit?: string
  default?: string | number | boolean
}

export interface AimdQuizOption {
  key: string
  text: string
  explanation?: string
  points?: number
  followups?: AimdQuizFollowupField[]
}

export interface AimdQuizBlank {
  key: string
  answer: string
}

export interface AimdQuizScaleItem {
  key: string
  stem: string
  description?: string
}

/**
 * Quiz preview visibility control
 */
export interface QuizPreviewOptions {
  /** Whether to reveal standard answers in preview (choice answer / blank answers) */
  showAnswers?: boolean
  /** Whether to reveal rubric in preview (open questions) */
  showRubric?: boolean
}

/**
 * AIMD variable definition
 */
export interface AimdVarDefinition {
  id: string
  type?: string
  default?: unknown
  /** Original AIMD default literal, preserved for UI display when lexical form matters. */
  defaultRaw?: string
  /** Enumerated values parsed from Literal[...] or enum=[...] metadata. */
  enum?: unknown[]
  required?: boolean
  subvars?: Record<string, AimdVarDefinition>
  /** Additional kwargs like pattern, title, description, examples, etc. */
  kwargs?: Record<string, unknown>
  /** Validation warnings (e.g. type/default mismatch). Non-breaking. */
  warnings?: string[]
}

/**
 * AIMD node base type
 */
export interface BaseNode {
  type: "aimd"
  fieldType: AimdFieldType
  /** Canonical stable identifier used in AIMD source and references. */
  id: string
  scope: AimdScope
  raw: string
}

/**
 * AIMD variable node
 */
export interface AimdVarNode extends BaseNode {
  fieldType: "var"
  definition?: AimdVarDefinition
}

/**
 * AIMD table variable node
 */
export interface AimdVarTableNode extends BaseNode {
  fieldType: "var_table"
  columns: string[]
  definition?: AimdVarDefinition
}

/**
 * AIMD quiz node (from ```quiz code blocks)
 */
export interface AimdQuizNode extends BaseNode {
  fieldType: "quiz"
  quizType: AimdQuizType
  stem: string
  score?: number
  title?: string
  description?: string
  mode?: AimdQuizMode
  display?: AimdScaleDisplay
  options?: AimdQuizOption[]
  answer?: string | string[] | boolean
  blanks?: AimdQuizBlank[]
  items?: AimdQuizScaleItem[]
  rubric?: string
  grading?: AimdQuizGradingConfig
  default?: unknown
  extra?: Record<string, unknown>
}

/**
 * Indent node (for step hierarchy)
 */
export interface IndentNode {
  parent?: IndentNode
  sequence: number
  level: number
}

/**
 * AIMD step node with hierarchy information
 */
export interface AimdStepNode extends BaseNode {
  fieldType: "step"
  /** Step level (1-3 per AIMD spec) */
  level: number
  /** Step sequence within its level (0-based) */
  sequence: number
  /** Final display indent (e.g., "1.2.3") */
  step: string
  /** Parent step id (if any) */
  parent_id?: string
  /** Previous sibling step id (if any) */
  prev_id?: string
  /** Next sibling step id (if any) */
  next_id?: string
  /** Whether this step has children */
  has_children?: boolean
  /** Whether this step has a checkbox (check=True in AIMD) */
  check?: boolean
  /** Explicit title declared in AIMD step kwargs. */
  title?: string
  /** Optional subtitle declared in AIMD step kwargs. */
  subtitle?: string
  /** Message to display when step is checked */
  checked_message?: string
  /** Expected duration for the step in milliseconds. */
  estimated_duration_ms?: number
  /** Timer display mode for recorder UIs. */
  timer_mode?: AimdStepTimerMode
  /** Whether this step should be treated as a result/output step. */
  result?: boolean
  /** Preserved step kwargs for host-side render adapters. */
  props?: Record<string, unknown>
  /** Parent node reference (for hierarchy) */
  parent?: IndentNode
}

/**
 * AIMD checkpoint node
 */
export interface AimdTaskNode extends BaseNode {
  fieldType: "task"
  scope: "task"
  title?: string
  role?: string
}

export interface AimdCheckNode extends BaseNode {
  fieldType: "check"
  /** Optional human-readable title; never changes the record key. */
  title?: string
  /** Display label for the checkpoint */
  label?: string
  /** Message to display when checkpoint is checked */
  checked_message?: string
}

/**
 * AIMD reference node
 */
export interface AimdRefNode extends BaseNode {
  fieldType: "ref_step" | "ref_var" | "ref_fig" | "ref_media"
  refTarget: string
}

/**
 * AIMD citation node
 */
export interface AimdCiteNode extends BaseNode {
  fieldType: "cite"
  /** Citation references (comma-separated in source) */
  refs: string[]
}

/**
 * AIMD figure node
 */
export interface AimdFigNode extends BaseNode {
  fieldType: "fig"
  /** Figure ID (used for references) */
  id: string
  /** Image source (local path, URL, or Airalogy file ID) */
  src: string
  /** Figure title (optional but recommended) */
  title?: string
  /** Figure legend/caption (optional but recommended) */
  legend?: string
  /** Figure sequence number (auto-generated) */
  sequence?: number
}

/**
 * AIMD media node
 */
export interface AimdMediaNode extends BaseNode {
  fieldType: "media"
  /** Media ID (used for references) */
  id: string
  /** Media kind. Standard values are video, audio, and file. Static images use `fig`. */
  kind: "video" | "audio" | "file" | string
  /** Media source (local path, URL, or external provider URL) */
  src: string
  /** MIME type, when known */
  mime?: string
  /** External provider name, such as youtube or bilibili */
  provider?: string
  /** Poster image source for video media */
  poster?: string
  /** Media title */
  title?: string
  /** Media legend/caption */
  legend?: string
  /** Media sequence number (auto-generated) */
  sequence?: number
}

/**
 * Reference entry parsed from a fenced `refs` BibTeX block.
 */
export interface AimdReferenceEntry {
  /** Citation key used by `{{cite|...}}` */
  id: string
  /** BibTeX entry type, such as article, book, inproceedings, misc. */
  entry_type: string
  /** Raw BibTeX entry. */
  raw: string
  /** Full normalized BibTeX fields keyed by lower-case field name. */
  fields: Record<string, string>
  /** Common display fields normalized from `fields`. */
  title?: string
  author?: string
  year?: string
  journal?: string
  booktitle?: string
  publisher?: string
  doi?: string
  url?: string
}

/**
 * AIMD references node (from ```refs code blocks).
 */
export interface AimdRefsNode extends BaseNode {
  fieldType: "refs"
  entries: AimdReferenceEntry[]
}

/**
 * Union type of all AIMD nodes
 */
export type AimdNode = 
  | AimdVarNode 
  | AimdVarTableNode 
  | AimdQuizNode
  | AimdStepNode 
  | AimdTaskNode
  | AimdCheckNode 
  | AimdRefNode 
  | AimdCiteNode 
  | AimdFigNode
  | AimdMediaNode
  | AimdRefsNode

/**
 * Processor options
 */
export interface ProcessorOptions {
  mode?: "preview" | "edit" | "report"
  gfm?: boolean
  math?: boolean
  sanitize?: boolean
  /** Enable single line break to <br> conversion (default: true for AIMD) */
  breaks?: boolean
  /** Quiz preview visibility policy */
  quizPreview?: QuizPreviewOptions
}

/**
 * Render context
 */
export interface RenderContext {
  mode: "preview" | "edit" | "report"
  value?: Record<string, Record<string, unknown>>
  readonly?: boolean
  /** Quiz preview visibility policy */
  quizPreview?: QuizPreviewOptions
}

/**
 * Render modes
 */
export type RenderMode = "preview" | "edit" | "report"

/**
 * Render node
 */
export interface RenderNode {
  type: string
  [key: string]: unknown
}

/**
 * Token render rule (for compatibility)
 */
export type TokenRenderRule = (node: AimdNode, ctx: RenderContext) => unknown

// Note: The following types are re-exported for compatibility
// but their actual implementations remain in the application layer
export type {
  ExtractedAimdFields,
  AimdVarTableField,
  AimdVarField,
  AimdStepField,
  AimdCheckField,
  AimdRefField,
  AimdFigField,
  AimdMediaField,
} from './aimd'
