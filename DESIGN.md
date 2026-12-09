# 3pace Design System (`DESIGN.md`)

> Single source of truth for visual tokens, component grammar, motion, and anti-patterns across `@3pace/ui`, `@3pace/desktop`, and `@3pace/mobile`.
> Neutral grey surfaces (one untinted family); color is reserved for Bot identities, semantic status, and file-type clarity.

---

## 1. Design Tokens (Machine-Readable)

```yaml
design_tokens:
  meta:
    name: 3pace
    source: packages/ui/src/tokens.css
    philosophy: "Untinted neutral surfaces; color belongs to Bots, status, and content hierarchy."

  color:
    light:
      bg-canvas: "#ffffff"        # Primary thread canvas
      bg-panel: "#f7f7f7"         # Sidebar, side panes, code headers
      bg-elevated: "#ffffff"      # Popovers, composer, floating cards
      bg-subtle: "#f0f0f0"        # Inset inputs, secondary chips
      bg-raised: "#ebebeb"        # Selected sidebar/list row
      bg-card: "#f4f4f4"          # Quiet surface card
      bg-hover: "rgba(13, 13, 13, 0.045)"
      bg-active: "#ebebeb"
      bubble-user: "#f0f0f0"
      bubble-user-ink: "#0d0d0d"
      ink-primary: "#0d0d0d"
      ink-secondary: "#3d3d3d"
      ink-tertiary: "#6b6b6b"
      ink-muted: "#9a9a9a"
      edge-hairline: "rgba(13, 13, 13, 0.07)"
      edge-strong: "rgba(13, 13, 13, 0.13)"
      composer-ring: "rgba(13, 13, 13, 0.1)"
      accent: "#0d0d0d"
      accent-ink: "#ffffff"
      accent-text: "#0d0d0d"
      status-online: "#1f9d55"
      status-warning: "#c27a12"
      status-danger: "#d93a3a"

    dark:
      bg-canvas: "#121212"        # Off-black, never #000
      bg-panel: "#0e0e0e"
      bg-elevated: "#1c1c1c"
      bg-subtle: "#1b1b1b"
      bg-raised: "#242424"
      bg-card: "#1a1a1a"
      bg-hover: "rgba(245, 245, 245, 0.05)"
      bg-active: "#242424"
      bubble-user: "#262626"
      bubble-user-ink: "#f5f5f5"
      ink-primary: "#f2f2f2"
      ink-secondary: "#c4c4c4"
      ink-tertiary: "#939393"
      ink-muted: "#6a6a6a"
      edge-hairline: "rgba(245, 245, 245, 0.07)"
      edge-strong: "rgba(245, 245, 245, 0.13)"
      composer-ring: "rgba(245, 245, 245, 0.1)"
      accent: "#f2f2f2"
      accent-ink: "#121212"
      accent-text: "#f2f2f2"
      status-online: "#3fcf7f"
      status-warning: "#e6b85c"
      status-danger: "#ff6b6b"

  typography:
    font-sans: '"Geist Variable", -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif'
    font-mono: '"Geist Mono Variable", "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace'
    feature-settings: '"ss01", "cv11"'
    numeric: "tabular-nums"       # Always use .tabular-nums / .tp-tabular for KPIs, tables, timers, counts
    heading-tracking: "-0.015em"
    heading-wrap: "balance"
    body-wrap: "pretty"

  radii:
    inline-code: "4px"
    menu-item: "6px"
    icon-btn-sm: "7px"
    chip-file: "8px"
    icon-btn-md: "9px"
    table-card: "10px"
    input-popover-row: "12px"
    card-surface: "18px"
    modal-panel: "20px"
    pill-button: "999px"

  elevation:
    light:
      shadow-xs: "0 1px 2px rgba(13, 13, 13, 0.04)"
      shadow-float: "0 1px 1px rgba(13, 13, 13, 0.03), 0 8px 24px -8px rgba(13, 13, 13, 0.1)"
      shadow-popover: "0 12px 32px -8px rgba(13, 13, 13, 0.16), 0 2px 6px rgba(13, 13, 13, 0.05)"
      shadow-modal: "0 28px 64px -16px rgba(13, 13, 13, 0.24), 0 4px 14px rgba(13, 13, 13, 0.06)"
    dark:
      shadow-xs: "0 1px 2px rgba(0, 0, 0, 0.4)"
      shadow-float: "0 1px 1px rgba(0, 0, 0, 0.3), 0 10px 28px -10px rgba(0, 0, 0, 0.6)"
      shadow-popover: "0 14px 36px -8px rgba(0, 0, 0, 0.6), 0 2px 8px rgba(0, 0, 0, 0.36)"
      shadow-modal: "0 28px 64px -12px rgba(0, 0, 0, 0.72), 0 6px 18px rgba(0, 0, 0, 0.44)"

  motion:
    ease-out: "cubic-bezier(0.22, 1, 0.36, 1)"
    ease-spring: "cubic-bezier(0.34, 1.4, 0.64, 1)"
    press-scale: "0.97"
    reduced-motion: "Disable all keyframe animations and press transforms under prefers-reduced-motion: reduce"

  z_index:
    rail: 30
    modal: 9000
    popover: 9500
```

