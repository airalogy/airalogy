/**
 * Living Scientific Calendar & Longitudinal Cohort Timeline UI (`dom-mount-v1`, Shadow DOM).
 *
 * Conforms strictly to Airalogy `design.md` (Braun/Vignelli Unigrid & Instrument Control Plane):
 * - Canonical `CONTROL_PLANE_CSS` classes (`cp-shell`, `cp-subtitle`, `cp-metric-label`, `cp-btn primary`).
 * - View-specific layouts tailored to each temporal scale (no one-size-fits-all squeezing):
 *   - `Day`: split 24h vertical chronograph (`HH:MM:SS`) + docked Day Inspector + adjacent-event jumps.
 *   - `Week`: full-width 7-column 24h proportional time-grid with stacked simultaneous groups + bottom strip.
 *   - `Month`: full-width 7-column grid with stage-disambiguated chips + bottom strip.
 *   - `Year`: split 12-month heatmap atlas + docked Day Inspector.
 *   - `Timeline`: full-width proportional swimlane axis (`Fit | Year | Month | Week | Day`) with
 *     untruncated sticky section headers, milestone drop-stems, exact `HH:MM:SS` UTC positioning,
 *     and a sleek single-row bottom inspector strip.
 *   - `Bench Queue`: Swiss timetable ledger with fixed monospace timestamp rail.
 *   - Event composer: dedicated right-hand slide-over drawer (`412px`) with `HH:MM:SS` presets.
 */

import {
  AIRALOGY_DESIGN_TOKENS_CSS,
  CONTROL_PLANE_CSS,
  SDK_CONTROLS_CSS,
  domEl,
  choiceMenuPresentation,
  mountChoiceControl,
  mountInShadowDom,
  type DomPageDefinition,
  type PluginPageContext,
} from "@airalogy/plugin-sdk-web";
import {
  SEASON_OVERLAY_CSS,
  extractGroupAndSeries,
  isoToYearDoy,
  renderSeasonOverlayView,
  type OverlayPoint,
  type OverlayTelemetryReading,
  type OverlayTelemetrySeries,
  type SeasonOverlayState,
} from "./seasonOverlay.js";

interface CheckpointItem {
  checkpoint_id: string;
  record_id: string;
  revision: number;
  record_label: string;
  protocol_id: string;
  protocol_version: string;
  protocol_title: string;
  stage_id: string;
  stage_ordinal: number;
  stage_title: string;
  total_stages: number;
  status: "overdue" | "due_today" | "upcoming" | "sealed" | "pending";
  due_at: string | null;
  sealed_at: string | null;
  offset_days: number;
  lifecycle_state: string;
}

interface CohortItem {
  record_id: string;
  record_label: string;
  protocol_id: string;
  protocol_version: string;
  protocol_title: string;
  lifecycle_state: string;
  sealed_stages: number;
  total_stages: number;
  created_at: string;
  stages: Array<{
    stage_id: string;
    ordinal: number;
    title: string;
    status: string;
    offset_days: number;
    cumulative_day: number;
    due_at: string | null;
    sealed_at: string | null;
  }>;
}

interface ScheduledRunItem {
  schedule_id: string;
  protocol_id: string;
  protocol_version: string;
  title: string;
  scheduled_for: string;
  sample_count: number;
  status: string;
  notes: string;
  linked_record_id: string | null;
}

interface FederatedEventItem {
  event_id: string;
  source_id: string;
  source_title: string;
  kind: string;
  title: string;
  at: string;
  meta: string;
  status: string;
  target_menu_id: string | null;
}

interface AgendaPayload {
  checkpoints: CheckpointItem[];
  cohorts: CohortItem[];
  scheduled_runs: ScheduledRunItem[];
  federated_events: FederatedEventItem[];
  summary: {
    overdue: number;
    due_today: number;
    upcoming_14d: number;
    planned_runs: number;
    active_cohorts: number;
    federated_count: number;
  };
}

type ActiveTab = "queue" | "calendar" | "cohorts" | "overlay";
type QueueFilter = "all" | "actionable" | "planned" | "sealed";
type CalendarCategoryFilter = "all" | "checkpoints" | "planned" | "federated";
type CalendarZoom = "day" | "week" | "month" | "year";
type TimelineZoom = "fit" | "year" | "month" | "week" | "day";

interface DayEvent {
  key: string;
  category: "checkpoints" | "planned" | "federated";
  /** Full canonical label for tooltips and detail headers. */
  label: string;
  /** Primary entity / bed / run title (without cohort suffix). */
  subject: string;
  /** Optional cohort / season tag (e.g. "1854 Season 1"). */
  cohortTag?: string;
  /** Optional clean stage title (leading "1. " stripped). */
  stageClean?: string;
  /** Optional short stage badge code (e.g. "S1"). */
  stageCode?: string;
  tone: string;
  badge: string;
  subtitle: string;
  iso: string;
  timeHms: string;
  notes?: string;
  draggableScheduleId?: string;
  onOpen?: () => void;
  openLabel?: string;
  scheduledRun?: ScheduledRunItem;
}

