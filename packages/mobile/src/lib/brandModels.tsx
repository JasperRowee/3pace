import React, { useId } from "react";
import type { EngineAccountStatus } from "@3pace/shared";

export type UnifiedBrandId =
  | "claude"
  | "chatgpt"
  | "gemini"
  | "grok"
  | "deepseek"
  | "kimi"
  | "qwen"
  | "glm"
  | "minimax"
  | "muse"
  | "step"
  | "hunyuan"
  | "doubao"
  | "feishu";

export interface UnifiedBrandGroup {
  brand: UnifiedBrandId;
  displayName: string;
  models: Array<{ id: string; label: string; engine: string }>;
}

export function engineToBrand(engineId: string): UnifiedBrandId | null {
  const id = (engineId ?? "").trim().toLowerCase();
  if (!id) return null;
  if (id.includes("claude") || id.includes("anthropic")) return "claude";
  if (id.includes("grok") || id === "xai" || id.startsWith("xai-") || id.startsWith("xai_")) return "grok";
  if (id.includes("deepseek")) return "deepseek";
  if (id.includes("kimi") || id.includes("moonshot")) return "kimi";
  if (id.includes("qwen") || id.includes("tongyi") || id.includes("alibaba")) return "qwen";
  if (id.includes("glm") || id.includes("zhipu") || id.includes("chatglm")) return "glm";
  if (id.includes("minimax") || id.includes("hailuo")) return "minimax";
  if (id.includes("muse")) return "muse";
  if (
    id === "step" ||
    id.includes("stepfun") ||
    id.startsWith("step-") ||
    id.startsWith("step_") ||
    /\bstep[-_\s]?\d/.test(id)
  ) {
    return "step";
  }
  if (id.includes("hunyuan") || id.includes("tencent") || id.includes("hy4")) return "hunyuan";
  if (
    id.includes("doubao") ||
    id.includes("bytedance") ||
    id.includes("volc") ||
    id === "ark" ||
    /\bseed[-_\s]?\d/.test(id)
  ) {
    return "doubao";
  }
  if (id.includes("gemini") || id.includes("antigravity") || id.includes("google")) return "gemini";
  if (id.includes("codex") || id.includes("openai") || id.includes("chatgpt") || /\bgpt[-_\s]?\d/.test(id)) {
    return "chatgpt";
  }
  if (id.includes("feishu") || id.includes("lark")) return "feishu";
  return null;
}

/** Resolve brand prioritizing explicit vendor & model name before engine so OpenAI-compatible platforms never fall back to OpenAI. */
export function resolveModelBrand(
  model?: string | null,
  engine?: string | null,
  vendor?: string | null,
): UnifiedBrandId | null {
  const mv = `${vendor ?? ""} ${model ?? ""}`.trim();
  if (mv) {
    const fromMv = engineToBrand(mv);
    if (fromMv) return fromMv;
  }
  return engine ? engineToBrand(engine) : null;
}

export function brandDisplayName(brand: UnifiedBrandId): string {
  switch (brand) {
    case "claude":
      return "Claude";
    case "chatgpt":
      return "ChatGPT";
    case "gemini":
      return "Gemini";
    case "grok":
      return "Grok";
    case "deepseek":
      return "DeepSeek";
    case "kimi":
      return "Kimi";
    case "qwen":
      return "Qwen";
    case "glm":
      return "GLM";
    case "minimax":
      return "MiniMax";
    case "muse":
      return "Muse";
    case "step":
      return "StepFun";
    case "hunyuan":
      return "混元";
    case "doubao":
      return "豆包";
    case "feishu":
      return "飞书";
    default:
      return "AI";
  }
}

export function isEngineLoggedIn(eng: EngineAccountStatus): boolean {
  if (eng.accounts && eng.accounts.length > 0) {
    if (eng.accounts.some((a) => a.authenticated || a.apiKeyConfigured)) return true;
  }
  return Boolean(eng.available || eng.apiKeyConfigured);
}