---

## 2. Living Shapes Morph Avatar System

Source: `packages/shared/src/avatar.ts`, `packages/ui/src/threePaceBotEngine.ts`, `packages/ui/src/group-avatar.tsx`.

- **6 Polar Contours (`THREE_PACE_SHAPES`)**:
  - `circle` (纯圆 · 温和自然)
  - `squircle` (超椭圆方 · 冷静理性)
  - `scallop` (八瓣柔花 · 鲜活创意)
  - `hex` (柔六边形 · 极客工程)
  - `clover` (四叶柔枕 · 俏皮亲和)
  - `arch` (建筑拱门 · 稳重秩序)
- **6 Geometric Patterns (`LIVING_PATTERNS`)**:
  - `wave` (波浪), `horizon` (地平线), `diagonal` (对角线), `arch` (拱门), `orb` (光球), `quarter` (四象限).
- **12 Color Triads (`LIVING_PALETTES`)**:
  - `blue` (`#2563EB` / `#93C5FD` / `#DBEAFE`), `black` (`#181A20` / `#2E323D` / `#F5C451`), `red` (`#E0483E` / `#F5B841` / `#FAF3E6`), `cyan` (`#189A8D` / `#7EE2D4` / `#F5E663`), `violet` (`#7C5CFF` / `#C7B8FF` / `#9EF0E0`), `orange` (`#DF6D3B` / `#F5C199` / `#F7EFE4`), `green` (`#1F9D55` / `#86EFAC` / `#FEF08A`), `magenta` (`#DB2777` / `#F9A8D4` / `#FDF2F8`), `yellow` (`#D97706` / `#FCD34D` / `#FEF9C3`), `indigo` (`#4338CA` / `#A5B4FC` / `#E0E7FF`), `brown` (`#92400E` / `#FDBA74` / `#FFF7ED`), `gray` (`#475569` / `#CBD5E1` / `#F1F5F9`).
- **Dual-Motion Contract**: GPU-composited continuous idle breathe (`tp-bot-idle-breathe`, 3.8s) + livelier hover bounce (`tp-bot-hover-lively`, 0.92s), paused cleanly on `.tp-bot-avatar--paused` or `prefers-reduced-motion: reduce`.
- **Unified Squircle Mondrian `GroupAvatar`**:
  - Always clipped to the `squircle` contour with crisp white `#ffffff` 2px Mondrian seams.
  - 1 member → full squircle; 2 members → 50/50 vertical split; 3 members → 52% left + 48% right stacked; 4+ members → 2×2 grid (first 4 members).

---

## 3. 1 Task = 1 Hot Bubble Visual Grammar

