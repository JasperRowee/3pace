import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AiEngineId, Bot } from "@3pace/shared";
import { getEngineStatuses } from "../ai/engines.ts";
import { runSinglePrompt } from "../ai/runner.ts";
import type { ThreePaceStore } from "../db.ts";

export type VoiceEngineKind =
  | "local-whisper"
  | "faster-whisper"
  | "whisper-python"
  | "whisper-cli"
  | "apple-speech"
  | "openai-whisper"
  | "none";

export interface VoiceStatus {
  ready: boolean;
  engine: VoiceEngineKind;
  pythonPath?: string;
  /** Python module behind `pythonPath` (word timestamps need `faster_whisper`) */
  pythonModule?: "faster_whisper" | "whisper" | "mlx_audio";
  cliPath?: string;
  hasOpenAiFallback: boolean;
}

export interface TranscribeInput {
  audioBase64?: string;
  audioBuffer?: Buffer;
  mimeType?: string;
  language?: string;
}

export interface TranscribeResult {
  ok: boolean;
  text: string;
  engine: VoiceEngineKind;
  durationMs: number;
  error?: string;
}

const LOCAL_VOICE_ROOT = path.join(os.homedir(), ".3pace", "voice");
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const STATUS_CACHE_TTL_MS = 30_000;

interface DetectedRuntime {
  engine: VoiceEngineKind;
  pythonPath?: string;
  pythonModule?: "faster_whisper" | "whisper" | "mlx_audio";
  cliPath?: string;
  appleSpeechPath?: string;
  hasOpenAiFallback: boolean;
  checkedAt: number;
}

let cachedRuntime: DetectedRuntime | null = null;
let appleSpeechCompileAttempted = false;

const APPLE_SPEECH_DIRECT_EXTS = new Set([".wav", ".m4a", ".mp4", ".mp3", ".caf"]);