const TRAILING_EFFORT_SUFFIX_RE =
  /(?:(?:\s*[·•|/]\s*|\s*[-_]\s*|\s+)(?:xhigh|high|medium|low|minimal|off)|\s*\((?:xhigh|high|medium|low|minimal|off)\))+$/i;

export function stripModelEffortSuffix(label?: string | null): string {
  return (label ?? "").trim().replace(TRAILING_EFFORT_SUFFIX_RE, "").trim();
}

export function formatModelLabel(rawId?: string | null, preferredLabel?: string | null): string {
  const pref = stripModelEffortSuffix(preferredLabel);
  if (pref && !pref.includes("-") && !pref.includes("_")) {
    return pref;
  }
  const base = stripModelEffortSuffix(rawId || pref);
  if (!base) return "";
  return base
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Collapses raw server engines into clean logged-in user brands,
 * hiding unauthenticated engines and technical aliases.
 */
export function buildUnifiedBrandGroups(
  engines: EngineAccountStatus[],
  opts?: { includeDisconnected?: boolean },
): UnifiedBrandGroup[] {
  const includeDisconnected = Boolean(opts?.includeDisconnected);
  const map = new Map<
    UnifiedBrandId,
    { displayName: string; seenModels: Set<string>; models: Array<{ id: string; label: string; engine: string }> }
  >();

  for (const eng of engines) {
    if (!includeDisconnected && !isEngineLoggedIn(eng)) continue;
    const brand = engineToBrand(eng.engine);
    if (!brand) continue;
    const list = eng.models ?? [];
    if (list.length === 0) continue;

    let bucket = map.get(brand);
    if (!bucket) {
      bucket = { displayName: brandDisplayName(brand), seenModels: new Set(), models: [] };
      map.set(brand, bucket);
    }
    for (const item of list) {
      const id = (typeof item === "string" ? item : item.id ?? "").trim();
      const rawLabel = (typeof item === "string" ? item : item.label || item.id || "").trim();
      const label = stripModelEffortSuffix(rawLabel) || rawLabel;
      if (!id || bucket.seenModels.has(id.toLowerCase())) continue;
      bucket.seenModels.add(id.toLowerCase());
      bucket.models.push({ id, label, engine: eng.engine });
    }
  }

  const order: UnifiedBrandId[] = [
    "claude",
    "chatgpt",
    "gemini",
    "grok",
    "deepseek",
    "kimi",
    "qwen",
    "glm",
    "minimax",
    "muse",
    "step",
    "hunyuan",
    "doubao",
  ];
  return order
    .map((brand) => {
      const b = map.get(brand);
      if (!b || b.models.length === 0) return null;
      return { brand, displayName: b.displayName, models: b.models };
    })
    .filter((x): x is UnifiedBrandGroup => Boolean(x));
}

const CLAUDE_PATH =
  "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z";

const OPENAI_PATH =
  "M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z";

const GROK_PATH =
  "M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815";

const DEEPSEEK_PATH =
  "M23.748 4.482c-.254-.124-.364.113-.512.234-.051.039-.094.09-.137.136-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.156-.708-.311-.955-.65-.172-.241-.219-.51-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.093.172.187.129.323-.082.28-.18.552-.266.833-.055.179-.137.217-.329.14a5.526 5.526 0 01-1.736-1.18c-.857-.828-1.631-1.742-2.597-2.458a11.365 11.365 0 00-.689-.471c-.985-.957.13-1.743.388-1.836.27-.098.093-.432-.779-.428-.872.004-1.67.295-2.687.684a3.055 3.055 0 01-.465.137 9.597 9.597 0 00-2.883-.102c-1.885.21-3.39 1.102-4.497 2.623C.082 8.606-.231 10.684.152 12.85c.403 2.284 1.569 4.175 3.36 5.653 1.858 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.133-.284 4.994-1.86.47.234.962.327 1.78.397.63.059 1.236-.03 1.705-.128.735-.156.684-.837.419-.961-2.155-1.004-1.682-.595-2.113-.926 1.096-1.296 2.746-2.642 3.392-7.003.05-.347.007-.565 0-.845-.004-.17.035-.237.23-.256a4.173 4.173 0 001.545-.475c1.396-.763 1.96-2.015 2.093-3.517.02-.23-.004-.467-.247-.588zM11.581 18c-2.089-1.642-3.102-2.183-3.52-2.16-.392.024-.321.471-.235.763.09.288.207.486.371.739.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.167-1.361-.802-2.5-1.86-3.301-3.307-.774-1.393-1.224-2.887-1.298-4.482-.02-.386.093-.522.477-.592a4.696 4.696 0 011.529-.039c2.132.312 3.946 1.265 5.468 2.774.868.86 1.525 1.887 2.202 2.891.72 1.066 1.494 2.082 2.48 2.914.348.292.625.514.891.677-.802.09-2.14.11-3.054-.614zm1-6.44a.306.306 0 01.415-.287.302.302 0 01.2.288.306.306 0 01-.31.307.303.303 0 01-.304-.308zm3.11 1.596c-.2.081-.399.151-.59.16a1.245 1.245 0 01-.798-.254c-.274-.23-.47-.358-.552-.758a1.73 1.73 0 01.016-.588c.07-.327-.008-.537-.239-.727-.187-.156-.426-.199-.688-.199a.559.559 0 01-.254-.078c-.11-.054-.2-.19-.114-.358.028-.054.16-.186.192-.21.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.391.451.462.576.685.914.176.265.336.537.445.848.067.195-.019.354-.25.452z";

const GLM_PATH =
  "M11.991 23.503a.24.24 0 00-.244.248.24.24 0 00.244.249.24.24 0 00.245-.249.24.24 0 00-.22-.247l-.025-.001zM9.671 5.365a1.697 1.697 0 011.099 2.132l-.071.172-.016.04-.018.054c-.07.16-.104.32-.104.498-.035.71.47 1.279 1.186 1.314h.366c1.309.053 2.338 1.173 2.286 2.523-.052 1.332-1.152 2.38-2.478 2.327h-.174c-.715.018-1.274.64-1.239 1.368 0 .124.018.23.053.337.209.373.54.658.96.8.75.23 1.517-.125 1.9-.782l.018-.035c.402-.64 1.17-.96 1.92-.711.854.284 1.378 1.226 1.099 2.167a1.661 1.661 0 01-2.077 1.102 1.711 1.711 0 01-.907-.711l-.017-.035c-.2-.323-.463-.58-.851-.711l-.056-.018a1.646 1.646 0 00-1.954.746 1.66 1.66 0 01-1.065.764 1.677 1.677 0 01-1.989-1.279c-.209-.906.332-1.83 1.257-2.043a1.51 1.51 0 01.296-.035h.018c.68-.071 1.151-.622 1.116-1.333a1.307 1.307 0 00-.227-.693 2.515 2.515 0 01-.366-1.403 2.39 2.39 0 01.366-1.208c.14-.195.21-.444.227-.693.018-.71-.506-1.261-1.186-1.332l-.07-.018a1.43 1.43 0 01-.299-.07l-.05-.019a1.7 1.7 0 01-1.047-2.114 1.68 1.68 0 012.094-1.101zm-5.575 10.11c.26-.264.639-.367.994-.27.355.096.633.379.728.74.095.362-.007.748-.267 1.013-.402.41-1.053.41-1.455 0a1.062 1.062 0 010-1.482zm14.845-.294c.359-.09.738.024.992.297.254.274.344.665.237 1.025-.107.36-.396.634-.756.718-.551.128-1.1-.22-1.23-.781a1.05 1.05 0 01.757-1.26zm-.064-4.39c.314.32.49.753.49 1.206 0 .452-.176.886-.49 1.206-.315.32-.74.5-1.185.5-.444 0-.87-.18-1.184-.5a1.727 1.727 0 010-2.412 1.654 1.654 0 012.369 0zm-11.243.163c.364.484.447 1.128.218 1.691a1.665 1.665 0 01-2.188.923c-.855-.36-1.26-1.358-.907-2.228a1.68 1.68 0 011.33-1.038c.593-.08 1.183.169 1.547.652zm11.545-4.221c.368 0 .708.2.892.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.892.524c-.568 0-1.03-.47-1.03-1.048 0-.579.462-1.048 1.03-1.048zm-14.358 0c.368 0 .707.2.891.524.184.324.184.724 0 1.048a1.026 1.026 0 01-.891.524c-.569 0-1.03-.47-1.03-1.048 0-.579.461-1.048 1.03-1.048zm10.031-1.475c.925 0 1.675.764 1.675 1.706s-.75 1.705-1.675 1.705-1.674-.763-1.674-1.705c0-.942.75-1.706 1.674-1.706zm-2.626-.684c.362-.082.653-.356.761-.718a1.062 1.062 0 00-.238-1.028 1.017 1.017 0 00-.996-.294c-.547.14-.881.7-.752 1.257.13.558.675.907 1.225.783zm0 16.876c.359-.087.644-.36.75-.72a1.062 1.062 0 00-.237-1.019 1.018 1.018 0 00-.985-.301 1.037 1.037 0 00-.762.717c-.108.361-.017.754.239 1.028.245.263.606.377.953.305l.043-.01zM17.19 3.5a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64a.631.631 0 00-.628.64c0 .355.28.64.628.64zm-10.38 0a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64a.631.631 0 00-.628.64c0 .355.279.64.628.64zm-5.182 7.852a.631.631 0 00-.628.64c0 .354.28.639.628.639a.63.63 0 00.627-.606l.001-.034a.62.62 0 00-.628-.64zm5.182 9.13a.631.631 0 00-.628.64c0 .355.279.64.628.64a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm10.38.018a.631.631 0 00-.628.64c0 .355.28.64.628.64a.631.631 0 00.628-.64c0-.355-.279-.64-.628-.64zm5.182-9.148a.631.631 0 00-.628.64c0 .354.279.639.628.639a.631.631 0 00.628-.64c0-.355-.28-.64-.628-.64zm-.384-4.992a.24.24 0 00.244-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249c0 .142.122.249.244.249zM11.991.497a.24.24 0 00.245-.248A.24.24 0 0011.99 0a.24.24 0 00-.244.249c0 .133.108.236.223.247l.021.001zM2.011 6.36a.24.24 0 00.245-.249.24.24 0 00-.244-.249.24.24 0 00-.244.249.24.24 0 00.244.249zm0 11.263a.24.24 0 00-.243.248.24.24 0 00.244.249.24.24 0 00.244-.249.252.252 0 00-.244-.248zm19.995-.018a.24.24 0 00-.245.248.24.24 0 00.245.25.24.24 0 00.244-.25.252.252 0 00-.244-.248z";

const KIMI_DOT_PATH =
  "M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z";

const KIMI_K_PATH =
  "M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z";

const QWEN_PATH =
  "M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z";

const MINIMAX_PATH =
  "M11.43 3.92a.86.86 0 1 0-1.718 0v14.236a1.999 1.999 0 0 1-3.997 0V9.022a.86.86 0 1 0-1.718 0v3.87a1.999 1.999 0 0 1-3.997 0V11.49a.57.57 0 0 1 1.139 0v1.404a.86.86 0 0 0 1.719 0V9.022a1.999 1.999 0 0 1 3.997 0v9.134a.86.86 0 0 0 1.719 0V3.92a1.998 1.998 0 1 1 3.996 0v11.788a.57.57 0 1 1-1.139 0zm10.572 3.105a2 2 0 0 0-1.999 1.997v7.63a.86.86 0 0 1-1.718 0V3.923a1.999 1.999 0 0 0-3.997 0v16.16a.86.86 0 0 1-1.719 0V18.08a.57.57 0 1 0-1.138 0v2a1.998 1.998 0 0 0 3.996 0V3.92a.86.86 0 0 1 1.719 0v12.73a1.999 1.999 0 0 0 3.996 0V9.023a.86.86 0 1 1 1.72 0v6.686a.57.57 0 0 0 1.138 0V9.022a2 2 0 0 0-1.998-1.997";

const HUNYUAN_PATH =
  "M12 0a1 1 0 0 1 0 24 1 1 0 0 1 0-24m1.65 1.12c.533.097 1.023.233 1.41.404 6.086 2.686 7.398 9.217 1.603 14.341a3.782 3.782 0 0 1-6.126-1.75 3.66 3.66 0 0 1-.095-1.622c-1.934.6-3.295 2.305-3.524 4.45-.204 1.912.324 4.044 2.056 5.634A11 11 0 1 0 13.65 1.12M2.748 6.21A11 11 0 0 0 8.9 22.55c-5.377-4.022-6.06-8.4-2.43-13.87a2.234 2.234 0 1 0-3.722-2.47m10.157-5.172c4.408 1.33 3.61 5.41 2.447 6.924-.86 1.117-2.922 1.46-3.708 2.238a4.18 4.18 0 0 0-1.212 2.292A5.3 5.3 0 0 1 12 12.258a5.672 5.672 0 0 0 1.404-11.169 11 11 0 0 0-.5-.052";

const DOUBAO_PATH =
  "M19.8772 1.4685L24 2.5326v18.9426l-4.1228 1.0563V1.4685zm-13.3481 9.428l4.115 1.0641v8.9786l-4.115 1.0642v-11.107zM0 2.572l4.115 1.0642v16.7354L0 21.428V2.572zm17.4553 5.6205v11.107l-4.1228-1.0642V9.2568l4.1228-1.0642z";

export function BrandLogoIcon({ brand, size = 15 }: { brand: UnifiedBrandId; size?: number }) {
  const gradId = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  if (brand === "claude") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="#D97757" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d={CLAUDE_PATH} />
      </svg>
    );
  }
  if (brand === "chatgpt") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path fillRule="evenodd" d={OPENAI_PATH} />
      </svg>
    );
  }
  if (brand === "grok") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path fillRule="evenodd" d={GROK_PATH} />
      </svg>
    );
  }
  if (brand === "deepseek") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="#4D6BFE" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d={DEEPSEEK_PATH} />
      </svg>
    );
  }
  if (brand === "glm") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="#3859FF" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d={GLM_PATH} />
      </svg>
    );
  }
  if (brand === "kimi") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path fill="#1783FF" d={KIMI_DOT_PATH} />
        <path fill="currentColor" d={KIMI_K_PATH} />
      </svg>
    );
  }
  if (brand === "qwen") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="#615CED" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d={QWEN_PATH} />
      </svg>
    );
  }
  if (brand === "minimax") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="#E73562" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d={MINIMAX_PATH} />
      </svg>
    );
  }
  if (brand === "hunyuan") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="#0052D9" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d={HUNYUAN_PATH} />
      </svg>
    );
  }
  if (brand === "doubao") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="#3C8CFF" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d={DOUBAO_PATH} />
      </svg>
    );
  }
  if (brand === "step") {
    const stepGrad = `step_g_${gradId}`;
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
        <defs>
          <linearGradient id={stepGrad} x1="3" y1="21" x2="21" y2="3" gradientUnits="userSpaceOnUse">
            <stop stopColor="#0052FF" />
            <stop offset="1" stopColor="#26C6FF" />
          </linearGradient>
        </defs>
        <rect x="2.5" y="15.5" width="7" height="5.5" rx="1.6" fill={`url(#${stepGrad})`} />
        <rect x="8.5" y="9.5" width="7" height="5.5" rx="1.6" fill={`url(#${stepGrad})`} />
        <rect x="14.5" y="3.5" width="7" height="5.5" rx="1.6" fill={`url(#${stepGrad})`} />
      </svg>
    );
  }
  if (brand === "muse") {
    const museGrad = `muse_g_${gradId}`;
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
        <defs>
          <linearGradient id={museGrad} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
            <stop stopColor="#6366F1" />
            <stop offset="1" stopColor="#9333EA" />
          </linearGradient>
        </defs>
        <path
          d="M4 19.5V5.6c0-.9 1.05-1.38 1.72-.78L12 10.45l6.28-5.63c.67-.6 1.72-.12 1.72.78v13.9"
          stroke={`url(#${museGrad})`}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="18.2" r="1.8" fill={`url(#${museGrad})`} />
      </svg>
    );
  }
  if (brand === "feishu") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path
          fill="#00D6B9"
          d="M6.14 3.8a28.88 28.88 0 0 1 6.6 7.63l1.7-1.67a8.37 8.37 0 0 1 2.82-1.83 12.23 12.23 0 0 0-2.32-4.28.67.67 0 0 0-.53-.25H6.28c-.21 0-.3.27-.14.4Z"
        />
        <path
          fill="#3370FF"
          d="M1.63 9.75a.23.23 0 0 0-.4.16v7.96c0 .23.12.44.3.56a12.95 12.95 0 0 0 14.08.2c.78-.5 1.39-.92 2.04-1.55-1.05.3-2.2.33-3.37.01A28.99 28.99 0 0 1 1.63 9.75Z"
        />
        <path
          fill="#1456F0"
          d="M11.04 14.56c1.23.52 2.34.97 3.65 1.32a4.75 4.75 0 0 0 5.63-2.4l1.32-2.63c.3-.64.67-1.23 1.12-1.78a6.2 6.2 0 0 0-2.3-.44c-1.9 0-3.7.73-5.06 2.06l-2.02 2c-.72.7-1.5 1.33-2.34 1.87Z"
        />
      </svg>
    );
  }

  // Gemini — official 4-color Google brand sparkle (crisp 4-color quadrants via clipPath)
  const clipId = `gem_clip_${gradId}`;
  const gRed = `gem_red_${gradId}`;
  const gBlue = `gem_blu_${gradId}`;
  const gYellow = `gem_ylw_${gradId}`;
  const gGreen = `gem_grn_${gradId}`;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <defs>
        <clipPath id={clipId}>
          <path d="M12 1C12.3 6.8 17.2 11.7 23 12C17.2 12.3 12.3 17.2 12 23C11.7 17.2 6.8 12.3 1 12C6.8 11.7 11.7 6.8 12 1Z" />
        </clipPath>
        <linearGradient id={gRed} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#EA4335" />
          <stop offset="100%" stopColor="#E94235" />
        </linearGradient>
        <linearGradient id={gBlue} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#4285F4" />
          <stop offset="100%" stopColor="#3B7DF0" />
        </linearGradient>
        <linearGradient id={gYellow} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FBBC05" />
          <stop offset="100%" stopColor="#F9AB00" />
        </linearGradient>
        <linearGradient id={gGreen} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#34A853" />
          <stop offset="100%" stopColor="#2DA44E" />
        </linearGradient>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect x="0" y="0" width="12.5" height="12.5" fill={`url(#${gRed})`} />
        <rect x="11.5" y="0" width="12.5" height="12.5" fill={`url(#${gBlue})`} />
        <rect x="0" y="11.5" width="12.5" height="12.5" fill={`url(#${gYellow})`} />
        <rect x="11.5" y="11.5" width="12.5" height="12.5" fill={`url(#${gGreen})`} />
      </g>
    </svg>
  );
}
