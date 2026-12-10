/**
 * Track 3 · Tab ghost completion (single-shot inline completion for the code IDE).
 *
 * The client sends the text around the caret; the server bounds it, asks a LOCAL bot read-only (no collab MCP, no
 * tools) and returns plain insertable text. The model run is tied to the HTTP request: when the client aborts
 * (another keystroke, caret move, tab switch) the run's AbortController is aborted and nothing is returned.
 */
import type { AppBootstrapSnapshot, Bot } from "@3pace/shared";

export const INLINE_COMPLETE_PREFIX_MAX = 4000;
export const INLINE_COMPLETE_SUFFIX_MAX = 1500;
export const INLINE_COMPLETE_MAX_LINES = 8;
export const INLINE_COMPLETE_MAX_CHARS = 400;

export interface InlineCompletionInput {
  prefix: string;
  suffix: string;
  path?: string;
  language?: string;
}

export function buildInlineCompletionPrompt(input: InlineCompletionInput): string {
  const prefix = input.prefix.slice(-INLINE_COMPLETE_PREFIX_MAX);
  const suffix = input.suffix.slice(0, INLINE_COMPLETE_SUFFIX_MAX);
  return [
    "You are an inline code completion engine. Continue the code exactly at <CURSOR>.",
    "Reply with ONLY the text to insert at the cursor: no explanations, no markdown fences, do not repeat text that is",
    `already before or after the cursor. At most ${INLINE_COMPLETE_MAX_LINES} lines. Reply with nothing if no useful completion exists.`,
    input.path ? `File: ${input.path.slice(0, 300)}` : "",
    input.language ? `Language: ${input.language.slice(0, 40)}` : "",
    "<CODE>",
    `${prefix}<CURSOR>${suffix}`,
    "</CODE>",
  ]
    .filter(Boolean)
    .join("\n");
}

/** Model output → text to insert, or null when there is nothing useful. */
export function cleanInlineCompletion(raw: string, ctx: { prefix: string; suffix: string }): string | null {
  let text = String(raw ?? "").replace(/\r\n/g, "\n");
  const fenced = /^\s*```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(text);
  if (fenced) text = fenced[1]!;
  text = text.replace(/<\/?CURSOR>/g, "");
  // models often echo the current line before the cursor
  const lineBefore = ctx.prefix.slice(ctx.prefix.lastIndexOf("\n") + 1);
  if (lineBefore.trim() && text.startsWith(lineBefore)) text = text.slice(lineBefore.length);
  text = text.split("\n").slice(0, INLINE_COMPLETE_MAX_LINES).join("\n").slice(0, INLINE_COMPLETE_MAX_CHARS);
  text = text.replace(/\s+$/, "");
  if (!text.trim()) return null;
  // nothing new: the suggestion only repeats what already follows the cursor
  if (ctx.suffix.trimStart().startsWith(text.trim())) return null;
  return text;
}

/** The bot used for completions: an explicit local bot, else the primary assistant, else the first local bot. */
export function pickCompletionBot(snap: AppBootstrapSnapshot, botId?: string | null): Bot | null {
  const local = (snap.bots ?? []).filter((b) => b.isRemoteFriendBot !== true);
  if (botId) return local.find((b) => b.id === botId) ?? null;
  return local.find((b) => b.id === snap.me.assistantBotId) ?? local[0] ?? null;
}

export type InlineCompletionResult = { ok: true; text: string | null } | { ok: false; error: string };

type PromptRunner = (opts: {
  bot: Bot;
  systemContext: string;
  userPrompt: string;
  disableCollabMcp: boolean;
  readOnly: boolean;
  rawPromptMode?: boolean;
  run: { controller: AbortController };
}) => Promise<string>;

export async function runInlineCompletion(opts: {
  bot: Bot;
  prefix: string;
  suffix: string;
  path?: string;
  language?: string;
  signal: AbortSignal;
  runPrompt: PromptRunner;
}): Promise<InlineCompletionResult> {
  if (opts.signal.aborted) return { ok: false, error: "aborted" };
  if (opts.bot.isRemoteFriendBot === true) return { ok: false, error: "remote bots cannot run locally" };
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  opts.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const raw = await opts.runPrompt({
      bot: opts.bot,
      systemContext: "Inline code completion. Output only code to insert.",
      userPrompt: buildInlineCompletionPrompt(opts),
      disableCollabMcp: true,
      readOnly: true,
      rawPromptMode: true,
      run: { controller },
    });
    if (opts.signal.aborted || controller.signal.aborted) return { ok: false, error: "aborted" };
    return { ok: true, text: cleanInlineCompletion(raw, opts) };
  } catch (err) {
    if (opts.signal.aborted) return { ok: false, error: "aborted" };
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    opts.signal.removeEventListener("abort", onAbort);
  }
}