interface TimelineSelection {
  key: string;
  kind: "milestone" | "federated" | "cohort";
  title: string;
  subtitle: string;
  dateLabel: string;
  dayKey: string;
  iso?: string;
  timeHms?: string;
  tone: string;
  badge: string;
  notes?: string;
  stages?: Array<{
    ordinal: number;
    title: string;
    status: string;
    iso: string | null;
    prefix?: string;
    onOpen: () => void;
  }>;
  onOpen?: () => void;
  openLabel?: string;
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const TIME_PRESETS = ["08:00:00", "09:00:00", "12:00:00", "14:00:00", "16:00:00"];

const TIMELINE_CSS =
  AIRALOGY_DESIGN_TOKENS_CSS +
  CONTROL_PLANE_CSS +
  SDK_CONTROLS_CSS +
  `
/* Telemetry refinement: quiet zeros, crisp semantic highlights */
.cp-telemetry.tl-telemetry{grid-template-columns:repeat(3,minmax(0,1fr)) minmax(260px,1.55fr)}
@media (max-width:860px){.cp-telemetry.tl-telemetry{grid-template-columns:repeat(2,minmax(0,1fr))}}
.cp-metric.is-clickable{cursor:pointer;transition:background-color 120ms ease}
.cp-metric.is-clickable:hover{background:rgba(24,24,27,0.035)}
.cp-metric.is-clickable:focus-visible{outline:2px solid var(--text-primary);outline-offset:-2px}
.cp-metric-val.tl-mval{font-size:16px;font-weight:640;letter-spacing:-0.01em;margin-top:1px}
.cp-metric-val.tl-mval.is-zero{color:var(--text-muted);font-weight:500}
.cp-metric-val.tl-mval.is-danger{color:var(--danger)}
.cp-metric-val.tl-mval.is-warn{color:var(--braun-orange)}
.tl-mval-sub{font-size:11.5px;font-weight:500;color:var(--text-muted);margin-left:6px}

/* Unified single-row top sheet toolbar (mode left, context scale/filter right) */
.tl-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:10px 18px;border-bottom:1px solid var(--border-subtle);background:var(--paper-warm)}
.tl-toolbar-right{display:flex;align-items:center;gap:12px;flex-wrap:wrap;min-width:0}
.tl-toolbar-meta{font-size:12px;color:var(--text-muted);font-variant-numeric:tabular-nums;white-space:nowrap}

/* Anodized segmented control (used strictly once per hierarchy level) */
.tl-seg{display:inline-flex;gap:2px;padding:3px;border-radius:var(--radius-control);background:var(--paper-anodized);border:1px solid var(--border-subtle)}
.tl-seg-btn{height:28px;padding:0 12px;border:0;border-radius:6px;background:transparent;color:var(--text-secondary);font:560 12.5px/1 var(--font-sans);cursor:pointer;white-space:nowrap;transition:background-color 120ms ease,color 120ms ease}
.tl-seg-btn:hover:not(.active){color:var(--text-primary)}
.tl-seg-btn.active{background:var(--bg-surface);color:var(--text-primary);box-shadow:var(--shadow-sm)}
.tl-seg.is-sm{padding:2px}
.tl-seg.is-sm .tl-seg-btn{height:24px;padding:0 10px;font-size:11.5px}

/* Quiet inline underline filter tabs (replaces competing stacked gray pill tracks) */
.tl-ftabs{display:inline-flex;align-items:center;gap:2px;flex-wrap:wrap}
.tl-ftab{position:relative;height:30px;padding:0 9px;border:0;border-radius:6px;background:transparent;color:var(--text-muted);font:540 12px/1 var(--font-sans);cursor:pointer;white-space:nowrap;transition:color 110ms ease,background-color 110ms ease}
.tl-ftab:hover{color:var(--text-primary);background:rgba(24,24,27,0.035)}
.tl-ftab.active{color:var(--text-primary);font-weight:620}
.tl-ftab.active::after{content:"";position:absolute;left:9px;right:9px;bottom:1px;height:1.5px;border-radius:1px;background:var(--text-primary)}

/* Connected hairline stepper (← | Today | →) */
.tl-stepper{display:inline-flex;align-items:center;border:1px solid var(--border-default);border-radius:var(--radius-sm);overflow:hidden;background:var(--bg-surface)}
.tl-step-btn{height:28px;padding:0 9px;border:0;border-right:1px solid var(--border-subtle);background:transparent;color:var(--text-primary);font:560 12px/1 var(--font-sans);cursor:pointer;white-space:nowrap;transition:background-color 100ms ease}
.tl-step-btn:last-child{border-right:0}
.tl-step-btn:hover{background:var(--paper-anodized)}

/* Precision buttons, dots, pills, and optical HH:MM:SS typography */
.tl-btn-sm{height:28px!important;padding:0 10px!important;font-size:11.5px!important;border-radius:var(--radius-sm)!important}
.tl-btn-icon{width:28px!important;height:28px!important;padding:0!important;font-size:15px!important;line-height:1!important;color:var(--text-muted)!important}
.tl-btn-icon:hover{color:var(--text-primary)!important}
.tl-btn-ghost{border-color:transparent!important;background:transparent!important;color:var(--text-secondary)!important}
.tl-btn-ghost:hover:not(:disabled){background:var(--paper-anodized)!important;color:var(--text-primary)!important;border-color:var(--border-subtle)!important}
.tl-btn-danger{color:var(--danger)!important;border-color:rgba(185,28,28,.35)!important;background:var(--danger-soft)!important}
.tl-dot{width:7px;height:7px;border-radius:999px;flex-shrink:0;background:var(--text-muted)}
.tl-dot.overdue{background:var(--danger)}
.tl-dot.due_today{background:var(--braun-orange)}
.tl-dot.upcoming{background:var(--accent-teal)}
.tl-dot.sealed{background:var(--success)}
.tl-dot.planned{background:var(--text-primary)}
.tl-dot.cancelled{background:var(--text-muted);opacity:.5}
.tl-pill{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;font-size:10.5px;font-weight:600;background:var(--paper-anodized);color:var(--text-secondary);font-variant-numeric:tabular-nums;white-space:nowrap}
.tl-pill.overdue{background:var(--danger-soft);color:var(--danger)}
.tl-pill.due_today{background:var(--warn-soft);color:var(--warn)}
.tl-pill.sealed{background:var(--success-soft);color:var(--success)}
.tl-pill.upcoming{background:rgba(15,118,110,0.1);color:var(--accent-teal)}
.tl-hms{font-family:var(--font-mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.tl-hms .tl-sec.is-zero{opacity:0.46;font-weight:450}
.tl-hms .tl-sec.is-nonzero{color:var(--accent-teal);font-weight:700}
.tl-hms .tl-utc{font-size:0.86em;opacity:0.65;margin-left:3px;font-weight:500}
.tl-time-chip{display:inline-flex;align-items:center;font-size:10.5px;font-weight:600;line-height:1.1;color:var(--text-primary);background:var(--paper-anodized);padding:2px 6px;border-radius:5px;white-space:nowrap}
.tl-row-actions{display:inline-flex;align-items:center;gap:6px;flex-shrink:0;flex-wrap:wrap}
.tl-jump-chip{display:inline-flex;align-items:center;gap:3px;height:23px;padding:0 8px;border:1px solid var(--border-subtle);border-radius:999px;background:var(--bg-surface);color:var(--text-secondary);font:550 11px/1 var(--font-sans);font-variant-numeric:tabular-nums;cursor:pointer;white-space:nowrap;transition:border-color 100ms ease,color 100ms ease,background-color 100ms ease}
.tl-jump-chip:hover{border-color:var(--border-strong);color:var(--text-primary);background:var(--paper-anodized)}
.tl-empty{padding:32px 20px;text-align:center;color:var(--text-muted);font-size:13px;display:flex;flex-direction:column;align-items:center;gap:10px}

/* Full-width single-row Calendar control header (sits above grid & split inspector) */
.tl-cal-head{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;padding:9px 18px;border-bottom:1px solid var(--border-subtle);background:var(--bg-surface)}
.tl-cal-head-left{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.tl-cal-heading{font-family:var(--font-editorial);font-size:18px;font-weight:560;letter-spacing:-0.015em;color:var(--text-primary);white-space:nowrap;margin-right:2px}
.tl-year-in{height:30px!important;width:68px!important;padding:0 8px!important;font-size:12px!important;border-radius:var(--radius-sm)!important;font-variant-numeric:tabular-nums}
.tl-month-host{width:78px}

/* Calendar split (Day & Year only — Week & Month use full sheet width!) */
.tl-cal-split{display:grid;grid-template-columns:minmax(0,1fr) 332px;align-items:stretch}
.tl-cal-split.is-year{grid-template-columns:minmax(0,1fr) 316px}
@media (max-width:960px){.tl-cal-split,.tl-cal-split.is-year{grid-template-columns:minmax(0,1fr)}}
.tl-cal-main{min-width:0;display:flex;flex-direction:column}

/* ── DAY VIEW (24h vertical chronograph accurate to HH:MM:SS) ── */
.tl-day-scroll{position:relative;overflow-y:auto;overflow-x:hidden;height:540px;max-height:540px;min-height:0;flex:0 0 540px;background:var(--bg-surface)}
.tl-day-subbar{position:sticky;top:0;z-index:10;padding:7px 14px;background:var(--paper-warm);border-bottom:1px solid var(--border-subtle);font-size:11.5px;color:var(--text-muted);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.tl-day-subbar-left,.tl-day-subbar-right{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}
.tl-day-wrap{position:relative;display:grid;grid-template-columns:74px minmax(0,1fr)}
.tl-day-gutter{position:relative;background:var(--bg-subtle);border-right:1px solid var(--border-subtle);user-select:none}
.tl-day-hour-lbl{position:absolute;left:0;right:0;padding:0 9px 0 0;text-align:right;font-size:10.5px;font-weight:580;line-height:1;color:var(--text-muted);transform:translateY(-50%)}
.tl-day-hour-lbl.is-first{transform:translateY(3px)}
.tl-day-hour-lbl.is-major{color:var(--text-secondary);font-weight:650}
.tl-day-canvas{position:relative;background:var(--bg-surface)}
.tl-day-slot{position:absolute;left:0;right:0;border-top:1px solid var(--border-subtle);cursor:pointer;display:flex;justify-content:flex-end;align-items:flex-start;padding:4px 10px 0 0;transition:background-color 90ms ease}
.tl-day-slot.is-major{border-top-color:var(--border-default)}
.tl-day-slot:hover{background:rgba(15,118,110,0.038)}
.tl-day-slot-hint{opacity:0;font:560 10px/1 var(--font-mono);color:var(--accent-teal);font-variant-numeric:tabular-nums;pointer-events:none;transition:opacity 100ms ease}
.tl-day-slot:hover .tl-day-slot-hint{opacity:0.9}
.tl-day-half{position:absolute;left:0;right:0;border-top:1px dashed rgba(24,24,27,0.06);pointer-events:none}
.tl-now-line{position:absolute;left:0;right:0;height:1.5px;background:var(--braun-orange);z-index:6;pointer-events:none}
.tl-now-line::before{content:"";position:absolute;left:-3.5px;top:-2.75px;width:7px;height:7px;border-radius:999px;background:var(--braun-orange)}
.tl-day-event{position:absolute;z-index:3;display:flex;flex-direction:column;gap:3px;text-align:left;padding:7px 10px 7px 11px;border:1px solid var(--border-default);border-left:3px solid var(--accent-teal);border-radius:var(--radius-sm);background:var(--bg-surface);cursor:pointer;font-family:inherit;overflow:hidden;box-shadow:0 1px 2px rgba(24,24,27,0.05);transition:box-shadow 100ms ease,border-color 100ms ease}
.tl-day-event::before{content:"";position:absolute;left:-1.5px;top:0;width:6px;height:2px;background:currentColor;opacity:0.45}
.tl-day-event:hover{border-color:var(--border-strong);box-shadow:var(--shadow-sm);z-index:8;height:auto!important;min-height:82px!important}
.tl-day-event.is-focused{box-shadow:0 0 0 1.5px var(--text-primary);border-color:var(--text-primary);z-index:9}
.tl-day-event.sealed{background:var(--success-soft);border-color:rgba(4,120,87,0.24);border-left-color:var(--success)}
.tl-day-event.due_today{background:var(--warn-soft);border-color:rgba(180,83,9,0.24);border-left-color:var(--braun-orange)}
.tl-day-event.overdue{background:var(--danger-soft);border-color:rgba(185,28,28,0.24);border-left-color:var(--danger)}
.tl-day-event.planned{background:var(--bg-surface);border-left-color:var(--text-primary)}
.tl-day-event.cancelled{opacity:0.6;border-left-color:var(--text-muted)}
.tl-day-event-top{display:flex;align-items:center;justify-content:space-between;gap:6px}
.tl-day-event-time{font-size:11px;font-weight:650;line-height:1.1;color:var(--text-primary)}
.tl-day-event-title{font-size:12.5px;font-weight:630;color:var(--text-primary);line-height:1.28;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-day-event-sub{font-size:11px;color:var(--text-secondary);line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}

/* ── WEEK VIEW (full-width 7-column 24h proportional time-grid) ── */
.tl-wk-scroll{position:relative;overflow-y:auto;overflow-x:hidden;height:460px;max-height:460px;min-height:0;background:var(--bg-surface)}
.tl-wk-head-row{position:sticky;top:0;z-index:12;display:grid;grid-template-columns:68px repeat(7,minmax(0,1fr));background:var(--bg-subtle);border-bottom:1px solid var(--border-strong)}
.tl-wk-corner{padding:8px 8px 6px;border-right:1px solid var(--border-subtle);display:flex;align-items:flex-end;justify-content:flex-end;font:600 9.5px/1 var(--font-mono);letter-spacing:0.06em;color:var(--text-muted)}
.tl-wk-head{display:flex;align-items:center;justify-content:space-between;gap:4px;padding:7px 9px;border-right:1px solid var(--border-subtle);cursor:pointer;min-width:0;transition:background-color 100ms ease}
.tl-wk-head:last-child{border-right:0}
.tl-wk-head:hover{background:var(--paper-anodized)}
.tl-wk-head.is-selected{background:var(--bg-surface);box-shadow:inset 0 -2px 0 var(--text-primary)}
.tl-wk-dow{font-size:10px;font-weight:650;letter-spacing:0.05em;text-transform:uppercase;color:var(--text-muted)}
.tl-wk-num-btn{border:0;background:transparent;padding:0;font:620 15px/1.15 var(--font-editorial);color:var(--text-primary);font-variant-numeric:tabular-nums;cursor:pointer;margin-top:1px}
.tl-wk-num-btn:hover{color:var(--accent-teal)}
.tl-wk-num-btn.is-today{color:var(--braun-orange)}
.tl-wk-head-count{font:600 10px/1 var(--font-mono);color:var(--text-muted);font-variant-numeric:tabular-nums;margin-left:5px}
.tl-wk-body-row{position:relative;display:grid;grid-template-columns:68px repeat(7,minmax(0,1fr))}
.tl-wk-gutter{position:relative;background:var(--bg-subtle);border-right:1px solid var(--border-subtle);user-select:none}
.tl-wk-col{position:relative;border-right:1px solid var(--border-subtle);background:var(--bg-surface);min-width:0}
.tl-wk-col:last-child{border-right:0}
.tl-wk-col.is-selected{background:rgba(252,251,249,0.75)}
.tl-wk-col.is-drop-target{background:rgba(15,118,110,0.07)!important;box-shadow:inset 0 0 0 2px var(--accent-teal)}
.tl-wk-slot{position:absolute;left:0;right:0;border-top:1px solid var(--border-subtle);cursor:pointer;transition:background-color 80ms ease}
.tl-wk-slot.is-major{border-top-color:var(--border-default)}
.tl-wk-slot:hover{background:rgba(15,118,110,0.04)}
.tl-wk-half{position:absolute;left:0;right:0;border-top:1px dashed rgba(24,24,27,0.045);pointer-events:none}
.tl-wk-card{position:absolute;left:4px;right:4px;z-index:3;display:flex;flex-direction:column;gap:2px;padding:5px 7px;border:1px solid var(--border-default);border-left:2.5px solid var(--accent-teal);border-radius:6px;background:var(--bg-surface);text-align:left;cursor:pointer;font-family:inherit;overflow:hidden;box-shadow:0 1px 2px rgba(24,24,27,0.05);transition:border-color 100ms ease,box-shadow 100ms ease}
.tl-wk-card:hover{border-color:var(--border-strong);box-shadow:var(--shadow-sm);z-index:7}
.tl-wk-card.is-focused{box-shadow:0 0 0 1.5px var(--text-primary);border-color:var(--text-primary);z-index:8}
.tl-wk-card.sealed{background:var(--success-soft);border-color:rgba(4,120,87,0.24);border-left-color:var(--success)}
.tl-wk-card.due_today{background:var(--warn-soft);border-color:rgba(180,83,9,0.24);border-left-color:var(--braun-orange)}
.tl-wk-card.overdue{background:var(--danger-soft);border-color:rgba(185,28,28,0.24);border-left-color:var(--danger)}
.tl-wk-card.planned{border-left-color:var(--text-primary)}
.tl-wk-card-top{display:flex;align-items:center;justify-content:space-between;gap:4px;font-size:10px;font-weight:620;color:var(--text-secondary)}
.tl-wk-card-code{font:700 9.5px/1 var(--font-mono);color:var(--text-primary);background:rgba(24,24,27,0.07);padding:1.5px 4px;border-radius:3px;flex-shrink:0}
.tl-wk-card-title{font-size:11px;font-weight:630;color:var(--text-primary);line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-wk-card-sub{font-size:10px;color:var(--text-secondary);line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-wk-group-items{display:flex;flex-direction:column;margin-top:2px;border-top:1px solid rgba(24,24,27,0.08);padding-top:2px;gap:1px}
.tl-wk-group-row{display:flex;align-items:center;gap:4px;border:0;background:transparent;padding:2px 2px;border-radius:4px;text-align:left;cursor:pointer;font-size:10px;line-height:1.25;color:var(--text-primary);min-width:0;width:100%}
.tl-wk-group-row:hover{background:rgba(24,24,27,0.06)}
.tl-wk-group-row.is-focused{font-weight:650;background:rgba(24,24,27,0.08)}
.tl-wk-group-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}

/* ── MONTH VIEW (full-width 7-column grid) ── */
.tl-cal-grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr))}
.tl-cal-dow{padding:7px 10px;font-size:10px;font-weight:650;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-muted);background:var(--bg-subtle);border-bottom:1px solid var(--border-subtle);border-right:1px solid var(--border-subtle)}
.tl-cal-dow:nth-child(7n){border-right:0}
.tl-cal-cell{position:relative;min-height:92px;padding:6px 7px;border-right:1px solid var(--border-subtle);border-bottom:1px solid var(--border-subtle);background:var(--bg-surface);cursor:pointer;display:flex;flex-direction:column;gap:3px;min-width:0;transition:background-color 100ms ease}
.tl-cal-cell:nth-child(7n){border-right:0}
.tl-cal-cell:hover{background:var(--paper-warm)}
.tl-cal-cell.is-other{background:var(--bg-subtle);opacity:0.58}
.tl-cal-cell.is-selected{background:rgba(252,251,249,0.96);box-shadow:inset 0 0 0 1.5px var(--text-primary);z-index:1}
.tl-cal-cell.is-drop-target{background:rgba(15,118,110,0.08)!important;box-shadow:inset 0 0 0 2px var(--accent-teal)!important;z-index:2}
.tl-cal-cell-top{display:flex;align-items:center;justify-content:space-between;gap:4px;margin-bottom:2px}
.tl-cal-day-btn{border:0;background:transparent;padding:1px 4px;margin-left:-4px;border-radius:4px;font:600 11.5px/1.1 var(--font-mono);color:var(--text-secondary);font-variant-numeric:tabular-nums;display:inline-flex;align-items:center;gap:4px;cursor:pointer}
.tl-cal-day-btn:hover{background:var(--paper-anodized);color:var(--text-primary)}
.tl-cal-day-btn.is-today{color:var(--braun-orange);font-weight:750}
.tl-cell-add{opacity:0;width:19px;height:19px;border:0;border-radius:5px;background:transparent;color:var(--text-muted);font:600 13px/1 var(--font-sans);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;transition:opacity 100ms ease,background-color 100ms ease,color 100ms ease}
.tl-cal-cell:hover .tl-cell-add,.tl-cal-cell.is-selected .tl-cell-add,.tl-wk-head:hover .tl-cell-add,.tl-wk-head.is-selected .tl-cell-add,.tl-cell-add:focus-visible{opacity:1}
.tl-cell-add:hover{background:var(--paper-anodized);color:var(--text-primary)}
.tl-ev-chip{display:flex;align-items:center;gap:4px;width:100%;text-align:left;border:0;font-family:inherit;font-size:11px;font-weight:530;line-height:1.25;padding:3px 6px;border-radius:5px;background:var(--paper-anodized);color:var(--text-primary);border-left:2.5px solid var(--accent-teal);cursor:pointer;min-width:0;transition:filter 100ms ease,box-shadow 100ms ease}
.tl-ev-chip:hover{filter:brightness(0.96)}
.tl-ev-chip.is-focused{box-shadow:0 0 0 1.5px var(--text-primary)}
.tl-ev-chip[draggable="true"]{cursor:grab}
.tl-ev-chip[draggable="true"]:active{cursor:grabbing;opacity:0.65}
.tl-ev-chip.overdue{background:var(--danger-soft);border-left-color:var(--danger);color:var(--danger)}
.tl-ev-chip.due_today{background:var(--warn-soft);border-left-color:var(--braun-orange);color:var(--warn)}
.tl-ev-chip.sealed{background:var(--success-soft);border-left-color:var(--success);color:var(--success)}
.tl-ev-chip.planned{border-left-color:var(--text-primary)}
.tl-ev-chip.cancelled{opacity:0.55;text-decoration:line-through;border-left-color:var(--text-muted)}
.tl-ev-chip-time{font-size:9.5px;opacity:0.74;flex-shrink:0}
.tl-ev-chip-code{font:700 9.5px/1 var(--font-mono);flex-shrink:0}
.tl-ev-chip-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;flex:1}
.tl-cal-more{font-size:10px;font-weight:620;color:var(--text-muted);padding-left:4px;margin-top:1px}

/* ── YEAR VIEW (12-month heatmap atlas) ── */
.tl-year-wrap{display:flex;flex-direction:column;flex:1}
.tl-year-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));flex:1}
@media (max-width:1360px){.tl-year-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (max-width:720px){.tl-year-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.tl-year-month{padding:11px 12px 12px;border-right:1px solid var(--border-subtle);border-bottom:1px solid var(--border-subtle);background:var(--bg-surface);display:flex;flex-direction:column;gap:6px;transition:background-color 100ms ease}
.tl-year-month:hover{background:var(--paper-warm)}
.tl-year-mhead{display:flex;align-items:center;justify-content:space-between;gap:6px;border:0;background:transparent;padding:0;cursor:pointer;text-align:left;width:100%}
.tl-year-mname{font:640 12.5px/1.2 var(--font-sans);color:var(--text-primary)}
.tl-year-mhead:hover .tl-year-mname{color:var(--accent-teal)}
.tl-year-mcount{font:600 10.5px/1 var(--font-mono);color:var(--text-muted);font-variant-numeric:tabular-nums}
.tl-year-mgrid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:2px}
.tl-year-dow{font-size:9px;font-weight:600;text-align:center;color:var(--text-muted);padding-bottom:2px}
.tl-year-day{position:relative;height:22px;border:0;border-radius:4px;background:transparent;font:500 10.5px/1 var(--font-mono);color:var(--text-secondary);font-variant-numeric:tabular-nums;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}
.tl-year-day:hover{background:var(--paper-anodized);color:var(--text-primary)}
.tl-year-day.is-out{opacity:0;pointer-events:none}
.tl-year-day.is-today{color:var(--braun-orange);font-weight:750;box-shadow:inset 0 0 0 1px rgba(217,83,30,0.45)}
.tl-year-day.is-selected{background:var(--text-primary)!important;color:var(--bg-surface)!important;font-weight:700}
.tl-year-day.has-sealed{background:var(--success-soft);color:var(--success);font-weight:680}
.tl-year-day.has-upcoming{background:rgba(15,118,110,0.12);color:var(--accent-teal);font-weight:680}
.tl-year-day.has-planned{background:var(--paper-anodized);color:var(--text-primary);font-weight:680;box-shadow:inset 0 -2px 0 var(--text-primary)}
.tl-year-day.has-due_today{background:var(--warn-soft);color:var(--warn);font-weight:700}
.tl-year-day.has-overdue{background:var(--danger-soft);color:var(--danger);font-weight:700}
.tl-year-dots{position:absolute;bottom:1.5px;display:flex;gap:1.5px}
.tl-year-dot{width:2.5px;height:2.5px;border-radius:999px;background:currentColor}
.tl-year-foot{padding:8px 14px;background:var(--paper-warm);font-size:11px;color:var(--text-muted);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}

/* Docked Right-Hand Day Inspector (Day & Year views) */
.tl-inspector{border-left:1px solid var(--border-subtle);background:var(--paper-warm);display:flex;flex-direction:column;min-width:0}
@media (max-width:960px){.tl-inspector{border-left:0;border-top:1px solid var(--border-subtle)}}
.tl-insp-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 14px;border-bottom:1px solid var(--border-subtle);background:var(--bg-surface)}
.tl-insp-date{font-family:var(--font-editorial);font-size:15.5px;font-weight:580;color:var(--text-primary);display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.tl-insp-sub{font-size:11px;color:var(--text-muted);margin-top:2px;font-variant-numeric:tabular-nums}
.tl-insp-body{display:flex;flex-direction:column;flex:1;overflow-y:auto;max-height:480px}
.tl-insp-item{padding:11px 14px;border-bottom:1px solid var(--border-subtle);background:var(--bg-surface);display:flex;flex-direction:column;gap:6px;transition:background-color 110ms ease}
.tl-insp-item.is-focused{background:rgba(15,118,110,0.04);box-shadow:inset 3px 0 0 var(--accent-teal)}
.tl-insp-item-title{font-size:12.5px;font-weight:620;color:var(--text-primary);line-height:1.35}
.tl-insp-item-stage{font-size:12px;color:var(--text-secondary);line-height:1.35}
.tl-insp-item-meta{font-size:11px;color:var(--text-muted);display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:1px}
.tl-insp-notes{font-size:11.5px;color:var(--text-secondary);line-height:1.45;padding:6px 8px;border-radius:6px;background:var(--paper-warm);border:1px solid var(--border-subtle)}
.tl-insp-actions{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:2px}
.tl-insp-empty{padding:28px 16px;text-align:center;color:var(--text-muted);font-size:12.5px;display:flex;flex-direction:column;align-items:center;gap:10px}
.tl-insp-tip{padding:8px 14px;font-size:11px;color:var(--text-muted);border-top:1px solid var(--border-subtle);margin-top:auto;background:var(--paper-warm)}

/* Bottom Selected-Day Inspector Strip (Week & Month views — preserves full 7-column width!) */
.tl-strip{border-top:1px solid var(--border-subtle);background:var(--paper-warm);display:flex;flex-direction:column}
.tl-strip-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:9px 18px;background:var(--paper-warm)}
.tl-strip-head.has-items{border-bottom:1px solid var(--border-subtle)}
.tl-strip-title-group{display:flex;align-items:baseline;gap:10px;flex-wrap:wrap}
.tl-strip-date{font-family:var(--font-editorial);font-size:15px;font-weight:580;color:var(--text-primary)}
.tl-strip-meta{font-size:12px;color:var(--text-muted);font-variant-numeric:tabular-nums}
.tl-strip-list{display:flex;flex-direction:column;background:var(--bg-surface);max-height:220px;overflow-y:auto}
.tl-strip-row{display:grid;grid-template-columns:112px minmax(0,1fr) auto;align-items:center;gap:12px;padding:9px 18px;border-bottom:1px solid var(--border-subtle);transition:background-color 100ms ease}
.tl-strip-row:last-child{border-bottom:0}
.tl-strip-row:hover{background:var(--paper-warm)}
.tl-strip-row.is-focused{background:rgba(15,118,110,0.045);box-shadow:inset 3px 0 0 var(--accent-teal)}
@media (max-width:720px){.tl-strip-row{grid-template-columns:minmax(0,1fr);gap:6px}}
.tl-strip-time{display:inline-flex;align-items:center;gap:7px;font-size:12px;font-weight:600;color:var(--text-primary)}
.tl-strip-main{min-width:0;display:flex;flex-direction:column;gap:1px}
.tl-strip-name{font-size:13px;font-weight:600;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-strip-sub{font-size:11.5px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}

/* ── BENCH QUEUE (Swiss timetable ledger) ── */
.tl-list{display:flex;flex-direction:column}
.tl-group-head{padding:8px 18px;font-size:10.5px;font-weight:660;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-muted);background:var(--bg-subtle);border-bottom:1px solid var(--border-subtle);display:flex;align-items:center;justify-content:space-between;gap:8px}
.tl-q-row{display:grid;grid-template-columns:168px minmax(0,1fr) auto;align-items:center;gap:14px;padding:10px 18px;border-bottom:1px solid var(--border-subtle);transition:background-color 100ms ease}
.tl-q-row:hover{background:var(--paper-warm)}
@media (max-width:760px){.tl-q-row{grid-template-columns:minmax(0,1fr);gap:6px}}
.tl-q-time-btn{display:flex;flex-direction:column;align-items:flex-start;gap:1px;border:0;border-right:1px solid var(--border-subtle);background:transparent;padding:2px 12px 2px 0;text-align:left;cursor:pointer;min-width:0}
.tl-q-time-btn:hover .tl-q-hms{color:var(--accent-teal)}
.tl-q-date{font-size:11px;font-weight:560;color:var(--text-muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.tl-q-hms{font-size:12.5px;font-weight:620;color:var(--text-primary);transition:color 100ms ease}
@media (max-width:760px){.tl-q-time-btn{border-right:0;flex-direction:row;align-items:baseline;gap:8px;padding:0}}
.tl-q-main{display:flex;align-items:flex-start;gap:10px;min-width:0}
.tl-q-main .tl-dot{margin-top:6px}
.tl-q-body{min-width:0;display:flex;flex-direction:column;gap:2px}
.tl-q-title{font-size:13px;font-weight:620;color:var(--text-primary);line-height:1.35}
.tl-q-title-sep{color:var(--text-muted);font-weight:450;margin:0 5px}
.tl-q-title-stage{font-weight:500;color:var(--text-secondary)}
.tl-q-meta{font-size:11.5px;color:var(--text-muted);display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-variant-numeric:tabular-nums}
.tl-q-more{padding:10px 18px;text-align:center;border-bottom:1px solid var(--border-subtle);background:var(--paper-warm)}

/* ── PROPORTIONAL TIMELINE (Braun / Tufte zoomable swimlane axis) ── */
.tl-axis-bar{display:flex;align-items:center;justify-content:space-between;gap:10px 16px;flex-wrap:wrap;padding:9px 18px;border-bottom:1px solid var(--border-subtle);background:var(--bg-surface)}
.tl-axis-bar-group{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0}
.tl-axis-span{font:600 13px/1.2 var(--font-sans);color:var(--text-primary);font-variant-numeric:tabular-nums;white-space:nowrap}
.tl-axis-count{font-size:12px;color:var(--text-muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.tl-axis-legend{display:inline-flex;align-items:center;gap:10px;font-size:11px;color:var(--text-muted);padding-left:8px;border-left:1px solid var(--border-subtle);flex-wrap:wrap}
.tl-legend-item{display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.tl-legend-dot{width:6.5px;height:6.5px;border-radius:999px;display:inline-block}
.tl-legend-dot.is-diamond{border-radius:1.5px;transform:rotate(45deg);width:6px;height:6px}
.tl-gantt-scroll{position:relative;overflow-x:auto;overflow-y:auto;max-height:460px;background:var(--bg-surface)}
.tl-gantt-canvas{position:relative;min-width:100%;width:max-content}
.tl-gantt-ruler{position:sticky;top:0;z-index:8;display:grid;grid-template-columns:244px 1fr;background:var(--bg-subtle);border-bottom:1px solid var(--border-strong)}
.tl-gantt-corner{position:sticky;left:0;z-index:10;background:var(--bg-subtle);border-right:1px solid var(--border-subtle);padding:8px 14px;display:flex;flex-direction:column;justify-content:center;font-size:10px;font-weight:660;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-muted)}
.tl-gantt-ruler-track{position:relative;display:flex;flex-direction:column;overflow:clip}
.tl-ruler-years{position:relative;height:22px;border-bottom:1px solid var(--border-subtle)}
.tl-ruler-year{position:absolute;top:0;bottom:0;border-left:1px solid var(--border-subtle);padding:3px 7px;font:660 11px/1.3 var(--font-mono);color:var(--text-primary);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden}
.tl-ruler-year>span{position:sticky;left:252px;display:inline-block}
.tl-ruler-ticks{position:relative;height:24px}
.tl-ruler-tick{position:absolute;top:0;bottom:0;border-left:1px solid rgba(24,24,27,0.08);padding:4px 6px;font:560 10.5px/1.3 var(--font-sans);color:var(--text-muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.tl-ruler-tick.is-mono{font-family:var(--font-mono);font-size:10px}
.tl-gantt-section{background:var(--paper-warm);border-bottom:1px solid var(--border-subtle)}
.tl-gantt-section-lbl{position:sticky;left:0;z-index:5;display:inline-flex;align-items:center;gap:8px;padding:7px 14px;background:var(--paper-warm);font-size:10.5px;font-weight:660;letter-spacing:0.05em;text-transform:uppercase;color:var(--text-secondary);white-space:nowrap;max-width:calc(100vw - 300px);overflow:hidden;text-overflow:ellipsis}
.tl-gantt-section-cnt{font:600 10.5px/1 var(--font-mono);color:var(--text-muted);font-variant-numeric:tabular-nums}
.tl-gantt-lane{display:grid;grid-template-columns:244px 1fr;border-bottom:1px solid var(--border-subtle);background:var(--bg-surface);transition:background-color 100ms ease}
.tl-gantt-lane:hover{background:var(--paper-warm)}
.tl-gantt-lane.is-selected{background:rgba(15,118,110,0.04)}
.tl-gantt-label{position:sticky;left:0;z-index:4;background:var(--bg-surface);border-right:1px solid var(--border-subtle);padding:8px 14px;display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:0;cursor:pointer}
.tl-gantt-lane:hover .tl-gantt-label,.tl-gantt-lane.is-selected .tl-gantt-label{background:var(--paper-warm)}
.tl-gantt-label-main{font-size:12.5px;font-weight:610;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-gantt-label-sub{font-size:11px;color:var(--text-muted);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-gantt-track{position:relative;min-height:44px;overflow:visible}
.tl-gantt-track.is-milestones{min-height:60px;background:rgba(244,243,239,0.32)}
.tl-grid-line{position:absolute;top:0;bottom:0;width:1px;background:rgba(24,24,27,0.055);pointer-events:none}
.tl-grid-line.is-major{background:rgba(24,24,27,0.12)}
.tl-lane-guide{position:absolute;left:0;right:0;top:50%;height:1px;background:rgba(24,24,27,0.045);pointer-events:none}
.tl-today-line{position:absolute;top:0;bottom:0;width:1.5px;background:var(--braun-orange);opacity:.7;pointer-events:none;z-index:2}
.tl-span-bar{position:absolute;top:50%;transform:translateY(-50%);height:6px;border-radius:999px;background:var(--paper-anodized);border:1px solid var(--border-subtle);z-index:1;cursor:pointer}
.tl-span-bar.sealed{background:rgba(4,120,87,0.22);border-color:rgba(4,120,87,0.45)}
.tl-span-bar.due_today{background:rgba(217,83,30,0.24);border-color:rgba(217,83,30,0.5)}
.tl-span-bar.overdue{background:rgba(185,28,28,0.24);border-color:rgba(185,28,28,0.5)}
.tl-node-btn{position:absolute;top:50%;transform:translate(-50%,-50%);z-index:3;display:inline-flex;align-items:center;gap:5px;padding:3px 9px 3px 7px;border-radius:999px;border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-primary);font:580 11px/1.15 var(--font-sans);white-space:nowrap;cursor:pointer;font-variant-numeric:tabular-nums;box-shadow:0 1px 2px rgba(24,24,27,0.06);transition:transform 100ms ease,box-shadow 100ms ease,border-color 100ms ease}
.tl-node-btn:hover{transform:translate(-50%,-50%) scale(1.03);box-shadow:var(--shadow-sm);z-index:6}
.tl-node-btn.is-selected{box-shadow:0 0 0 1.5px var(--text-primary);border-color:var(--text-primary);z-index:7}
.tl-node-btn.sealed{background:var(--success-soft);border-color:rgba(4,120,87,0.38);color:var(--success)}
.tl-node-btn.due_today{background:var(--warn-soft);border-color:rgba(217,83,30,0.45);color:var(--warn)}
.tl-node-btn.overdue{background:var(--danger-soft);border-color:rgba(185,28,28,0.45);color:var(--danger)}
.tl-node-btn.upcoming{background:rgba(15,118,110,0.09);border-color:rgba(15,118,110,0.35);color:var(--accent-teal)}
.tl-node-dot{width:5.5px;height:5.5px;border-radius:999px;background:currentColor;flex-shrink:0}
.tl-mile-stem{position:absolute;top:0;width:1px;background:rgba(24,24,27,0.16);pointer-events:none;z-index:1}
.tl-mile-stem.is-federated{background:rgba(15,118,110,0.32)}
.tl-mile-pin{position:absolute;z-index:3;display:inline-flex;align-items:center;gap:5px;padding:3px 7px;border-radius:6px;border:1px solid var(--border-default);background:var(--bg-surface);color:var(--text-primary);font:560 10.5px/1.2 var(--font-sans);white-space:nowrap;max-width:176px;overflow:hidden;cursor:pointer;transform:translateX(-6px);box-shadow:0 1px 2px rgba(24,24,27,0.05);transition:border-color 100ms ease,box-shadow 100ms ease}
.tl-mile-pin:hover{border-color:var(--border-strong);box-shadow:var(--shadow-sm);z-index:7;max-width:none}
.tl-mile-txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.tl-mile-pin.is-selected{box-shadow:0 0 0 1.5px var(--text-primary);border-color:var(--text-primary);z-index:8}
.tl-mile-pin.is-federated{border-color:rgba(15,118,110,0.38);background:rgba(15,118,110,0.07);color:var(--accent-teal)}
.tl-mile-diamond{width:5.5px;height:5.5px;background:currentColor;transform:rotate(45deg);border-radius:1px;flex-shrink:0}
.tl-axis-detail{padding:12px 18px;border-top:1px solid var(--border-subtle);background:var(--paper-warm);display:flex;flex-direction:column;gap:9px}
.tl-axis-detail-head{display:flex;align-items:center;justify-content:space-between;gap:12px 18px;flex-wrap:wrap}
.tl-axis-detail-info{min-width:0;flex:1 1 320px;display:flex;flex-direction:column;gap:2px}
.tl-axis-detail-title{font-size:13.5px;font-weight:630;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tl-axis-detail-meta{font-size:12px;color:var(--text-muted);display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-variant-numeric:tabular-nums}
.tl-axis-detail-stages{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
.tl-axis-stage-chip{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:var(--radius-sm);border:1px solid var(--border-subtle);background:var(--bg-surface);font-size:11.5px;color:var(--text-primary);cursor:pointer;transition:border-color 100ms ease,background-color 100ms ease}
.tl-axis-stage-chip:hover{border-color:var(--border-strong);background:var(--paper-anodized)}
.tl-axis-stage-chip.sealed{border-color:rgba(4,120,87,0.3);background:var(--success-soft)}

/* ── RIGHT-HAND SLIDE-OVER DRAWER (Add / Edit Event) ── */
.tl-drawer-backdrop{position:fixed;inset:0;z-index:80;background:rgba(24,24,27,0.32);backdrop-filter:blur(2px);display:flex;justify-content:flex-end}
.tl-drawer{width:min(416px,94vw);height:100%;background:var(--bg-surface);border-left:1px solid var(--border-subtle);box-shadow:-12px 0 36px rgba(24,24,27,0.14);display:flex;flex-direction:column;overflow:hidden}
.tl-drawer-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--border-subtle);background:var(--paper-warm)}
.tl-drawer-title{font-family:var(--font-editorial);font-size:18px;font-weight:560;color:var(--text-primary);line-height:1.2}
.tl-drawer-sub{font-size:12px;color:var(--text-muted);margin-top:3px;font-variant-numeric:tabular-nums}
.tl-drawer-body{flex:1;overflow-y:auto;padding:18px 20px;display:flex;flex-direction:column;gap:14px}
.tl-drawer-grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px}
@media (max-width:440px){.tl-drawer-grid2{grid-template-columns:1fr}}
.tl-preset-row{display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-top:4px}
.tl-preset-btn{height:24px;padding:0 7px;border:1px solid var(--border-subtle);border-radius:5px;background:var(--paper-warm);color:var(--text-secondary);font:550 10.5px/1 var(--font-mono);font-variant-numeric:tabular-nums;cursor:pointer;transition:background-color 100ms ease,border-color 100ms ease,color 100ms ease}
.tl-preset-btn:hover{background:var(--paper-anodized);border-color:var(--border-strong);color:var(--text-primary)}
.tl-textarea{height:auto!important;min-height:76px;padding:8px 11px!important;resize:vertical;line-height:1.45}
.tl-drawer-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 20px;border-top:1px solid var(--border-subtle);background:var(--paper-warm)}
${SEASON_OVERLAY_CSS}
`;

function localDayKey(d: Date): string {
  const y = String(d.getFullYear()).padStart(4, "0");
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function toDayKey(iso: string | null | undefined): string {
  if (!iso) return "";
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  if (match) return match[1]!;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : localDayKey(d);
}

function parseDayKeyToNoon(dayKey: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
}

function fmtDateShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const dk = toDayKey(iso);
  const d = dk ? parseDayKeyToNoon(dk) : new Date(iso);
  if (!d || Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function fmtMonthDay(dayKey: string): string {
  const d = parseDayKeyToNoon(dayKey);
  if (!d) return dayKey;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function fmtMonthYear(dayKey: string): string {
  const d = parseDayKeyToNoon(dayKey);
  if (!d) return dayKey;
  return d.toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

function fmtDayHeading(dayKey: string): string {
  const d = parseDayKeyToNoon(dayKey);
  if (!d) return dayKey;
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

function extractTimeHms(iso: string | null | undefined): string {
  if (!iso) return "09:00:00";
  const m = /T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(iso);
  if (!m) return "09:00:00";
  return `${m[1]}:${m[2]}:${m[3] ?? "00"}`;
}

function normalizeTimeHms(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{2}:\d{2}:\d{2}$/.test(trimmed)) return trimmed;
  if (/^\d{2}:\d{2}$/.test(trimmed)) return `${trimmed}:00`;
  return "09:00:00";
}

function utcNowHms(now = new Date()): string {
  return [now.getUTCHours(), now.getUTCMinutes(), now.getUTCSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
}

function secondsOfDay(hms: string): number {
  const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(hms);
  if (!m) return 9 * 3600;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function parseIsoToUtcMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const dk = toDayKey(iso);
  if (dk) {
    const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dk)!;
    const tm = /^(\d{2}):(\d{2}):(\d{2})$/.exec(extractTimeHms(iso))!;
    return Date.UTC(
      Number(dm[1]),
      Number(dm[2]) - 1,
      Number(dm[3]),
      Number(tm[1]),
      Number(tm[2]),
      Number(tm[3]),
    );
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function fmtDateTimeSec(iso: string | null | undefined): string {
  if (!iso) return "—";
  return `${fmtDateShort(iso)} · ${extractTimeHms(iso)}`;
}

function shiftDayKey(dayKey: string, deltaDays: number): string {
  const d = parseDayKeyToNoon(dayKey) ?? new Date();
  d.setDate(d.getDate() + deltaDays);
  return localDayKey(d);
}

/**
 * Renders `HH:MM:SS` with full textContent precision ("10:15:00" or "14:25:35"):
 * dims `:00` seconds so batch timestamps stay calm, and emphasizes non-zero seconds.
 */
function renderTimeHms(doc: Document, hms: string, opts?: { utc?: boolean; className?: string }): HTMLElement {
  const norm = normalizeTimeHms(hms);
  const hm = norm.slice(0, 5);
  const sec = norm.slice(6, 8);
  const isZero = sec === "00";
  const children: Array<Node | null> = [
    domEl(doc, "span", { text: hm }),
    domEl(doc, "span", { className: `tl-sec ${isZero ? "is-zero" : "is-nonzero"}`, text: `:${sec}` }),
    opts?.utc ? domEl(doc, "span", { className: "tl-utc", text: "UTC" }) : null,
  ];
  return domEl(doc, "span", { className: opts?.className ? `tl-hms ${opts.className}` : "tl-hms" }, children);
}

function stripLeadingIndex(title: string): string {
  return title.replace(/^\d+\.\s*/, "").trim();
}

function splitRecordLabel(label: string): { subject: string; cohortTag?: string } {
  const idx = label.indexOf(" · ");
  if (idx === -1) return { subject: label };
  return { subject: label.slice(0, idx), cohortTag: label.slice(idx + 3) };
}

function findAdjacentDays(sortedUniqueDays: string[], currentDay: string): { prev: string | null; next: string | null } {
  let prev: string | null = null;
  let next: string | null = null;
  for (const dk of sortedUniqueDays) {
    if (dk < currentDay) prev = dk;
    else if (dk > currentDay) {
      next = dk;
      break;
    }
  }
  return { prev, next };
}

function formatJumpLabel(targetDay: string, currentDay: string): string {
  const sameYear = targetDay.slice(0, 4) === currentDay.slice(0, 4);
  return sameYear ? fmtMonthDay(targetDay) : `${fmtMonthDay(targetDay)}, ${targetDay.slice(0, 4)}`;
}

type CohortDated = {
  cohort: CohortItem;
  earliestKey: string;
  latestKey: string;
  earliestIso: string;
  latestIso: string;
  stagePoints: Array<{ stage: CohortItem["stages"][number]; dayKey: string; iso: string; timeHms: string }>;
};

function timelineLayout(allKeys: string[], focusDayKey: string, tlZoom: TimelineZoom, todayMs: number) {
  const isDayZoom = tlZoom === "day";
  const firstDate = parseDayKeyToNoon(allKeys[0]!)!;
  const lastDate = parseDayKeyToNoon(allKeys[allKeys.length - 1]!)!;
  const focusDate = parseDayKeyToNoon(focusDayKey) ?? firstDate;
  const startMs = isDayZoom
    ? Date.UTC(focusDate.getFullYear(), focusDate.getMonth(), focusDate.getDate(), 0, 0, 0)
    : Date.UTC(firstDate.getFullYear(), firstDate.getMonth(), 1, 0, 0, 0);
  const endMs = isDayZoom
    ? Date.UTC(focusDate.getFullYear(), focusDate.getMonth(), focusDate.getDate() + 1, 0, 0, 0)
    : Math.max(Date.UTC(lastDate.getFullYear(), lastDate.getMonth() + 2, 1, 0, 0, 0), startMs + 30 * 86_400_000);
  const totalDays = (endMs - startMs) / 86_400_000;

  const isFit = tlZoom === "fit";
  const trackPx = isFit
    ? 0
    : isDayZoom
      ? 24 * 96
      : tlZoom === "year"
        ? Math.max(760, Math.round((totalDays / 365) * 420))
        : tlZoom === "month"
          ? Math.max(920, Math.round((totalDays / 30) * 116))
          : Math.max(1200, Math.round((totalDays / 7) * 84));
  const trackStyle = isFit ? "min-width:680px;width:100%" : `width:${trackPx}px`;
  const estWidth = isFit ? 720 : trackPx;

  const pctForIso = (iso: string | null | undefined, fallbackDay?: string): number => {
    const ms = parseIsoToUtcMs(iso || fallbackDay);
    if (!ms) return 0;
    const raw = ((ms - startMs) / (endMs - startMs)) * 100;
    return Math.max(0.2, Math.min(99.8, raw));
  };

  const yearBands: Array<{ label: string; leftPct: number; widthPct: number }> = [];
  const ticks: Array<{ label: string; leftPct: number; major: boolean; mono?: boolean }> = [];
  if (isDayZoom) {
    yearBands.push({ label: `${fmtDayHeading(focusDayKey)} · Exact Time (HH:MM:SS · UTC)`, leftPct: 0, widthPct: 100 });
    for (let h = 0; h < 24; h += 1) {
      ticks.push({ label: `${String(h).padStart(2, "0")}:00:00`, leftPct: (h / 24) * 100, major: h % 6 === 0, mono: true });
      ticks.push({ label: "", leftPct: ((h + 0.5) / 24) * 100, major: false });
    }
  } else {
    const axisStartYear = new Date(startMs).getUTCFullYear();
    const axisStartMonth = new Date(startMs).getUTCMonth();
    const axisEndYear = new Date(endMs).getUTCFullYear();
    for (let y = axisStartYear; y <= axisEndYear; y += 1) {
      const ys = Math.max(startMs, Date.UTC(y, 0, 1));
      const ye = Math.min(endMs, Date.UTC(y + 1, 0, 1));
      if (ye <= ys) continue;
      yearBands.push({
        label: String(y),
        leftPct: ((ys - startMs) / (endMs - startMs)) * 100,
        widthPct: ((ye - ys) / (endMs - startMs)) * 100,
      });
    }
    if (tlZoom === "week") {
      let curMs = startMs;
      while (curMs < endMs) {
        const cur = new Date(curMs);
        ticks.push({
          label: cur.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }),
          leftPct: ((curMs - startMs) / (endMs - startMs)) * 100,
          major: cur.getUTCDate() <= 7,
        });
        curMs = Date.UTC(cur.getUTCFullYear(), cur.getUTCMonth(), cur.getUTCDate() + 7);
      }
    } else {
      let curY = axisStartYear;
      let curM = axisStartMonth;
      const totalMonths = Math.max(1, Math.round(totalDays / 30));
      const step = isFit && totalMonths > 20 ? 2 : tlZoom === "year" && totalMonths > 28 ? 3 : 1;
      let idx = 0;
      while (Date.UTC(curY, curM, 1) < endMs) {
        const curMs = Date.UTC(curY, curM, 1);
        const cur = new Date(curMs);
        const major = cur.getUTCMonth() === 0;
        if (idx % step === 0 || major) {
          ticks.push({
            label: cur.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" }),
            leftPct: ((curMs - startMs) / (endMs - startMs)) * 100,
            major,
          });
        }
        curM += 1;
        if (curM === 12) {
          curM = 0;
          curY += 1;
        }
        idx += 1;
      }
    }
  }

  const todayPct = todayMs >= startMs && todayMs <= endMs ? ((todayMs - startMs) / (endMs - startMs)) * 100 : null;
  return { trackStyle, pctForIso, ticks, todayPct, yearBands, isFit, estWidth };
}

export const page: DomPageDefinition = {
  contract: "dom-mount-v1",
  routePath: "/projects/:projectId/timeline",
  mount(container, initialCtx) {
    const doc = container.ownerDocument;
    let ctx: PluginPageContext = initialCtx;
    let agenda: AgendaPayload | null = null;
    let loading = true;
    let requestId = 0;

    let activeTab: ActiveTab = "queue";
    let telemetrySeries: OverlayTelemetrySeries[] = [];
    let telemetryReadings: OverlayTelemetryReading[] = [];
    const overlayState: SeasonOverlayState = {
      windowMode: "season",
      hiddenYears: new Set<number>(),
      activeSeriesId: null,
      selectedPointId: null,
    };
    let queueFilter: QueueFilter = "all";
    let showAllSealed = false;
    let calFilter: CalendarCategoryFilter = "all";
    let calZoom: CalendarZoom = "month";
    let tlZoom: TimelineZoom = "fit";
    let tlFilter: CalendarCategoryFilter = "all";
    let tlSelectedKey: string | null = null;

    let showScheduleForm = false;
    let editingRun: ScheduledRunItem | null = null;
    let confirmDeleteId: string | null = null;
    let focusedEventKey: string | null = null;
    let draggingScheduleId: string | null = null;

    const today = ctx.asOf ? new Date(ctx.asOf.until) : new Date();
    let calYear = today.getFullYear();
    let calMonth = today.getMonth();
    let selectedDayKey = localDayKey(today);
    let draftTimeHms = "09:00:00";
    let userManuallyNavigatedCalendar = false;

    let lastDayScrollKey = "";
    let lastDayScrollTop = 0;
    let lastWeekScrollKey = "";
    let lastWeekScrollTop = 0;

    let renderCleanup: (() => void) | null = null;
    const addCleanup = (fn: () => void) => {
      const prev = renderCleanup;
      renderCleanup = () => {
        prev?.();
        fn();
      };
    };

    const { mountPoint, cleanup } = mountInShadowDom(container, TIMELINE_CSS, () => {}, () => {
      renderCleanup?.();
      renderCleanup = null;
    });

    const syncSelectedDay = (dk: string) => {
      selectedDayKey = dk;
      const parsed = parseDayKeyToNoon(dk);
      if (parsed) {
        calYear = parsed.getFullYear();
        calMonth = parsed.getMonth();
      }
    };

    const jumpToCalendarDay = (dk: string) => {
      userManuallyNavigatedCalendar = true;
      syncSelectedDay(dk);
      focusedEventKey = null;
      lastDayScrollKey = "";
      calZoom = "day";
      activeTab = "calendar";
      render();
    };

    const jumpToTimelineDay = (dk: string) => {
      userManuallyNavigatedCalendar = true;
      syncSelectedDay(dk);
      tlZoom = "day";
      activeTab = "cohorts";
      render();
    };

    const loadAgenda = async () => {
      const request = ++requestId;
      loading = true;
      render();
      try {
        const [res, telRes] = await Promise.all([
          ctx.invokeCommand<AgendaPayload>("timeline.get_agenda", {
            project_id: ctx.projectId,
            include_sealed: true,
          }),
          ctx
            .invokeCommand<{ series?: OverlayTelemetrySeries[]; readings?: OverlayTelemetryReading[] }>(
              "measure.list_telemetry",
              { project_id: ctx.projectId, limit: 1000 },
            )
            .catch(() => null),
        ]);
        if (request !== requestId) return;
        agenda = (res.result ?? null) as AgendaPayload | null;
        telemetrySeries = telRes?.result?.series ?? [];
        telemetryReadings = telRes?.result?.readings ?? [];
        if (!overlayState.activeSeriesId && telemetrySeries.length > 0) {
          const tempSeries = telemetrySeries.find((s) => s.parameter === "temperature" && s.count > 0);
          overlayState.activeSeriesId = (tempSeries ?? telemetrySeries[0]!).series_id;
        }
        if (!ctx.asOf && agenda && !userManuallyNavigatedCalendar) {
          const allDates = [
            ...agenda.scheduled_runs.map((r) => toDayKey(r.scheduled_for)),
            ...agenda.federated_events.map((e) => toDayKey(e.at)),
            ...agenda.checkpoints.map((c) => toDayKey(c.due_at || c.sealed_at)),
          ]
            .filter(Boolean)
            .sort();
          const currentYm = `${calYear}-${String(calMonth + 1).padStart(2, "0")}`;
          const hasCurrentMonth = allDates.some((d) => d.startsWith(currentYm));
          const earliest = allDates[0];
          const earliestYear = earliest ? Number(earliest.slice(0, 4)) : calYear;
          if (earliest && (!hasCurrentMonth || earliestYear < today.getFullYear())) {
            syncSelectedDay(earliest);
          }
        }
      } catch (err) {
        if (request === requestId) ctx.notify("error", err instanceof Error ? err.message : String(err));
      } finally {
        if (request === requestId) {
          loading = false;
          render();
        }
      }
    };

    const openRecordStage = (protocolId: string, recordId?: string, stageId?: string) => {
      ctx.navigateTo?.({
        view: "records",
        protocolId,
        ...(recordId ? { recordId } : {}),
        ...(stageId ? { stageId } : {}),
      });
    };

    const openNewScheduleForDay = (dayKey?: string, timeHms?: string) => {
      if(ctx.asOf)return;
      if (dayKey) syncSelectedDay(dayKey);
      draftTimeHms = timeHms ? normalizeTimeHms(timeHms) : "09:00:00";
      editingRun = null;
      showScheduleForm = true;
      confirmDeleteId = null;
      render();
    };

    const startEditRun = (run: ScheduledRunItem) => {
      editingRun = run;
      showScheduleForm = true;
      confirmDeleteId = null;
      const dk = toDayKey(run.scheduled_for);
      if (dk) syncSelectedDay(dk);
      focusedEventKey = run.schedule_id;
      render();
    };

    const closeScheduleDrawer = () => {
      editingRun = null;
      showScheduleForm = false;
      render();
    };

    const rescheduleRunToDay = async (scheduleId: string, targetDayKey: string) => {
      const run = agenda?.scheduled_runs.find((r) => r.schedule_id === scheduleId);
      if (!run || toDayKey(run.scheduled_for) === targetDayKey) return;
      const keepHms = extractTimeHms(run.scheduled_for);
      try {
        await ctx.invokeCommand("timeline.update_run", {
          request_key: `rk_move_${scheduleId}_${targetDayKey}_${Date.now()}`,
          project_id: ctx.projectId,
          schedule_id: scheduleId,
          scheduled_for: `${targetDayKey}T${keepHms}.000Z`,
        });
        syncSelectedDay(targetDayKey);
        focusedEventKey = scheduleId;
        ctx.notify("success", `Rescheduled "${run.title}" to ${fmtDateShort(targetDayKey)} · ${keepHms}.`);
        await loadAgenda();
      } catch (err) {
        ctx.notify("error", err instanceof Error ? err.message : String(err));
      }
    };

    const updateRunStatus = async (
      run: ScheduledRunItem,
      status: "planned" | "completed" | "cancelled",
      message: string,
    ) => {
      try {
        await ctx.invokeCommand("timeline.update_run", {
          request_key: `rk_${status}_${run.schedule_id}_${Date.now()}`,
          project_id: ctx.projectId,
          schedule_id: run.schedule_id,
          status,
        });
        confirmDeleteId = null;
        if (editingRun?.schedule_id === run.schedule_id) {
          editingRun = null;
          showScheduleForm = false;
        }
        ctx.notify("success", message);
        await loadAgenda();
      } catch (err) {
        ctx.notify("error", err instanceof Error ? err.message : String(err));
      }
    };

    const deleteRun = async (run: ScheduledRunItem) => {
      if (confirmDeleteId !== run.schedule_id) {
        confirmDeleteId = run.schedule_id;
        render();
        return;
      }
      try {
        await ctx.invokeCommand("timeline.delete_run", {
          request_key: `rk_del_${run.schedule_id}_${Date.now()}`,
          project_id: ctx.projectId,
          schedule_id: run.schedule_id,
        });
        confirmDeleteId = null;
        if (editingRun?.schedule_id === run.schedule_id) {
          editingRun = null;
          showScheduleForm = false;
        }
        if (focusedEventKey === run.schedule_id) focusedEventKey = null;
        ctx.notify("info", `Removed scheduled run "${run.title}".`);
        await loadAgenda();
      } catch (err) {
        ctx.notify("error", err instanceof Error ? err.message : String(err));
      }
    };

    const protocolTitleFor = (protocolId: string): string => {
      if (!protocolId) return "";
      const matched = ctx.protocols.find((p) => p.protocol_id === protocolId);
      return matched?.title || protocolId;
    };

    const runSubtitleFor = (run: ScheduledRunItem): string => {
      if (run.protocol_id) {
        return `${protocolTitleFor(run.protocol_id)} · ${run.sample_count} sample(s)`;
      }
      return run.sample_count > 1 ? `General lab event · ${run.sample_count} items` : "General lab event";
    };

    const buildRunActionButtons = (run: ScheduledRunItem, compact = false): HTMLElement[] => {
      if(ctx.asOf)return [];
      const sz = compact ? " tl-btn-sm" : "";
      const editBtn = domEl(doc, "button", {
        className: `cp-btn${sz}`,
        text: "Edit",
        attrs: { type: "button", "data-testid": `tl-edit-${run.schedule_id}` },
      });
      editBtn.onclick = () => startEditRun(run);

      const isConfirmingDel = confirmDeleteId === run.schedule_id;
      const removeBtn = domEl(doc, "button", {
        className: isConfirmingDel ? `cp-btn tl-btn-danger${sz}` : `cp-btn tl-btn-ghost${sz}`,
        text: isConfirmingDel ? "Confirm Remove" : "Remove",
        attrs: { type: "button", "data-testid": `tl-remove-${run.schedule_id}` },
      });
      removeBtn.onclick = () => void deleteRun(run);

      if (run.status !== "planned") {
        const restoreBtn = domEl(doc, "button", {
          className: `cp-btn${sz}`,
          text: "Restore",
          attrs: { type: "button", "data-testid": `tl-restore-${run.schedule_id}` },
        });
        restoreBtn.onclick = () => void updateRunStatus(run, "planned", `Restored "${run.title}" to schedule.`);
        return [editBtn, restoreBtn, removeBtn];
      }

      const doneBtn = domEl(doc, "button", {
        className: `cp-btn${sz}`,
        text: "Done",
        attrs: { type: "button", "data-testid": `tl-done-${run.schedule_id}` },
      });
      doneBtn.onclick = () => void updateRunStatus(run, "completed", `Marked "${run.title}" as completed.`);

      const cancelRunBtn = domEl(doc, "button", {
        className: `cp-btn tl-btn-ghost${sz}`,
        text: "Cancel",
        attrs: { type: "button", "data-testid": `tl-cancel-${run.schedule_id}` },
      });
      cancelRunBtn.onclick = () => void updateRunStatus(run, "cancelled", `Cancelled "${run.title}".`);

      if (run.protocol_id) {
        const launchBtn = domEl(doc, "button", {
          className: `cp-btn primary${sz}`,
          text: "Start Run →",
          attrs: { type: "button" },
        });
        launchBtn.onclick = () => openRecordStage(run.protocol_id);
        return [launchBtn, doneBtn, editBtn, cancelRunBtn, removeBtn];
      }
      return [doneBtn, editBtn, cancelRunBtn, removeBtn];
    };

    const renderFilterTabs = <T extends string>(
      options: ReadonlyArray<readonly [T, string]>,
      active: T,
      onPick: (val: T) => void,
      testIdPrefix?: string,
    ): HTMLElement => {
      const bar = domEl(doc, "div", { className: "tl-ftabs", attrs: { role: "tablist" } });
      for (const [id, label] of options) {
        const btn = domEl(doc, "button", {
          className: `tl-ftab${active === id ? " active" : ""}`,
          text: label,
          attrs: {
            type: "button",
            role: "tab",
            "aria-selected": String(active === id),
            ...(testIdPrefix ? { "data-testid": `${testIdPrefix}-${id}` } : {}),
          },
        });
        btn.onclick = () => onPick(id);
        bar.append(btn);
      }
      return bar;
    };

    /** Right-hand 416px slide-over drawer for creating or editing a scheduled run / lab event. */
    const renderScheduleDrawer = (): HTMLElement => {
      const isEditing = Boolean(editingRun);
      const protoOptions = [
        { value: "", label: "None — General Lab Event" },
        ...ctx.protocols.map((p) => ({
          value: `${p.protocol_id}@${p.version}`,
          label: `${p.title} (v${p.version})`,
        })),
      ];
      let pickedProto =
        editingRun && editingRun.protocol_id
          ? protoOptions.find(
              (o) =>
                o.value === `${editingRun!.protocol_id}@${editingRun!.protocol_version}` ||
                o.value.startsWith(`${editingRun!.protocol_id}@`),
            )?.value ?? ""
          : "";

      const protoHost = domEl(doc, "div", { className: "cp-choice-host" });
      const submitBtn = domEl(doc, "button", {
        className: "cp-btn primary",
        text: isEditing ? "Save Changes" : pickedProto ? "Schedule Run" : "Add Event",
        attrs: { type: "button", "data-testid": "tl-form-submit" },
      });

      const handle = mountChoiceControl(protoHost, {
        mode: "editor",
        readonly: false,
        disabled: false,
        options: protoOptions,
        value: pickedProto,
        placeholder: "None — General Lab Event",
        label: "Protocol",
        presentation: choiceMenuPresentation(protoOptions.length),
        clearable: false,
        onChange: (val) => {
          pickedProto = val ?? "";
          submitBtn.textContent = isEditing ? "Save Changes" : pickedProto ? "Schedule Run" : "Add Event";
        },
      });
      addCleanup(() => handle.unmount());

      const titleIn = domEl(doc, "input", {
        className: "cp-input",
        attrs: {
          type: "text",
          placeholder: "e.g. Media change, Greenhouse check, or PCR Batch B…",
          "data-testid": "tl-form-title",
        },
      }) as HTMLInputElement;
      if (editingRun) titleIn.value = editingRun.title;

      const dateIn = domEl(doc, "input", {
        className: "cp-input",
        style: "font-variant-numeric:tabular-nums",
        attrs: { type: "date", "data-testid": "tl-form-date" },
      }) as HTMLInputElement;
      dateIn.value =
        (editingRun ? toDayKey(editingRun.scheduled_for) : "") || selectedDayKey || localDayKey(new Date());

      const timeIn = domEl(doc, "input", {
        className: "cp-input",
        style: "font-family:var(--font-mono);font-variant-numeric:tabular-nums",
        attrs: { type: "time", step: "1", "data-testid": "tl-form-time" },
      }) as HTMLInputElement;
      timeIn.value = editingRun ? extractTimeHms(editingRun.scheduled_for) : draftTimeHms;

      const presetRow = domEl(doc, "div", { className: "tl-preset-row" });
      for (const preset of TIME_PRESETS) {
        const pb = domEl(doc, "button", {
          className: "tl-preset-btn",
          text: preset,
          attrs: { type: "button" },
        });
        pb.onclick = () => {
          timeIn.value = preset;
        };
        presetRow.append(pb);
      }
      const nowPresetBtn = domEl(doc, "button", {
        className: "tl-preset-btn",
        text: "Now (UTC)",
        attrs: { type: "button" },
      });
      nowPresetBtn.onclick = () => {
        timeIn.value = utcNowHms();
      };
      presetRow.append(nowPresetBtn);

      const countIn = domEl(doc, "input", {
        className: "cp-input",
        style: "max-width:140px;font-variant-numeric:tabular-nums",
        attrs: { type: "number", min: "1", max: "500" },
      }) as HTMLInputElement;
      countIn.value = String(editingRun ? editingRun.sample_count : 1);

      const notesIn = domEl(doc, "textarea", {
        className: "cp-input tl-textarea",
        attrs: { rows: "3", placeholder: "Optional bench, reagent, environmental, or reminder notes…" },
      }) as HTMLTextAreaElement;
      if (editingRun) notesIn.value = editingRun.notes;

      const doSubmit = async () => {
        const [rawProtoId, protocol_version] = pickedProto ? pickedProto.split("@") : ["", ""];
        const finalProtoId = (rawProtoId ?? "").trim();
        const title = titleIn.value.trim() || (finalProtoId ? `${protocolTitleFor(finalProtoId)} Run` : "");
        if (!title) {
          ctx.notify("error", "Enter an event title (or select a protocol).");
          titleIn.focus();
          return;
        }
        const targetDay = dateIn.value || localDayKey(new Date());
        const hhmmss = normalizeTimeHms(timeIn.value);
        const scheduled_for = `${targetDay}T${hhmmss}.000Z`;
        const sample_count = Math.max(1, Number(countIn.value) || 1);
        const notes = notesIn.value.trim();
        submitBtn.disabled = true;
        try {
          if (editingRun) {
            const editedId = editingRun.schedule_id;
            await ctx.invokeCommand("timeline.update_run", {
              request_key: `rk_edit_${editedId}_${Date.now()}`,
              project_id: ctx.projectId,
              schedule_id: editedId,
              protocol_id: finalProtoId,
              protocol_version: finalProtoId ? (protocol_version ?? "") : "",
              title,
              scheduled_for,
              sample_count,
              notes,
            });
            editingRun = null;
            showScheduleForm = false;
            syncSelectedDay(targetDay);
            focusedEventKey = editedId;
            ctx.notify("success", `Updated "${title}" (${fmtDateShort(targetDay)} · ${hhmmss}).`);
          } else {
            const created = await ctx.invokeCommand<{ schedule_id?: string }>("timeline.schedule_run", {
              request_key: `rk_sched_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              project_id: ctx.projectId,
              ...(finalProtoId ? { protocol_id: finalProtoId, protocol_version: protocol_version ?? "" } : {}),
              title,
              scheduled_for,
              sample_count,
              notes,
            });
            showScheduleForm = false;
            syncSelectedDay(targetDay);
            focusedEventKey = created.result?.schedule_id ?? null;
            ctx.notify("success", `Added "${title}" on ${fmtDateShort(targetDay)} · ${hhmmss}.`);
          }
          await loadAgenda();
        } catch (err) {
          ctx.notify("error", err instanceof Error ? err.message : String(err));
        } finally {
          submitBtn.disabled = false;
        }
      };

      submitBtn.onclick = () => void doSubmit();
      titleIn.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          void doSubmit();
        }
      });

      const cancelBtn = domEl(doc, "button", {
        className: "cp-btn",
        text: "Cancel",
        attrs: { type: "button" },
      });
      cancelBtn.onclick = closeScheduleDrawer;

      const closeIconBtn = domEl(doc, "button", {
        className: "cp-btn tl-btn-icon tl-btn-ghost",
        text: "×",
        attrs: { type: "button", "aria-label": "Close drawer", title: "Close (Esc)" },
      });
      closeIconBtn.onclick = closeScheduleDrawer;

      const onEsc = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") closeScheduleDrawer();
      };
      const keyTarget = doc.defaultView ?? doc;
      keyTarget.addEventListener("keydown", onEsc as EventListener);
      addCleanup(() => keyTarget.removeEventListener("keydown", onEsc as EventListener));

      const drawer = domEl(
        doc,
        "aside",
        {
          className: "tl-drawer",
          attrs: { role: "dialog", "aria-modal": "true", "aria-label": isEditing ? "Edit Event" : "New Event", "data-testid": "tl-drawer" },
        },
        [
          domEl(doc, "div", { className: "tl-drawer-head" }, [
            domEl(doc, "div", {}, [
              domEl(doc, "h2", { className: "tl-drawer-title", text: isEditing ? "Edit Event" : "New Lab Event" }),
              domEl(doc, "div", {
                className: "tl-drawer-sub",
                text: `${fmtDayHeading(dateIn.value)} · Stored in UTC to exact second`,
              }),
            ]),
            closeIconBtn,
          ]),
          domEl(doc, "div", { className: "tl-drawer-body" }, [
            domEl(doc, "div", { className: "cp-field" }, [
              domEl(doc, "label", { text: "Event Title *" }),
              titleIn,
            ]),
            domEl(doc, "div", { className: "cp-field" }, [
              domEl(doc, "label", { text: "Linked Protocol (Optional)" }),
              protoHost,
            ]),
            domEl(doc, "div", { className: "tl-drawer-grid2" }, [
              domEl(doc, "div", { className: "cp-field" }, [domEl(doc, "label", { text: "Date" }), dateIn]),
              domEl(doc, "div", { className: "cp-field" }, [
                domEl(doc, "label", { text: "Time (HH:MM:SS)" }),
                timeIn,
              ]),
            ]),
            domEl(doc, "div", { className: "cp-field", style: "margin-top:-6px" }, [
              domEl(doc, "label", { text: "Quick Time Presets" }),
              presetRow,
            ]),
            domEl(doc, "div", { className: "cp-field" }, [
              domEl(doc, "label", { text: "Samples / Count" }),
              countIn,
            ]),
            domEl(doc, "div", { className: "cp-field" }, [
              domEl(doc, "label", { text: "Bench Notes" }),
              notesIn,
            ]),
          ]),
          domEl(doc, "div", { className: "tl-drawer-foot" }, [cancelBtn, submitBtn]),
        ],
      );

      const backdrop = domEl(doc, "div", { className: "tl-drawer-backdrop" }, [drawer]);
      backdrop.onclick = (ev) => {
        if (ev.target === backdrop) closeScheduleDrawer();
      };
      setTimeout(() => titleIn.focus(), 0);
      return backdrop;
    };

    const makeTimeRailBtn = (iso: string | null | undefined, labelPrefix?: string): HTMLElement => {
      const dk = toDayKey(iso);
      const hms = extractTimeHms(iso);
      const btn = domEl(
        doc,
        "button",
        {
          className: "tl-q-time-btn",
          attrs: {
            type: "button",
            ...(dk ? { title: `Open ${dk} in Day view (HH:MM:SS)` } : {}),
          },
        },
        [
          domEl(doc, "span", {
            className: "tl-q-date",
            text: labelPrefix ? `${labelPrefix} ${fmtDateShort(iso)}` : fmtDateShort(iso),
          }),
          renderTimeHms(doc, hms, { utc: true, className: "tl-q-hms" }),
        ],
      );
      if (dk) btn.onclick = () => jumpToCalendarDay(dk);
      return btn;
    };

    /** Bench Queue: Swiss timetable ledger with fixed monospace timestamp rail. */
    const renderQueueView = (data: AgendaPayload): HTMLElement => {
      const wrap = domEl(doc, "div", { className: "tl-list" });
      const overdue = data.checkpoints.filter((c) => c.status === "overdue");
      const dueToday = data.checkpoints.filter((c) => c.status === "due_today");
      const upcoming = data.checkpoints.filter((c) => c.status === "upcoming");
      const planned = data.scheduled_runs.filter((r) => r.status === "planned");
      const archivedRuns = data.scheduled_runs.filter((r) => r.status === "completed" || r.status === "cancelled");
      const allSealed = data.checkpoints.filter((c) => c.status === "sealed");
      const sealed = showAllSealed ? allSealed : allSealed.slice(0, 8);

      const allow = (bucket: "actionable" | "planned" | "sealed") => queueFilter === "all" || queueFilter === bucket;

      const addCheckpointSection = (heading: string, items: CheckpointItem[], showStatusPill: boolean) => {
        if (items.length === 0) return;
        wrap.append(
          domEl(doc, "div", { className: "tl-group-head" }, [
            domEl(doc, "span", { text: heading }),
            domEl(doc, "span", { className: "tl-hms", text: String(items.length) }),
          ]),
        );
        for (const cp of items) {
          const { subject, cohortTag } = splitRecordLabel(cp.record_label);
          const cleanStage = stripLeadingIndex(cp.stage_title);
          const iso = cp.status === "sealed" ? cp.sealed_at : cp.due_at;
          const openBtn = domEl(doc, "button", {
            className: cp.status === "sealed" ? "cp-btn tl-btn-sm" : "cp-btn primary tl-btn-sm",
            text: cp.status === "sealed" ? "Inspect" : "Open Stage →",
            attrs: { type: "button" },
          });
          openBtn.onclick = () => openRecordStage(cp.protocol_id, cp.record_id, cp.stage_id);
          const actions: HTMLElement[] = [];
          if (showStatusPill) {
            actions.push(
              domEl(doc, "span", {
                className: `tl-pill ${cp.status}`,
                text: cp.status === "overdue" ? "Overdue" : cp.status === "due_today" ? "Due Today" : "Upcoming",
              }),
            );
          }
          actions.push(openBtn);
          wrap.append(
            domEl(doc, "div", { className: "tl-q-row" }, [
              makeTimeRailBtn(iso, cp.status === "sealed" ? "Sealed" : "Due"),
              domEl(doc, "div", { className: "tl-q-main" }, [
                domEl(doc, "span", { className: `tl-dot ${cp.status}` }),
                domEl(doc, "div", { className: "tl-q-body" }, [
                  domEl(doc, "div", { className: "tl-q-title" }, [
                    doc.createTextNode(subject),
                    domEl(doc, "span", { className: "tl-q-title-sep", text: "·" }),
                    domEl(doc, "span", {
                      className: "tl-q-title-stage",
                      text: `Stage ${cp.stage_ordinal}/${cp.total_stages}: ${cleanStage}`,
                    }),
                  ]),
                  domEl(doc, "div", {
                    className: "tl-q-meta",
                    text: [cohortTag, cp.protocol_title].filter(Boolean).join(" · "),
                  }),
                ]),
              ]),
              domEl(doc, "div", { className: "tl-row-actions" }, actions),
            ]),
          );
        }
      };

      if (allow("actionable")) {
        addCheckpointSection("Overdue Stage Checkpoints", overdue, true);
        addCheckpointSection("Due Today on Bench", dueToday, true);
        addCheckpointSection("Upcoming Multi-Stage Checkpoints", upcoming, false);
      }

      if (allow("planned") && planned.length > 0) {
        wrap.append(
          domEl(doc, "div", { className: "tl-group-head" }, [
            domEl(doc, "span", { text: "Planned Runs & Lab Events" }),
            domEl(doc, "span", { className: "tl-hms", text: String(planned.length) }),
          ]),
        );
        for (const run of planned) {
          wrap.append(
            domEl(doc, "div", { className: "tl-q-row" }, [
              makeTimeRailBtn(run.scheduled_for),
              domEl(doc, "div", { className: "tl-q-main" }, [
                domEl(doc, "span", { className: "tl-dot planned" }),
                domEl(doc, "div", { className: "tl-q-body" }, [
                  domEl(doc, "div", { className: "tl-q-title", text: run.title }),
                  domEl(doc, "div", {
                    className: "tl-q-meta",
                    text: [runSubtitleFor(run), run.notes].filter(Boolean).join(" · "),
                  }),
                ]),
              ]),
              domEl(doc, "div", { className: "tl-row-actions" }, buildRunActionButtons(run, true)),
            ]),
          );
        }
      }

      if (allow("planned") && data.federated_events.length > 0) {
        wrap.append(
          domEl(doc, "div", { className: "tl-group-head" }, [
            domEl(doc, "span", { text: "Federated Lab Events — Meetings, Calibrations & Expirations" }),
            domEl(doc, "span", { className: "tl-hms", text: String(data.federated_events.length) }),
          ]),
        );
        for (const ev of data.federated_events.slice(0, 12)) {
          const actions: HTMLElement[] = [domEl(doc, "span", { className: "tl-pill upcoming", text: ev.source_title })];
          if (ev.target_menu_id && ctx.navigateTo) {
            const modBtn = domEl(doc, "button", {
              className: "cp-btn tl-btn-sm",
              text: "Open Module →",
              attrs: { type: "button" },
            });
            modBtn.onclick = () => ctx.navigateTo?.({ view: ev.target_menu_id! });
            actions.push(modBtn);
          }
          wrap.append(
            domEl(doc, "div", { className: "tl-q-row" }, [
              makeTimeRailBtn(ev.at),
              domEl(doc, "div", { className: "tl-q-main" }, [
                domEl(doc, "span", { className: "tl-dot upcoming" }),
                domEl(doc, "div", { className: "tl-q-body" }, [
                  domEl(doc, "div", { className: "tl-q-title", text: ev.title }),
                  ev.meta ? domEl(doc, "div", { className: "tl-q-meta", text: ev.meta }) : null,
                ]),
              ]),
              domEl(doc, "div", { className: "tl-row-actions" }, actions),
            ]),
          );
        }
      }

      if (allow("sealed")) {
        addCheckpointSection(
          allSealed.length > sealed.length ? `Recently Sealed Stages (${sealed.length} of ${allSealed.length})` : "Sealed Stages",
          sealed,
          false,
        );
        if (allSealed.length > 8) {
          const toggleBtn = domEl(doc, "button", {
            className: "cp-btn tl-btn-sm tl-btn-ghost",
            text: showAllSealed ? "Show fewer sealed stages" : `Show all ${allSealed.length} sealed stages`,
            attrs: { type: "button" },
          });
          toggleBtn.onclick = () => {
            showAllSealed = !showAllSealed;
            render();
          };
          wrap.append(domEl(doc, "div", { className: "tl-q-more" }, [toggleBtn]));
        }

        if (archivedRuns.length > 0) {
          wrap.append(
            domEl(doc, "div", { className: "tl-group-head" }, [
              domEl(doc, "span", { text: "Completed & Cancelled Runs" }),
              domEl(doc, "span", { className: "tl-hms", text: String(archivedRuns.length) }),
            ]),
          );
          for (const run of archivedRuns.slice(0, 12)) {
            wrap.append(
              domEl(doc, "div", { className: "tl-q-row" }, [
                makeTimeRailBtn(run.scheduled_for),
                domEl(doc, "div", { className: "tl-q-main" }, [
                  domEl(doc, "span", {
                    className: `tl-dot ${run.status === "completed" ? "sealed" : "cancelled"}`,
                  }),
                  domEl(doc, "div", { className: "tl-q-body" }, [
                    domEl(doc, "div", { className: "tl-q-title", text: run.title }),
                    domEl(doc, "div", { className: "tl-q-meta", text: runSubtitleFor(run) }),
                  ]),
                ]),
                domEl(doc, "div", { className: "tl-row-actions" }, [
                  domEl(doc, "span", {
                    className: `tl-pill ${run.status === "completed" ? "sealed" : ""}`,
                    text: run.status === "completed" ? "Completed" : "Cancelled",
                  }),
                  ...buildRunActionButtons(run, true),
                ]),
              ]),
            );
          }
        }
      }

      if (wrap.childElementCount === 0) {
        wrap.append(
          domEl(doc, "div", { className: "tl-empty" }, [
            domEl(doc, "span", {
              text:
                queueFilter === "all"
                  ? "No temporal checkpoints or planned runs yet. Seal Stage 1 of a protocol or add an event to populate the schedule."
                  : `No items in "${queueFilter}" right now.`,
            }),
          ]),
        );
      }
      return wrap;
    };

    const buildEventActions = (ev: DayEvent): HTMLElement[] => {
      if (ev.scheduledRun) return buildRunActionButtons(ev.scheduledRun, true);
      if (ev.onOpen) {
        const btn = domEl(doc, "button", {
          className: ev.tone === "sealed" ? "cp-btn tl-btn-sm" : "cp-btn primary tl-btn-sm",
          text: ev.openLabel || "Open →",
          attrs: { type: "button" },
        });
        btn.onclick = ev.onOpen;
        return [btn];
      }
      return [];
    };

    /** Calendar tab: full-width single-row control header + view-specific layouts per scale. */
    const renderCalendarView = (data: AgendaPayload): HTMLElement => {
      const todayKey = localDayKey(today);
      const nowHms = utcNowHms(ctx.asOf ? today : new Date());
      const selDateObj = parseDayKeyToNoon(selectedDayKey) ?? new Date(calYear, calMonth, 1, 12);
      const weekStartOffset = (selDateObj.getDay() + 6) % 7;
      const weekStartDate = new Date(
        selDateObj.getFullYear(),
        selDateObj.getMonth(),
        selDateObj.getDate() - weekStartOffset,
        12,
      );
      const weekEndDate = new Date(
        weekStartDate.getFullYear(),
        weekStartDate.getMonth(),
        weekStartDate.getDate() + 6,
        12,
      );
      const weekStartKey = localDayKey(weekStartDate);

      const headingLabel =
        calZoom === "year"
          ? String(calYear)
          : calZoom === "day"
            ? fmtDayHeading(selectedDayKey)
            : calZoom === "week"
              ? weekStartDate.getFullYear() === weekEndDate.getFullYear()
                ? `${weekStartDate.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${weekEndDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
                : `${weekStartDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })} – ${weekEndDate.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
              : new Date(calYear, calMonth, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });

      const prevBtn = domEl(doc, "button", {
        className: "tl-step-btn",
        text: "←",
        attrs: { type: "button", "aria-label": `Previous ${calZoom}`, title: `Previous ${calZoom}` },
      });
      const todayBtn = domEl(doc, "button", {
        className: "tl-step-btn",
        text: "Today",
        attrs: { type: "button" },
      });
      const nextBtn = domEl(doc, "button", {
        className: "tl-step-btn",
        text: "→",
        attrs: { type: "button", "aria-label": `Next ${calZoom}`, title: `Next ${calZoom}` },
      });

      const stepCalendar = (dir: -1 | 1) => {
        userManuallyNavigatedCalendar = true;
        if (calZoom === "year") {
          calYear += dir;
          selectedDayKey = `${String(calYear).padStart(4, "0")}-${String(calMonth + 1).padStart(2, "0")}-01`;
        } else if (calZoom === "day") {
          syncSelectedDay(shiftDayKey(selectedDayKey, dir));
        } else if (calZoom === "week") {
          syncSelectedDay(shiftDayKey(selectedDayKey, dir * 7));
        } else {
          calMonth += dir;
          if (calMonth < 0) {
            calMonth = 11;
            calYear -= 1;
          } else if (calMonth > 11) {
            calMonth = 0;
            calYear += 1;
          }
          selectedDayKey = `${String(calYear).padStart(4, "0")}-${String(calMonth + 1).padStart(2, "0")}-01`;
        }
        render();
      };
      prevBtn.onclick = () => stepCalendar(-1);
      nextBtn.onclick = () => stepCalendar(1);
      todayBtn.onclick = () => {
        userManuallyNavigatedCalendar = true;
        syncSelectedDay(localDayKey(today));
        render();
      };
      const stepper = domEl(doc, "div", { className: "tl-stepper" }, [prevBtn, todayBtn, nextBtn]);

      const jumpControls: HTMLElement[] = [];
      if (calZoom !== "year") {
        const monthJumpHost = domEl(doc, "div", {
          className: "tl-month-host",
          attrs: { "data-testid": "tl-cal-month-jump" },
        });
        const monthJumpHandle = mountChoiceControl(monthJumpHost, {
          mode: "compact",
          readonly: false,
          disabled: false,
          options: MONTH_SHORT.map((m, idx) => ({ value: String(idx), label: m })),
          value: String(calMonth),
          placeholder: "Month",
          presentation: "select",
          clearable: false,
          onChange: (val) => {
            const nextM = Number(val);
            if (!Number.isFinite(nextM) || nextM < 0 || nextM > 11) return;
            userManuallyNavigatedCalendar = true;
            calMonth = nextM;
            selectedDayKey = `${String(calYear).padStart(4, "0")}-${String(calMonth + 1).padStart(2, "0")}-01`;
            render();
          },
        });
        addCleanup(() => monthJumpHandle.unmount());
        jumpControls.push(monthJumpHost);
      }

      const yearInput = domEl(doc, "input", {
        className: "cp-input tl-year-in",
        attrs: {
          type: "number",
          min: "1600",
          max: "2200",
          value: String(calYear),
          "aria-label": "Jump to year",
          "data-testid": "tl-cal-year-jump",
        },
      }) as HTMLInputElement;
      yearInput.onchange = () => {
        const y = Number.parseInt(yearInput.value, 10);
        if (!Number.isFinite(y) || y < 1600 || y > 2200) return;
        userManuallyNavigatedCalendar = true;
        calYear = y;
        selectedDayKey = `${String(calYear).padStart(4, "0")}-${String(calMonth + 1).padStart(2, "0")}-01`;
        render();
      };
      jumpControls.push(yearInput);

      const earliestProjectDay = [
        ...data.scheduled_runs.map((r) => toDayKey(r.scheduled_for)),
        ...data.federated_events.map((e) => toDayKey(e.at)),
        ...data.checkpoints.map((c) => toDayKey(c.due_at || c.sealed_at)),
      ]
        .filter(Boolean)
        .sort()[0];
      const studyEraBtn =
        earliestProjectDay && !earliestProjectDay.startsWith(`${String(calYear).padStart(4, "0")}-`)
          ? (() => {
              const b = domEl(doc, "button", {
                className: "cp-btn tl-btn-sm",
                text: `Study Era (${earliestProjectDay.slice(0, 4)})`,
                attrs: { type: "button", "data-testid": "tl-jump-study-era" },
              });
              b.onclick = () => {
                userManuallyNavigatedCalendar = true;
                syncSelectedDay(earliestProjectDay);
                render();
              };
              return b;
            })()
          : null;

      const filterTabs = renderFilterTabs(
        [
          ["all", "All"],
          ["checkpoints", "Stages"],
          ["planned", "Planned"],
          ["federated", "Events"],
        ] as const,
        calFilter,
        (fid) => {
          calFilter = fid;
          render();
        },
        "tl-cal-filter",
      );

      // Bucket filtered events by YYYY-MM-DD, sorted strictly by HH:MM:SS
      const byDay = new Map<string, DayEvent[]>();
      const pushDay = (iso: string | null | undefined, ev: Omit<DayEvent, "iso" | "timeHms">) => {
        if (calFilter !== "all" && ev.category !== calFilter) return;
        const dk = toDayKey(iso);
        if (!dk) return;
        const arr = byDay.get(dk) ?? [];
        arr.push({ ...ev, iso: iso || `${dk}T09:00:00.000Z`, timeHms: extractTimeHms(iso) });
        byDay.set(dk, arr);
      };

      for (const cp of data.checkpoints) {
        const { subject, cohortTag } = splitRecordLabel(cp.record_label);
        const stageClean = stripLeadingIndex(cp.stage_title);
        pushDay(cp.due_at || cp.sealed_at, {
          key: cp.checkpoint_id,
          category: "checkpoints",
          label: `${cp.record_label}: ${stageClean}`,
          subject,
          cohortTag,
          stageClean,
          stageCode: `S${cp.stage_ordinal}`,
          tone: cp.status,
          badge: cp.status === "sealed" ? "Sealed" : `Stage ${cp.stage_ordinal}/${cp.total_stages}`,
          subtitle: cp.protocol_title,
          onOpen: () => openRecordStage(cp.protocol_id, cp.record_id, cp.stage_id),
          openLabel: cp.status === "sealed" ? "Inspect" : "Open Stage →",
        });
      }
      for (const run of data.scheduled_runs) {
        pushDay(run.scheduled_for, {
          key: run.schedule_id,
          category: "planned",
          label: run.title,
          subject: run.title,
          tone: run.status === "completed" ? "sealed" : run.status === "cancelled" ? "cancelled" : "planned",
          badge:
            run.status === "completed"
              ? "Completed"
              : run.status === "cancelled"
                ? "Cancelled"
                : run.protocol_id
                  ? "Planned Run"
                  : "Lab Event",
          subtitle: runSubtitleFor(run),
          notes: run.notes || undefined,
          draggableScheduleId: !ctx.asOf && run.status === "planned" ? run.schedule_id : undefined,
          onOpen: run.protocol_id ? () => openRecordStage(run.protocol_id) : undefined,
          scheduledRun: run,
        });
      }
      for (const ev of data.federated_events) {
        pushDay(ev.at, {
          key: ev.event_id,
          category: "federated",
          label: ev.title,
          subject: ev.title,
          tone: "upcoming",
          badge: ev.source_title,
          subtitle: ev.meta || ev.kind,
          onOpen: ev.target_menu_id && ctx.navigateTo ? () => ctx.navigateTo?.({ view: ev.target_menu_id! }) : undefined,
          openLabel: "Open Module →",
        });
      }
      for (const arr of byDay.values()) arr.sort((a, b) => a.timeHms.localeCompare(b.timeHms));
      const sortedEventDays = Array.from(byDay.keys()).sort();
      const adj = findAdjacentDays(sortedEventDays, selectedDayKey);

      const buildDropHandlers = (el: HTMLElement, dk: string) => {
        el.ondragover = (ev) => {
          if (!draggingScheduleId) return;
          ev.preventDefault();
          el.classList.add("is-drop-target");
        };
        el.ondragleave = () => el.classList.remove("is-drop-target");
        el.ondrop = (ev) => {
          ev.preventDefault();
          el.classList.remove("is-drop-target");
          const schedId = draggingScheduleId || ev.dataTransfer?.getData("text/plain") || "";
          draggingScheduleId = null;
          if (schedId) void rescheduleRunToDay(schedId, dk);
        };
      };

      const makeAdjJumpChips = (): HTMLElement[] => {
        const chips: HTMLElement[] = [];
        if (adj.prev) {
          const pb = domEl(doc, "button", {
            className: "tl-jump-chip",
            text: `‹ ${formatJumpLabel(adj.prev, selectedDayKey)}`,
            attrs: { type: "button", title: `Jump to previous event day (${adj.prev})`, "data-testid": "tl-day-prev-event" },
          });
          pb.onclick = () => {
            userManuallyNavigatedCalendar = true;
            syncSelectedDay(adj.prev!);
            focusedEventKey = null;
            render();
          };
          chips.push(pb);
        }
        if (adj.next) {
          const nb = domEl(doc, "button", {
            className: "tl-jump-chip",
            text: `${formatJumpLabel(adj.next, selectedDayKey)} ›`,
            attrs: { type: "button", title: `Jump to next event day (${adj.next})`, "data-testid": "tl-day-next-event" },
          });
          nb.onclick = () => {
            userManuallyNavigatedCalendar = true;
            syncSelectedDay(adj.next!);
            focusedEventKey = null;
            render();
          };
          chips.push(nb);
        }
        return chips;
      };

      /** 1. DAY VIEW — 24h vertical chronograph accurate to HH:MM:SS. */
      const renderDayView = (): HTMLElement => {
        const hourPx = 56;
        const totalPx = 24 * hourPx;
        const minCardPx = 82;
        const evs = byDay.get(selectedDayKey) ?? [];
        const scroll = domEl(doc, "div", { className: "tl-day-scroll", attrs: { "data-testid": "tl-day-view" } });

        const distinctHours = Array.from(new Set(evs.map((e) => Math.floor(secondsOfDay(e.timeHms) / 3600)))).sort(
          (a, b) => a - b,
        );
        const hourJumpChips =
          distinctHours.length > 1
            ? distinctHours.map((h) => {
                const hh = String(h).padStart(2, "0");
                const hb = domEl(doc, "button", {
                  className: "tl-jump-chip tl-hms",
                  text: `${hh}:00`,
                  attrs: { type: "button", title: `Scroll to ${hh}:00:00 UTC` },
                });
                hb.onclick = () => {
                  scroll.scrollTo({ top: Math.max(0, h * hourPx - 16), behavior: "smooth" });
                };
                return hb;
              })
            : [];

        scroll.append(
          domEl(doc, "div", { className: "tl-day-subbar" }, [
            domEl(doc, "div", { className: "tl-day-subbar-left" }, [
              domEl(doc, "span", {
                text: evs.length === 0 ? "No events scheduled" : `${evs.length} event${evs.length === 1 ? "" : "s"}`,
              }),
              ...makeAdjJumpChips(),
            ]),
            domEl(doc, "div", { className: "tl-day-subbar-right" }, [
              ...hourJumpChips,
              domEl(doc, "span", {
                className: "tl-time-chip tl-hms",
                text: `${selectedDayKey} · 00:00:00–23:59:59 UTC`,
              }),
            ]),
          ]),
        );

        const gutter = domEl(doc, "div", { className: "tl-day-gutter", style: `height:${totalPx}px` });
        const canvas = domEl(doc, "div", { className: "tl-day-canvas", style: `height:${totalPx}px` });
        for (let h = 0; h < 24; h += 1) {
          const hh = String(h).padStart(2, "0");
          gutter.append(
            renderTimeHms(doc, `${hh}:00:00`, {
              className: `tl-day-hour-lbl${h === 0 ? " is-first" : ""}${h % 6 === 0 && h > 0 ? " is-major" : ""}`,
            }),
          );
          (gutter.lastElementChild as HTMLElement).style.top = `${h * hourPx}px`;

          const slot = domEl(
            doc,
            "div",
            {
              className: `tl-day-slot${h % 6 === 0 && h > 0 ? " is-major" : ""}`,
              style: `top:${h * hourPx}px;height:${hourPx}px`,
              attrs: { title: `Click to schedule an event at ${hh}:00:00 UTC`, "data-testid": `tl-day-slot-${hh}` },
            },
            [domEl(doc, "span", { className: "tl-day-slot-hint", text: `+ ${hh}:00:00 UTC` })],
          );
          slot.onclick = () => openNewScheduleForDay(selectedDayKey, `${hh}:00:00`);
          canvas.append(slot, domEl(doc, "div", { className: "tl-day-half", style: `top:${h * hourPx + hourPx / 2}px` }));
        }

        if (selectedDayKey === todayKey) {
          const nowTop = (secondsOfDay(nowHms) / 86_400) * totalPx;
          canvas.append(
            domEl(doc, "div", {
              className: "tl-now-line",
              style: `top:${nowTop.toFixed(1)}px`,
              attrs: { title: `Current UTC time: ${nowHms}` },
            }),
          );
        }

        // Cluster-scoped greedy column packing so simultaneous HH:MM:SS events sit cleanly side-by-side
        const placed = evs.map((ev) => {
          const top = Math.min(totalPx - minCardPx - 2, Math.round((secondsOfDay(ev.timeHms) / 86_400) * totalPx));
          return { ev, top, bottom: top + minCardPx, col: 0, colCount: 1 };
        });
        let clusterStart = 0;
        let clusterEnd = -1;
        let colBottoms: number[] = [];
        const flushCluster = (endIdx: number) => {
          const count = Math.max(1, colBottoms.length);
          for (let i = clusterStart; i < endIdx; i += 1) placed[i]!.colCount = count;
        };
        for (let i = 0; i < placed.length; i += 1) {
          const it = placed[i]!;
          if (i > clusterStart && it.top >= clusterEnd) {
            flushCluster(i);
            clusterStart = i;
            colBottoms = [];
            clusterEnd = -1;
          }
          let col = colBottoms.findIndex((b) => it.top >= b + 4);
          if (col === -1) {
            col = colBottoms.length;
            colBottoms.push(0);
          }
          colBottoms[col] = it.bottom;
          it.col = col;
          clusterEnd = Math.max(clusterEnd, it.bottom);
        }
        if (placed.length > 0) flushCluster(placed.length);

        for (const p of placed) {
          const leftPct = (p.col / p.colCount) * 100;
          const widthPct = 100 / p.colCount;
          const pillText = p.ev.stageCode ? `${p.ev.stageCode} · ${p.ev.badge}` : p.ev.badge;
          const card = domEl(
            doc,
            "button",
            {
              className: `tl-day-event ${p.ev.tone}${focusedEventKey === p.ev.key ? " is-focused" : ""}`,
              style: `top:${p.top}px;height:${minCardPx}px;left:calc(${leftPct.toFixed(4)}% + 6px);width:calc(${widthPct.toFixed(4)}% - 12px)`,
              attrs: {
                type: "button",
                title: `${p.ev.timeHms} UTC · ${p.ev.label} (${p.ev.badge})`,
                "data-testid": `tl-day-event-${p.ev.key}`,
              },
            },
            [
              domEl(doc, "div", { className: "tl-day-event-top" }, [
                renderTimeHms(doc, p.ev.timeHms, { utc: true, className: "tl-day-event-time" }),
                domEl(doc, "span", { className: `tl-pill ${p.ev.tone}`, text: pillText }),
              ]),
              domEl(doc, "div", { className: "tl-day-event-title", text: p.ev.subject }),
              domEl(doc, "div", {
                className: "tl-day-event-sub",
                text: p.ev.stageClean || p.ev.subtitle,
              }),
            ],
          );
          card.onclick = (e) => {
            e.stopPropagation();
            focusedEventKey = p.ev.key;
            render();
          };
          canvas.append(card);
        }

        scroll.append(domEl(doc, "div", { className: "tl-day-wrap" }, [gutter, canvas]));
        const dayKeyForScroll = selectedDayKey;
        const firstHour = distinctHours.length > 0 ? Math.max(0, distinctHours[0]! - 1) : 7;
        scroll.addEventListener(
          "scroll",
          () => {
            if (selectedDayKey === dayKeyForScroll) {
              lastDayScrollKey = dayKeyForScroll;
              lastDayScrollTop = scroll.scrollTop;
            }
          },
          { passive: true },
        );
        requestAnimationFrame(() => {
          if (lastDayScrollKey === dayKeyForScroll) {
            scroll.scrollTop = lastDayScrollTop;
          } else {
            lastDayScrollKey = dayKeyForScroll;
            const targetTop = Math.max(0, firstHour * hourPx - 16);
            lastDayScrollTop = targetTop;
            scroll.scrollTop = targetTop;
          }
        });
        return scroll;
      };

      /** 2. WEEK VIEW — full-width 7-column 24h proportional time-grid (ends 76px narrow-card cramping). */
      const renderWeekView = (): HTMLElement => {
        const hourPx = 44;
        const totalPx = 24 * hourPx;
        const scroll = domEl(doc, "div", { className: "tl-wk-scroll", attrs: { "data-testid": "tl-week-grid" } });

        const headRow = domEl(doc, "div", { className: "tl-wk-head-row" }, [
          domEl(doc, "div", { className: "tl-wk-corner", text: "UTC" }),
        ]);
        const bodyRow = domEl(doc, "div", { className: "tl-wk-body-row" });
        const gutter = domEl(doc, "div", { className: "tl-wk-gutter", style: `height:${totalPx}px` });
        for (let h = 0; h < 24; h += 1) {
          const hh = String(h).padStart(2, "0");
          const lbl = renderTimeHms(doc, `${hh}:00:00`, {
            className: `tl-day-hour-lbl${h === 0 ? " is-first" : ""}${h % 6 === 0 && h > 0 ? " is-major" : ""}`,
          });
          lbl.style.top = `${h * hourPx}px`;
          lbl.style.fontSize = "10px";
          gutter.append(lbl);
        }
        bodyRow.append(gutter);

        let earliestWeekHour = 24;

        for (let i = 0; i < 7; i += 1) {
          const d = new Date(
            weekStartDate.getFullYear(),
            weekStartDate.getMonth(),
            weekStartDate.getDate() + i,
            12,
          );
          const dk = localDayKey(d);
          const evs = byDay.get(dk) ?? [];
          for (const ev of evs) {
            earliestWeekHour = Math.min(earliestWeekHour, Math.floor(secondsOfDay(ev.timeHms) / 3600));
          }

          const addBtn = domEl(doc, "button", {
            className: "tl-cell-add",
            text: "+",
            attrs: { type: "button", title: `Add event on ${fmtDateShort(dk)}` },
          });
          addBtn.onclick = (e) => {
            e.stopPropagation();
            openNewScheduleForDay(dk);
          };

          const numBtn = domEl(doc, "button", {
            className: `tl-wk-num-btn${dk === todayKey ? " is-today" : ""}`,
            text: String(d.getDate()),
            attrs: { type: "button", title: `Open ${fmtDateShort(dk)} in Day view (HH:MM:SS)` },
          });
          numBtn.onclick = (e) => {
            e.stopPropagation();
            jumpToCalendarDay(dk);
          };

          const head = domEl(doc, "div", { className: `tl-wk-head${dk === selectedDayKey ? " is-selected" : ""}` }, [
            domEl(doc, "div", {}, [
              domEl(doc, "div", { className: "tl-wk-dow" }, [
                doc.createTextNode(d.toLocaleDateString("en-US", { weekday: "short" })),
                evs.length > 0 ? domEl(doc, "span", { className: "tl-wk-head-count", text: `· ${evs.length}` }) : null,
              ]),
              numBtn,
            ]),
            addBtn,
          ]);
          head.onclick = () => {
            syncSelectedDay(dk);
            render();
          };
          head.ondblclick = () => jumpToCalendarDay(dk);
          headRow.append(head);

          const col = domEl(doc, "div", {
            className: `tl-wk-col${dk === selectedDayKey ? " is-selected" : ""}`,
            style: `height:${totalPx}px`,
            attrs: { "data-testid": `tl-wday-${dk}` },
          });
          buildDropHandlers(col, dk);

          for (let h = 0; h < 24; h += 1) {
            const hh = String(h).padStart(2, "0");
            const slot = domEl(doc, "div", {
              className: `tl-wk-slot${h % 6 === 0 && h > 0 ? " is-major" : ""}`,
              style: `top:${h * hourPx}px;height:${hourPx}px`,
              attrs: { title: `Click to schedule on ${dk} at ${hh}:00:00 UTC` },
            });
            slot.onclick = () => openNewScheduleForDay(dk, `${hh}:00:00`);
            col.append(slot, domEl(doc, "div", { className: "tl-wk-half", style: `top:${h * hourPx + hourPx / 2}px` }));
          }

          if (dk === todayKey) {
            const nowTop = (secondsOfDay(nowHms) / 86_400) * totalPx;
            col.append(domEl(doc, "div", { className: "tl-now-line", style: `top:${nowTop.toFixed(1)}px` }));
          }

          // Group events within 35 minutes into compact stacked cards (zero narrow 60px slivers)
          const groups: DayEvent[][] = [];
          for (const ev of evs) {
            const sec = secondsOfDay(ev.timeHms);
            const last = groups[groups.length - 1];
            if (last && sec - secondsOfDay(last[0]!.timeHms) <= 2100) {
              last.push(ev);
            } else {
              groups.push([ev]);
            }
          }

          let prevBottom = -8;
          for (const group of groups) {
            const rep = group[0]!;
            const rawTop = Math.round((secondsOfDay(rep.timeHms) / 86_400) * totalPx);
            const estHeight = group.length === 1 ? 52 : 38 + group.length * 20;
            const top = Math.min(totalPx - estHeight - 2, Math.max(rawTop, prevBottom + 4));
            prevBottom = top + estHeight;

            const isAnyFocused = group.some((g) => g.key === focusedEventKey);
            const groupTone = group.some((g) => g.tone === "overdue")
              ? "overdue"
              : group.some((g) => g.tone === "due_today")
                ? "due_today"
                : group.every((g) => g.tone === "sealed")
                  ? "sealed"
                  : rep.tone;

            if (group.length === 1) {
              const card = domEl(
                doc,
                "button",
                {
                  className: `tl-wk-card ${groupTone}${isAnyFocused ? " is-focused" : ""}`,
                  style: `top:${top}px;min-height:48px`,
                  attrs: {
                    type: "button",
                    title: `${rep.timeHms} UTC · ${rep.label} (${rep.badge})`,
                    ...(rep.draggableScheduleId ? { draggable: "true" } : {}),
                  },
                },
                [
                  domEl(doc, "div", { className: "tl-wk-card-top" }, [
                    renderTimeHms(doc, rep.timeHms),
                    rep.stageCode ? domEl(doc, "span", { className: "tl-wk-card-code", text: rep.stageCode }) : null,
                  ]),
                  domEl(doc, "div", { className: "tl-wk-card-title", text: rep.subject }),
                  domEl(doc, "div", { className: "tl-wk-card-sub", text: rep.stageClean || rep.badge }),
                ],
              );
              card.onclick = (e) => {
                e.stopPropagation();
                syncSelectedDay(dk);
                focusedEventKey = rep.key;
                render();
              };
              if (rep.draggableScheduleId) {
                card.ondragstart = (dragEv) => {
                  draggingScheduleId = rep.draggableScheduleId!;
                  dragEv.dataTransfer?.setData("text/plain", rep.draggableScheduleId!);
                };
                card.ondragend = () => {
                  draggingScheduleId = null;
                };
              }
              col.append(card);
            } else {
              const sameSubject = group.every((g) => g.subject === rep.subject);
              const rows = domEl(
                doc,
                "div",
                { className: "tl-wk-group-items" },
                group.map((g) => {
                  const rowBtn = domEl(
                    doc,
                    "button",
                    {
                      className: `tl-wk-group-row${focusedEventKey === g.key ? " is-focused" : ""}`,
                      attrs: { type: "button", title: `${g.timeHms} UTC · ${g.label}` },
                    },
                    [
                      g.stageCode
                        ? domEl(doc, "span", { className: "tl-wk-card-code", text: g.stageCode })
                        : domEl(doc, "span", { className: `tl-dot ${g.tone}` }),
                      domEl(doc, "span", {
                        className: "tl-wk-group-txt",
                        text: sameSubject ? g.stageClean || g.badge : g.subject,
                      }),
                    ],
                  );
                  rowBtn.onclick = (e) => {
                    e.stopPropagation();
                    syncSelectedDay(dk);
                    focusedEventKey = g.key;
                    render();
                  };
                  return rowBtn;
                }),
              );
              const card = domEl(
                doc,
                "div",
                {
                  className: `tl-wk-card ${groupTone}${isAnyFocused ? " is-focused" : ""}`,
                  style: `top:${top}px`,
                },
                [
                  domEl(doc, "div", { className: "tl-wk-card-top" }, [
                    renderTimeHms(doc, rep.timeHms),
                    domEl(doc, "span", { className: "tl-wk-card-code", text: `${group.length}` }),
                  ]),
                  sameSubject ? domEl(doc, "div", { className: "tl-wk-card-title", text: rep.subject }) : null,
                  rows,
                ],
              );
              card.onclick = () => {
                syncSelectedDay(dk);
                focusedEventKey = rep.key;
                render();
              };
              col.append(card);
            }
          }

          bodyRow.append(col);
        }

        scroll.append(headRow, bodyRow);
        const firstHour = earliestWeekHour < 24 ? Math.max(0, earliestWeekHour - 1) : 7;
        scroll.addEventListener(
          "scroll",
          () => {
            if (lastWeekScrollKey === weekStartKey) lastWeekScrollTop = scroll.scrollTop;
          },
          { passive: true },
        );
        requestAnimationFrame(() => {
          if (lastWeekScrollKey === weekStartKey) {
            scroll.scrollTop = lastWeekScrollTop;
          } else {
            lastWeekScrollKey = weekStartKey;
            const targetTop = Math.max(0, firstHour * hourPx - 14);
            lastWeekScrollTop = targetTop;
            scroll.scrollTop = targetTop;
          }
        });
        return scroll;
      };

      /** 3. MONTH VIEW — full-width 7-column hairline grid with disambiguated chips. */
      const renderMonthGrid = (): HTMLElement => {
        const firstOfMonth = new Date(calYear, calMonth, 1);
        const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
        const startOffset = (firstOfMonth.getDay() + 6) % 7;
        const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;
        const startDate = new Date(calYear, calMonth, 1 - startOffset);

        const grid = domEl(doc, "div", { className: "tl-cal-grid" });
        for (const dow of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]) {
          grid.append(domEl(doc, "div", { className: "tl-cal-dow", text: dow }));
        }

        for (let i = 0; i < totalCells; i += 1) {
          const cellDate = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + i);
          const dk = localDayKey(cellDate);
          const inMonth = cellDate.getMonth() === calMonth;
          const events = byDay.get(dk) ?? [];
          const cell = domEl(doc, "div", {
            className: `tl-cal-cell${inMonth ? "" : " is-other"}${dk === selectedDayKey ? " is-selected" : ""}`,
            attrs: { "data-testid": `tl-day-${dk}` },
          });
          cell.onclick = () => {
            syncSelectedDay(dk);
            render();
          };
          cell.ondblclick = () => jumpToCalendarDay(dk);
          buildDropHandlers(cell, dk);

          const dayBtn = domEl(doc, "button", {
            className: `tl-cal-day-btn${dk === todayKey ? " is-today" : ""}`,
            text: dk === todayKey ? `${cellDate.getDate()} · Today` : String(cellDate.getDate()),
            attrs: { type: "button", title: `Open ${fmtDateShort(dk)} in Day view (HH:MM:SS)` },
          });
          dayBtn.onclick = (e) => {
            e.stopPropagation();
            jumpToCalendarDay(dk);
          };

          const quickAddBtn = domEl(doc, "button", {
            className: "tl-cell-add",
            text: "+",
            attrs: {
              type: "button",
              title: `Add event on ${fmtDateShort(dk)}`,
              "aria-label": `Schedule run on ${dk}`,
              "data-testid": `tl-day-add-${dk}`,
            },
          });
          quickAddBtn.onclick = (ev) => {
            ev.stopPropagation();
            openNewScheduleForDay(dk);
          };

          cell.append(domEl(doc, "div", { className: "tl-cal-cell-top" }, [dayBtn, quickAddBtn]));

          for (const ev of events.slice(0, 3)) {
            const hasSec = !ev.timeHms.endsWith(":00");
            const chipTime = hasSec ? ev.timeHms : ev.timeHms.slice(0, 5);
            const chip = domEl(
              doc,
              "button",
              {
                className: `tl-ev-chip ${ev.tone}${focusedEventKey === ev.key ? " is-focused" : ""}`,
                attrs: {
                  type: "button",
                  title: ev.draggableScheduleId
                    ? `${ev.timeHms} UTC · ${ev.label} — drag to reschedule, double-click day for 24h view`
                    : `${ev.timeHms} UTC · ${ev.label} (${ev.badge})`,
                  ...(ev.draggableScheduleId ? { draggable: "true" } : {}),
                  "data-testid": `tl-chip-${ev.key}`,
                },
              },
              [
                domEl(doc, "span", { className: "tl-ev-chip-time tl-hms", text: chipTime }),
                ev.stageCode ? domEl(doc, "span", { className: "tl-ev-chip-code", text: ev.stageCode }) : null,
                domEl(doc, "span", { className: "tl-ev-chip-txt", text: ev.subject }),
              ],
            );
            chip.onclick = (clickEv) => {
              clickEv.stopPropagation();
              syncSelectedDay(dk);
              focusedEventKey = ev.key;
              render();
            };
            if (ev.draggableScheduleId) {
              chip.ondragstart = (dragEv) => {
                draggingScheduleId = ev.draggableScheduleId!;
                dragEv.dataTransfer?.setData("text/plain", ev.draggableScheduleId!);
                if (dragEv.dataTransfer) dragEv.dataTransfer.effectAllowed = "move";
              };
              chip.ondragend = () => {
                draggingScheduleId = null;
              };
            }
            cell.append(chip);
          }
          if (events.length > 3) {
            cell.append(domEl(doc, "div", { className: "tl-cal-more", text: `+${events.length - 3} more` }));
          }
          grid.append(cell);
        }
        return grid;
      };

      /** 4. YEAR VIEW — 12-month heatmap atlas paired with docked inspector. */
      const renderYearAtlas = (): HTMLElement => {
        const atlas = domEl(doc, "div", { className: "tl-year-grid", attrs: { "data-testid": "tl-year-atlas" } });
        const tonePriority = (events: DayEvent[]): string => {
          if (events.some((e) => e.tone === "overdue")) return "has-overdue";
          if (events.some((e) => e.tone === "due_today")) return "has-due_today";
          if (events.some((e) => e.tone === "upcoming")) return "has-upcoming";
          if (events.some((e) => e.tone === "planned")) return "has-planned";
          return "has-sealed";
        };
        for (let m = 0; m < 12; m += 1) {
          const first = new Date(calYear, m, 1);
          const daysIn = new Date(calYear, m + 1, 0).getDate();
          const offset = (first.getDay() + 6) % 7;
          const mLabel = first.toLocaleDateString("en-US", { month: "long" });
          const ymPrefix = `${String(calYear).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}-`;
          let monthCount = 0;
          for (const [dk, evs] of byDay.entries()) {
            if (dk.startsWith(ymPrefix)) monthCount += evs.length;
          }
          const mHead = domEl(
            doc,
            "button",
            { className: "tl-year-mhead", attrs: { type: "button", title: `Zoom into ${mLabel} ${calYear}` } },
            [
              domEl(doc, "span", { className: "tl-year-mname", text: mLabel }),
              monthCount > 0 ? domEl(doc, "span", { className: "tl-year-mcount", text: String(monthCount) }) : null,
            ],
          );
          mHead.onclick = () => {
            userManuallyNavigatedCalendar = true;
            calMonth = m;
            calZoom = "month";
            render();
          };
          const mGrid = domEl(doc, "div", { className: "tl-year-mgrid" });
          for (const ch of ["M", "T", "W", "T", "F", "S", "S"]) {
            mGrid.append(domEl(doc, "div", { className: "tl-year-dow", text: ch }));
          }
          const cells = Math.ceil((offset + daysIn) / 7) * 7;
          for (let i = 0; i < cells; i += 1) {
            const dNum = i - offset + 1;
            if (dNum < 1 || dNum > daysIn) {
              mGrid.append(domEl(doc, "span", { className: "tl-year-day is-out" }));
              continue;
            }
            const dk = `${ymPrefix}${String(dNum).padStart(2, "0")}`;
            const evs = byDay.get(dk) ?? [];
            const cls = [
              "tl-year-day",
              evs.length > 0 ? tonePriority(evs) : "",
              dk === todayKey ? "is-today" : "",
              dk === selectedDayKey ? "is-selected" : "",
            ]
              .filter(Boolean)
              .join(" ");
            const dBtn = domEl(
              doc,
              "button",
              {
                className: cls,
                attrs: {
                  type: "button",
                  title:
                    evs.length > 0
                      ? `${fmtDateShort(dk)}: ${evs.length} item(s) — double-click for Day view`
                      : `${fmtDateShort(dk)} — double-click for Day view`,
                  "data-testid": `tl-yday-${dk}`,
                },
              },
              [
                doc.createTextNode(String(dNum)),
                evs.length > 1
                  ? domEl(
                      doc,
                      "span",
                      { className: "tl-year-dots" },
                      evs.slice(0, 3).map(() => domEl(doc, "span", { className: "tl-year-dot" })),
                    )
                  : null,
              ],
            );
            dBtn.onclick = () => {
              selectedDayKey = dk;
              calMonth = m;
              render();
            };
            dBtn.ondblclick = () => jumpToCalendarDay(dk);
            mGrid.append(dBtn);
          }
          atlas.append(domEl(doc, "div", { className: "tl-year-month" }, [mHead, mGrid]));
        }
        return domEl(doc, "div", { className: "tl-year-wrap" }, [
          atlas,
          domEl(doc, "div", { className: "tl-year-foot" }, [
            domEl(doc, "div", { className: "tl-row-actions", style: "gap:10px" }, [
              domEl(doc, "span", { className: "tl-legend-item" }, [
                domEl(doc, "span", { className: "tl-legend-dot", style: "background:var(--success)" }),
                doc.createTextNode("Sealed"),
              ]),
              domEl(doc, "span", { className: "tl-legend-item" }, [
                domEl(doc, "span", { className: "tl-legend-dot", style: "background:var(--text-primary)" }),
                doc.createTextNode("Planned"),
              ]),
              domEl(doc, "span", { className: "tl-legend-item" }, [
                domEl(doc, "span", { className: "tl-legend-dot", style: "background:var(--accent-teal)" }),
                doc.createTextNode("Event"),
              ]),
            ]),
            domEl(doc, "span", { text: "Click a day to inspect · double-click for 24h Day view" }),
          ]),
        ]);
      };

      const dayEvents = byDay.get(selectedDayKey) ?? [];

      /** Docked right-hand inspector (used for Day & Year views only). */
      const renderDockedInspector = (): HTMLElement => {
        const body = domEl(doc, "div", { className: "tl-insp-body" });
        if (dayEvents.length === 0) {
          const emptyAddBtn = domEl(doc, "button", {
            className: "cp-btn tl-btn-sm",
            text: `+ Add Event on ${fmtMonthDay(selectedDayKey)}`,
            attrs: { type: "button", "data-testid": "tl-inspector-add-btn" },
          });
          if(ctx.asOf)emptyAddBtn.hidden=true;
          emptyAddBtn.onclick = () => openNewScheduleForDay(selectedDayKey);
          body.append(
            domEl(doc, "div", { className: "tl-insp-empty" }, [
              domEl(doc, "span", { text: "Nothing scheduled for this day." }),
              emptyAddBtn,
            ]),
          );
        } else {
          for (const ev of dayEvents) {
            const actions = buildEventActions(ev);
            body.append(
              domEl(
                doc,
                "div",
                {
                  className: `tl-insp-item${focusedEventKey === ev.key ? " is-focused" : ""}`,
                  attrs: { "data-testid": `tl-insp-item-${ev.key}` },
                },
                [
                  domEl(doc, "div", { className: "tl-insp-item-title", text: ev.subject }),
                  ev.stageClean
                    ? domEl(doc, "div", {
                        className: "tl-insp-item-stage",
                        text: ev.stageCode ? `${ev.stageCode} · ${ev.stageClean}` : ev.stageClean,
                      })
                    : null,
                  domEl(doc, "div", { className: "tl-insp-item-meta" }, [
                    renderTimeHms(doc, ev.timeHms, { className: "tl-time-chip" }),
                    domEl(doc, "span", { className: `tl-pill ${ev.tone}`, text: ev.badge }),
                    ev.cohortTag ? domEl(doc, "span", { text: ev.cohortTag }) : null,
                  ]),
                  domEl(doc, "div", { className: "tl-insp-item-meta", text: ev.subtitle }),
                  ev.notes ? domEl(doc, "div", { className: "tl-insp-notes", text: ev.notes }) : null,
                  actions.length > 0 ? domEl(doc, "div", { className: "tl-insp-actions" }, actions) : null,
                ],
              ),
            );
          }
        }

        const headerAction =
          calZoom === "year"
            ? (() => {
                const b = domEl(doc, "button", {
                  className: "cp-btn tl-btn-sm tl-btn-ghost",
                  text: "Day →",
                  attrs: { type: "button", title: `Open ${selectedDayKey} in 24h Day view` },
                });
                b.onclick = () => jumpToCalendarDay(selectedDayKey);
                return b;
              })()
            : (() => {
                const b = domEl(doc, "button", {
                  className: "cp-btn tl-btn-sm tl-btn-ghost",
                  text: "Timeline →",
                  attrs: { type: "button", title: `Inspect ${selectedDayKey} on the horizontal Timeline axis` },
                });
                b.onclick = () => jumpToTimelineDay(selectedDayKey);
                return b;
              })();

        return domEl(doc, "aside", { className: "tl-inspector", attrs: { "data-testid": "tl-day-inspector" } }, [
          domEl(doc, "div", { className: "tl-insp-head" }, [
            domEl(doc, "div", {}, [
              domEl(doc, "div", { className: "tl-insp-date" }, [
                domEl(doc, "span", { text: fmtDayHeading(selectedDayKey) }),
                selectedDayKey === todayKey ? domEl(doc, "span", { className: "tl-pill due_today", text: "Today" }) : null,
              ]),
              domEl(doc, "div", {
                className: "tl-insp-sub",
                text: `${dayEvents.length} item${dayEvents.length === 1 ? "" : "s"} · UTC`,
              }),
            ]),
            headerAction,
          ]),
          body,
          domEl(doc, "div", {
            className: "tl-insp-tip",
            text:
              calZoom === "day"
                ? "Click any hour slot to schedule at that exact UTC time, or use ‹ / › chips to jump between active days."
                : "Click a month name to zoom in, or double-click any date to open its 24-hour HH:MM:SS axis.",
          }),
        ]);
      };

      /** Bottom selected-day inspector strip (used for full-width Week & Month views). */
      const renderBottomDayStrip = (): HTMLElement => {
        const openDayBtn = domEl(doc, "button", {
          className: "cp-btn tl-btn-sm",
          text: "Open Day View (HH:MM:SS) →",
          attrs: { type: "button" },
        });
        openDayBtn.onclick = () => jumpToCalendarDay(selectedDayKey);

        const headActions: HTMLElement[] = [...makeAdjJumpChips(), openDayBtn];
        if (dayEvents.length === 0) {
          const addBtn = domEl(doc, "button", {
            className: "cp-btn tl-btn-sm tl-btn-ghost",
            text: "+ Add",
            attrs: { type: "button", "data-testid": "tl-inspector-add-btn" },
          });
          if(ctx.asOf)addBtn.hidden=true;
          addBtn.onclick = () => openNewScheduleForDay(selectedDayKey);
          headActions.unshift(addBtn);
        }

        const strip = domEl(doc, "section", { className: "tl-strip", attrs: { "data-testid": "tl-day-inspector" } }, [
          domEl(doc, "div", { className: `tl-strip-head${dayEvents.length > 0 ? " has-items" : ""}` }, [
            domEl(doc, "div", { className: "tl-strip-title-group" }, [
              domEl(doc, "span", { className: "tl-strip-date", text: fmtDayHeading(selectedDayKey) }),
              selectedDayKey === todayKey ? domEl(doc, "span", { className: "tl-pill due_today", text: "Today" }) : null,
              domEl(doc, "span", {
                className: "tl-strip-meta",
                text:
                  dayEvents.length === 0
                    ? "Nothing scheduled · drag a planned run onto any date to reschedule"
                    : `${dayEvents.length} item${dayEvents.length === 1 ? "" : "s"} · click a date number for 24h HH:MM:SS axis`,
              }),
            ]),
            domEl(doc, "div", { className: "tl-row-actions" }, headActions),
          ]),
        ]);

        if (dayEvents.length > 0) {
          strip.append(
            domEl(
              doc,
              "div",
              { className: "tl-strip-list" },
              dayEvents.map((ev) =>
                domEl(
                  doc,
                  "div",
                  {
                    className: `tl-strip-row${focusedEventKey === ev.key ? " is-focused" : ""}`,
                    attrs: { "data-testid": `tl-insp-item-${ev.key}` },
                  },
                  [
                    domEl(doc, "div", { className: "tl-strip-time" }, [
                      domEl(doc, "span", { className: `tl-dot ${ev.tone}` }),
                      renderTimeHms(doc, ev.timeHms),
                    ]),
                    domEl(doc, "div", { className: "tl-strip-main" }, [
                      domEl(doc, "div", {
                        className: "tl-strip-name",
                        text: ev.stageClean ? `${ev.subject} · ${ev.stageCode}: ${ev.stageClean}` : ev.subject,
                      }),
                      domEl(doc, "div", {
                        className: "tl-strip-sub",
                        text: [ev.cohortTag, ev.subtitle, ev.notes].filter(Boolean).join(" · "),
                      }),
                    ]),
                    domEl(doc, "div", { className: "tl-row-actions" }, [
                      domEl(doc, "span", { className: `tl-pill ${ev.tone}`, text: ev.badge }),
                      ...buildEventActions(ev),
                    ]),
                  ],
                ),
              ),
            ),
          );
        }
        return strip;
      };

      const fullWidthHead = domEl(doc, "div", { className: "tl-cal-head" }, [
        domEl(doc, "div", { className: "tl-cal-head-left" }, [
          domEl(doc, "div", { className: "tl-cal-heading", text: headingLabel }),
          stepper,
          ...jumpControls,
          studyEraBtn,
        ]),
        filterTabs,
      ]);

      const containerEl = domEl(doc, "div", { className: "tl-list" }, [fullWidthHead]);
      if (calZoom === "day") {
        containerEl.append(
          domEl(doc, "div", { className: "tl-cal-split" }, [
            domEl(doc, "div", { className: "tl-cal-main" }, [renderDayView()]),
            renderDockedInspector(),
          ]),
        );
      } else if (calZoom === "year") {
        containerEl.append(
          domEl(doc, "div", { className: "tl-cal-split is-year" }, [
            domEl(doc, "div", { className: "tl-cal-main" }, [renderYearAtlas()]),
            renderDockedInspector(),
          ]),
        );
      } else if (calZoom === "week") {
        containerEl.append(renderWeekView(), renderBottomDayStrip());
      } else {
        containerEl.append(renderMonthGrid(), renderBottomDayStrip());
      }
      return containerEl;
    };

    /** Proportional Timeline: Fit | Year | Month | Week | Day (scale switcher lives in .tl-toolbar). */
    const selectTimelineItems = (data: AgendaPayload) => {
      const showMilestones = tlFilter === "all" || tlFilter === "planned";
      const showFederated = tlFilter === "all" || tlFilter === "federated";
      const showCohorts = tlFilter === "all" || tlFilter === "checkpoints";

      const milestones: TimelineSelection[] = [];
      if (showFederated) {
        for (const ev of data.federated_events) {
          const dk = toDayKey(ev.at);
          if (!dk) continue;
          milestones.push({
            key: `fed:${ev.event_id}`,
            kind: "federated",
            title: ev.title,
            subtitle: `${ev.source_title}${ev.meta ? ` · ${ev.meta}` : ""}`,
            dateLabel: fmtDateTimeSec(ev.at),
            dayKey: dk,
            iso: ev.at,
            timeHms: extractTimeHms(ev.at),
            tone: "upcoming",
            badge: ev.source_title,
            onOpen: ev.target_menu_id && ctx.navigateTo ? () => ctx.navigateTo?.({ view: ev.target_menu_id! }) : undefined,
            openLabel: "Open Module →",
          });
        }
      }
      if (showMilestones) {
        for (const run of data.scheduled_runs) {
          const dk = toDayKey(run.scheduled_for);
          if (!dk) continue;
          milestones.push({
            key: `run:${run.schedule_id}`,
            kind: "milestone",
            title: run.title,
            subtitle: runSubtitleFor(run),
            dateLabel: fmtDateTimeSec(run.scheduled_for),
            dayKey: dk,
            iso: run.scheduled_for,
            timeHms: extractTimeHms(run.scheduled_for),
            tone: run.status === "completed" ? "sealed" : run.status === "cancelled" ? "cancelled" : "planned",
            badge: run.protocol_id ? "Planned Run" : "Milestone",
            notes: run.notes || undefined,
            onOpen: run.protocol_id ? () => openRecordStage(run.protocol_id) : undefined,
            openLabel: "Start Run →",
          });
        }
      }
      milestones.sort((a, b) => parseIsoToUtcMs(a.iso || a.dayKey) - parseIsoToUtcMs(b.iso || b.dayKey));

      const cohortDated: CohortDated[] = [];
      if (showCohorts) {
        for (const c of data.cohorts) {
          const pts = c.stages
            .map((st) => {
              const rawIso = st.sealed_at || st.due_at || c.created_at;
              return { stage: st, dayKey: toDayKey(rawIso), iso: rawIso, timeHms: extractTimeHms(rawIso) };
            })
            .filter((p) => Boolean(p.dayKey))
            .sort((a, b) => parseIsoToUtcMs(a.iso) - parseIsoToUtcMs(b.iso));
          if (pts.length === 0) continue;
          cohortDated.push({
            cohort: c,
            earliestKey: pts[0]!.dayKey,
            latestKey: pts[pts.length - 1]!.dayKey,
            earliestIso: pts[0]!.iso,
            latestIso: pts[pts.length - 1]!.iso,
            stagePoints: pts,
          });
        }
        cohortDated.sort((a, b) => parseIsoToUtcMs(a.earliestIso) - parseIsoToUtcMs(b.earliestIso));
      }

      const allKeys = [
        ...milestones.map((m) => m.dayKey),
        ...cohortDated.flatMap((c) => c.stagePoints.map((p) => p.dayKey)),
      ].sort();
      const uniqueKeys = Array.from(new Set(allKeys));

      return { milestones, cohortDated, allKeys, uniqueKeys };
    };

    const renderTimelineView = (data: AgendaPayload): HTMLElement => {
      const wrap = domEl(doc, "div", { className: "tl-list", attrs: { "data-testid": "tl-proportional-timeline" } });
      const { milestones, cohortDated, allKeys, uniqueKeys } = selectTimelineItems(data);
      const tlFilterTabs = renderFilterTabs(
        [
          ["all", "All"],
          ["checkpoints", "Cohorts"],
          ["planned", "Milestones"],
          ["federated", "Events"],
        ] as const,
        tlFilter,
        (fid) => {
          tlFilter = fid;
          render();
        },
      );

      if (allKeys.length === 0) {
        wrap.append(
          domEl(doc, "div", { className: "tl-axis-bar" }, [
            domEl(doc, "span", { className: "tl-axis-count", text: "0 matching items" }),
            tlFilterTabs,
          ]),
          domEl(doc, "div", {
            className: "tl-empty",
            text: "No dated events or longitudinal cohorts match this filter yet.",
          }),
        );
        return wrap;
      }

      const isDayZoom = tlZoom === "day";
      const focusDayKey = selectedDayKey || allKeys[0]!;
      const adj = findAdjacentDays(uniqueKeys, focusDayKey);
      const visibleMilestones = isDayZoom ? milestones.filter((m) => m.dayKey === focusDayKey) : milestones;
      const visibleCohorts: CohortDated[] = isDayZoom
        ? cohortDated
            .map((cd) => {
              const matching = cd.stagePoints.filter((p) => p.dayKey === focusDayKey);
              if (matching.length === 0) return null;
              return {
                ...cd,
                earliestKey: matching[0]!.dayKey,
                latestKey: matching[matching.length - 1]!.dayKey,
                earliestIso: matching[0]!.iso,
                latestIso: matching[matching.length - 1]!.iso,
                stagePoints: matching,
              };
            })
            .filter((x): x is CohortDated => x !== null)
        : cohortDated;

      const { trackStyle, pctForIso, ticks, todayPct, yearBands, isFit, estWidth } =
        timelineLayout(allKeys, focusDayKey, tlZoom, ctx.asOf ? today.getTime() : Date.now());
      const addGridLines = (track: HTMLElement) => {
        for (const t of ticks) {
          track.append(domEl(doc, "span", { className: `tl-grid-line${t.major ? " is-major" : ""}`, style: `left:${t.leftPct.toFixed(3)}%` }));
        }
        if (todayPct !== null) {
          track.append(domEl(doc, "span", { className: "tl-today-line", style: `left:${todayPct.toFixed(3)}%` }));
        }
      };

      const selectionMap = new Map<string, TimelineSelection>();
      for (const m of milestones) selectionMap.set(m.key, m);
      for (const cd of cohortDated) {
        const { cohort, earliestKey, earliestIso, latestIso } = cd;
        const primaryStatus = cohort.stages.some((s) => s.status === "overdue")
          ? "overdue"
          : cohort.stages.some((s) => s.status === "due_today")
            ? "due_today"
            : cohort.lifecycle_state === "committed"
              ? "sealed"
              : "upcoming";
        selectionMap.set(`coh:${cohort.record_id}`, {
          key: `coh:${cohort.record_id}`,
          kind: "cohort",
          title: cohort.record_label,
          subtitle: cohort.protocol_title,
          dateLabel: earliestIso === latestIso ? fmtDateTimeSec(earliestIso) : `${fmtDateTimeSec(earliestIso)} — ${fmtDateTimeSec(latestIso)}`,
          dayKey: earliestKey,
          iso: earliestIso,
          timeHms: extractTimeHms(earliestIso),
          tone: primaryStatus,
          badge: `${cohort.sealed_stages}/${cohort.total_stages} sealed`,
          stages: cohort.stages.map((st) => ({
            ordinal: st.ordinal,
            title: stripLeadingIndex(st.title),
            status: st.status,
            iso: st.status === "sealed" ? st.sealed_at : st.due_at,
            prefix: st.status === "sealed" ? undefined : st.due_at ? "Due " : undefined,
            onOpen: () => openRecordStage(cohort.protocol_id, cohort.record_id, st.stage_id),
          })),
          onOpen: () => openRecordStage(cohort.protocol_id, cohort.record_id),
          openLabel: "Open Record →",
        });
      }

      const dayStepper = isDayZoom
        ? (() => {
            const p = domEl(doc, "button", {
              className: "tl-step-btn",
              text: "←",
              attrs: { type: "button", "aria-label": "Previous day", title: "Previous day", "data-testid": "tl-axis-prev-day" },
            });
            const n = domEl(doc, "button", {
              className: "tl-step-btn",
              text: "→",
              attrs: { type: "button", "aria-label": "Next day", title: "Next day", "data-testid": "tl-axis-next-day" },
            });
            p.onclick = () => {
              userManuallyNavigatedCalendar = true;
              syncSelectedDay(shiftDayKey(focusDayKey, -1));
              tlSelectedKey = null;
              render();
            };
            n.onclick = () => {
              userManuallyNavigatedCalendar = true;
              syncSelectedDay(shiftDayKey(focusDayKey, 1));
              tlSelectedKey = null;
              render();
            };
            return domEl(doc, "div", { className: "tl-stepper" }, [p, n]);
          })()
        : null;

      const dayJumpChips: HTMLElement[] = [];
      if (isDayZoom && adj.prev) {
        const b = domEl(doc, "button", {
          className: "tl-jump-chip",
          text: `‹ ${formatJumpLabel(adj.prev, focusDayKey)}`,
          attrs: { type: "button", title: `Jump to previous active day (${adj.prev})` },
        });
        b.onclick = () => {
          userManuallyNavigatedCalendar = true;
          syncSelectedDay(adj.prev!);
          tlSelectedKey = null;
          render();
        };
        dayJumpChips.push(b);
      }
      if (isDayZoom && adj.next) {
        const b = domEl(doc, "button", {
          className: "tl-jump-chip",
          text: `${formatJumpLabel(adj.next, focusDayKey)} ›`,
          attrs: { type: "button", title: `Jump to next active day (${adj.next})` },
        });
        b.onclick = () => {
          userManuallyNavigatedCalendar = true;
          syncSelectedDay(adj.next!);
          tlSelectedKey = null;
          render();
        };
        dayJumpChips.push(b);
      }

      const visibleCount = visibleMilestones.length + visibleCohorts.length;
      const legend = domEl(doc, "div", { className: "tl-axis-legend" }, [
        domEl(doc, "span", { className: "tl-legend-item" }, [
          domEl(doc, "span", { className: "tl-legend-dot is-diamond", style: "background:var(--text-primary)" }),
          doc.createTextNode("Milestone"),
        ]),
        domEl(doc, "span", { className: "tl-legend-item" }, [
          domEl(doc, "span", { className: "tl-legend-dot is-diamond", style: "background:var(--accent-teal)" }),
          doc.createTextNode("Event"),
        ]),
        domEl(doc, "span", { className: "tl-legend-item" }, [
          domEl(doc, "span", { className: "tl-legend-dot", style: "background:var(--success)" }),
          doc.createTextNode("Sealed"),
        ]),
      ]);

      wrap.append(
        domEl(doc, "div", { className: "tl-axis-bar" }, [
          domEl(doc, "div", { className: "tl-axis-bar-group" }, [
            domEl(doc, "span", {
              className: "tl-axis-span",
              text: isDayZoom
                ? fmtDayHeading(focusDayKey)
                : `${fmtDateShort(allKeys[0]!)} — ${fmtDateShort(allKeys[allKeys.length - 1]!)}`,
            }),
            domEl(doc, "span", {
              className: "tl-axis-count",
              text: `${visibleCount} item${visibleCount === 1 ? "" : "s"}`,
            }),
            dayStepper,
            ...dayJumpChips,
          ]),
          domEl(doc, "div", { className: "tl-axis-bar-group" }, [tlFilterTabs, legend]),
        ]),
      );

      const yearStep = yearBands.length > 20 ? Math.ceil(yearBands.length / 16) : 1;
      const yearsRow = domEl(
        doc,
        "div",
        { className: "tl-ruler-years" },
        yearBands
          .filter((_yb, idx) => idx % yearStep === 0)
          .map((yb) =>
            domEl(
              doc,
              "div",
              { className: "tl-ruler-year", style: `left:${yb.leftPct.toFixed(3)}%;width:${(yb.widthPct * yearStep).toFixed(3)}%` },
              [domEl(doc, "span", { text: yb.label })],
            ),
          ),
      );
      const ticksRow = domEl(
        doc,
        "div",
        { className: "tl-ruler-ticks" },
        ticks
          .filter((t) => Boolean(t.label))
          .map((t) => domEl(doc, "div", { className: `tl-ruler-tick${t.mono ? " is-mono" : ""}`, text: t.label, style: `left:${t.leftPct.toFixed(3)}%` })),
      );
      const canvas = domEl(doc, "div", { className: "tl-gantt-canvas", style: isFit ? "width:100%;min-width:924px" : "" }, [
        domEl(doc, "div", { className: "tl-gantt-ruler" }, [
          domEl(doc, "div", { className: "tl-gantt-corner", text: "Track / Sample" }),
          domEl(doc, "div", { className: "tl-gantt-ruler-track", style: trackStyle }, [yearsRow, ticksRow]),
        ]),
      ]);

      // Pinned Milestones & Events lane with vertical anchor stems + right-edge flip
      if (visibleMilestones.length > 0) {
        const mTrack = domEl(doc, "div", { className: "tl-gantt-track is-milestones", style: trackStyle });
        addGridLines(mTrack);
        const rowRightPx: number[] = [];
        const pillFootprintPx = isDayZoom ? 226 : isFit ? 182 : 210;
        const flipThreshold = isFit ? 78 : 90;
        const pinMaxWidth = isDayZoom ? 220 : isFit ? 176 : 204;

        for (const m of visibleMilestones) {
          const pct = pctForIso(m.iso, m.dayKey);
          const flipped = pct > flipThreshold;
          const xPx = (pct / 100) * estWidth;
          const leftBound = flipped ? xPx - pinMaxWidth : xPx;
          let subRow = rowRightPx.findIndex((right) => leftBound >= right);
          if (subRow === -1) {
            subRow = rowRightPx.length;
            rowRightPx.push(-Infinity);
          }
          rowRightPx[subRow] = leftBound + pillFootprintPx;
          const topPx = 8 + subRow * 28;

          mTrack.append(
            domEl(doc, "span", {
              className: `tl-mile-stem${m.kind === "federated" ? " is-federated" : ""}`,
              style: `left:${pct.toFixed(3)}%;height:${topPx + 10}px`,
            }),
          );
          const pin = domEl(
            doc,
            "button",
            {
              className: `tl-mile-pin${m.kind === "federated" ? " is-federated" : ""}${tlSelectedKey === m.key ? " is-selected" : ""}`,
              style: `left:${pct.toFixed(3)}%;top:${topPx}px;max-width:${pinMaxWidth}px${flipped ? ";transform:translateX(calc(-100% + 6px))" : ""}`,
              attrs: { type: "button", title: `${m.dateLabel} UTC · ${m.title}` },
            },
            [
              domEl(doc, "span", { className: "tl-mile-diamond" }),
              isDayZoom && m.timeHms ? renderTimeHms(doc, m.timeHms) : null,
              domEl(doc, "span", { className: "tl-mile-txt", text: isDayZoom && m.timeHms ? `· ${m.title}` : m.title }),
            ],
          );
          pin.onclick = () => {
            tlSelectedKey = tlSelectedKey === m.key ? null : m.key;
            syncSelectedDay(m.dayKey);
            render();
          };
          mTrack.append(pin);
        }
        mTrack.style.minHeight = `${Math.max(46, 12 + rowRightPx.length * 28)}px`;
        canvas.append(
          domEl(doc, "div", { className: "tl-gantt-lane" }, [
            domEl(doc, "div", { className: "tl-gantt-label" }, [
              domEl(doc, "div", { className: "tl-gantt-label-main", text: "Milestones & Events" }),
              domEl(doc, "div", { className: "tl-gantt-label-sub", text: `${visibleMilestones.length} scheduled / synced` }),
            ]),
            mTrack,
          ]),
        );
      }

      const byProto = new Map<string, CohortDated[]>();
      for (const cd of visibleCohorts) {
        const arr = byProto.get(cd.cohort.protocol_id) ?? [];
        arr.push(cd);
        byProto.set(cd.cohort.protocol_id, arr);
      }

      for (const [, items] of byProto.entries()) {
        const protoTitle = items[0]!.cohort.protocol_title;
        // Sticky full-width section label (never clips mid-word inside the 244px left column!)
        canvas.append(
          domEl(doc, "div", { className: "tl-gantt-section" }, [
            domEl(doc, "div", { className: "tl-gantt-section-lbl", attrs: { title: protoTitle } }, [
              domEl(doc, "span", { text: protoTitle }),
              domEl(doc, "span", { className: "tl-gantt-section-cnt", text: String(items.length) }),
            ]),
          ]),
        );

        for (const cd of items) {
          const { cohort, earliestKey, latestKey, earliestIso, latestIso, stagePoints } = cd;
          const selKey = `coh:${cohort.record_id}`;
          const { subject: primaryLbl, cohortTag: secondaryLbl } = splitRecordLabel(cohort.record_label);
          const primaryStatus = cohort.stages.some((s) => s.status === "overdue")
            ? "overdue"
            : cohort.stages.some((s) => s.status === "due_today")
              ? "due_today"
              : cohort.lifecycle_state === "committed"
                ? "sealed"
                : "upcoming";

          const track = domEl(doc, "div", { className: "tl-gantt-track", style: trackStyle });
          addGridLines(track);
          track.append(domEl(doc, "span", { className: "tl-lane-guide" }));

          const leftPct = pctForIso(earliestIso, earliestKey);
          const rightPct = pctForIso(latestIso, latestKey);
          if (rightPct - leftPct > 0.35) {
            const bar = domEl(doc, "div", {
              className: `tl-span-bar ${primaryStatus}`,
              style: `left:${leftPct.toFixed(3)}%;width:${(rightPct - leftPct).toFixed(3)}%`,
              attrs: { title: `${cohort.record_label} (${fmtDateTimeSec(earliestIso)} → ${fmtDateTimeSec(latestIso)})` },
            });
            bar.onclick = () => {
              tlSelectedKey = tlSelectedKey === selKey ? null : selKey;
              syncSelectedDay(earliestKey);
              render();
            };
            track.append(bar);
          }

          const byStageBucket = new Map<string, typeof stagePoints>();
          for (const sp of stagePoints) {
            const bucketKey = isDayZoom ? `${sp.dayKey}T${sp.timeHms}` : sp.dayKey;
            const arr = byStageBucket.get(bucketKey) ?? [];
            arr.push(sp);
            byStageBucket.set(bucketKey, arr);
          }
          for (const group of byStageBucket.values()) {
            const rep = group[0]!;
            const px = pctForIso(rep.iso, rep.dayKey);
            const stTone = group.some((g) => g.stage.status === "overdue")
              ? "overdue"
              : group.some((g) => g.stage.status === "due_today")
                ? "due_today"
                : group.every((g) => g.stage.status === "sealed")
                  ? "sealed"
                  : "upcoming";
            const edgeTransform =
              isDayZoom && px < 3.5
                ? ";transform:translate(0,-50%)"
                : isDayZoom && px > 96.5
                  ? ";transform:translate(-100%,-50%)"
                  : "";
            const nodeChildren: Array<Node | null> = [domEl(doc, "span", { className: "tl-node-dot" })];
            if (isDayZoom) {
              nodeChildren.push(renderTimeHms(doc, rep.timeHms));
              nodeChildren.push(
                doc.createTextNode(
                  group.length > 1 ? ` · ${cohort.sealed_stages}/${cohort.total_stages}` : ` · S${rep.stage.ordinal}`,
                ),
              );
            } else {
              const shortDay = fmtMonthDay(rep.dayKey);
              nodeChildren.push(
                doc.createTextNode(
                  group.length > 1 ? `${shortDay} · ${cohort.sealed_stages}/${cohort.total_stages}` : `S${rep.stage.ordinal} · ${shortDay}`,
                ),
              );
            }
            const btn = domEl(
              doc,
              "button",
              {
                className: `tl-node-btn ${stTone}${tlSelectedKey === selKey ? " is-selected" : ""}`,
                style: `left:${px.toFixed(3)}%${edgeTransform}`,
                attrs: {
                  type: "button",
                  title: `${cohort.record_label} — ${fmtDateTimeSec(rep.iso)} UTC (${group.map((g) => stripLeadingIndex(g.stage.title)).join(", ")})`,
                  "data-testid": `tl-node-${cohort.record_id}-${rep.stage.ordinal}`,
                },
              },
              nodeChildren,
            );
            btn.onclick = () => {
              tlSelectedKey = tlSelectedKey === selKey ? null : selKey;
              syncSelectedDay(rep.dayKey);
              render();
            };
            btn.ondblclick = () => openRecordStage(cohort.protocol_id, cohort.record_id, rep.stage.stage_id);
            track.append(btn);
          }

          const lbl = domEl(doc, "div", { className: "tl-gantt-label", attrs: { title: cohort.record_label } }, [
            domEl(doc, "div", { className: "tl-gantt-label-main", text: primaryLbl }),
            domEl(doc, "div", { className: "tl-gantt-label-sub" }, [
              secondaryLbl ? doc.createTextNode(`${secondaryLbl} · `) : null,
              isDayZoom
                ? renderTimeHms(doc, extractTimeHms(earliestIso), { utc: true })
                : doc.createTextNode(fmtDateShort(earliestKey)),
            ]),
          ]);
          lbl.onclick = () => {
            tlSelectedKey = tlSelectedKey === selKey ? null : selKey;
            syncSelectedDay(earliestKey);
            render();
          };
          canvas.append(domEl(doc, "div", { className: `tl-gantt-lane${tlSelectedKey === selKey ? " is-selected" : ""}` }, [lbl, track]));
        }
      }

      const zoomOrder: TimelineZoom[] = ["fit", "year", "month", "week", "day"];
      const scroller = domEl(doc, "div", { className: "tl-gantt-scroll" }, [canvas]);
      if (isDayZoom) {
        const daySeconds = [
          ...visibleMilestones.map((m) => secondsOfDay(m.timeHms || "09:00:00")),
          ...visibleCohorts.flatMap((c) => c.stagePoints.map((p) => secondsOfDay(p.timeHms))),
        ].sort((a, b) => a - b);
        const firstHour = daySeconds.length > 0 ? Math.max(0, Math.floor(daySeconds[0]! / 3600) - 1) : 7;
        requestAnimationFrame(() => {
          scroller.scrollLeft = firstHour * 96;
        });
      }
      scroller.addEventListener(
        "wheel",
        (ev) => {
          if (!ev.ctrlKey && !ev.metaKey) return;
          ev.preventDefault();
          const curIdx = zoomOrder.indexOf(tlZoom);
          const nextIdx = ev.deltaY < 0 ? Math.min(zoomOrder.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
          if (nextIdx !== curIdx) {
            if (zoomOrder[nextIdx] === "day" && tlSelectedKey) {
              const selItem = selectionMap.get(tlSelectedKey);
              if (selItem?.dayKey) syncSelectedDay(selItem.dayKey);
            }
            tlZoom = zoomOrder[nextIdx]!;
            render();
          }
        },
        { passive: false },
      );
      wrap.append(scroller);

      if (isDayZoom && visibleCount === 0) {
        wrap.append(
          domEl(doc, "div", { className: "tl-empty", style: "padding:22px 20px;border-bottom:1px solid var(--border-subtle)" }, [
            domEl(doc, "span", { text: `No events recorded on ${fmtDayHeading(focusDayKey)}.` }),
            dayJumpChips.length > 0
              ? domEl(
                  doc,
                  "div",
                  { className: "tl-row-actions" },
                  [
                    adj.prev
                      ? (() => {
                          const b = domEl(doc, "button", {
                            className: "cp-btn tl-btn-sm",
                            text: `← Jump to ${fmtDateShort(adj.prev)}`,
                            attrs: { type: "button" },
                          });
                          b.onclick = () => {
                            syncSelectedDay(adj.prev!);
                            render();
                          };
                          return b;
                        })()
                      : null,
                    adj.next
                      ? (() => {
                          const b = domEl(doc, "button", {
                            className: "cp-btn tl-btn-sm",
                            text: `Jump to ${fmtDateShort(adj.next)} →`,
                            attrs: { type: "button" },
                          });
                          b.onclick = () => {
                            syncSelectedDay(adj.next!);
                            render();
                          };
                          return b;
                        })()
                      : null,
                  ].filter((x): x is HTMLButtonElement => x !== null),
                )
              : null,
          ]),
        );
      }

      const selected = tlSelectedKey ? selectionMap.get(tlSelectedKey) ?? null : null;
      if (selected) {
        const actions: HTMLElement[] = [];
        const calJumpBtn = domEl(doc, "button", {
          className: "cp-btn tl-btn-sm",
          text: `View in Calendar (${selected.dayKey})`,
          attrs: { type: "button" },
        });
        calJumpBtn.onclick = () => jumpToCalendarDay(selected.dayKey);
        actions.push(calJumpBtn);
        if (selected.onOpen) {
          const openBtn = domEl(doc, "button", {
            className: "cp-btn primary tl-btn-sm",
            text: selected.openLabel || "Open →",
            attrs: { type: "button" },
          });
          openBtn.onclick = selected.onOpen;
          actions.push(openBtn);
        }
        const closeBtn = domEl(doc, "button", {
          className: "cp-btn tl-btn-icon tl-btn-ghost",
          text: "×",
          attrs: { type: "button", "aria-label": "Close inspector", title: "Close" },
        });
        closeBtn.onclick = () => {
          tlSelectedKey = null;
          render();
        };
        actions.push(closeBtn);

        wrap.append(
          domEl(doc, "div", { className: "tl-axis-detail", attrs: { "data-testid": "tl-axis-inspector" } }, [
            domEl(doc, "div", { className: "tl-axis-detail-head" }, [
              domEl(doc, "div", { className: "tl-axis-detail-info" }, [
                domEl(doc, "div", { className: "tl-axis-detail-title", text: selected.title }),
                domEl(doc, "div", { className: "tl-axis-detail-meta" }, [
                  domEl(doc, "span", { className: `tl-pill ${selected.tone}`, text: selected.badge }),
                  selected.iso
                    ? domEl(doc, "span", {}, [
                        doc.createTextNode(`${fmtDateShort(selected.iso)} · `),
                        renderTimeHms(doc, extractTimeHms(selected.iso), { utc: true }),
                      ])
                    : domEl(doc, "span", { text: selected.dateLabel }),
                  domEl(doc, "span", { text: selected.subtitle }),
                ]),
              ]),
              domEl(doc, "div", { className: "tl-row-actions" }, actions),
            ]),
            selected.notes ? domEl(doc, "div", { className: "tl-insp-notes", text: selected.notes }) : null,
            selected.stages && selected.stages.length > 0
              ? domEl(
                  doc,
                  "div",
                  { className: "tl-axis-detail-stages" },
                  selected.stages.map((st) => {
                    const chip = domEl(
                      doc,
                      "button",
                      { className: `tl-axis-stage-chip ${st.status}`, attrs: { type: "button" } },
                      [
                        domEl(doc, "strong", { text: `S${st.ordinal}` }),
                        doc.createTextNode(`${st.title} · ${st.prefix ?? ""}`),
                        st.iso
                          ? domEl(doc, "span", { style: "color:var(--text-muted)" }, [
                              doc.createTextNode(`${fmtDateShort(st.iso)} · `),
                              renderTimeHms(doc, extractTimeHms(st.iso)),
                            ])
                          : domEl(doc, "span", { style: "color:var(--text-muted)", text: "Pending" }),
                      ],
                    );
                    chip.onclick = st.onOpen;
                    return chip;
                  }),
                )
              : null,
          ]),
        );
      } else {
        wrap.append(
          domEl(doc, "div", {
            className: "tl-insp-tip",
            text: "Click any node or milestone to inspect exact HH:MM:SS details, double-click a sample node to open its record, or Ctrl/⌘ + scroll to zoom.",
          }),
        );
      }

      return wrap;
    };

    const resolveSelectedTimelineDay = (): string | null => {
      if (!agenda || !tlSelectedKey) return null;
      if (tlSelectedKey.startsWith("fed:")) {
        const id = tlSelectedKey.slice(4);
        return toDayKey(agenda.federated_events.find((e) => e.event_id === id)?.at) || null;
      }
      if (tlSelectedKey.startsWith("run:")) {
        const id = tlSelectedKey.slice(4);
        return toDayKey(agenda.scheduled_runs.find((r) => r.schedule_id === id)?.scheduled_for) || null;
      }
      if (tlSelectedKey.startsWith("coh:")) {
        const id = tlSelectedKey.slice(4);
        const c = agenda.cohorts.find((x) => x.record_id === id);
        if (!c) return null;
        const first = c.stages
          .map((s) => toDayKey(s.sealed_at || s.due_at || c.created_at))
          .filter(Boolean)
          .sort()[0];
        return first || null;
      }
      return null;
    };

    const render = () => {
      renderCleanup?.();
      renderCleanup = null;
      const sum = agenda?.summary ?? {
        overdue: 0,
        due_today: 0,
        upcoming_14d: 0,
        planned_runs: 0,
        active_cohorts: 0,
        federated_count: 0,
      };

      const schedBtn = domEl(doc, "button", {
        className: "cp-btn primary",
        text: "+ Add Event",
        attrs: { type: "button", "data-testid": "timeline-schedule-btn" },
      });
      if(ctx.asOf)schedBtn.hidden=true;
          schedBtn.onclick = () => openNewScheduleForDay(selectedDayKey);

      const refreshBtn = domEl(doc, "button", {
        className: "cp-btn",
        text: loading ? "Refreshing…" : "Refresh",
        attrs: { type: "button" },
      });
      refreshBtn.onclick = () => void loadAgenda();

      const header = domEl(doc, "header", { className: "cp-header" }, [
        domEl(doc, "div", { className: "cp-header-main" }, [
          domEl(doc, "h1", { className: "cp-title", text: "Lab Timeline & Calendar" }),
          domEl(doc, "p", {
            className: "cp-subtitle",
            text: "Chronological workbench for multi-stage protocol checkpoints, cohorts, calibrations, and meetings.",
          }),
        ]),
        domEl(doc, "div", { className: "cp-actions" }, [refreshBtn, schedBtn]),
      ]);

      // Compute study span for smart 4th telemetry slot (never shows a useless "Active Cohorts 0" on sealed studies)
      const allProjectDays = agenda
        ? [
            ...agenda.scheduled_runs.map((r) => toDayKey(r.scheduled_for)),
            ...agenda.federated_events.map((e) => toDayKey(e.at)),
            ...agenda.checkpoints.map((c) => toDayKey(c.due_at || c.sealed_at)),
          ]
            .filter(Boolean)
            .sort()
        : [];
      const spanText =
        allProjectDays.length >= 2
          ? `${fmtMonthYear(allProjectDays[0]!)} – ${fmtMonthYear(allProjectDays[allProjectDays.length - 1]!)}`
          : allProjectDays.length === 1
            ? fmtDateShort(allProjectDays[0]!)
            : "—";
      const totalItems = (agenda?.scheduled_runs.length ?? 0) + (agenda?.federated_events.length ?? 0) + (agenda?.cohorts.length ?? 0);

      const makeMetric = (
        lbl: string,
        val: string,
        onClick: () => void,
        opts?: { tone?: "zero" | "danger" | "warn"; sub?: string },
      ) => {
        const cls = `cp-metric-val tl-mval${opts?.tone ? ` is-${opts.tone}` : ""}`;
        const el = domEl(doc, "div", { className: "cp-metric is-clickable", attrs: { role: "button", tabindex: "0" } }, [
          domEl(doc, "span", { className: "cp-metric-label", text: lbl }),
          domEl(doc, "span", { className: cls }, [
            doc.createTextNode(val),
            opts?.sub ? domEl(doc, "span", { className: "tl-mval-sub", text: opts.sub }) : null,
          ]),
        ]);
        el.onclick = onClick;
        el.onkeydown = (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            onClick();
          }
        };
        return el;
      };

      const telemetry = domEl(doc, "div", { className: "cp-telemetry tl-telemetry" }, [
        makeMetric("Overdue", String(sum.overdue), () => {
          activeTab = "queue";
          queueFilter = "actionable";
          render();
        }, { tone: sum.overdue > 0 ? "danger" : "zero" }),
        makeMetric("Due Today", String(sum.due_today), () => {
          activeTab = "calendar";
          calZoom = "day";
          lastDayScrollKey = "";
          syncSelectedDay(localDayKey(today));
          render();
        }, { tone: sum.due_today > 0 ? "warn" : "zero", sub: sum.upcoming_14d > 0 ? `${sum.upcoming_14d} next 14d` : undefined }),
        makeMetric("Planned Runs", String(sum.planned_runs), () => {
          activeTab = "calendar";
          calFilter = "planned";
          render();
        }, { tone: sum.planned_runs === 0 ? "zero" : undefined, sub: sum.federated_count > 0 ? `+ ${sum.federated_count} synced` : undefined }),
        sum.active_cohorts > 0
          ? makeMetric("Active Cohorts", String(sum.active_cohorts), () => {
              activeTab = "cohorts";
              render();
            }, { sub: `${agenda?.cohorts.length ?? sum.active_cohorts} total` })
          : makeMetric("Study Span", spanText, () => {
              activeTab = "cohorts";
              render();
            }, { tone: totalItems === 0 ? "zero" : undefined, sub: totalItems > 0 ? `${totalItems} tracked` : undefined }),
      ]);

      // Primary mode switch (left) + context-aware scale/filter switch (right) on one bar
      const modeSeg = domEl(doc, "div", { className: "tl-seg", attrs: { role: "tablist", "aria-label": "Schedule view" } });
      for (const [id, lbl] of [
        ["queue", "Bench Queue"],
        ["calendar", "Calendar"],
        ["cohorts", "Timeline"],
        ["overlay", "Season Overlay"],
      ] as const) {
        const b = domEl(doc, "button", {
          className: `tl-seg-btn${activeTab === id ? " active" : ""}`,
          text: lbl,
          attrs: { type: "button", role: "tab", "aria-selected": String(activeTab === id), "data-testid": `timeline-tab-${id}` },
        });
        b.onclick = () => {
          if (id !== "calendar") {
            lastDayScrollKey = "";
            lastWeekScrollKey = "";
          }
          activeTab = id;
          render();
        };
        modeSeg.append(b);
      }

      const toolbarRight = domEl(doc, "div", { className: "tl-toolbar-right" });
      if (activeTab === "calendar") {
        const calScaleSeg = domEl(doc, "div", { className: "tl-seg is-sm", attrs: { role: "tablist", "aria-label": "Calendar zoom" } });
        for (const [zid, zlbl] of [
          ["day", "Day"],
          ["week", "Week"],
          ["month", "Month"],
          ["year", "Year"],
        ] as const) {
          const zb = domEl(doc, "button", {
            className: `tl-seg-btn${calZoom === zid ? " active" : ""}`,
            text: zlbl,
            attrs: { type: "button", role: "tab", "aria-selected": String(calZoom === zid), "data-testid": `tl-cal-zoom-${zid}` },
          });
          zb.onclick = () => {
            if (zid !== "day" || calZoom !== "day") lastDayScrollKey = "";
            if (zid !== "week" || calZoom !== "week") lastWeekScrollKey = "";
            calZoom = zid;
            const anchor = parseDayKeyToNoon(selectedDayKey);
            if (anchor && (anchor.getFullYear() !== calYear || ((zid === "week" || zid === "day") && anchor.getMonth() !== calMonth))) {
              selectedDayKey = `${String(calYear).padStart(4, "0")}-${String(calMonth + 1).padStart(2, "0")}-01`;
            }
            render();
          };
          calScaleSeg.append(zb);
        }
        toolbarRight.append(calScaleSeg);
      } else if (activeTab === "cohorts") {
        const tlScaleSeg = domEl(doc, "div", { className: "tl-seg is-sm", attrs: { role: "tablist", "aria-label": "Timeline zoom scale" } });
        for (const [zid, zlbl] of [
          ["fit", "Fit"],
          ["year", "Year"],
          ["month", "Month"],
          ["week", "Week"],
          ["day", "Day"],
        ] as const) {
          const zb = domEl(doc, "button", {
            className: `tl-seg-btn${tlZoom === zid ? " active" : ""}`,
            text: zlbl,
            attrs: { type: "button", role: "tab", "aria-selected": String(tlZoom === zid), "data-testid": `tl-axis-zoom-${zid}` },
          });
          zb.onclick = () => {
            if (zid === "day") {
              const selDay = resolveSelectedTimelineDay();
              if (selDay) syncSelectedDay(selDay);
            }
            tlZoom = zid;
            render();
          };
          tlScaleSeg.append(zb);
        }
        toolbarRight.append(tlScaleSeg);
      } else if (activeTab === "overlay") {
        const winSeg = domEl(doc, "div", { className: "tl-seg is-sm", attrs: { role: "tablist", "aria-label": "Overlay window" } });
        for (const [wid, wlbl] of [
          ["season", "Mar–Sep"],
          ["year", "Full Year"],
        ] as const) {
          const wb = domEl(doc, "button", {
            className: `tl-seg-btn${overlayState.windowMode === wid ? " active" : ""}`,
            text: wlbl,
            attrs: { type: "button", role: "tab", "aria-selected": String(overlayState.windowMode === wid), "data-testid": `tl-overlay-win-${wid}` },
          });
          wb.onclick = () => {
            overlayState.windowMode = wid;
            render();
          };
          winSeg.append(wb);
        }
        toolbarRight.append(winSeg);
      } else {
        const sealedCount = agenda?.checkpoints.filter((c) => c.status === "sealed").length ?? 0;
        toolbarRight.append(
          renderFilterTabs(
            [
              ["all", "All"],
              ["actionable", "Actionable"],
              ["planned", "Planned"],
              ["sealed", sealedCount > 0 ? `Sealed (${sealedCount})` : "Sealed"],
            ] as const,
            queueFilter,
            (qf) => {
              queueFilter = qf;
              render();
            },
          ),
        );
      }

      const sheet = domEl(doc, "div", { className: "cp-sheet" }, [
        domEl(doc, "div", { className: "tl-toolbar" }, [modeSeg, toolbarRight]),
      ]);

      if (loading && !agenda) {
        sheet.append(domEl(doc, "div", { className: "tl-empty", text: "Loading lab timeline…" }));
      } else if (agenda) {
        if (activeTab === "queue") sheet.append(renderQueueView(agenda));
        else if (activeTab === "calendar") sheet.append(renderCalendarView(agenda));
        else if (activeTab === "overlay") {
          const pts: OverlayPoint[] = [];
          const seenCp = new Set<string>();
          for (const c of agenda.checkpoints) {
            const iso = c.sealed_at || c.due_at;
            const yd = isoToYearDoy(iso);
            if (!yd || !iso) continue;
            const dedup = `${c.record_id}:${yd.mmdd}`;
            if (seenCp.has(dedup)) continue;
            seenCp.add(dedup);
            const title = c.record_label || `${c.protocol_title} · ${c.stage_title}`;
            const { groupKey, seriesKey } = extractGroupAndSeries(title);
            pts.push({ id: `cp:${c.checkpoint_id}`, year: yd.year, doy: yd.doy, mmdd: yd.mmdd, dateIso: iso, title, kind: "checkpoint", groupKey, seriesKey });
          }
          for (const r of agenda.scheduled_runs) {
            const yd = isoToYearDoy(r.scheduled_for);
            if (!yd) continue;
            const { groupKey, seriesKey } = extractGroupAndSeries(r.title);
            pts.push({ id: `sr:${r.schedule_id}`, year: yd.year, doy: yd.doy, mmdd: yd.mmdd, dateIso: r.scheduled_for, title: r.title, kind: "planned", groupKey, seriesKey });
          }
          for (const e of agenda.federated_events) {
            const yd = isoToYearDoy(e.at);
            if (!yd) continue;
            const { groupKey, seriesKey } = extractGroupAndSeries(e.title);
            pts.push({ id: `fe:${e.event_id}`, year: yd.year, doy: yd.doy, mmdd: yd.mmdd, dateIso: e.at, title: e.title, kind: "federated", groupKey, seriesKey });
          }
          sheet.append(
            renderSeasonOverlayView({
              doc,
              points: pts,
              telemetrySeries,
              telemetryReadings,
              state: overlayState,
              onChange: () => render(),
            }),
          );
        } else sheet.append(renderTimelineView(agenda));
      }

      const shellChildren: Array<Node | null> = [
        header,
        telemetry,
        sheet,
        showScheduleForm ? renderScheduleDrawer() : null,
      ];
      mountPoint.replaceChildren(domEl(doc, "div", { className: "cp-shell" }, shellChildren));
    };

    void loadAgenda();
    return {
      update(nextCtx) {
        const changedProj = nextCtx.projectId !== ctx.projectId || nextCtx.orgId !== ctx.orgId ||
          nextCtx.asOf?.until !== ctx.asOf?.until || nextCtx.asOf?.clock !== ctx.asOf?.clock;
        ctx = nextCtx;
        if (changedProj) {
          agenda = null;
          telemetryReadings = [];
          telemetrySeries = [];
          today.setTime(ctx.asOf ? Date.parse(ctx.asOf.until) : Date.now());
          syncSelectedDay(localDayKey(today));
          editingRun = null;
          showScheduleForm = false;
          focusedEventKey = null;
          tlSelectedKey = null;
          userManuallyNavigatedCalendar = false;
          lastDayScrollKey = "";
          lastWeekScrollKey = "";
          overlayState.hiddenYears.clear();
          overlayState.activeSeriesId = null;
          overlayState.selectedPointId = null;
          void loadAgenda();
        }
      },
      unmount() {
        requestId++;
        cleanup();
      },
    };
  },
};

export default page;
