# Airalogy Platform 2.1 — Design System & UI Constitution (`design.md`)

> *"Weniger, aber besser — Less, but better."* — **Dieter Rams**  
> *"If you can't find it in the system, you probably don't need it."* — **Massimo Vignelli**  
> *"Above all else show the data. Maximize the data-ink ratio, within reason."* — **Edward Tufte**  
> *"Grid systems are an aid, not a guarantee. Order brings calm."* — **Josef Müller-Brockmann**

This document is the **binding architectural contract** for every Web Shell view (`packages/web-shell`), Plugin SDK primitive (`../kernel/packages/plugin-sdk-web`), and Domain / Type / Infrastructure Plugin UI (`../kernel/plugins/*/src/web`) in Airalogy Platform 2.1. Treat it with the same strictness as `../kernel/spec/*.schema.json`, `docs/adr/`, and `AGENTS.md`.

Automated mechanical guardrails in [`packages/web-shell/tests/designContract.test.ts`](packages/web-shell/tests/designContract.test.ts) enforce key invariants of this constitution inside `pnpm test:all`.

---

## 1. Product Identity & First-Principles Design Philosophy

Airalogy 2.1 is a **Scientific Protocol Workbench, Electronic Lab Notebook (ELN), AI-Agent Collaboration Stage, and Reproducible Research Ledger** — **never** a SaaS CRM, marketing landing page, or generic back-office KPI admin dashboard.

Every screen must feel like **a precision Braun laboratory instrument resting on a finely ruled scientific monograph sheet**, governed by five first principles:

1. **Anti-Entropy Finite Vocabulary (Massimo Vignelli — Unigrid)**: New views and plugins NEVER invent ad-hoc palettes, border radii, segmented switches, or dropdown CSS. Every screen selects one of **4 canonical Page Archetypes** (Section 4) and consumes the exact same finite token registry (`:root` in Light DOM, `AIRALOGY_DESIGN_TOKENS_CSS` in Shadow DOM).
2. **Instrument Clarity over Decoration (Dieter Rams)**: Every border, color, shadow, and label must justify its existence by serving a benchtop decision. If removing an element loses zero information, remove it.
3. **Maximum Data-Ink Ratio (Edward Tufte)**: Prefer clean hairline dividers, `tabular-nums` alignment, and open warm paper over nested bordered cards ("box-junk") or oversized KPI counter tiles.
4. **Single-Coordinate Optical Axis (Josef Müller-Brockmann)**: The sticky topbar and primary page container MUST live inside the **same horizontal coordinate column** (`.primary-stage-col`) and align to the exact same centered chassis datum (`margin-inline: auto`), even when the Co-Pilot rail docks to the right.
5. **Cross-Boundary Tactile Parity (Don Norman / Jakob's Law)**: A button, segmented switch, ledger table, or dropdown popover inside the core Web Shell, the Agent Co-Pilot stage, an ELN widget, or a Shadow DOM plugin (`AI Gateway`, `Magpie`, `New API`, `Finance`, `Inventory`, `Workflows`, `Measure`) must look, align, speak, and behave **identically**.

---

## 2. Non-Negotiable Anti-Patterns (Hard Red Lines)

Any new view, component, or plugin PR that violates these 9 rules is considered a UI defect (and Rules 1, 3, 4, 5, 7, 8, 9 are mechanically enforced by `designContract.test.ts`):

| # | Forbidden Anti-Pattern | Required Pattern |
| :--- | :--- | :--- |
| **1** | **KPI Stat-Card Opening Walls** — Opening a page with 3–4 big bordered white boxes displaying large bold numbers (`.tiles`, `.command-kpi-card`, `.proj-kpi-card`). | Use a quiet, flat **Inline Telemetry Hairline Strip** (`.telemetry-strip` / `.pp-telemetry` / `.cp-telemetry`) directly beneath the header so live work objects begin immediately above the fold. |
| **2** | **Sidebar-Duplicating Navigation Tile Walls** — Repeating sidebar destinations as a grid of icon cards in the main canvas (or repeating the same CTA 3–5 times on one page). | Each primary destination appears in the sidebar once; the main canvas displays **live work objects** (recent protocols, projects ledger, pending approvals, real records). |
| **3** | **Nested Box-in-Box ("Card-itis")** — Putting bordered white/gray `.card` / `.summary-strip` / `.meta-list` boxes inside another bordered `.card` / `<section>`. | Maximum **1 surface elevation** above the architectural canvas. Sub-groups inside a surface use `1px solid var(--border-subtle)` hairline rules, typographic headers, or left timeline rails — never nested bordered boxes. |
| **4** | **Off-Center or Drifting Optical Axes** — Setting `max-width` without `margin-inline: auto`, or putting `.topbar` outside the docked split column so the topbar centers on full width while `<main>` centers on the left split column. | `.topbar` and `<main class="page-container">` MUST share `.primary-stage-col` and lock to the active **Optical Chassis Tier** (`1040px` / `1240px` / `1480px`) via `margin-inline: auto`. |
| **5** | **Foreign Palettes & Signal Color Inflation** — Introducing ad-hoc SaaS blue/indigo accents (`#2563eb`, `#4f46e5`, `#3b6fd8`, `#edf3fe`) in plugins or Co-Pilot, or spraying `--braun-orange` across multiple elements. | Use only Section 3's canonical tokens. `--braun-orange` is strictly rationed to **≤ 5% of visual area** (single primary benchtop trigger & ELN top rule). Calm links use `--accent-teal` (`#0f766e`). |
| **6** | **Badge Soup** — Stacking 3–5 colored pill badges next to a single title, page header, or narrow 300–360px inspector header. | Maximum **2 status/metadata badges** per header row; render versions, counts, and secondary telemetry as quiet `tabular-nums` inline metadata (`26 active · 26 total`, `v1.2.3 · 4 runs`). |
| **7** | **Divergent, Native, or Clipped Dropdowns** — Rendering visible OS `<select>` or `<datalist>` elements, inventing ad-hoc dropdown CSS, or placing `position: absolute` menus inside `overflow` / narrow docked containers without Top-Layer escape. | Use `UiSelect.vue` for Vue choices and `mountChoiceControl()` (with `allowCustom` for free-text + presets) / `mountFloatingPopover()` from `@airalogy/plugin-sdk-web` in Shadow DOM widgets & plugin pages. Every floating menu uses `popover="manual"` Top Layer + origin delta compensation. |
| **8** | **Unscoped Shadow DOM Rules, Untokenized Pages & Undefined CSS Variables** — Writing Shadow DOM page plugins without importing `AIRALOGY_DESIGN_TOKENS_CSS` / `CONTROL_PLANE_CSS` / `projectPage()`, writing bare `button:hover` tag rules, or referencing undeclared `var(--foo)` without a fallback. | Every Shadow DOM page plugin MUST import `AIRALOGY_DESIGN_TOKENS_CSS` (directly or via `SDK_CONTROLS_CSS` / `CONTROL_PLANE_CSS` / `projectPage()`). Wrap generic tag defaults in `:where(...):not([class^="asdk-"]):not([class*=" asdk-"])`. |
| **9** | **Language Shock (Mixed UI Chrome)** — Hardcoding Chinese UI chrome in isolated plugins (`AI Gateway`, `Magpie`, `New API`) or views (`Agent Co-Pilot`) while the host shell uses English chrome. | Default built-in UI chrome across Web Shell, SDK, Co-Pilot, and official plugins MUST stay consistently in English (`Select…`, `Filter…`, `No matching options`, `Save settings`, `Follow View`), while fully supporting multilingual user data, prompts, and protocol content. |

---

## 3. Canonical Design Tokens (Vignelli Finite Vocabulary)

All tokens live in `:root` in [`packages/web-shell/src/styles/app.css`](packages/web-shell/src/styles/app.css) and are mirrored inside `AIRALOGY_DESIGN_TOKENS_CSS` in [`../kernel/packages/plugin-sdk-web/src/controls.ts`](../kernel/packages/plugin-sdk-web/src/controls.ts) for Shadow DOM isolation.

### 3.1 Surface, Ink & Structural Borders

| Token | Value | Role |
| :--- | :--- | :--- |
| `--bg-canvas` | `#fcfcfb` | Architectural blueprint page ground (with subtle 56px grid) |
| `--bg-surface` | `#ffffff` | Primary elevated paper / ledger surface |
| `--paper-warm` | `#fcfbf9` | Scientific monograph & warm subtle header surface |
| `--paper-anodized` | `#f4f3ef` | Braun anodized neutral (segmented tracks, telemetry strips, active hover, Co-Pilot user turn ground) |
| `--bg-subtle` | `#f7f6f4` | Subtle input fill, table header ground, soft surface |
| `--surface-subtle` | `#f7f6f4` | Alias for subtle surface rows & draft items |
| `--text-primary` | `#18181b` | Editorial charcoal ink (headings, primary values, primary dark button) |
| `--text-secondary` | `#52525b` | Supporting body text, field labels, inactive tabs |
| `--text-muted` | `#71717a` | Metadata, units, timestamps, placeholders |
| `--border-subtle` | `rgba(24, 24, 27, 0.09)` | Hairline dividers, sheet boundaries, table row lines |
| `--border-default` | `rgba(24, 24, 27, 0.15)` | Standard interactive control border (inputs, selects, secondary buttons) |
| `--border-strong` | `rgba(24, 24, 27, 0.24)` | Hover borders, emphasized ledger dividers |

### 3.2 Functional & Semantic Accents

| Token | Value | Budget & Usage |
| :--- | :--- | :--- |
| `--accent` / `--accent-hover` | `#18181b` / `#27272a` | Primary structural actions, active pills, focus borders |
| `--braun-orange` / `--braun-orange-hover` | `#d9531e` / `#be4414` | **≤ 5% visual budget** — primary active benchtop trigger & ELN entry rule |
| `--accent-teal` | `#0f766e` | Inline links, active Co-Pilot cues, calm scientific cross-references |
| `--success` / `--success-soft` | `#047857` / `#ecfdf5` | Verified / passed / committed / online state |
| `--warn` / `--warn-soft` | `#b45309` / `#fffbeb` | Pending review / low stock / draft / configuration needed |
| `--danger` / `--danger-soft` | `#b91c1c` / `#fef2f2` | Failed / rejected / destructive hold-confirm guard |

### 3.3 Typography, Radius, Elevation & Chassis Measures

| Token | Value | Usage |
| :--- | :--- | :--- |
| `--font-editorial` | `"Newsreader", "Source Serif 4", "Iowan Old Style", Georgia, "Songti SC", serif` | Page `h1` titles (`.editorial-title`, `.cp-title`), protocol titles |
| `--font-sans` | `"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif` | All UI controls, prose, tables, menus |
| `--font-mono` | `ui-monospace, "SFMono-Regular", Menlo, Monaco, Consolas, monospace` | Digests, IDs, URLs, model slugs, code, AIMD source |
| `.tabular` | `font-variant-numeric: tabular-nums` | Mandatory on all numbers, currencies, counts, timestamps, versions |
| `--radius-sm` / `--radius-control` | `7px` / `8px` | Buttons, inputs, select triggers, inline controls |
| `--radius-popover` | `10px` | Floating dropdown menus & combobox popovers |
| `--radius-md` / `--radius-lg` | `12px` / `16px` | Primary sheets, drawers, modals |
| `--shadow-sm` / `--shadow-md` | `0 1px 2px rgba(24,24,27,0.04)` / `0 14px 34px rgba(24,24,27,0.13), 0 2px 6px rgba(24,24,27,0.05)` | Resting sheets vs. Top-Layer popovers |
| `--measure-reading` | `1040px` | Tier 1: Focused reading sheets, approval queue, meeting notes |
| `--measure-workbench` | `1240px` | Tier 2: Overview briefing, Projects, Protocols, Plugins, Tokens, AI Gateway, Domain ledgers |
| `--measure-matrix` | `1480px` | Tier 3: Wide AG Grid datasets (`RecordsView`), embedded sidecar consoles (`Magpie`, `New API`), split source+preview authoring |

---

## 4. Four Canonical Page Archetypes & Co-Axial Optical Centering

Every view or plugin page MUST declare and conform to one of four Unigrid archetypes:

1. **Briefing / Monograph (`--measure-reading` 1040px or `--measure-workbench` 1240px)**
   - *Applies to*: `OverviewView`, `ApprovalInbox`, `Meetings`, `AimdNotebookRenderer`.
   - *Anatomy*: Editorial masthead → flat hairline telemetry strip → primary reading/activity ledger + quiet right margin rail.
2. **Ledger / Directory (`--measure-workbench` 1240px or `--measure-matrix` 1480px)**
   - *Applies to*: `ProjectsView`, `ProtocolsView`, `RecordsView`, `PluginsView`, `TokensView`, domain `projectPage()` ledgers.
   - *Anatomy*: Editorial header (max 2 badges / inline count) → optional flat `.telemetry-strip` → flush lightweight filter bar using unified anodized segmented controls → primary ledger rows/table (`tabular-nums` right-aligned numeric columns; card grid strictly optional and secondary).
3. **Instrument Control Plane (`--measure-workbench` 1240px config / `--measure-matrix` 1480px embedded console)**
   - *Applies to*: `../kernel/plugins/ai-gateway`, `../kernel/plugins/magpie`, `../kernel/plugins/new-api`, `../kernel/plugins/measure`, `../kernel/plugins/example`.
   - *Anatomy*: Uses `CONTROL_PLANE_CSS` from `@airalogy/plugin-sdk-web` — editorial serif header + single status indicator + quiet action buttons → flat `.cp-telemetry` hairline strip → single-elevation `.cp-sheet` divided internally by `1px solid var(--border-subtle)` `.cp-section` rules (zero nested cards) → structured `.cp-form-grid` with dedicated `.cp-form-actions` footer row → optional full-width `.cp-frame` for embedded native consoles.
4. **Spatial Co-Pilot Stage (`AgentCopilotStage`)**
   - *Applies to*: Center full-stage `agent_chat` and right-hand docked Co-Pilot panel.
   - *Co-Axial Law*: `.topbar` and `<main class="page-container">` live inside `.workspace-split > .primary-stage-col`. When Co-Pilot docks to the right (`is-docked`), `.topbar-inner` and `.page-container` shrink and re-center **together** inside `.primary-stage-col` — zero horizontal offset between header and content.
   - *Visual Parity*: Uses Airalogy warm paper (`--bg-canvas`, `--bg-surface`, `--paper-anodized`) and `--accent-teal` / `--text-primary` ink — never foreign `#3b6fd8` / `#edf3fe` blue. All dropdowns (Driver, Thread, Protocol, Slash) use the unified Top-Layer popover visual spec.

### Three-Tier Co-Axial Centering Invariants
- `.primary-stage-col` holds both `.topbar` and `<main class="page-container">`.
- `.topbar-inner` and `.page-container` both carry `.is-tier-reading` (`1040px`), `.is-tier-workbench` (`1240px`), or `.is-tier-matrix` (`1480px`) with `margin-inline: auto` and identical horizontal padding (`clamp(16px, 2.6vw, 32px)`).
- Forms inside sheets or `projectPage()` MUST lay out fields on an even CSS grid (`repeat(auto-fit, minmax(200px, 1fr))`), placing submit actions in a dedicated full-span footer row (`grid-column: 1 / -1`).
- Scientific tables align text/ID columns left and numeric/currency/percentage/count columns right (`th.is-num`, `td.is-num`) with `tabular-nums`.

---

## 5. Unified Selector, Combobox & Floating Popover Contract

Users must be able to distinguish options before selecting, confirm the result and change their mind without losing other work. Use the same layout and interaction rules in forms, notebook prose, grid editors, sidebars and plugin pages.

| Option Count / Interaction | Control Form | Canonical Implementation |
| :--- | :--- | :--- |
| **2–4 short options** (≤ 14 visual units each, ≤ 28 total, no secondary details, non-compact) | Tactile Segmented Pills (`role="radiogroup"`) | `mountChoiceControl(..., { presentation: "auto" })` or `SegmentedTabs.vue` / `.seg-track` |
| **Up to 7 options** when pills do not fit, including compact cells | Unified Custom Select (`role="combobox"`) | `UiSelect.vue` (Vue) / `mountChoiceControl` (SDK) |
| **8+ options** or **custom + presets** (e.g. AI model picker) | Unified Searchable Combobox (with optional `allowCustom: true`) | `UiSelect.vue` (`searchable="auto"`) / `mountChoiceControl(..., { presentation: "combobox", allowCustom: true })` |
| **Rich action/context popovers** (Driver, Thread, Protocol, Slash) | Unified Top-Layer Popover Menu | `mountFloatingPopover()` (`popover="manual"`), including `v-copilot-popover` |

### Mandatory Technical Invariants
1. **Top-Layer Escape**: Floating menus MUST set `popover="manual"`, call `showPopover?.()` on open, and compensate for containing-block offsets so menus never clip or drift inside `.page-container`, `.eln-paper`, docked Co-Pilot rails, or modals.
2. **Identical Visual Anatomy**:
   - Trigger: `min-height: 36px` (`30px` in `sm`/`compact`), `border: 1px solid var(--border-default)`, `border-radius: 8px`, `font-size: 13px`, `background: var(--bg-surface)`.
   - Menu: `border-radius: var(--radius-popover)` (`10px`), `border: 1px solid rgba(24, 24, 27, 0.14)`, `box-shadow: var(--shadow-md)`, `padding: 4px`, option row `padding: 7px 9px`, hover `var(--paper-anodized)` (`#f4f3ef`), selected `rgba(24, 24, 27, 0.055)` + trailing `14px` check icon.
3. **Zero Visible Native `<select>` or `<datalist>`**: Hidden `.asdk-sr-only` / `.sr-sel` `<select>` nodes may be kept strictly for `FormData` compatibility; visible native `<select>` and `<datalist>` are forbidden across `packages/web-shell/src`, `../kernel/packages/plugin-sdk-web/src`, and `../kernel/plugins/*/src/web`.
4. **Keep distinguishing text visible.** Supply the full name to the component. Put the lot, location, revision or other useful context on a second line. A compact closed trigger may shorten text. In the open menu, wrap names and details, including uninterrupted identifiers. Let the menu grow beyond the trigger and leave an 8px viewport margin.
5. **Keep rows easy to target.** Give an option its natural height with a minimum of 36px, or 44px on coarse pointers. Scroll the list vertically. Never shrink rows to fit more items. Keep the current selection checked and scroll the keyboard highlight into view.
6. **Make selection predictable.** Use `canSegmentChoices` and `choiceMenuPresentation` for automatic presentation. Match search terms across names and details with `choiceFilter`. Arrow keys move one enabled option at a time. Enter confirms the highlighted option. Escape cancels and returns focus. Tab continues through the form. Leave composition keystrokes to the input method. Never commit a stale or missing result.
7. **Check real constraints.** Test shared components with similar prefixes, mixed scripts, long identifiers, identical names at different locations, unavailable choices, no matches and a selection below the fold. Include a narrow touch viewport and a table cell inside a scroll container. Verify the committed value as well as the visible checkmark.

---

## 6. Domain & Infrastructure Plugin Page Standard (Shadow DOM Parity)

Every plugin page (`../kernel/plugins/*/src/web/*.ts`) — whether built with `projectPage()` or custom Shadow DOM with `CONTROL_PLANE_CSS` — MUST obey:

1. **Shared Token Foundation**: Always include `AIRALOGY_DESIGN_TOKENS_CSS` (automatically included in `SDK_CONTROLS_CSS`, `CONTROL_PLANE_CSS`, and `projectPage()`). Never hardcode `#2563eb`, `#4f46e5`, `#3b6fd8`, or cool gray `#f4f4f6` surfaces.
2. **Page Header**: Left editorial serif `h1` (`22px–24px`, `--font-editorial`) + 1-line calm subtitle (`13.5px`, `--text-secondary`); max 1 status pill; right-aligned quiet action buttons.
3. **Optional Telemetry Strip**: Single horizontal anodized bar (`.pp-telemetry` / `.cp-telemetry`) with `1px` vertical hairlines for 2–4 key values (`tabular-nums`).
4. **Primary Work Surface**: Single-elevation ledger or hairline-divided control sheet (`1px solid var(--border-subtle)`), zero nested bordered cards.

---

## 7. Pre-Merge UI Checklist (10-Second Audit)

Before merging any UI change or new plugin page:
- [ ] Did I pick one of the **4 Canonical Page Archetypes** instead of inventing ad-hoc CSS?
- [ ] Does every `var(--*)` exist in `:root` / `AIRALOGY_DESIGN_TOKENS_CSS` (verified by `designContract.test.ts`)?
- [ ] Is the page horizontally centered with its topbar at `1440px` and `1920px` — **both with Co-Pilot closed and docked**?
- [ ] Are there zero KPI stat-card walls, zero nested boxes, zero visible `<select>`/`<datalist>`, and zero foreign blue/indigo accents?
- [ ] Do all dropdowns/popovers share identical Top-Layer anatomy and English default UI chrome?
- [ ] Does the screen obey **Section 8** (1 primary action, ≤ `5±2` peer navigation items/tabs, canonical glossary, `≤ 2` disclosure levels, data-first plugin pages, zero dead-end empty states, and 2-second orientation)?
- [ ] Does `pnpm test:all` pass with zero `designContract.test.ts` violations?

---

## 8. Cognitive Ergonomics, Canonical Glossary & Progressive Disclosure (v2.2)

> *"Complexity is good. The world is complex and our tools must work in that world, so they must match it. ... Confusion: This is the enemy."* — **Don Norman**, *Living with Complexity*  
> *"And error messages — there should not be any error messages. All messages should contain explanations and offer alternative ways of proceeding from the message itself."* — **Don Norman**, 2005

Sections 1–6 govern **static visual anti-entropy** (Rams / Vignelli / Tufte). This section governs **dynamic human cognition, information scent (Jakob Nielsen), and activity-centered interaction** so newcomers and distracted benchtop scientists never drown in internal implementation models or organizational silos.

### 8.1 Above-the-Fold Focus Budget & Chunking
- **One Primary Action per View**: Every screen may expose at most **1** primary accented CTA (`.btn-braun` or `.btn-primary`) in its header/above-the-fold focal zone. Secondary actions use `.btn-secondary` or tuck into overflow menus.
- **Peer Chunk Cap (`5±2`)**: Sibling navigation groups, tab lists, and telemetry strips stay compact (`2–4` telemetry cells; `≤ 7` peer tabs; idle/empty optional modules collapse behind `More Modules` or `Show empty modules` rather than shouting for attention).
- **Hide Demo/Seed Scaffolding Once Active**: Sample/seed triggers (`Seed Demo Sandbox`, `Install All-Plugin Showcase`) belong in empty states or secondary overflow/admin menus — **never** competing with primary benchtop CTAs on a populated project.

### 8.2 Progressive Disclosure (Read-First, `≤ 2` Levels Deep)
- **Data Ledger Before Creation Forms**: Domain plugin pages (`projectPage()` and custom Shadow DOM pages) render existing data/ledgers and lightweight search/filter controls **first**. Multi-field creation, batch-import, or role-assignment forms open **on demand** via a single toggle button, `<details>`, or drawer (and are placed cleanly out of the default reading fold when empty or populated — never dumping an expanded 10-field form on top of an empty tab instead of a calm empty state + CTA).
- **Disclosure Depth `≤ 2`**: Never nest more than 2 collapsible/disclosure layers to reach a real task parameter.
- **Scientist View by Default (`showTechDetails === false`)**: Raw internal identifiers (`direct_risk_ceiling`, `write_review`, `IR digest`, `bound digest`, `ir_digest`, `JCS SHA-256`, `handoff`, `steward`, UUIDs, raw JSON payloads) stay gated behind `showTechDetails` or an explicit expandable **Technical details** drawer.

### 8.3 Canonical Glossary (Zero Synonym Drift)
Every core concept uses **one canonical English label** across Web Shell, Co-Pilot, and official plugins in Scientist View (preserve internal identifiers/routes for backward compatibility, never expose divergent synonyms in UI chrome):

| Core Concept | Canonical Label (UI Chrome) | Forbidden Synonyms in Default Chrome |
| :--- | :--- | :--- |
| Built-in AI assistant (all entry points) | **Co-Pilot** (`Ask Co-Pilot`, `Co-Pilot · Live`) | `Ask AIRA`, `Agent Chat`, `Agent Live` |
| Project directory | **Projects** | `All Projects`, `Research Workspaces` |
| Protocol reading/SOP tab & row action | **Guide** (with `Protocols` for the library) | Mixing `Notebook` vs `Guide` for reading a protocol |
| Project manager role (`steward`) | **Manager** | `Project Steward`, `steward` (in Scientist View) |
| External collaborator share credential (`handoff`) | **External Pass** (action: `Share Pass` / `Manage`) | Raw `handoff` (and avoid ambiguous bare `Delegate` without `Pass` context) |
| Record lifecycle states | **Draft** · **Pending Review** · **Returned** · **Committed** | Hiding `Returned` records or mixing `Saved`/`Verified` ambiguously |
| AI stage synchronization | **Follow View** (with explicit undo/return notice when Co-Pilot navigates away) | Silent view hijacking with no return path |

### 8.4 2-Second Orientation & Natural Mapping
With the URL bar hidden, any viewport (`1440×900`, `1024×820`, `1280×820 + Co-Pilot docked`) MUST answer within 2 seconds:
1. **Where am I?** (Highlighted sidebar item inside the active scope container + complete breadcrumb hierarchy `Projects / <Project> / <View>` + page eyebrow/title.)
2. **What scope does this affect?** (Controls clearly state scope: `This project` vs `Entire lab`, `Include other projects` vs `Browse all projects`.)
3. **How do I step back?** (Visible clickable parent breadcrumb or explicit back link; breadcrumb separators never disappear on compact widths.)
4. **No Crushed or Overflowing Geometry**: Flex items inside scrollable containers set `flex-shrink: 0` when they contain single-line labels; toolbars wrap cleanly without horizontal page overflow (`scrollWidth <= innerWidth`); floating popovers never cover `<h1>` titles or clip inside ancestors.

### 8.5 Actionable Feedback, Returned Work & Intermediate-Automation Control
- **No Dead-End Empty States**: Every empty state explains *why* it is empty and provides **1 clear next-step CTA** (e.g., open form, switch tab, clear filter, or return to parent view).
- **No Bare Error Messages**: Replace opaque failure strings (`Execution Failed`, raw `OperationError`) with **what happened + what state remains intact + actionable next step**.
- **Visible Returned Reviews & Draft Continuity**: `Your Work` surfaces **Returned** items (with reviewer note + direct `Revise →` CTA), in-progress **Draft** runs (`Resume →`), pending **Reviews**, and active **External Passes** — with distinct visual status signifiers.
- **No Silent AI Hijacking (Intermediate-Automation Rule)**: Whenever Co-Pilot automatically navigates the main canvas (`Follow View`), surface a clear, reversible status indicator showing where it moved and an immediate **Return** action (plus a visible toggle to pause `Follow View`). Status indicators always report **actual committed state**, never merely "command dispatched."