function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findExecutableInPath(binName: string): string | null {
  const extraDirs = [
    path.join(os.homedir(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
  ];
  const pathDirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of new Set([...extraDirs, ...pathDirs])) {
    const candidate = path.join(dir, binName);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

function findAppleSpeechHelper(): string | null {
  if (process.platform !== "darwin") return null;

  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const userBinPath = path.join(os.homedir(), ".3pace", "bin", "3pace-speech-helper");
  const candidates = [
    resourcesPath ? path.join(resourcesPath, "bin", "3pace-speech-helper") : null,
    "/Applications/3pace.app/Contents/Resources/bin/3pace-speech-helper",
    userBinPath,
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) return candidate;
  }

  // Dev fallback on macOS: lazily compile scripts/3pace-speech-helper.swift into ~/.3pace/bin/3pace-speech-helper
  if (appleSpeechCompileAttempted) return null;
  appleSpeechCompileAttempted = true;

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const swiftCandidates = [
    path.resolve(currentDir, "../../../..", "scripts", "3pace-speech-helper.swift"),
    path.resolve(process.cwd(), "scripts", "3pace-speech-helper.swift"),
    path.resolve(process.cwd(), "..", "..", "scripts", "3pace-speech-helper.swift"),
  ];
  const swiftSrc = swiftCandidates.find((p) => {
    try {
      return fs.existsSync(p) && fs.statSync(p).isFile();
    } catch {
      return false;
    }
  });
  if (!swiftSrc) return null;

  try {
    fs.mkdirSync(path.dirname(userBinPath), { recursive: true });
    const res = spawnSync(
      "swiftc",
      ["-framework", "Speech", "-framework", "Foundation", swiftSrc, "-o", userBinPath],
      { encoding: "utf8", timeout: 60_000, stdio: "pipe" },
    );
    if (res.status === 0 && fs.existsSync(userBinPath)) {
      fs.chmodSync(userBinPath, 0o755);
      if (isExecutableFile(userBinPath)) return userBinPath;
    }
  } catch {
    // ignore lazy compilation failure
  }
  return null;
}

/** Read-only discovery of 3pace's local Python voice runtime under ~/.3pace/voice. */
function findLocalVoicePythonCandidates(): string[] {
  const candidates = [
    path.join(LOCAL_VOICE_ROOT, "venv", "bin", "python3"),
    path.join(LOCAL_VOICE_ROOT, "venv", "bin", "python"),
    path.join(LOCAL_VOICE_ROOT, "python", "bin", "python3"),
    path.join(LOCAL_VOICE_ROOT, "python", "python3"),
  ];
  const pyDir = path.join(LOCAL_VOICE_ROOT, "python");
  try {
    if (fs.existsSync(pyDir) && fs.statSync(pyDir).isDirectory()) {
      for (const entry of fs.readdirSync(pyDir)) {
        if (entry.startsWith("cpython-")) {
          candidates.push(path.join(pyDir, entry, "bin", "python3"));
          candidates.push(path.join(pyDir, entry, "bin", "python"));
        }
      }
    }
  } catch {
    // read-only best effort
  }
  return Array.from(new Set(candidates)).filter(isExecutableFile);
}

function probePythonWhisperModule(pythonPath: string): "faster_whisper" | "whisper" | "mlx_audio" | null {
  const probeScript = [
    "import importlib.util, sys",
    "for mod in ('faster_whisper', 'whisper', 'mlx_audio'):",
    "    if importlib.util.find_spec(mod) is not None:",
    "        print(mod)",
    "        sys.exit(0)",
    "sys.exit(1)",
  ].join("\n");
  try {
    const res = spawnSync(pythonPath, ["-c", probeScript], {
      encoding: "utf8",
      timeout: 3_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (res.status === 0) {
      const mod = res.stdout.trim();
      if (mod === "faster_whisper" || mod === "whisper" || mod === "mlx_audio") return mod;
    }
  } catch {
    // ignore probe errors
  }
  return null;
}

function detectVoiceRuntime(forceRefresh = false): DetectedRuntime {
  const now = Date.now();
  if (!forceRefresh && cachedRuntime && now - cachedRuntime.checkedAt < STATUS_CACHE_TTL_MS) {
    return cachedRuntime;
  }

  const hasOpenAiFallback = Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim().length > 0);

  // 1. Check 3pace local bundled voice runtime (strictly read-only)
  for (const py of findLocalVoicePythonCandidates()) {
    const mod = probePythonWhisperModule(py);
    if (mod) {
      cachedRuntime = {
        engine: "local-whisper",
        pythonPath: py,
        pythonModule: mod,
        hasOpenAiFallback,
        checkedAt: now,
      };
      return cachedRuntime;
    }
  }

  // 2. Check system python3 with faster_whisper or whisper
  const sysPython = findExecutableInPath("python3");
  if (sysPython) {
    const mod = probePythonWhisperModule(sysPython);
    if (mod === "faster_whisper") {
      cachedRuntime = {
        engine: "faster-whisper",
        pythonPath: sysPython,
        pythonModule: mod,
        hasOpenAiFallback,
        checkedAt: now,
      };
      return cachedRuntime;
    }
    if (mod === "whisper" || mod === "mlx_audio") {
      cachedRuntime = {
        engine: "whisper-python",
        pythonPath: sysPython,
        pythonModule: mod,
        hasOpenAiFallback,
        checkedAt: now,
      };
      return cachedRuntime;
    }
  }

  // 3. Check whisper-cli binary
  const whisperCli = findExecutableInPath("whisper-cli");
  if (whisperCli) {
    cachedRuntime = {
      engine: "whisper-cli",
      cliPath: whisperCli,
      hasOpenAiFallback,
      checkedAt: now,
    };
    return cachedRuntime;
  }

  // 4. macOS built-in Apple Speech.framework (zero API key)
  const appleSpeechHelper = findAppleSpeechHelper();
  if (appleSpeechHelper) {
    cachedRuntime = {
      engine: "apple-speech",
      appleSpeechPath: appleSpeechHelper,
      cliPath: appleSpeechHelper,
      hasOpenAiFallback,
      checkedAt: now,
    };
    return cachedRuntime;
  }

  // 5. OpenAI Whisper API fallback
  if (hasOpenAiFallback) {
    cachedRuntime = {
      engine: "openai-whisper",
      hasOpenAiFallback: true,
      checkedAt: now,
    };
    return cachedRuntime;
  }

  cachedRuntime = {
    engine: "none",
    hasOpenAiFallback: false,
    checkedAt: now,
  };
  return cachedRuntime;
}

export function getVoiceStatus(forceRefresh = false): VoiceStatus {
  const rt = detectVoiceRuntime(forceRefresh);
  return {
    ready: rt.engine !== "none",
    engine: rt.engine,
    ...(rt.pythonPath ? { pythonPath: rt.pythonPath } : {}),
    ...(rt.pythonModule ? { pythonModule: rt.pythonModule } : {}),
    ...(rt.cliPath ? { cliPath: rt.cliPath } : {}),
    hasOpenAiFallback: rt.hasOpenAiFallback,
  };
}

function extensionForMimeType(mimeType?: string): string {
  const clean = (mimeType || "audio/webm").split(";")[0]?.trim().toLowerCase() ?? "audio/webm";
  if (clean === "audio/wav" || clean === "audio/wave" || clean === "audio/x-wav") return ".wav";
  if (clean === "audio/m4a" || clean === "audio/x-m4a") return ".m4a";
  if (clean === "audio/mp4") return ".mp4";
  if (clean === "audio/mpeg" || clean === "audio/mp3") return ".mp3";
  if (clean === "audio/caf" || clean === "audio/x-caf") return ".caf";
  if (clean === "audio/ogg") return ".ogg";
  return ".webm";
}

function resolveAppleSpeechLocale(language?: string): string {
  const raw = (language || "").trim();
  if (!raw) return "zh-CN";
  const lower = raw.toLowerCase();
  if (lower === "zh" || lower === "zh-hans" || lower === "zh_cn") return "zh-CN";
  if (lower === "zh-hant" || lower === "zh_tw") return "zh-TW";
  if (lower === "en" || lower === "en_us") return "en-US";
  if (lower === "ja" || lower === "jp") return "ja-JP";
  return raw.replace("_", "-");
}

function findFfmpegPath(): string | null {
  if (isExecutableFile("/opt/homebrew/bin/ffmpeg")) return "/opt/homebrew/bin/ffmpeg";
  return findExecutableInPath("ffmpeg");
}

async function transcribeWithAppleSpeech(
  helperPath: string,
  audioFile: string,
  ext: string,
  language?: string,
  extraCleanupFiles?: string[],
): Promise<string> {
  let speechInputPath = audioFile;

  if (!APPLE_SPEECH_DIRECT_EXTS.has(ext.toLowerCase())) {
    const ffmpegPath = findFfmpegPath();
    if (!ffmpegPath) {
      throw new Error(`无法转换 ${ext} 音频格式：未检测到 ffmpeg（请先安装 brew install ffmpeg）`);
    }
    const wavPath = path.join(os.tmpdir(), `3pace-voice-${Date.now()}-${randomUUID()}.wav`);
    extraCleanupFiles?.push(wavPath);
    const conv = await runSubprocess(
      ffmpegPath,
      ["-y", "-i", audioFile, "-ar", "16000", "-ac", "1", "-f", "wav", wavPath],
      45_000,
    );
    if (conv.code !== 0 || !fs.existsSync(wavPath)) {
      throw new Error(`ffmpeg 音频转码失败 (${conv.code}): ${conv.stderr.slice(0, 220)}`);
    }
    speechInputPath = wavPath;
  }

  const locale = resolveAppleSpeechLocale(language);
  const { code, stdout, stderr } = await runSubprocess(helperPath, [speechInputPath, locale], 75_000);
  if (stderr.includes("SPEECH_PERMISSION_DENIED") || code === 13) {
    throw new Error(
      "未获得 macOS 语音识别权限：请前往「系统设置 → 隐私与安全性 → 语音识别」为 3pace 开启权限后重试。",
    );
  }
  if (code !== 0) {
    throw new Error(`Apple Speech 识别失败 (${code}): ${stderr.trim().slice(0, 260)}`);
  }
  return stdout.trim();
}

function runSubprocess(
  bin: string,
  args: string[],
  timeoutMs = 120_000,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill("SIGTERM"); } catch { /* ignore */ }
      reject(new Error(`Voice transcription timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

async function transcribeWithPython(
  pythonPath: string,
  moduleName: "faster_whisper" | "whisper" | "mlx_audio",
  audioFile: string,
  language?: string,
): Promise<string> {
  const script =
    moduleName === "faster_whisper"
      ? [
          "import json, sys",
          "from faster_whisper import WhisperModel",
          "audio_path = sys.argv[1]",
          "lang = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else None",
          "model = WhisperModel('base', device='auto', compute_type='int8')",
          "segments, _ = model.transcribe(audio_path, language=lang, vad_filter=True)",
          "text = ''.join(seg.text for seg in segments).strip()",
          "print(json.dumps({'text': text}, ensure_ascii=False))",
        ].join("\n")
      : moduleName === "whisper"
        ? [
            "import json, sys, whisper",
            "audio_path = sys.argv[1]",
            "lang = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else None",
            "model = whisper.load_model('base')",
            "kwargs = {'language': lang} if lang else {}",
            "result = model.transcribe(audio_path, **kwargs)",
            "print(json.dumps({'text': (result.get('text') or '').strip()}, ensure_ascii=False))",
          ].join("\n")
        : [
            "import json, sys",
            "from mlx_audio.stt.generate import generate_transcription",
            "audio_path = sys.argv[1]",
            "lang = sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else None",
            "kwargs = {'language': lang} if lang else {}",
            "res = generate_transcription(audio=audio_path, **kwargs)",
            "text = res.text if hasattr(res, 'text') else (res.get('text') if isinstance(res, dict) else str(res))",
            "print(json.dumps({'text': (text or '').strip()}, ensure_ascii=False))",
          ].join("\n");

  const args = ["-c", script, audioFile, language?.trim() || ""];
  const { code, stdout, stderr } = await runSubprocess(pythonPath, args);
  if (code !== 0) {
    throw new Error(`Python Whisper (${moduleName}) failed (${code}): ${stderr.slice(0, 260)}`);
  }
  const lines = stdout.trim().split("\n").filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]!) as { text?: string };
      if (typeof parsed.text === "string") return parsed.text.trim();
    } catch {
      // ignore non-json log lines
    }
  }
  return stdout.trim();
}

async function transcribeWithWhisperCli(cliPath: string, audioFile: string, language?: string): Promise<string> {
  const args = ["-f", audioFile, "--no-timestamps"];
  if (language?.trim()) args.push("-l", language.trim());
  const { code, stdout, stderr } = await runSubprocess(cliPath, args);
  if (code !== 0) {
    throw new Error(`whisper-cli failed (${code}): ${stderr.slice(0, 260)}`);
  }
  return stdout.trim();
}

async function transcribeWithOpenAi(audioBuffer: Buffer, mimeType: string, language?: string): Promise<string> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");
  const ext = extensionForMimeType(mimeType);
  const form = new FormData();
  const blob = new Blob([new Uint8Array(audioBuffer)], { type: mimeType || "audio/webm" });
  form.append("file", blob, `dictation${ext}`);
  form.append("model", process.env.OPENAI_WHISPER_MODEL || "whisper-1");
  if (language?.trim()) form.append("language", language.trim());

  const baseUrl = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, "");
  const res = await fetch(`${baseUrl}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`OpenAI Whisper HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }
  const data = (await res.json()) as { text?: string };
  return (data.text ?? "").trim();
}

export async function transcribeAudio(input: TranscribeInput): Promise<TranscribeResult> {
  const startedAt = Date.now();
  const mimeType = input.mimeType || "audio/webm";
  let buffer: Buffer;

  if (input.audioBuffer && Buffer.isBuffer(input.audioBuffer)) {
    buffer = input.audioBuffer;
  } else if (typeof input.audioBase64 === "string" && input.audioBase64.trim()) {
    const raw = input.audioBase64.includes(",")
      ? input.audioBase64.slice(input.audioBase64.indexOf(",") + 1)
      : input.audioBase64;
    buffer = Buffer.from(raw.trim(), "base64");
  } else {
    return {
      ok: false,
      text: "",
      engine: "none",
      durationMs: Date.now() - startedAt,
      error: "缺少音频数据（audioBase64）",
    };
  }

  if (buffer.length === 0) {
    return {
      ok: false,
      text: "",
      engine: "none",
      durationMs: Date.now() - startedAt,
      error: "音频内容为空",
    };
  }
  if (buffer.length > MAX_AUDIO_BYTES) {
    return {
      ok: false,
      text: "",
      engine: "none",
      durationMs: Date.now() - startedAt,
      error: "音频文件超过 25MB 限制",
    };
  }

  const runtime = detectVoiceRuntime();
  if (runtime.engine === "none") {
    return {
      ok: false,
      text: "",
      engine: "none",
      durationMs: Date.now() - startedAt,
      error: "未检测到本地 Whisper 运行时，且未设置 OPENAI_API_KEY",
    };
  }

  const ext = extensionForMimeType(mimeType);
  const tmpFile = path.join(os.tmpdir(), `3pace-voice-${Date.now()}-${randomUUID()}${ext}`);
  const extraCleanupFiles: string[] = [];
  try {
    fs.writeFileSync(tmpFile, buffer);

    if (runtime.pythonPath && runtime.pythonModule) {
      try {
        const text = await transcribeWithPython(runtime.pythonPath, runtime.pythonModule, tmpFile, input.language);
        return { ok: true, text, engine: runtime.engine, durationMs: Date.now() - startedAt };
      } catch (localErr) {
        if (runtime.hasOpenAiFallback) {
          const text = await transcribeWithOpenAi(buffer, mimeType, input.language);
          return { ok: true, text, engine: "openai-whisper", durationMs: Date.now() - startedAt };
        }
        throw localErr;
      }
    }

    if (runtime.engine === "whisper-cli" && runtime.cliPath) {
      try {
        const text = await transcribeWithWhisperCli(runtime.cliPath, tmpFile, input.language);
        return { ok: true, text, engine: "whisper-cli", durationMs: Date.now() - startedAt };
      } catch (cliErr) {
        if (runtime.hasOpenAiFallback) {
          const text = await transcribeWithOpenAi(buffer, mimeType, input.language);
          return { ok: true, text, engine: "openai-whisper", durationMs: Date.now() - startedAt };
        }
        throw cliErr;
      }
    }

    if (runtime.engine === "apple-speech" && runtime.appleSpeechPath) {
      try {
        const text = await transcribeWithAppleSpeech(
          runtime.appleSpeechPath,
          tmpFile,
          ext,
          input.language,
          extraCleanupFiles,
        );
        return { ok: true, text, engine: "apple-speech", durationMs: Date.now() - startedAt };
      } catch (appleErr) {
        const msg = appleErr instanceof Error ? appleErr.message : String(appleErr);
        if (runtime.hasOpenAiFallback && !msg.includes("语音识别权限")) {
          const text = await transcribeWithOpenAi(buffer, mimeType, input.language);
          return { ok: true, text, engine: "openai-whisper", durationMs: Date.now() - startedAt };
        }
        throw appleErr;
      }
    }

    if (runtime.hasOpenAiFallback) {
      const text = await transcribeWithOpenAi(buffer, mimeType, input.language);
      return { ok: true, text, engine: "openai-whisper", durationMs: Date.now() - startedAt };
    }

    return {
      ok: false,
      text: "",
      engine: "none",
      durationMs: Date.now() - startedAt,
      error: "无可用的语音转文字引擎",
    };
  } catch (err) {
    return {
      ok: false,
      text: "",
      engine: runtime.engine,
      durationMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    for (const f of [tmpFile, ...extraCleanupFiles]) {
      try {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      } catch {
        // ignore temp cleanup errors
      }
    }
  }
}

export interface PolishVoiceOptions {
  store?: ThreePaceStore;
  preferredModel?: string | null;
}

export interface PolishVoiceResult {
  ok: boolean;
  text: string;
  rawText: string;
  polished: boolean;
  modelUsed: string | null;
  durationMs: number;
  error?: string;
}

interface VoicePolishTarget {
  engine: AiEngineId;
  model: string;
  accountProfileId: string | null;
}

const VOICE_POLISH_TIMEOUT_MS = 12_000;

const VOICE_POLISH_SYSTEM_PROMPT = [
  "你是语音转写润色助手。请将用户的口语语音转写文本整理为清晰、自然的书面表达：",
  "1. 100% 保留用户的原始意图、专有名词、数字、代码/文件名和事实信息，绝不臆造、增删关键含义，也不要回答用户的问题。",
  "2. 去除口语填充词与重复停顿（如「嗯」「啊」「那个」「就是说」「然后重复」等）。",
  "3. 修正明显的同音错别字，添加恰当标点，必要时精简为简洁清晰的结构。",
  "4. 仅输出润色后的最终文本本身，不要添加任何解释、前缀、引号或额外说明。",
].join("\n");

const AUTO_CHEAPEST_POLISH_CANDIDATES: Array<{
  engines: AiEngineId[];
  model: string;
}> = [
  { engines: ["gemini", "antigravity", "antigravity-acp"], model: "gemini-4-hydrogen" },
  { engines: ["claude"], model: "claude-haiku-5-5" },
  { engines: ["codex"], model: "gpt-6.1-terra" },
];

function resolveVoicePolishTarget(
  store: ThreePaceStore,
  preferredModel?: string | null,
): VoicePolishTarget | null {
  const connected = getEngineStatuses(store.dataDir, store).filter((e) => e.available);
  if (connected.length === 0) return null;

  const findConnected = (engines: AiEngineId[]) =>
    engines.map((id) => connected.find((e) => e.engine === id)).find((e) => Boolean(e));

  const trimmedPref = (preferredModel ?? "").trim();
  if (trimmedPref && trimmedPref !== "auto_cheapest") {
    const lower = trimmedPref.toLowerCase();
    let preferredEngines: AiEngineId[] = [];
    if (lower.startsWith("gemini")) {
      preferredEngines = ["gemini", "antigravity", "antigravity-acp"];
    } else if (lower.startsWith("claude")) {
      preferredEngines = ["claude"];
    } else if (lower.startsWith("gpt") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4") || lower.includes("codex")) {
      preferredEngines = ["codex", "openai"];
    }
    const matched = findConnected(preferredEngines);
    if (matched) {
      return {
        engine: matched.engine,
        model: trimmedPref,
        accountProfileId: matched.activeAccountId ?? null,
      };
    }
  }

  for (const candidate of AUTO_CHEAPEST_POLISH_CANDIDATES) {
    const matched = findConnected(candidate.engines);
    if (matched) {
      return {
        engine: matched.engine,
        model: candidate.model,
        accountProfileId: matched.activeAccountId ?? null,
      };
    }
  }

  const fallbackEngine = connected[0];
  if (!fallbackEngine) return null;
  return {
    engine: fallbackEngine.engine,
    model: fallbackEngine.defaultModel,
    accountProfileId: fallbackEngine.activeAccountId ?? null,
  };
}

function sanitizePolishedOutput(rawOutput: string, rawText: string): string | null {
  let cleaned = rawOutput.trim();
  if (!cleaned) return null;

  // Guard against runner returning user-facing error banners instead of polished text
  if (
    cleaned.startsWith("当前尚未连接任何 AI 模型账号") ||
    cleaned.startsWith("⚠️ 已触发账号配额护栏") ||
    cleaned.startsWith("当前未能连接本地模型服务")
  ) {
    return null;
  }

  // Strip accidental single pair of wrapping quotes if original text wasn't quoted
  const quotePairs: Array<[string, string]> = [
    ["\"", "\""],
    ["“", "”"],
    ["「", "」"],
  ];
  for (const [open, close] of quotePairs) {
    if (
      cleaned.startsWith(open) &&
      cleaned.endsWith(close) &&
      cleaned.length > open.length + close.length &&
      !(rawText.startsWith(open) && rawText.endsWith(close))
    ) {
      cleaned = cleaned.slice(open.length, -close.length).trim();
    }
  }

  return cleaned || null;
}

export async function polishVoiceTranscript(
  rawText: string,
  opts: PolishVoiceOptions = {},
): Promise<PolishVoiceResult> {
  const startedAt = Date.now();
  const safeRaw = typeof rawText === "string" ? rawText : "";
  const trimmed = safeRaw.trim();

  if (trimmed.length < 4) {
    return {
      ok: true,
      text: trimmed,
      rawText: safeRaw,
      polished: false,
      modelUsed: null,
      durationMs: Date.now() - startedAt,
    };
  }

  if (!opts.store) {
    return {
      ok: true,
      text: trimmed,
      rawText: safeRaw,
      polished: false,
      modelUsed: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const target = resolveVoicePolishTarget(opts.store, opts.preferredModel);
  if (!target) {
    return {
      ok: true,
      text: trimmed,
      rawText: safeRaw,
      polished: false,
      modelUsed: null,
      durationMs: Date.now() - startedAt,
    };
  }

  const isTestMode = process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST);
  if (isTestMode) {
    return {
      ok: true,
      text: trimmed,
      rawText: safeRaw,
      polished: false,
      modelUsed: target.model,
      durationMs: Date.now() - startedAt,
    };
  }

  const snap = opts.store.getSnapshot();
  const polishBot: Bot = {
    id: "__voice_polish__",
    name: "Voice Polish",
    title: "Voice Polish",
    ownerId: snap.me.id,
    ownerName: snap.me.name,
    ownerDeviceName: snap.me.deviceName,
    engine: target.engine,
    model: target.model,
    accountProfileId: target.accountProfileId,
    effortLevel: "low",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: VOICE_POLISH_SYSTEM_PROMPT,
    callPolicy: {
      allowedCallers: [],
      allowChatAndRead: true,
      allowDocAndSheetWrite: false,
      allowShellExecution: false,
      allowMiniAppWrite: false,
      allowBrowserControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    dmThreadId: "",
    createdAt: 0,
  };

  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      controller.abort();
      reject(new Error(`Voice polish timed out after ${VOICE_POLISH_TIMEOUT_MS}ms`));
    }, VOICE_POLISH_TIMEOUT_MS);
    timeoutHandle.unref?.();
  });

  const prompt = `${VOICE_POLISH_SYSTEM_PROMPT}\n\n[原始语音转写]\n${trimmed}`;

  try {
    const rawOut = await Promise.race([
      runSinglePrompt(opts.store, {
        bot: polishBot,
        systemContext: "",
        userPrompt: prompt,
        rawPromptMode: true,
        disableCollabMcp: true,
        readOnly: true,
        run: { controller },
      }),
      timeoutPromise,
    ]);
    const sanitized = sanitizePolishedOutput(rawOut, trimmed);
    if (!sanitized) {
      return {
        ok: true,
        text: trimmed,
        rawText: safeRaw,
        polished: false,
        modelUsed: target.model,
        durationMs: Date.now() - startedAt,
      };
    }
    return {
      ok: true,
      text: sanitized,
      rawText: safeRaw,
      polished: true,
      modelUsed: target.model,
      durationMs: Date.now() - startedAt,
    };
  } catch {
    return {
      ok: true,
      text: trimmed,
      rawText: safeRaw,
      polished: false,
      modelUsed: target.model,
      durationMs: Date.now() - startedAt,
    };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}
