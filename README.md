<div align="center">

# 3pace

**本地优先的多智能体协作桌面工作台**
*Local-First Multi-Agent Collaboration Workspace*

[![Release](https://img.shields.io/badge/release-v0.1.3-111827?style=flat-square)](https://github.com/JasperRowee/3pace/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)](./LICENSE)
[![Platform](https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel-0f172a?style=flat-square)](https://github.com/JasperRowee/3pace/releases/latest)
[![Node.js](https://img.shields.io/badge/Node.js-22+-16a34a?style=flat-square)](https://nodejs.org/)
[![Storage](https://img.shields.io/badge/SQLite-WAL%20Local--First-0284c7?style=flat-square)](#隐私与数据安全)

</div>

---

**3pace** 是一款面向开发者与重度 AI 用户的**本地优先（Local-First）多智能体协作桌面工作台**。它将多机器人群聊、实时终端与画面观察、三层安全权限护栏、文档/表格/白板/代码 IDE、应用自动化工作台以及模型实验室整合在同一个轻量原生桌面应用中——所有会话、知识库与凭证均安全存储在你的本机。

## 核心特性

### 1. 多机器人群聊与实时画面
- 支持配置**常驻机器人**与**项目专属机器人**，在同一频道或项目空间内协同分工、并行执行任务。
- 顶部状态栏实时展示每个 Bot 的运行状态，点击即可直看其**实时终端输出、文件改动流与网页操作画面**。
- 右侧内置**任务常驻栏**，配合点击即出的**可移动/浮窗侧栏**，在不打断主对话流的前提下随时巡检进度与产物。

### 2. 三层零死锁权限护栏
- 采用**读/写/高危三层权限分级**：只读查询默认放行，保障智能体探索零摩擦。
- 触发敏感文件写入、终端命令或外部操作时，自动弹出可交互的**「拍板确认卡」**，绝不静默返回 `403` 或卡死流程。
- 支持**单次放行**、**按目录/工具永久授权**或**一键拒绝**，全程留痕可审计。

### 3. 一体化文档、表格、白板与代码 IDE
- 原生集成**协作文档**、**公式表格**、**自由白板**与轻量**代码 IDE**，人与多个智能体围绕同一份上下文直接协作。
- 代码与文档修改提供**实时 Diff 对比**与**一键回滚**，让智能体的每一次编辑都清晰可控。

### 4. 小程序与应用自动化工作台
- 统一管理三类本地与云端应用：**网页应用**、**本地 IDE 程序**、**自动化程序**。
- 每个应用内置**独立会话隔离**与**专属权限护栏**，支持配置**定时触发**或**一键自动化流水线**，将重复工作沉淀为随手可用的桌面小程序。

### 5. 模型实验室与实时榜单
- 直连 **Artificial Analysis** 实时模型榜单，随时对比主流大模型的能力、速度与性价比。
- 支持 **6 大核心领域拖拽排序评分**与**无限选手多评委盲测（Blind Arena）**，用你自己的真实业务题库选出最优模型。
- 内置 **Claude / Codex / Antigravity** 5 小时与 7 天实时额度监控面板，用量与限额一目了然。

### 6. 自动检测更新
- 内置 **GitHub Releases** 版本检测机制，发现新版本时在应用内提示更新。
- 自动识别当前芯片架构（Apple Silicon `arm64` / Intel `x64`），支持应用内**带进度条直接下载 `.dmg` 安装包**并自动校验 **SHA-256** 完整性。

---

## 下载与安装（v0.1.3）

前往 GitHub Releases 下载最新稳定版安装包：

👉 **[下载 3pace v0.1.3 (GitHub Releases)](https://github.com/JasperRowee/3pace/releases/latest)**

| 芯片架构 | 安装包文件 | 适用机型 |
| --- | --- | --- |
| **Apple Silicon (M1 / M2 / M3 / M4)** | `3pace-v0.1.3-mac-arm64.dmg` | ARM64 Mac（推荐） |
| **Intel** | `3pace-v0.1.3-mac-x64.dmg` | x86_64 Mac |

安装步骤：
1. 打开下载的 `.dmg` 镜像，将 `3pace.app` 拖入 `Applications` 文件夹。
2. 如需校验完整性，可对照 Release 附带的 `SHA256SUMS.txt` 执行 `shasum -a 256 3pace-v0.1.3-mac-*.dmg`。

> **macOS Gatekeeper 说明（开源未公证构建）**
>
> 当前开源版本采用 ad-hoc 签名，首次打开时若 macOS 提示“已损坏”或“无法验证开发者”，请在终端运行以下命令移除隔离属性后重新打开：
> ```bash
> xattr -cr /Applications/3pace.app
> ```

---

## 本地开发与源码构建

### 环境要求
- **macOS** 13+（Apple Silicon 或 Intel）
- **Node.js** `>= 22.0.0`
- **pnpm** `>= 9.0.0`

### 常用命令

```bash
# 1. 克隆仓库并安装依赖
git clone https://github.com/JasperRowee/3pace.git
cd 3pace
pnpm install

# 2. 启动本地开发环境（同时启动 @3pace/server 与 @3pace/desktop）
pnpm dev

# 3. 启动 Electron 桌面壳（在另一个终端窗口执行）
pnpm dev:electron

# 4. 运行测试套件
pnpm test

# 5. 构建前端生产产物
pnpm build

# 6. 打包当前架构的 macOS .dmg 安装包与 SHA256SUMS.txt（输出至 dist-release/）
pnpm build:dmg
```

---

## 项目架构

3pace 采用 pnpm Monorepo 架构，各核心模块职责清晰解耦：

```text
3pace/
├── packages/
│   ├── desktop/      # Electron 桌面壳与 React + Vite + Tailwind 主应用工作台
│   ├── server/       # 本地后端服务、多智能体调度引擎、权限护栏与 SQLite WAL 存储
│   ├── shared/       # 前后端共享的 TypeScript 领域模型、协议类型与 Zod 校验 Schema
│   ├── ui/           # 统一设计 Token 与可复用基础 UI 组件库
│   └── mobile/       # 移动端自适应视图与远程陪伴交互组件
├── scripts/          # macOS 应用安装（install-macos-app.mjs）与 DMG 打包脚本（build-dmg.mjs）
├── third_party/      # 第三方开源引擎源码与协议声明
└── .github/          # GitHub Actions 自动化测试与多架构 Release 发布工作流
```

---

## 隐私与数据安全

- **100% 本地优先存储**：所有对话记录、项目配置、文档与任务状态均持久化在本机 SQLite WAL 数据库（`~/.3pace/3pace.db`），无需依赖第三方云同步服务。
- **本地加密凭证保险库**：API Key 与服务令牌仅保存在本机加密保险库中，绝不上传至任何外部服务器。
- **零遥测与零追踪**：3pace 不内置任何埋点、行为分析或遥测上报；除你主动调用的模型 API、榜单刷新与 GitHub Releases 更新检查外，不发起任何静默外连。

---

## 致谢与开源协议

- 本项目基于 **[MIT License](./LICENSE)** 开源，欢迎提交 Issue 与 Pull Request。
- 机器人动态形象引擎使用了第三方开源组件 [`third_party/grok-avatar-engine`](./third_party/grok-avatar-engine/LICENSE)（MIT License，Copyright © 2026 RongleCat），特此致谢。
