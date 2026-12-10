# Track 1 · 跨层改动清单（收口轮已正式批准 P1–P8）

> `PdfTemplateEditor.tsx` 的预览归 Track 7。Track 1 在 P6 中对它的改动（nonce bridge、`origin === "null"` 校验、回写净化、导出 `isolated`）只是安全交接，后续由 Track 7 维护。Track 1 自身负责的是 `/api/docs/:docId/export-pdf`：`pdf_template` 文档或请求带 `isolated: true` 时，服务端注入禁止外联的 CSP，并以 `--blink-settings=scriptEnabled=false` 渲染；普通文档的渲染不变。

原始边界：`DocEditor.tsx`、`views/docs/doc/*`、移动端 `DocAndCodeViewer.tsx`（doc 分支）、`tool-doc-ops.ts`（doc_apply_ops）、
`tool-registry.ts`（仅注册）、`package.json`、`*.doc-editor.test.*`。

以下改动都在边界之外，按建议的前置节点分组。每组可以独立授权或回滚：撤掉一组只会让对应的 `*.doc-editor.test.*`
失败，不影响其他组。

| 组 | 文件 | 为什么必须改 | 回滚影响 |
|---|---|---|---|
| P1 共享引擎模块 | `packages/ui/src/doc/**`（由 `views/docs/doc` 迁入）、`packages/ui/package.json`（`./doc` 导出 + 编辑器依赖） | REJECT #4：移动端原先 import 桌面源码、桌面又依赖移动端；渲染器和编辑内核必须放到两端共同依赖的包里 | 移动端编辑态失去同源内核 |
| P2 选区胶囊契约 | `shared/src/editor/contracts.ts`（`blockIds`、`sanitizeEditorCapsule`）、`shared/src/models.ts`（`FileContextCapsule.editor` / `serverHeadVersionId`） | REJECT #1：结构化胶囊必须贯穿服务端执行链，不能退化成 prompt 文本 | 回到 legacy 胶囊，丢失 baseVersionId / blockIds |
| P3 服务端执行链 + 资源授权 | `routes.ts`（`capsuleReadersForRequest`：读者取认证身份与声称发件人两者）、`p2p/sync.ts`（`stampPeerCapsule`：读者为经传输层验证的 peer）、`server/src/chat-engine.ts`（入站时盖 `authorizedReaders` 戳，丢弃客户端或 peer 伪造的戳；读者无读权限时不盖 head）、`server/src/ai/runner.ts`（读取前调用 `authorizeCapsuleRead`；`resolveCapsuleRequester`）、`tool-doc-ops.ts`（`authorizeCapsuleRead`）、`tool-registry.ts` 中 `read_doc` 返回 `headVersionId` + `blocks` | 第 3 轮 #1：bot 需要当前 head 和 blockId 才能带锁写回。第 4 轮 #2：读正文或本机文件前必须校验发件人、执行 Bot 和挂载根 | bot 无法获取 baseVersionId；回滚授权部分会重新暴露越权读取 |
| P4 MCP 契约 | `server/src/ai/collab-mcp-server.mjs`（`doc_apply_ops.baseVersionId` 必填、`__start__` 只用作插入锚点） | REJECT #2：MCP 层允许省略 base，导致版本锁被绕过 | 版本锁可被省略 |
| P5 AI 面板线程 | `views/DocsWorkspaceView.tsx`、`views/docs/DocsAiSidePanel.tsx` | REJECT #1：必须显式选择线程，禁止回退到第一个群聊或 Bot；面板改为直传结构化胶囊 | 文档选区可能被发到未选中的会话 |
| P6 PDF 模板隔离 | `views/docs/PdfTemplateEditor.tsx`、`views/docs/pdfPreviewBridge.ts`、`views/docs/docTemplates.ts`（`exportHtmlAsVectorPdf` 增加 `isolated`）、`src/env.d.ts`（`PrintToPdfPayload.isolated`）、`electron/pdf-print-isolation.mjs`（新增）、`electron/main.mjs`（`threePace:printToPdf` 处理器：`isolated` 时关闭 JS，并为独立 session 加请求白名单） | 第 3 轮 #5 与第 4 轮 #3：预览只放行带 nonce 的 bridge，并校验 `origin === "null"`；导出时 `script-src 'none'`、Electron 打印窗口关闭 JS、请求限于白名单；回写限大小并净化 | 模板脚本可执行或外联，回写不受限 |
| P7 许可证 shim | `pnpm-workspace.yaml`（4 条按父包限定的 overrides）、`views/docs/doc/vendor/*`、`desktop/vite.config.ts`（jszip 别名，只作用于桌面浏览器构建） | 开源协议红线：robust-predicates（Unlicense）、pako（Zlib）、argparse（PSF）需替换为 MIT 实现 | 依赖图重新出现非白名单许可证 |
| P8 测试环境修复 + 无头 Chrome 参数 | `server/src/runtime/pdf-export.ts`（以输出文件判定成功、带诊断、mock keychain、模板导出隔离）、`server/src/runtime/live-browser.ts`（`chromeKeychainArgs`：无头启动一律 mock keychain，有界面启动仅在缺少 login keychain 时启用）、`server/src/runtime/pdf-template-render.ts`、`desktop/scripts/editor-shell-viewport.mjs`（补 `--use-mock-keychain --password-store=basic`）、`__tests__/v033-upgrade.test.ts`（navigate 失败时断言信息带上响应体） | 全量测试中的两项失败；根因是隔离 HOME 下 Chrome 卡在 keychain / teardown watchdog | 隔离环境下 PDF 导出降级为 `html_only`、CDP navigate 超时 |

新增依赖只有 Track 1 既定的那一组（见 `deps-license.doc-editor.test.ts` 的 `NEW_DEPS`），本轮没有新增 registry 包。
