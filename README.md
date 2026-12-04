<div align="center">

# 3pace

**Local-First Multi-Agent Collaboration OS for macOS & iOS**

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![Latest Release](https://img.shields.io/github/v/release/JasperRowee/3pace?style=flat-square&color=111827&label=release)](https://github.com/JasperRowee/3pace/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20%2B%20iOS-0f172a?style=flat-square)](https://github.com/JasperRowee/3pace/releases/latest)
[![Sync](https://img.shields.io/badge/sync-Iroh%20P2P-0284c7?style=flat-square)](#2-local-first-end-to-end-encrypted-p2p-teams)
[![Storage](https://img.shields.io/badge/storage-Local--First%20SQLite-16a34a?style=flat-square)](#local-first-privacy--security)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)](./LICENSE)

</div>

---

## Why 3pace

Today's AI tools trap people inside single-player chat boxes: fragmented model vendors, opaque rate limits, zero team governance, and endless copy-pasting between terminals, browsers, and messaging apps.

**3pace** reimagines the workspace as a **local-first operating space where humans and specialized AI teammates work side by side**. Your data stays on your device, your compute runs on your own accounts, and every boundary — from file writes to financial actions — is governed by explicit permissions.

---

## What We Built

### 1. Unified Multi-Model Orchestration & Blind Benchmarking (BYO-Model, Zero Lock-In)
- **Native CLIs + Multi-Platform Harness**: Orchestrate ChatGPT, Claude, Gemini, and Grok native CLIs alongside 10+ API platforms through an integrated OpenCode harness — no proprietary proxy or vendor lock-in.
- **Quota Intelligence**: Track live 5-hour and 7-day rolling quotas, inspect fixed-tier usage heatmaps, and enforce quota guards before an agent exhausts your plan.
- **Split-Screen Blind Benchmarking**: Pit models head-to-head on your own real-world prompt bank without brand bias, so model selection is backed by your own workload rather than generic leaderboards.

### 2. Local-First, End-to-End Encrypted P2P Teams
- **Zero-Relay Iroh P2P Sync**: Team rooms synchronize directly peer-to-peer over Iroh with end-to-end encryption — no central server holds your conversations, artifacts, or encryption keys.
- **Bring-Your-Own-Bot Collaboration**: Teammates invite their own AI agents into shared rooms to collaborate on outcomes while keeping underlying model accounts, API credentials, and private bots strictly isolated on each member's machine.

### 3. Enterprise-Grade AI Governance (Roles + 6 Permission Domains + Multisig)
- **Decoupled Authority**: Organizational roles (`Owner` / `Admin` / `Member`) are cleanly separated from operational bypass rights — even workspace owners are not auto-granted unrestricted execution.
- **Tool-Level Enforcement & `>= N` Multisig**: Granular guards span 6 permission domains — including content editing, code & system execution, external communications, finance & trading, and sensitive administrative actions — with configurable `>= N` multisig approval for high-impact operations.

### 4. Shared-Screen Execution & Proactive Personal Assistant
- **Beyond Text**: Agents operate directly inside shared sandboxes, browsers, and mini-apps — or take over terminals and control your live Mac screen via Computer Use with full real-time visibility.
- **Autonomous Heartbeat Assistant**: A proactive personal assistant runs on an autonomous heartbeat across your mail and IM channels (**Feishu, Lark, WeChat, iMessage, WhatsApp, Telegram, Slack, Discord**), filtering noise and surfacing only what genuinely needs your attention.

### 5. Auditable Thinking Modules & Skill Security Scanning
- **Structured Cognition vs. Atomic Skills**: Separates reusable thinking frameworks (how an agent reasons) from `/`-invoked single skills (what an agent executes), keeping workflows composable and transparent.
- **1-Click Install with Static Security Auditing**: Every skill goes through static security scanning before execution to catch prompt injection, unauthorized credential access, and unsafe shell commands.

### 6. Cross-Device macOS + iOS Continuity
- **Dual-Link LAN / Tailnet Pairing**: Pair the native macOS desktop app with the companion iOS app ([`JasperRowee/3pace-mobile`](https://github.com/JasperRowee/3pace-mobile)) over low-latency LAN or encrypted Tailnet for seamless on-the-go continuity.
- **Zero-Plaintext Smart Push & Silent Updates**: Receive smart APNs notifications without ever transmitting message plaintext through push servers, stay current with Chrome-style silent background auto-updates, switch between built-in English/Chinese UI or pluggable foreign language packs, and listen with 14-voice neural TTS.

---

## Download & Installation

### macOS Desktop
Download the latest release from GitHub Releases:

- **[Download Latest Release (GitHub Releases)](https://github.com/JasperRowee/3pace/releases/latest)**
  - **Apple Silicon (`arm64`)**: `3pace-v*-mac-arm64.dmg` (M1 / M2 / M3 / M4 — recommended)
  - **Intel (`x64`)**: `3pace-v*-mac-x64.dmg`
  - Verify integrity against the accompanying `SHA256SUMS.txt` via `shasum -a 256 3pace-v*-mac-*.dmg`.

Open the `.dmg` image and drag `3pace.app` into `Applications`.

> **macOS Gatekeeper Note**
>
> For non-notarized open-source or local builds, if macOS reports the app is damaged or from an unidentified developer, clear the quarantine attribute and relaunch:
> ```bash
> xattr -cr /Applications/3pace.app
> ```

### iOS Companion App
The companion iOS client lives in **[`JasperRowee/3pace-mobile`](https://github.com/JasperRowee/3pace-mobile)**.

---

## Architecture & Local Development

3pace is structured as a pnpm monorepo with clean boundaries between core domain types, UI primitives, local runtime, and native shells:

```text
3pace/
├── packages/
│   ├── shared/     # Shared TypeScript domain models, protocol contracts & Zod schemas
│   ├── ui/         # Design tokens & reusable UI component library
│   ├── server/     # Local orchestration runtime, governance engine, Iroh P2P & SQLite WAL
│   ├── desktop/    # Electron macOS shell & React + Vite + Tailwind workspace
│   ├── mobile/     # Mobile-adaptive views & companion interaction layer
│   └── tailnet/    # Embedded Tailscale (tsnet) sidecar for zero-config remote pairing
├── scripts/        # macOS DMG packaging, signing & auto-notarization (build-dmg.mjs)
├── third_party/    # Third-party open-source engines & license notices
└── .github/        # CI test & multi-architecture release workflows
```

### Prerequisites
- **macOS** 13+ (Apple Silicon or Intel)
- **Node.js** `>= 22.0.0`
- **pnpm** `>= 9.0.0`

### Commands

```bash
# Install dependencies
git clone https://github.com/JasperRowee/3pace.git
cd 3pace
pnpm install

# Start local dev servers (@3pace/server + @3pace/desktop)
pnpm dev

# Launch the Electron desktop shell (in a second terminal)
pnpm dev:electron

# Typecheck & run test suite
pnpm typecheck
pnpm test

# Build production bundle & package macOS .dmg + SHA256SUMS.txt into dist-release/
pnpm build
pnpm build:dmg
```

---

## Local-First Privacy & Security

- **SQLite WAL on Your Disk**: All conversations, workspaces, knowledge, and audit trails are stored locally in SQLite WAL (`~/.3pace/3pace.db`) — never trapped in a vendor cloud.
- **`0600` Local Secrets**: API keys, provider sessions, and local credentials are stored strictly on-device with owner-only (`0600`) file permissions and never uploaded.
- **Zero-Plaintext Push**: Mobile APNs notifications deliver wake signals only — message content is fetched directly over your encrypted LAN/Tailnet link.
- **P2P Sovereignty & Zero Telemetry**: Team sync runs directly over end-to-end encrypted Iroh P2P connections. 3pace ships with zero analytics, zero tracking, and zero silent phone-home traffic.

---

## License & Acknowledgments

- Released under the **[MIT License](./LICENSE)**.
- The animated bot avatar engine incorporates [`third_party/grok-avatar-engine`](./third_party/grok-avatar-engine/LICENSE) (MIT License, Copyright © 2026 RongleCat).
