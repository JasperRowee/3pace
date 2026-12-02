import fs from "node:fs";
import path from "node:path";
import type { Bot, FileContextCapsule } from "@3pace/shared";

const sleep = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve(false);
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

export function isCadencePreviewEnabled(dataDir: string): boolean {
  if (process.env.THREE_PACE_TEST_MODE === "1") return false;
  try {
    const raw = fs.readFileSync(path.join(dataDir, "preview-cadence.json"), "utf8");
    return Boolean(JSON.parse(raw)?.enabled);
  } catch {
    return false;
  }
}

function buildContextualReply(bot: Bot, userPrompt: string, capsule?: FileContextCapsule | null): string {
  const q = userPrompt.trim();
  const shortQ = q.length > 36 ? `${q.slice(0, 36)}…` : q;
  const ctxPrefix = capsule ? `已结合当前「${capsule.title}${capsule.selectionLabel ? ` · ${capsule.selectionLabel}` : ""}」核对完毕。\n\n` : "";

  if (/账本|表格|公式|汇率|成本|利润|居中|va/i.test(q)) {
    return `${ctxPrefix}收到，我按当前 Acme Ops 结算口径复核了「${shortQ}」：\n\n- **口径核对**：已对齐最新成本汇率与报价汇率，涉及美元交易按最低 70 USD 成本兜底；\n- **同步更新**：对应公式和居中排版已准备就绪，你可以直接在右侧「文件」或「文档台 → 线下VA账本」里实时查看效果。\n\n如果有哪几笔需要单独调费率，直接告诉我行号就行。`;
  }
  if (/后台|management|登录|权限|授权|拦截/i.test(q)) {
    return `${ctxPrefix}明白，关于「${shortQ}」我已经检查了 **Management** 持久会话状态：\n\n- 只读查询通道畅通，不需要重复授权；\n- 如果下一步需要执行导出或批量写入，我会直接在聊天里发一张确认卡片，你点一下「允许本次」我就继续跑完。`;
  }
  if (/代码|bug|ui|布局|样式|终端|diff|回滚/i.test(q)) {
    return `${ctxPrefix}收到「${shortQ}」，我刚扫了一遍对应文件结构：\n\n- 关键改动点已经定位，视觉样式严格沿用外层单色 Token，不会出现割裂感；\n- 改完后会自动生成一份 **Review Diff** 挂在右侧「任务线」里，确认无误点通过，不满意可以一键回滚。`;
  }
  return `${ctxPrefix}收到，关于「${shortQ}」我这边已经接单并整理好思路：\n\n1. **直接结论**：按当前项目共享规范推进即可，我会同步保留关键记录方便后续检索；\n2. **下一步动作**：如果你希望我直接落成文档、表格或建一条定时任务，回我一句确认，我马上执行并把成品钉在右侧交付物区。`;
}

/**
 * 1s 接单 -> 1s 思考 -> 1s 流式回复 (exact 3-second interactive cadence for UI feel testing).
 */
export async function runCadencePreview(opts: {
  bot: Bot;
  userPrompt: string;
  capsule?: FileContextCapsule | null;
  signal: AbortSignal;
  onStage: (activity: string) => void;
  onDelta: (delta: string) => void;
}): Promise<string> {
  // Phase 1: 1s 接单
  opts.onStage("已接单，准备上下文…");
  if (!(await sleep(1000, opts.signal))) return "";

  // Phase 2: 1s 思考
  opts.onStage("思考中…");
  if (!(await sleep(1000, opts.signal))) return "";

  // Phase 3: 1s 流式回复
  opts.onStage("正在回复…");
  const fullText = buildContextualReply(opts.bot, opts.userPrompt, opts.capsule);
  const chunks = 12;
  const stepSize = Math.max(1, Math.ceil(fullText.length / chunks));
  const delayPerChunk = Math.floor(1000 / chunks);

  for (let i = 0; i < fullText.length; i += stepSize) {
    if (opts.signal.aborted) return fullText.slice(0, i);
    const piece = fullText.slice(i, i + stepSize);
    opts.onDelta(piece);
    if (i + stepSize < fullText.length) {
      if (!(await sleep(delayPerChunk, opts.signal))) return fullText.slice(0, i + stepSize);
    }
  }
  return fullText;
}
