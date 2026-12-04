<div align="center">

# 3pace

**面向个人与团队的本地优先多智能体协作操作系统**

[English](./README.md) | [简体中文](./README.zh-CN.md)

[![Latest Release](https://img.shields.io/github/v/release/JasperRowee/3pace?style=flat-square&color=111827&label=release)](https://github.com/JasperRowee/3pace/releases/latest)
[![Platform](https://img.shields.io/badge/platform-macOS%20%2B%20iOS-0f172a?style=flat-square)](https://github.com/JasperRowee/3pace/releases/latest)
[![Sync](https://img.shields.io/badge/sync-Iroh%20P2P-0284c7?style=flat-square)](#2-本地优先端到端加密的-p2p-团队协作)
[![Storage](https://img.shields.io/badge/storage-Local--First%20SQLite-16a34a?style=flat-square)](#本地优先隐私与安全)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)](./LICENSE)

</div>

---

## 为什么做 3pace

当下的 AI 工具把人困在单机聊天框里：模型厂商彼此割裂、额度消耗不透明、团队协作毫无权限治理，大量时间消耗在终端、浏览器与聊天软件之间的复制粘贴上。

**3pace** 将工作空间重构为一个**本地优先的多智能体协作操作系统——让人类与各有所长的 AI 队友并肩工作**。你的数据留在自己的设备上，算力跑在自己的账号上，而从文件改动到资金操作的每一道边界，都由清晰可控的权限体系守护。

---

## 核心突破

### 1. 统一多模型编排与盲测评估（自带模型，零厂商锁定）
- **原生 CLI + 多平台编排底座**：统一调度 ChatGPT、Claude、Gemini、Grok 原生 CLI 以及 10+ API 平台，结合 OpenCode 执行底座，无中转代理、无供应商绑定。
- **精细化额度治理**：实时追踪 5 小时 / 7 天滚动额度，提供固定档位用量热力图与额度护栏，在耗尽订阅配额前主动预警与限流。
- **分屏盲测基准**：使用你自己的真实业务题库进行分屏盲测对决，用真实任务表现而非通用榜单决定模型选型。

### 2. 本地优先、端到端加密的 P2P 团队协作
- **无中心中继的 Iroh P2P 同步**：团队房间基于 Iroh 直接端到端加密同步，没有任何中心服务器持有你的聊天记录、产物或密钥。
- **自带 AI 队友入场（BYO-Bot）**：每位成员均可将自己的 AI 机器人带入共享房间协作产出，同时底层模型账号、API 凭证与私人机器人严格隔离在各自本机。

### 3. 企业级 AI 权限治理（角色分离 + 6 大权限域 + 多签审批）
- **组织角色与执行特权解耦**：将组织角色（`Owner` / `Admin` / `Member`）与操作绕过权彻底分离——即便是空间所有者，也不会被默认授予无限制执行权。
- **工具级拦截与 `>= N` 多签机制**：覆盖内容编辑、代码与系统执行、对外通信、财务与交易、敏感管理操作等 6 大权限域，高危操作支持配置 `>= N` 多人多签审批并全程留痕。

### 4. 同屏执行与主动式个人助理
- **超越纯文本对话**：智能体不仅输出文字，还能与你共享沙箱、浏览器和桌面小程序，或通过 Computer Use 直接操作你的实时 Mac 屏幕并接管终端，全程可视可控。
- **自主心跳与全渠道降噪**：内置具备自主心跳机制的主动式个人助理，打通邮件与主流即时通讯渠道（**飞书、Lark、微信、iMessage、WhatsApp、Telegram、Slack、Discord**），自动过滤噪音，只呈报真正需要你决策的事项。

### 5. 可审计思维模块与技能安全扫描
- **思维框架与单一技能解耦**：将可复用的思维框架（智能体如何思考）与 `/` 唤起的单一技能（智能体执行什么动作）清晰分离，让复杂工作流既可组合又可审计。
- **一键安装 + 静态安全审计**：技能支持一键安装，并在运行前经过静态安全扫描，主动识别提示词注入、越权凭证读取与高危系统命令。

### 6. macOS + iOS 跨端无缝协同
- **LAN / Tailnet 双链路配对**：原生 macOS 桌面端与配套 iOS 应用（[`JasperRowee/3pace-mobile`](https://github.com/JasperRowee/3pace-mobile)）通过局域网与加密 Tailnet 双链路直连，随时随地接续桌面工作流。
- **零明文智能推送与静默更新**：支持零明文 APNs 智能推送（推送通道不经手任何消息正文）、Chrome 风格后台静默自动更新、内置中英文双语界面与可插拔外语语言包，以及 14 种拟真音色的神经语音播报（TTS）。

---

## 下载与安装

### macOS 桌面端
前往 GitHub Releases 获取最新稳定版：

- **[下载最新版本（GitHub Releases）](https://github.com/JasperRowee/3pace/releases/latest)**
  - **Apple Silicon (`arm64`)**：`3pace-v*-mac-arm64.dmg`（M1 / M2 / M3 / M4 推荐）
  - **Intel (`x64`)**：`3pace-v*-mac-x64.dmg`
  - 可对照附带的 `SHA256SUMS.txt` 执行 `shasum -a 256 3pace-v*-mac-*.dmg` 校验完整性。

打开 `.dmg` 镜像并将 `3pace.app` 拖入 `Applications` 文件夹即可完成安装。

> **macOS Gatekeeper 提示**
>
> 如使用未公证的开源构建或本地自编译包，首次启动时若系统提示“已损坏”或“无法验证开发者”，请在终端运行以下命令移除隔离属性后重新打开：
> ```bash
> xattr -cr /Applications/3pace.app
> ```

### iOS 配套客户端
移动端源码与发布位于 **[`JasperRowee/3pace-mobile`](https://github.com/JasperRowee/3pace-mobile)**。

---

## 项目架构与本地开发

3pace 采用 pnpm Monorepo 架构，各核心模块职责清晰解耦：

```text
3pace/
├── packages/
│   ├── shared/     # 共享 TypeScript 领域模型、协议契约与 Zod 校验 Schema
│   ├── ui/         # 设计 Token 与可复用基础 UI 组件库
│   ├── server/     # 本地编排运行时、权限治理引擎、Iroh P2P 与 SQLite WAL 存储
│   ├── desktop/    # Electron macOS 桌面壳与 React + Vite + Tailwind 主工作台
│   ├── mobile/     # 移动端自适应视图与远程协同交互层
│   └── tailnet/    # 内嵌 Tailscale (tsnet) Sidecar，实现零配置跨网配对
├── scripts/        # macOS DMG 打包、代码签名与自动公证脚本（build-dmg.mjs）
├── third_party/    # 第三方开源引擎源码与协议声明
└── .github/        # CI 测试与多架构 Release 自动化工作流
```

### 环境要求
- **macOS** 13+（Apple Silicon 或 Intel）
- **Node.js** `>= 22.0.0`
- **pnpm** `>= 9.0.0`

### 常用命令

```bash
# 克隆仓库并安装依赖
git clone https://github.com/JasperRowee/3pace.git
cd 3pace
pnpm install

# 启动本地开发服务（同时启动 @3pace/server 与 @3pace/desktop）
pnpm dev

# 启动 Electron 桌面壳（在另一个终端窗口执行）
pnpm dev:electron

# 类型检查与测试套件
pnpm typecheck
pnpm test

# 构建生产产物并打包当前架构的 macOS .dmg 与 SHA256SUMS.txt（输出至 dist-release/）
pnpm build
pnpm build:dmg
```

---

## 本地优先隐私与安全

- **本机 SQLite WAL 存储**：所有会话记录、工作空间、知识与审计日志均持久化在本机 SQLite WAL 数据库（`~/.3pace/3pace.db`），不依赖任何第三方云端托管。
- **`0600` 本机凭证隔离**：API Key、模型会话与本地密钥严格保存在本机，文件权限限定为仅所有者可读写的 `0600`，绝不上传至任何外部服务器。
- **零明文推送**：iOS APNs 仅下发唤醒信号，消息正文完全经由你的加密 LAN / Tailnet 直连链路拉取。
- **P2P 数据主权与零遥测**：团队协作基于端到端加密的 Iroh P2P 直连；3pace 不内置任何埋点、行为追踪或静默外连上报。

---

## 开源协议与致谢

- 本项目基于 **[MIT License](./LICENSE)** 开源。
- 机器人动态形象引擎使用了第三方开源组件 [`third_party/grok-avatar-engine`](./third_party/grok-avatar-engine/LICENSE)（MIT License，Copyright © 2026 RongleCat），特此致谢。
