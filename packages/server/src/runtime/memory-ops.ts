import type { ThreePaceStore } from "../db.ts";
import { loadUserSettings, saveUserSettings } from "./settings-store.ts";

export type SaveMemoryScope = "bot_general" | "bot_private" | "user_profile";
export type SaveMemoryAction = "append" | "replace";

export interface SaveMemoryInput {
  scope: SaveMemoryScope;
  content: string;
  action?: SaveMemoryAction;
  botId?: string;
}

export interface SaveMemoryResult {
  ok: boolean;
  scope: SaveMemoryScope;
  action: SaveMemoryAction;
  deduplicated?: boolean;
  botId?: string;
  botName?: string;
  savedContent?: string;
  error?: string;
}

function normalizeMemoryLine(line: string): string {
  return line
    .trim()
    .replace(/^[-*•]\s+/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function mergeMemoryContent(
  existing: string,
  incoming: string,
  action: SaveMemoryAction,
): { next: string; deduplicated: boolean } {
  const cleanIncoming = incoming.trim();
  if (!cleanIncoming) {
    return { next: existing, deduplicated: true };
  }
  if (action === "replace") {
    const same = normalizeMemoryLine(existing) === normalizeMemoryLine(cleanIncoming);
    return { next: cleanIncoming, deduplicated: same };
  }

  const existingLines = existing
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const existingNormSet = new Set(existingLines.map(normalizeMemoryLine));

  const incomingLines = cleanIncoming
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const toAppend: string[] = [];
  for (const line of incomingLines) {
    const norm = normalizeMemoryLine(line);
    if (!norm || existingNormSet.has(norm)) continue;
    existingNormSet.add(norm);
    toAppend.push(/^[-*•]\s+/.test(line) ? line : `- ${line}`);
  }

  if (toAppend.length === 0) {
    return { next: existing, deduplicated: true };
  }

  const prefix = existing.trimEnd();
  const next = prefix ? `${prefix}\n${toAppend.join("\n")}` : toAppend.join("\n");
  return { next, deduplicated: false };
}

export function isValidSaveMemoryScope(value: unknown): value is SaveMemoryScope {
  return value === "bot_general" || value === "bot_private" || value === "user_profile";
}

export function savePersistentMemory(
  store: ThreePaceStore,
  input: SaveMemoryInput,
): SaveMemoryResult {
  const scope = input.scope;
  const action: SaveMemoryAction = input.action === "replace" ? "replace" : "append";
  const content = typeof input.content === "string" ? input.content.trim() : "";

  if (!isValidSaveMemoryScope(scope)) {
    return {
      ok: false,
      scope: "bot_general",
      action,
      error: `Invalid memory scope: ${String(scope)}. Expected "bot_general" | "bot_private" | "user_profile".`,
    };
  }
  if (!content) {
    return {
      ok: false,
      scope,
      action,
      error: "Memory content cannot be empty.",
    };
  }

  if (scope === "user_profile") {
    const settings = loadUserSettings(store);
    const currentAboutMe = settings.profile.aboutMe ?? "";
    const merged = mergeMemoryContent(currentAboutMe, content, action);
    if (!merged.deduplicated) {
      saveUserSettings(store, {
        profile: {
          aboutMe: merged.next,
        },
      });
    }
    return {
      ok: true,
      scope,
      action,
      deduplicated: merged.deduplicated,
      savedContent: merged.next,
    };
  }

  const snapNow = store.getSnapshot();
  const targetBot =
    (input.botId
      ? snapNow.bots.find(
          (b) => b.id === input.botId || b.name.trim().toLowerCase() === input.botId!.trim().toLowerCase(),
        )
      : undefined) ?? snapNow.bots[0];

  if (!targetBot) {
    return {
      ok: false,
      scope,
      action,
      error: `Bot not found: ${input.botId || "(none)"}`,
    };
  }

  const outcome = store.mutate("bot_memory_updated", (snap) => {
    const bot = snap.bots.find((b) => b.id === targetBot.id);
    if (!bot) {
      return { ok: false as const, error: `Bot not found: ${targetBot.id}` };
    }
    const existing = scope === "bot_private" ? (bot.memoryOwnerPrivate ?? "") : (bot.memoryGeneral ?? "");
    const merged = mergeMemoryContent(existing, content, action);
    if (!merged.deduplicated) {
      if (scope === "bot_private") {
        bot.memoryOwnerPrivate = merged.next;
      } else {
        bot.memoryGeneral = merged.next;
      }
    }
    return {
      ok: true as const,
      botId: bot.id,
      botName: bot.name,
      deduplicated: merged.deduplicated,
      savedContent: merged.next,
    };
  });

  if (!outcome.ok) {
    return { ok: false, scope, action, error: outcome.error };
  }

  return {
    ok: true,
    scope,
    action,
    deduplicated: outcome.deduplicated,
    botId: outcome.botId,
    botName: outcome.botName,
    savedContent: outcome.savedContent,
  };
}