- **Unified Container**: Consecutive messages from the same Bot in one task chain (plan, approval card, workflow `task_card`s, subtasks, continuations, final result) belong inside ONE unified Hot Bubble.
- **Hot State (Active)**: While any turn, tool call, loop, or child workflow is actively running, the bubble carries the Bot's accent halo (`botInk(bot)`).
- **Cool State (Settled)**: Once all work completes, fails, is cancelled, or is waiting in `proposed` draft state, the bubble cools to neutral hairline framing.
- **Never Re-ignite Stopped Messages**: Stopped or cancelled messages MUST remain cool and never re-enter a spinning/hot state.
- **Expansion Discipline**: Completed workflows and subtasks stay expanded inside the Hot Bubble; only pre-tool intermediate narration folds into `已完成 · 查阅 N 项 >`.
- **Proposed Workflow Card (`phase === "proposed"`)**: Displays structured plan (title, mode badge, ordered steps with role/thinking-module/node-kind badges, optional inbox notification badge) with two crisp actions: `▶ 开工` (primary) and `✎ 编辑工作流` (secondary inline editor).

---

## 4. Docs & Folders Anti-Gray Hierarchy

- **Warm Amber Folders**: Folder icons use warm amber silhouettes (`#D97706` / `#F59E0B` family) so containers are immediately distinguishable from files at a glance.
- **Color-Coded File-Type Icons**: Documents, spreadsheets, code, PDFs, and media use distinct semantic hues rather than uniform grey glyphs.
- **Real Image Thumbnails**: Image assets render actual cropped thumbnails with subtle hairline borders instead of generic placeholder icons.
- **Navigation Clarity**: Clean breadcrumb trail + explicit back navigation at the top of nested folder views.
- **Single-Row 44px Editor Shell**: All 9 editors share one `EditorShell` bar (`packages/desktop/src/views/docs/shell/EditorShell.tsx`, height `44px`, `0.5px` hairline bottom). Layout `[tree][back] │ title · kind │ {editor tools} │ save · undo/redo · versions · share · AI(n) · more`. Editor-specific tools are portaled into the center slot via `<EditorShellToolbar>` (overflow scrolls horizontally — wheel and focus scroll the clipped tool into view — never wraps to a second row; the title column is capped at `min(360px, 32vw)`). Tool dropdowns use `<EditorShellPopover>`, which renders in the shell popover layer outside the scrolling slot, and outside-click handlers must also check its `popoverRef`; undo/redo is published via `useEditorShellHistory` and rendered only by the shell. Never stack a second toolbar row or duplicate shell actions inside an editor.

---

## 5. Streaming Markdown & Interactive UI Cards

- **Flicker-Free Streaming (`Streamdown`-style)**:
  - Completed top-level Markdown blocks are split and memoized (`React.memo`) so finished paragraphs, tables, and code blocks never re-render on incoming tokens.
  - While `isStreaming` is true, unclosed fenced code blocks, unclosed inline backticks/emphasis, and incomplete Markdown table rows are auto-stabilized to prevent layout thrashing.
- **Interactive UI Cards (` ```3pace-ui ` / ` ```openui `)**:
  - Zero-dependency `<InteractiveUiCard />` renders structured JSON specs as sortable/searchable `table`, SVG `chart` (`bar` / `line`), responsive `kpi` grids, and interactive `checklist` cards with graceful streaming fallback.

---

## 6. Forbidden Anti-Patterns

- **NO gray-on-gray-on-gray walls**: Never stack multiple low-contrast grey containers without clear surface elevation (`--bg-panel` vs `--bg-canvas` vs `--bg-elevated`) and `--edge-hairline` separation.
- **NO duplicate toolbar buttons**: Every action (save, export, preview, edit, close) appears once in its canonical slot.
- **NO jarring solid-black export pills**: Secondary utilities (Export, Share, Copy, Download) use quiet ghost/secondary styling (`--bg-elevated` + `--edge-hairline`), reserving `--accent` strictly for the single primary CTA in a context.
- **NO stray `开工` buttons during normal discussion**: Only render `▶ 开工` on explicit `proposed` workflow cards or Bot messages where `needsStartApproval === true` and triggered by local user `me`.
- **NO hardcoded `#000000` dark backgrounds or raw un-tokenized hexes** for surfaces/text — always use CSS custom properties from `packages/ui/src/tokens.css`.
