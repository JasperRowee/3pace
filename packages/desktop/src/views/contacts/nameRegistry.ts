import type { Bot, Friend, Project, ThreadSummary, UserProfile } from "@3pace/shared";

export interface NameRegistrySnapshot {
  me?: Pick<UserProfile, "name"> | null;
  friends?: ReadonlyArray<Pick<Friend, "name"> & { handle?: string | null }>;
  bots?: ReadonlyArray<Pick<Bot, "id" | "name">>;
  projects?: ReadonlyArray<Pick<Project, "name">>;
  threads?: ReadonlyArray<
    Pick<ThreadSummary, "title"> & {
      kind?: string | null;
      botId?: string | null;
      participantBotIds?: ReadonlyArray<string> | null;
    }
  >;
}

export const BOT_NAME_POOL: readonly string[] = [
  "Nova",
  "Milo",
  "Koda",
  "Sora",
  "Vega",
  "Nori",
  "Orin",
  "Rhea",
  "Kira",
  "Zeph",
  "Bram",
  "Lyra",
  "Coda",
  "Taro",
  "Nyx",
  "Wren",
  "Avery",
  "Sable",
  "Faye",
  "Otis",
  "Rory",
  "Vesper",
  "Arlo",
  "Puck",
  "Lark",
  "Sage",
  "Quill",
  "Brio",
  "Echo",
  "Moss",
  "Pebble",
  "Rune",
  "Vibe",
  "Haze",
  "Kestrel",
  "Saffron",
  "Breeze",
  "Opal",
  "Flint",
  "Atlas",
  "Juno",
  "Clio",
  "Nico",
  "Ezra",
  "Cleo",
  "Remy",
  "Mochi",
  "Bento",
];

function normalizeName(raw?: string | null): string {
  return (raw ?? "").trim().toLowerCase();
}

function registerOccupied(map: Map<string, string>, raw: string | null | undefined, label: string): void {
  const key = normalizeName(raw);
  if (!key || map.has(key)) return;
  map.set(key, label);
}

/**
 * Collects all occupied names across the current workspace snapshot (user profile, friends,
 * bots, projects, and threads) mapped from normalized lowercase string to a human-readable
 * conflict label.
 */
export function collectOccupiedNames(
  snapshot: NameRegistrySnapshot | null | undefined,
  excludeBotId?: string,
): Map<string, string> {
  const occupied = new Map<string, string>();
  if (!snapshot) return occupied;

  // 1. Current user (`me.name` full + individual tokens split on ·, /, |, whitespace)
  const myName = snapshot.me?.name?.trim();
  if (myName) {
    registerOccupied(occupied, myName, "你自己");
    const tokens = myName.split(/[·/|\s]+/).filter(Boolean);
    for (const token of tokens) {
      registerOccupied(occupied, token, "你自己");
    }
  }

  // 2. Friends (`name` and optional `handle` stripped of leading `@`)
  for (const friend of snapshot.friends ?? []) {
    const fName = friend.name?.trim() ?? "";
    if (fName) {
      registerOccupied(occupied, fName, `好友「${fName}」`);
    }
    const rawHandle = friend.handle?.trim() ?? "";
    const strippedHandle = rawHandle.replace(/^@+/, "").trim();
    if (strippedHandle) {
      registerOccupied(occupied, strippedHandle, `好友「${fName || strippedHandle}」`);
    }
  }

  // 3. Bots (excluding `excludeBotId` when editing an existing bot)
  for (const bot of snapshot.bots ?? []) {
    if (excludeBotId && bot.id === excludeBotId) continue;
    const bName = bot.name?.trim() ?? "";
    if (bName) {
      registerOccupied(occupied, bName, `机器人「${bName}」`);
    }
  }

  // 4. Projects
  for (const project of snapshot.projects ?? []) {
    const pName = project.name?.trim() ?? "";
    if (pName) {
      registerOccupied(occupied, pName, `项目「${pName}」`);
    }
  }

  // 5. Group chats only (skip 1:1 DM threads — those mirror bot/friend names already checked above)
  const excludedBotName = excludeBotId
    ? normalizeName(snapshot.bots?.find((b) => b.id === excludeBotId)?.name)
    : "";
  for (const thread of snapshot.threads ?? []) {
    const kind = (thread.kind ?? "").trim().toLowerCase();
    if (kind === "dm" || kind === "direct" || kind === "bot_dm" || kind === "assistant") {
      continue;
    }
    if (excludeBotId && thread.botId && thread.botId === excludeBotId) {
      continue;
    }
    const tTitle = thread.title?.trim() ?? "";
    if (!tTitle) continue;
    if (excludedBotName && normalizeName(tTitle) === excludedBotName && kind !== "group") {
      continue;
    }
    registerOccupied(occupied, tTitle, `群聊「${tTitle}」`);
  }

  return occupied;
}

/**
 * Checks whether `candidate` collides with any occupied name in the workspace.
 * Returns a human-readable conflict label (e.g. `"好友「Alex」"`) or `null` if available.
 */
export function checkNameConflict(
  candidate: string,
  snapshot: NameRegistrySnapshot | null | undefined,
  excludeBotId?: string,
): string | null {
  const key = normalizeName(candidate);
  if (!key) return null;
  if (excludeBotId && snapshot?.bots) {
    const selfBot = snapshot.bots.find((b) => b.id === excludeBotId);
    if (selfBot && normalizeName(selfBot.name) === key) {
      return null;
    }
  }
  const occupied = collectOccupiedNames(snapshot, excludeBotId);
  return occupied.get(key) ?? null;
}

/**
 * Picks a clean, unique bot name from `BOT_NAME_POOL` that is guaranteed not to collide
 * with any occupied name in `snapshot`. If `currentName` is provided, avoids repeating it
 * whenever another unused candidate exists. Falls back to a clean numeric suffix if the
 * pool is exhausted.
 */
export function pickUniqueBotName(
  snapshot: NameRegistrySnapshot | null | undefined,
  excludeBotId?: string,
  currentName?: string,
): string {
  const occupied = collectOccupiedNames(snapshot, excludeBotId);
  const currentNorm = normalizeName(currentName);

  const unused = BOT_NAME_POOL.filter((name) => !occupied.has(name.toLowerCase()));
  const preferred = currentNorm
    ? unused.filter((name) => name.toLowerCase() !== currentNorm)
    : unused;

  const candidates = preferred.length > 0 ? preferred : unused;
  if (candidates.length > 0) {
    return candidates[Math.floor(Math.random() * candidates.length)]!;
  }

  // Pool exhausted: append a clean numeric suffix to a base name
  const base = BOT_NAME_POOL[Math.floor(Math.random() * BOT_NAME_POOL.length)] ?? "Nova";
  for (let suffix = 2; suffix < 1000; suffix++) {
    const next = `${base} ${suffix}`;
    if (!occupied.has(next.toLowerCase()) && next.toLowerCase() !== currentNorm) {
      return next;
    }
  }
  return `${base} ${Date.now() % 10000}`;
}
