import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { LocateFixed, Minus, Plus } from "lucide-react";
import type { BotAvatarCrop, BotTurnPhase } from "@3pace/shared";
import { avatarStateForTurnPhase, BotAvatar, botInk, type BotAvatarSource } from "./avatar";
import { cn } from "./cn";
import { GroupAvatar, PersonAvatar } from "./group-avatar";

export interface NetworkBotNode {
  id: string;
  name: string;
  role?: string;
  avatarShape?: string | null;
  avatarColor?: string | null;
  avatarUrl?: string | null;
  avatarCrop?: BotAvatarCrop | null;
  busy?: boolean;
  turnPhase?: BotTurnPhase | null;
  isAssistant?: boolean;
  isRemote?: boolean;
  ownerFriendId?: string | null;
  groupIds?: string[];
  modelLabel?: string;
}

export interface NetworkFriendNode {
  id: string;
  name: string;
  avatarUrl?: string | null;
  online?: boolean;
  groupIds?: string[];
}

export interface NetworkGroupCluster {
  id: string;
  name: string;
  memberBotIds: string[];
  memberFriendIds?: string[];
}

export interface ContactsNetworkGraphProps {
  me: { name: string; avatarUrl?: string | null };
  bots: NetworkBotNode[];
  friends: NetworkFriendNode[];
  groups: NetworkGroupCluster[];
  compact?: boolean;
  onSelectMe?: () => void;
  onSelectBot?: (botId: string) => void;
  onSelectFriend?: (friendId: string) => void;
  onSelectGroup?: (groupId: string) => void;
  className?: string;
}

type FilterMode = "all" | "working" | `group:${string}`;

interface Point {
  x: number;
  y: number;
}

interface PlacedBot {
  bot: NetworkBotNode;
  x: number;
  y: number;
  angle: number;
  ring: "assistant" | "inner" | "remote";
  primaryGroupId: string | null;
  groupIds: string[];
  working: boolean;
  accent: string;
}

interface PlacedFriend {
  friend: NetworkFriendNode;
  x: number;
  y: number;
  angle: number;
  groupIds: string[];
  remoteBotIds: string[];
}

interface PlacedGroup {
  group: NetworkGroupCluster;
  badgeX: number;
  badgeY: number;
  nebulaX: number;
  nebulaY: number;
  nebulaR: number;
  hasNebula: boolean;
  accent: string;
  memberBots: NetworkBotNode[];
  memberBotIds: Set<string>;
  memberFriendIds: Set<string>;
}

interface GraphEdge {
  id: string;
  d: string;
  kind: "assistant" | "me-group" | "group-bot" | "me-bot" | "me-friend" | "friend-bot" | "cross-group";
  active: boolean;
  accent: string;
  botId?: string;
  friendId?: string;
  groupId?: string;
}

interface ConstellationLayout {
  assistant: PlacedBot | null;
  bots: PlacedBot[];
  friends: PlacedFriend[];
  groups: PlacedGroup[];
  edges: GraphEdge[];
  hasRemoteBots: boolean;
  boundingRadius: number;
}

const ASSISTANT_RADIUS = 86;
const ASSISTANT_ANGLE = -Math.PI / 4; // -45 deg (upper-right)
const INNER_RING_BASE = 194;
const OUTER_RING_BASE = 322;
const REMOTE_ORBIT_OFFSET = 72;

const MIN_ZOOM = 0.42;
const MAX_ZOOM = 2.2;

function isBotWorking(bot: NetworkBotNode): boolean {
  return Boolean(bot.busy) || Boolean(avatarStateForTurnPhase(bot.turnPhase));
}

function toBotAvatarSource(bot: NetworkBotNode): BotAvatarSource {
  return {
    id: bot.id,
    name: bot.name,
    avatarShape: bot.avatarShape,
    avatarColor: bot.avatarColor,
    avatarUrl: bot.avatarUrl,
    avatarCrop: bot.avatarCrop,
    busy: bot.busy,
    turnPhase: bot.turnPhase,
  };
}

function polar(angle: number, radius: number): Point {
  return {
    x: +(Math.cos(angle) * radius).toFixed(2),
    y: +(Math.sin(angle) * radius).toFixed(2),
  };
}

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Smooth quadratic Bezier path between two points with controlled perpendicular curvature */
function curvedPath(a: Point, b: Point, curveFactor = 0.12): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const nx = -dy / len;
  const ny = dx / len;
  const offset = len * curveFactor;
  const cx = +(mx + nx * offset).toFixed(2);
  const cy = +(my + ny * offset).toFixed(2);
  return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} Q ${cx} ${cy} ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
}

function straightPath(a: Point, b: Point): string {
  return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} L ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
}

function angleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

function computeConstellationLayout(
  bots: NetworkBotNode[],
  friends: NetworkFriendNode[],
  groups: NetworkGroupCluster[],
): ConstellationLayout {
  const origin: Point = { x: 0, y: 0 };
  const friendById = new Map<string, NetworkFriendNode>();
  for (const f of friends) friendById.set(f.id, f);

  const botById = new Map<string, NetworkBotNode>();
  for (const b of bots) botById.set(b.id, b);

  const groupIdSet = new Set(groups.map((g) => g.id));

  // Normalize group memberships across both group.* and node.groupIds
  const botGroupMap = new Map<string, string[]>();
  const friendGroupMap = new Map<string, string[]>();
  const groupBotSetMap = new Map<string, Set<string>>();
  const groupFriendSetMap = new Map<string, Set<string>>();

  for (const g of groups) {
    groupBotSetMap.set(g.id, new Set(g.memberBotIds));
    groupFriendSetMap.set(g.id, new Set(g.memberFriendIds ?? []));
  }
  for (const b of bots) {
    const ids = new Set<string>();
    for (const gid of b.groupIds ?? []) {
      if (groupIdSet.has(gid)) {
        ids.add(gid);
        groupBotSetMap.get(gid)?.add(b.id);
      }
    }
    for (const g of groups) {
      if (groupBotSetMap.get(g.id)?.has(b.id)) ids.add(g.id);
    }
    botGroupMap.set(b.id, Array.from(ids));
  }
  for (const f of friends) {
    const ids = new Set<string>();
    for (const gid of f.groupIds ?? []) {
      if (groupIdSet.has(gid)) {
        ids.add(gid);
        groupFriendSetMap.get(gid)?.add(f.id);
      }
    }
    for (const g of groups) {
      if (groupFriendSetMap.get(g.id)?.has(f.id)) ids.add(g.id);
    }
    friendGroupMap.set(f.id, Array.from(ids));
  }

  // 1. Center Assistant Bot (r = 86)
  const assistantRaw = bots.find((b) => b.isAssistant && !b.isRemote) ?? null;
  let placedAssistant: PlacedBot | null = null;
  const placedBots: PlacedBot[] = [];
  const placedBotById = new Map<string, PlacedBot>();

  if (assistantRaw) {
    const pos = polar(ASSISTANT_ANGLE, ASSISTANT_RADIUS);
    placedAssistant = {
      bot: assistantRaw,
      x: pos.x,
      y: pos.y,
      angle: ASSISTANT_ANGLE,
      ring: "assistant",
      primaryGroupId: botGroupMap.get(assistantRaw.id)?.[0] ?? null,
      groupIds: botGroupMap.get(assistantRaw.id) ?? [],
      working: isBotWorking(assistantRaw),
      accent: botInk(toBotAvatarSource(assistantRaw)),
    };
    placedBots.push(placedAssistant);
    placedBotById.set(assistantRaw.id, placedAssistant);
  }

  // Separate owned remote bots from inner-ring local bots
  const remoteBotsByFriend = new Map<string, NetworkBotNode[]>();
  const remoteOwnedIds = new Set<string>();
  for (const b of bots) {
    if (b.id === assistantRaw?.id) continue;
    if (b.isRemote && b.ownerFriendId && friendById.has(b.ownerFriendId)) {
      remoteOwnedIds.add(b.id);
      const list = remoteBotsByFriend.get(b.ownerFriendId) ?? [];
      list.push(b);
      remoteBotsByFriend.set(b.ownerFriendId, list);
    }
  }

  const localBots = bots.filter(
    (b) => b.id !== assistantRaw?.id && !remoteOwnedIds.has(b.id),
  );

  // Assign each local bot to its primary group bucket (deterministic order)
  const primaryBotsByGroup = new Map<string, NetworkBotNode[]>();
  for (const g of groups) primaryBotsByGroup.set(g.id, []);
  const ungroupedLocalBots: NetworkBotNode[] = [];

  for (const b of localBots) {
    const gids = botGroupMap.get(b.id) ?? [];
    const primary = gids[0] ?? null;
    if (primary && primaryBotsByGroup.has(primary)) {
      primaryBotsByGroup.get(primary)!.push(b);
    } else {
      ungroupedLocalBots.push(b);
    }
  }

  // 2. Inner Ring Sectors (r = 175..215)
  interface InnerSector {
    kind: "group" | "ungrouped";
    group?: NetworkGroupCluster;
    bots: NetworkBotNode[];
    weight: number;
  }

  const sectors: InnerSector[] = [];
  for (const g of groups) {
    const gBots = primaryBotsByGroup.get(g.id) ?? [];
    sectors.push({
      kind: "group",
      group: g,
      bots: gBots,
      weight: Math.max(1.25, gBots.length + 0.35),
    });
  }
  if (ungroupedLocalBots.length > 0) {
    sectors.push({
      kind: "ungrouped",
      bots: ungroupedLocalBots,
      weight: Math.max(1.15, ungroupedLocalBots.length),
    });
  }

  const totalWeight = sectors.reduce((acc, s) => acc + s.weight, 0) || 1;
  const sectorGap = sectors.length > 1 ? Math.min(0.32, (Math.PI * 0.44) / sectors.length) : 0;
  const availableAngle = Math.PI * 2 - sectorGap * sectors.length;
  const totalInnerBots = localBots.length;

  const placedGroups: PlacedGroup[] = [];
  const edges: GraphEdge[] = [];

  // Assistant tether
  if (placedAssistant) {
    edges.push({
      id: `edge-assistant-${placedAssistant.bot.id}`,
      d: curvedPath(origin, placedAssistant, -0.14),
      kind: "assistant",
      active: placedAssistant.working,
      accent: placedAssistant.working ? placedAssistant.accent : "#d97706",
      botId: placedAssistant.bot.id,
    });
  }

  let cursorAngle = -Math.PI / 2;
  for (const sector of sectors) {
    const span = availableAngle * (sector.weight / totalWeight);
    const midAngle = cursorAngle + span / 2;
    const count = sector.bots.length;

    const sectorPlacedBots: PlacedBot[] = [];

    if (count > 0) {
      const innerPad = count === 1 ? 0 : Math.min(0.14, span * 0.16);
      const usableSpan = Math.max(0.01, span - innerPad * 2);
      const step = count > 1 ? usableSpan / (count - 1) : 0;
      const shouldStagger = totalInnerBots > 7 || (count > 1 && step < 0.36);

      sector.bots.forEach((bot, idx) => {
        const angle = count === 1 ? midAngle : cursorAngle + innerPad + step * idx;
        const radius = shouldStagger
          ? idx % 2 === 0
            ? 178
            : 214
          : sector.kind === "group"
            ? INNER_RING_BASE
            : 188;
        const pos = polar(angle, radius);
        const placed: PlacedBot = {
          bot,
          x: pos.x,
          y: pos.y,
          angle,
          ring: "inner",
          primaryGroupId: sector.group?.id ?? null,
          groupIds: botGroupMap.get(bot.id) ?? [],
          working: isBotWorking(bot),
          accent: botInk(toBotAvatarSource(bot)),
        };
        placedBots.push(placed);
        placedBotById.set(bot.id, placed);
        sectorPlacedBots.push(placed);
      });
    }

    if (sector.kind === "group" && sector.group) {
      const g = sector.group;
      const memberBotIds = groupBotSetMap.get(g.id) ?? new Set<string>();
      const memberFriendIds = groupFriendSetMap.get(g.id) ?? new Set<string>();
      const memberBots: NetworkBotNode[] = [];
      for (const bid of memberBotIds) {
        const found = botById.get(bid);
        if (found) memberBots.push(found);
      }

      const groupAccent =
        sectorPlacedBots[0]?.accent ??
        (memberBots[0] ? botInk(toBotAvatarSource(memberBots[0])) : "#6b7280");

      let nebulaX = 0;
      let nebulaY = 0;
      let nebulaR = 54;
      let badgeX = 0;
      let badgeY = 0;
      let hasNebula = sectorPlacedBots.length > 0;

      if (sectorPlacedBots.length === 0) {
        const p = polar(midAngle, 184);
        nebulaX = p.x;
        nebulaY = p.y;
        badgeX = p.x;
        badgeY = p.y;
      } else if (sectorPlacedBots.length === 1) {
        const b0 = sectorPlacedBots[0]!;
        nebulaX = b0.x;
        nebulaY = b0.y;
        nebulaR = 54;
        // Place group pill cleanly inward (or outward if close to assistant angle)
        const nearAssistant = placedAssistant && angleDiff(midAngle, ASSISTANT_ANGLE) < 0.52;
        const badgePos = polar(midAngle, nearAssistant ? 250 : 132);
        badgeX = badgePos.x;
        badgeY = badgePos.y;
      } else {
        // Compute true cluster center-of-mass
        let sx = 0;
        let sy = 0;
        for (const sb of sectorPlacedBots) {
          sx += sb.x;
          sy += sb.y;
        }
        nebulaX = +(sx / sectorPlacedBots.length).toFixed(2);
        nebulaY = +(sy / sectorPlacedBots.length).toFixed(2);
        let maxD = 0;
        for (const sb of sectorPlacedBots) {
          const d = dist({ x: nebulaX, y: nebulaY }, sb);
          if (d > maxD) maxD = d;
        }
        nebulaR = Math.min(138, Math.max(58, +(maxD + 40).toFixed(1)));

        // Check whether centroid itself has clear breathing room from bots & center/assistant
        const centroidPt = { x: nebulaX, y: nebulaY };
        const minBotClearance = Math.min(...sectorPlacedBots.map((sb) => dist(centroidPt, sb)));
        const originClearance = dist(centroidPt, origin);
        const assistantClearance = placedAssistant ? dist(centroidPt, placedAssistant) : 999;

        if (minBotClearance >= 48 && originClearance >= 78 && assistantClearance >= 60) {
          badgeX = nebulaX;
          badgeY = nebulaY;
        } else {
          // Pull cleanly inward along sector bisector, or outward if assistant occupies inward slot
          const nearAssistant = placedAssistant && angleDiff(midAngle, ASSISTANT_ANGLE) < 0.52;
          const fallbackPos = polar(midAngle, nearAssistant ? 254 : 132);
          badgeX = fallbackPos.x;
          badgeY = fallbackPos.y;
        }
      }

      const placedGroup: PlacedGroup = {
        group: g,
        badgeX,
        badgeY,
        nebulaX,
        nebulaY,
        nebulaR,
        hasNebula,
        accent: groupAccent,
        memberBots,
        memberBotIds,
        memberFriendIds,
      };
      placedGroups.push(placedGroup);

      const groupHasWorkingBot = sectorPlacedBots.some((sb) => sb.working);
      const activeWorkingAccent =
        sectorPlacedBots.find((sb) => sb.working)?.accent ?? groupAccent;

      // Edge: me -> group hub
      edges.push({
        id: `edge-me-group-${g.id}`,
        d: curvedPath(origin, { x: badgeX, y: badgeY }, 0.08),
        kind: "me-group",
        active: groupHasWorkingBot,
        accent: activeWorkingAccent,
        groupId: g.id,
      });

      // Edges: group hub -> each primary local bot in the group
      for (const sb of sectorPlacedBots) {
        edges.push({
          id: `edge-group-${g.id}-bot-${sb.bot.id}`,
          d: curvedPath({ x: badgeX, y: badgeY }, sb, 0.08),
          kind: "group-bot",
          active: sb.working,
          accent: sb.accent,
          botId: sb.bot.id,
          groupId: g.id,
        });
      }
    } else {
      // Ungrouped local bots link directly to me
      for (const sb of sectorPlacedBots) {
        edges.push({
          id: `edge-me-bot-${sb.bot.id}`,
          d: curvedPath(origin, sb, 0.1),
          kind: "me-bot",
          active: sb.working,
          accent: sb.accent,
          botId: sb.bot.id,
        });
      }
    }

    cursorAngle += span + sectorGap;
  }

  // 3. Outer Ring (r = 305..345) — P2P Friends + Shared Remote Bots (+72px outside owner)
  const placedFriends: PlacedFriend[] = [];
  const friendCount = friends.length;
  const friendStartAngle = -Math.PI / 2 + (friendCount > 0 ? Math.PI / Math.max(friendCount, 3) : 0);
  let hasRemoteBots = false;

  friends.forEach((friend, idx) => {
    const angle = friendStartAngle + (Math.PI * 2 * idx) / Math.max(1, friendCount);
    const radius =
      friendCount > 6 ? (idx % 2 === 0 ? 308 : 344) : OUTER_RING_BASE;
    const fPos = polar(angle, radius);
    const ownedRemotes = remoteBotsByFriend.get(friend.id) ?? [];
    if (ownedRemotes.length > 0) hasRemoteBots = true;

    const placedFriend: PlacedFriend = {
      friend,
      x: fPos.x,
      y: fPos.y,
      angle,
      groupIds: friendGroupMap.get(friend.id) ?? [],
      remoteBotIds: ownedRemotes.map((b) => b.id),
    };
    placedFriends.push(placedFriend);

    const anyRemoteWorking = ownedRemotes.some((rb) => isBotWorking(rb));
    const workingRemoteBot = ownedRemotes.find((rb) => isBotWorking(rb));
    const bridgeAccent = workingRemoteBot
      ? botInk(toBotAvatarSource(workingRemoteBot))
      : "#1f9d55";

    // Crisp dashed P2P bridge line from me -> friend
    edges.push({
      id: `edge-me-friend-${friend.id}`,
      d: curvedPath(origin, fPos, idx % 2 === 0 ? 0.11 : -0.11),
      kind: "me-friend",
      active: anyRemoteWorking,
      accent: bridgeAccent,
      friendId: friend.id,
    });

    // Shared remote bots orbiting +72px outside owner friend
    const m = ownedRemotes.length;
    const orbitDist = m >= 4 ? REMOTE_ORBIT_OFFSET + 8 : REMOTE_ORBIT_OFFSET;
    const fanSpread = m > 1 ? Math.min(1.05, 0.48 * (m - 1)) : 0;

    ownedRemotes.forEach((rBot, rIdx) => {
      const rAngle =
        m === 1 ? angle : angle - fanSpread / 2 + (fanSpread * rIdx) / (m - 1);
      const rPos: Point = {
        x: +(fPos.x + Math.cos(rAngle) * orbitDist).toFixed(2),
        y: +(fPos.y + Math.sin(rAngle) * orbitDist).toFixed(2),
      };
      const working = isBotWorking(rBot);
      const accent = botInk(toBotAvatarSource(rBot));
      const placedRemote: PlacedBot = {
        bot: rBot,
        x: rPos.x,
        y: rPos.y,
        angle: rAngle,
        ring: "remote",
        primaryGroupId: botGroupMap.get(rBot.id)?.[0] ?? null,
        groupIds: botGroupMap.get(rBot.id) ?? [],
        working,
        accent,
      };
      placedBots.push(placedRemote);
      placedBotById.set(rBot.id, placedRemote);

      edges.push({
        id: `edge-friend-${friend.id}-bot-${rBot.id}`,
        d: straightPath(fPos, rPos),
        kind: "friend-bot",
        active: working,
        accent,
        botId: rBot.id,
        friendId: friend.id,
      });
    });
  });

  // Cross-group secondary edges (bots or friends belonging to non-primary groups)
  const placedFriendById = new Map(placedFriends.map((pf) => [pf.friend.id, pf]));
  for (const pg of placedGroups) {
    const hubPt = { x: pg.badgeX, y: pg.badgeY };
    for (const bid of pg.memberBotIds) {
      const pb = placedBotById.get(bid);
      if (!pb) continue;
      if (pb.ring === "inner" && pb.primaryGroupId === pg.group.id) continue;
      edges.push({
        id: `edge-cross-${pg.group.id}-bot-${bid}`,
        d: curvedPath(hubPt, pb, 0.14),
        kind: "cross-group",
        active: pb.working,
        accent: pb.accent,
        botId: bid,
        groupId: pg.group.id,
      });
    }
    for (const fid of pg.memberFriendIds) {
      const pf = placedFriendById.get(fid);
      if (!pf) continue;
      edges.push({
        id: `edge-cross-${pg.group.id}-friend-${fid}`,
        d: curvedPath(hubPt, pf, 0.12),
        kind: "cross-group",
        active: false,
        accent: pg.accent,
        friendId: fid,
        groupId: pg.group.id,
      });
    }
  }

  // Compute natural outer bounding radius so auto-fit frames the constellation perfectly
  let maxR = placedAssistant ? ASSISTANT_RADIUS + 68 : 140;
  for (const b of placedBots) {
    const r = Math.hypot(b.x, b.y) + 64;
    if (r > maxR) maxR = r;
  }
  for (const f of placedFriends) {
    const r = Math.hypot(f.x, f.y) + 68;
    if (r > maxR) maxR = r;
  }
  for (const g of placedGroups) {
    const r = Math.hypot(g.badgeX, g.badgeY) + 64;
    if (r > maxR) maxR = r;
  }

  return {
    assistant: placedAssistant,
    bots: placedBots,
    friends: placedFriends,
    groups: placedGroups,
    edges,
    hasRemoteBots,
    boundingRadius: Math.max(190, maxR),
  };
}

export function ContactsNetworkGraph({
  me,
  bots,
  friends,
  groups,
  compact = false,
  onSelectMe,
  onSelectBot,
  onSelectFriend,
  onSelectGroup,
  className,
}: ContactsNetworkGraphProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState<{ w: number; h: number }>({
    w: compact ? 380 : 760,
    h: compact ? 440 : 540,
  });
  const [filter, setFilter] = useState<FilterMode>("all");
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const layout = useMemo(
    () => computeConstellationLayout(bots, friends, groups),
    [bots, friends, groups],
  );

  const computeFitZoom = useCallback(
    (w: number, h: number) => {
      const topSafe = compact ? 52 : 58;
      const usableW = Math.max(220, w - (compact ? 24 : 48));
      const usableH = Math.max(220, h - topSafe - (compact ? 24 : 36));
      const span = layout.boundingRadius * 2;
      const fit = Math.min(usableW / span, usableH / span);
      return Math.max(MIN_ZOOM, Math.min(1.25, +fit.toFixed(3)));
    },
    [layout.boundingRadius, compact],
  );

  // Camera state: (cx, cy) = world coordinates at viewport center
  const [camera, setCamera] = useState<{ cx: number; cy: number; zoom: number }>(() => ({
    cx: 0,
    cy: -8,
    zoom: compact ? 0.62 : 0.92,
  }));
  const userInteractedRef = useRef(false);

  // Observe container size
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        setViewport({ w: rect.width, h: rect.height });
      }
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Auto-fit camera on initial load / resize / async data arrival until user manually pans or zooms
  useEffect(() => {
    if (userInteractedRef.current) return;
    const fit = computeFitZoom(viewport.w, viewport.h);
    setCamera({ cx: 0, cy: compact ? -14 : -10, zoom: fit });
  }, [computeFitZoom, viewport.w, viewport.h, compact]);

  // Reset filter if active group disappears
  useEffect(() => {
    if (filter.startsWith("group:")) {
      const gid = filter.slice(6);
      if (!groups.some((g) => g.id === gid)) {
        setFilter("all");
      }
    }
  }, [filter, groups]);

  const handleResetView = useCallback(() => {
    userInteractedRef.current = false;
    const fit = computeFitZoom(viewport.w, viewport.h);
    setCamera({ cx: 0, cy: compact ? -14 : -10, zoom: fit });
  }, [computeFitZoom, viewport.w, viewport.h, compact]);

  const handleZoomBy = useCallback((factor: number) => {
    userInteractedRef.current = true;
    setCamera((prev) => ({
      ...prev,
      zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, +(prev.zoom * factor).toFixed(3))),
    }));
  }, []);

  // Non-passive wheel zoom centered on pointer
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      userInteractedRef.current = true;
      const rect = el.getBoundingClientRect();
      const ox = e.clientX - rect.left - rect.width / 2;
      const oy = e.clientY - rect.top - rect.height / 2;
      const factor = Math.exp(-e.deltaY * 0.0014);
      setCamera((prev) => {
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prev.zoom * factor));
        if (Math.abs(nextZoom - prev.zoom) < 0.0005) return prev;
        const wx = prev.cx + ox / prev.zoom;
        const wy = prev.cy + oy / prev.zoom;
        return {
          cx: wx - ox / nextZoom,
          cy: wy - oy / nextZoom,
          zoom: nextZoom,
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Pointer drag-to-pan + 2-finger pinch-to-zoom
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const dragStateRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    pinchDist: number | null;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    pinchDist: null,
  });
  const [isPanning, setIsPanning] = useState(false);

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      dragStateRef.current = {
        active: true,
        moved: false,
        startX: e.clientX,
        startY: e.clientY,
        lastX: e.clientX,
        lastY: e.clientY,
        pinchDist: null,
      };
    } else if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const p0 = pts[0]!;
      const p1 = pts[1]!;
      dragStateRef.current.pinchDist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      dragStateRef.current.lastX = (p0.x + p1.x) / 2;
      dragStateRef.current.lastY = (p0.y + p1.y) / 2;
      dragStateRef.current.moved = true;
      userInteractedRef.current = true;
      setIsPanning(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if capture is unavailable
      }
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 2) {
      const pts = Array.from(pointersRef.current.values());
      const p0 = pts[0]!;
      const p1 = pts[1]!;
      const nextDist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
      const midX = (p0.x + p1.x) / 2;
      const midY = (p0.y + p1.y) / 2;
      const prevDist = dragStateRef.current.pinchDist;
      const dx = midX - dragStateRef.current.lastX;
      const dy = midY - dragStateRef.current.lastY;
      dragStateRef.current.pinchDist = nextDist;
      dragStateRef.current.lastX = midX;
      dragStateRef.current.lastY = midY;

      if (prevDist && prevDist > 4) {
        const ratio = nextDist / prevDist;
        userInteractedRef.current = true;
        setCamera((prev) => {
          const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prev.zoom * ratio));
          return {
            cx: prev.cx - dx / nextZoom,
            cy: prev.cy - dy / nextZoom,
            zoom: nextZoom,
          };
        });
      }
      return;
    }

    if (!dragStateRef.current.active) return;
    const dx = e.clientX - dragStateRef.current.lastX;
    const dy = e.clientY - dragStateRef.current.lastY;
    const totalMove = Math.hypot(
      e.clientX - dragStateRef.current.startX,
      e.clientY - dragStateRef.current.startY,
    );
    if (!dragStateRef.current.moved && totalMove > 4) {
      dragStateRef.current.moved = true;
      userInteractedRef.current = true;
      setIsPanning(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if capture is unavailable
      }
    }
    if (dragStateRef.current.moved) {
      dragStateRef.current.lastX = e.clientX;
      dragStateRef.current.lastY = e.clientY;
      setCamera((prev) => ({
        ...prev,
        cx: prev.cx - dx / prev.zoom,
        cy: prev.cy - dy / prev.zoom,
      }));
    }
  };

  const handlePointerUpOrCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    pointersRef.current.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (pointersRef.current.size === 0) {
      dragStateRef.current.active = false;
      dragStateRef.current.pinchDist = null;
      setIsPanning(false);
    } else if (pointersRef.current.size === 1) {
      const rem = Array.from(pointersRef.current.values())[0]!;
      dragStateRef.current.lastX = rem.x;
      dragStateRef.current.lastY = rem.y;
      dragStateRef.current.pinchDist = null;
    }
  };

  // Click guard so a pan gesture doesn't trigger node selection
  const guardClick = (fn?: () => void) => () => {
    if (dragStateRef.current.moved) return;
    fn?.();
  };

  // Highlight / Dim resolution for active filter
  const workingBotCount = useMemo(
    () => layout.bots.filter((b) => b.working).length,
    [layout.bots],
  );

  const filterHighlights = useMemo(() => {
    if (filter === "all") return null;

    const botIds = new Set<string>();
    const friendIds = new Set<string>();
    const groupIds = new Set<string>();

    if (filter === "working") {
      for (const pb of layout.bots) {
        if (pb.working) {
          botIds.add(pb.bot.id);
          if (pb.primaryGroupId) groupIds.add(pb.primaryGroupId);
          if (pb.bot.ownerFriendId) friendIds.add(pb.bot.ownerFriendId);
        }
      }
    } else if (filter.startsWith("group:")) {
      const targetGroupId = filter.slice(6);
      groupIds.add(targetGroupId);
      const pg = layout.groups.find((g) => g.group.id === targetGroupId);
      if (pg) {
        for (const bid of pg.memberBotIds) {
          botIds.add(bid);
          const placed = layout.bots.find((b) => b.bot.id === bid);
          if (placed?.bot.ownerFriendId) friendIds.add(placed.bot.ownerFriendId);
        }
        for (const fid of pg.memberFriendIds) {
          friendIds.add(fid);
        }
      }
    }

    return { botIds, friendIds, groupIds };
  }, [filter, layout]);

  const activeGroupFilterId = filter.startsWith("group:") ? filter.slice(6) : null;

  const isBotHighlighted = (botId: string) =>
    !filterHighlights || filterHighlights.botIds.has(botId);
  const isFriendHighlighted = (friendId: string) =>
    !filterHighlights || filterHighlights.friendIds.has(friendId);
  const isGroupHighlighted = (groupId: string) =>
    !filterHighlights || filterHighlights.groupIds.has(groupId);

  const isEdgeHighlighted = (edge: GraphEdge): boolean => {
    if (!filterHighlights) {
      // Only show cross-group edges when that group is actively filtered or hovered
      if (edge.kind === "cross-group") {
        return hoveredId === `group:${edge.groupId}` || hoveredId === `bot:${edge.botId}`;
      }
      return true;
    }
    if (edge.kind === "assistant") {
      return edge.botId ? filterHighlights.botIds.has(edge.botId) : false;
    }
    if (edge.kind === "me-group") {
      return edge.groupId ? filterHighlights.groupIds.has(edge.groupId) : false;
    }
    if (edge.kind === "group-bot") {
      return Boolean(
        edge.groupId &&
          edge.botId &&
          filterHighlights.groupIds.has(edge.groupId) &&
          filterHighlights.botIds.has(edge.botId),
      );
    }
    if (edge.kind === "me-bot") {
      return edge.botId ? filterHighlights.botIds.has(edge.botId) : false;
    }
    if (edge.kind === "me-friend") {
      return edge.friendId ? filterHighlights.friendIds.has(edge.friendId) : false;
    }
    if (edge.kind === "friend-bot") {
      return Boolean(edge.botId && filterHighlights.botIds.has(edge.botId));
    }
    if (edge.kind === "cross-group") {
      return Boolean(
        activeGroupFilterId && edge.groupId === activeGroupFilterId,
      );
    }
    return false;
  };

  // Compute SVG viewBox from camera & container viewport
  const vw = viewport.w / camera.zoom;
  const vh = viewport.h / camera.zoom;
  const vx = camera.cx - vw / 2;
  const vy = camera.cy - vh / 2;

  // Node visual sizes in world units
  const meSize = compact ? 50 : 56;
  const assistantSize = compact ? 42 : 46;
  const localBotSize = compact ? 40 : 44;
  const remoteBotSize = compact ? 34 : 38;
  const friendSize = compact ? 40 : 44;

  const pillSurfaceStyle: CSSProperties = {
    background: "color-mix(in srgb, var(--bg-elevated, var(--m-bg, #ffffff)) 88%, transparent)",
    border: "1px solid var(--edge-hairline, rgba(13,13,13,0.09))",
    boxShadow: "var(--shadow-float, 0 4px 16px rgba(13,13,13,0.08))",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
  };

  const renderNodeLabel = (
    name: string,
    opts?: {
      tag?: string;
      subtitle?: string;
      highlight?: boolean;
      working?: boolean;
      online?: boolean;
      accent?: string;
    },
  ) => (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 2,
        marginTop: 4,
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
          maxWidth: 112,
          padding: "2px 7px",
          borderRadius: 999,
          background:
            "color-mix(in srgb, var(--bg-elevated, var(--m-bg, #ffffff)) 92%, transparent)",
          border: opts?.highlight
            ? `1px solid ${opts.accent || "var(--edge-strong, rgba(13,13,13,0.18))"}`
            : "0.75px solid var(--edge-hairline, rgba(13,13,13,0.08))",
          boxShadow: "var(--shadow-xs, 0 1px 2px rgba(13,13,13,0.05))",
          fontSize: 10.5,
          fontWeight: 600,
          lineHeight: 1.25,
          color: "var(--ink-primary, var(--m-ink-1, #0d0d0d))",
          whiteSpace: "nowrap",
        }}
      >
        {opts?.working ? (
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: "50%",
              background: opts.accent || "var(--status-online, #1f9d55)",
              flexShrink: 0,
            }}
          />
        ) : opts?.online ? (
          <span
            style={{
              width: 5.5,
              height: 5.5,
              borderRadius: "50%",
              background: "var(--status-online, #1f9d55)",
              flexShrink: 0,
            }}
          />
        ) : null}
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {name}
        </span>
        {opts?.tag ? (
          <span
            style={{
              fontSize: 9,
              fontWeight: 550,
              color: "var(--ink-tertiary, var(--m-ink-3, #6b6b6b))",
              flexShrink: 0,
            }}
          >
            {opts.tag}
          </span>
        ) : null}
      </div>
      {opts?.subtitle ? (
        <span
          style={{
            maxWidth: 118,
            padding: "1px 6px",
            borderRadius: 999,
            background: "var(--bg-subtle, var(--m-subtle, #f0f0f0))",
            color: "var(--ink-tertiary, var(--m-ink-3, #6b6b6b))",
            fontSize: 9,
            fontWeight: 500,
            lineHeight: 1.3,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {opts.subtitle}
        </span>
      ) : null}
    </div>
  );

  return (
    <div
      ref={containerRef}
      className={cn("tp-contacts-network-graph", className)}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        minHeight: compact ? 360 : 440,
        overflow: "hidden",
        borderRadius: compact ? 16 : 20,
        background:
          "radial-gradient(circle at 50% 48%, var(--bg-canvas, var(--m-bg, #ffffff)) 0%, var(--bg-panel, var(--m-surface, #f7f7f7)) 100%)",
        border: "1px solid var(--edge-hairline, rgba(13,13,13,0.07))",
        userSelect: "none",
        touchAction: "none",
        fontFamily: "var(--font-sans)",
      }}
    >
      {/* Top Filter Bar */}
      <div
        style={{
          position: "absolute",
          top: compact ? 10 : 12,
          left: compact ? 10 : 14,
          right: compact ? 10 : 14,
          zIndex: 10,
          display: "flex",
          justifyContent: "center",
          pointerEvents: "none",
        }}
      >
        <div
          role="tablist"
          aria-label="星图筛选"
          style={{
            ...pillSurfaceStyle,
            pointerEvents: "auto",
            display: "inline-flex",
            alignItems: "center",
            gap: 3,
            padding: 4,
            borderRadius: 999,
            maxWidth: "100%",
            overflowX: "auto",
            scrollbarWidth: "none",
          }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={filter === "all"}
            onClick={() => setFilter("all")}
            style={{
              height: compact ? 26 : 28,
              padding: compact ? "0 10px" : "0 12px",
              borderRadius: 999,
              border: 0,
              cursor: "pointer",
              whiteSpace: "nowrap",
              fontSize: compact ? 11.5 : 12,
              fontWeight: filter === "all" ? 600 : 500,
              background:
                filter === "all"
                  ? "var(--ink-primary, var(--m-ink-1, #0d0d0d))"
                  : "transparent",
              color:
                filter === "all"
                  ? "var(--bg-canvas, var(--m-bg, #ffffff))"
                  : "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
              transition: "all 0.16s ease",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
            }}
          >
            <span>全部</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={filter === "working"}
            onClick={() => setFilter(filter === "working" ? "all" : "working")}
            style={{
              height: compact ? 26 : 28,
              padding: compact ? "0 10px" : "0 12px",
              borderRadius: 999,
              border: 0,
              cursor: "pointer",
              whiteSpace: "nowrap",
              fontSize: compact ? 11.5 : 12,
              fontWeight: filter === "working" ? 600 : 500,
              background:
                filter === "working"
                  ? "var(--ink-primary, var(--m-ink-1, #0d0d0d))"
                  : "transparent",
              color:
                filter === "working"
                  ? "var(--bg-canvas, var(--m-bg, #ffffff))"
                  : "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
              transition: "all 0.16s ease",
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background:
                  workingBotCount > 0
                    ? "var(--status-online, #1f9d55)"
                    : "var(--ink-muted, #9a9a9a)",
                boxShadow:
                  workingBotCount > 0
                    ? "0 0 0 2px color-mix(in srgb, var(--status-online, #1f9d55) 26%, transparent)"
                    : "none",
              }}
            />
            <span>工作中</span>
            <span
              className="tp-tabular"
              style={{
                fontSize: 10.5,
                fontWeight: 600,
                padding: "0 5px",
                minWidth: 16,
                height: 16,
                borderRadius: 999,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                background:
                  filter === "working"
                    ? "rgba(255,255,255,0.2)"
                    : workingBotCount > 0
                      ? "color-mix(in srgb, var(--status-online, #1f9d55) 14%, transparent)"
                      : "var(--bg-subtle, var(--m-subtle, #f0f0f0))",
                color:
                  filter === "working"
                    ? "var(--bg-canvas, var(--m-bg, #ffffff))"
                    : workingBotCount > 0
                      ? "var(--status-online, #1f9d55)"
                      : "var(--ink-muted, #9a9a9a)",
              }}
            >
              {workingBotCount}
            </span>
          </button>

          {groups.length > 0 ? (
            <span
              aria-hidden
              style={{
                width: 1,
                height: 14,
                background: "var(--edge-hairline, rgba(13,13,13,0.1))",
                margin: "0 2px",
                flexShrink: 0,
              }}
            />
          ) : null}

          {groups.map((g) => {
            const key: FilterMode = `group:${g.id}`;
            const active = filter === key;
            return (
              <button
                key={g.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(active ? "all" : key)}
                style={{
                  height: compact ? 26 : 28,
                  padding: compact ? "0 10px" : "0 12px",
                  borderRadius: 999,
                  border: 0,
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  fontSize: compact ? 11.5 : 12,
                  fontWeight: active ? 600 : 500,
                  background: active
                    ? "var(--ink-primary, var(--m-ink-1, #0d0d0d))"
                    : "transparent",
                  color: active
                    ? "var(--bg-canvas, var(--m-bg, #ffffff))"
                    : "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
                  transition: "all 0.16s ease",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                }}
              >
                <span>{g.name}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Subtle Bottom-Left Summary Pill (Desktop only) */}
      {!compact ? (
        <div
          style={{
            position: "absolute",
            left: 14,
            bottom: 14,
            zIndex: 10,
            pointerEvents: "none",
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            padding: "5px 10px",
            borderRadius: 999,
            fontSize: 11,
            color: "var(--ink-tertiary, var(--m-ink-3, #6b6b6b))",
            ...pillSurfaceStyle,
          }}
        >
          <span>{bots.length} 个 Bot</span>
          <span style={{ opacity: 0.35 }}>·</span>
          <span>{groups.length} 个群组</span>
          <span style={{ opacity: 0.35 }}>·</span>
          <span>{friends.length} 位好友</span>
        </div>
      ) : null}

      {/* Bottom-Right Pan/Zoom Floating Controls */}
      <div
        style={{
          position: "absolute",
          right: compact ? 10 : 14,
          bottom: compact ? 10 : 14,
          zIndex: 10,
          display: "inline-flex",
          alignItems: "center",
          gap: 2,
          padding: 3,
          borderRadius: 12,
          ...pillSurfaceStyle,
        }}
      >
        <button
          type="button"
          aria-label="放大"
          title="放大"
          onClick={() => handleZoomBy(1.22)}
          style={{
            width: compact ? 32 : 28,
            height: compact ? 32 : 28,
            borderRadius: 9,
            border: 0,
            background: "transparent",
            color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
        >
          <Plus size={14} />
        </button>
        <button
          type="button"
          aria-label="缩小"
          title="缩小"
          onClick={() => handleZoomBy(1 / 1.22)}
          style={{
            width: compact ? 32 : 28,
            height: compact ? 32 : 28,
            borderRadius: 9,
            border: 0,
            background: "transparent",
            color: "var(--ink-secondary, var(--m-ink-2, #3d3d3d))",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            cursor: "pointer",
          }}
        >
          <Minus size={14} />
        </button>
        <span
          aria-hidden
          style={{
            width: 1,
            height: 16,
            background: "var(--edge-hairline, rgba(13,13,13,0.1))",
            margin: "0 2px",
          }}
        />
        <button
          type="button"
          aria-label="居中"
          title="居中视图"
          onClick={handleResetView}
          style={{
            height: compact ? 32 : 28,
            padding: compact ? "0 10px" : "0 9px",
            borderRadius: 9,
            border: 0,
            background: "transparent",
            color: "var(--ink-primary, var(--m-ink-1, #0d0d0d))",
            fontSize: 11.5,
            fontWeight: 550,
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          <LocateFixed size={13} />
          <span>居中</span>
        </button>
      </div>

      {/* Interactive 2D SVG Constellation Canvas */}
      <svg
        width="100%"
        height="100%"
        viewBox={`${vx.toFixed(2)} ${vy.toFixed(2)} ${vw.toFixed(2)} ${vh.toFixed(2)}`}
        preserveAspectRatio="xMidYMid meet"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        onDoubleClick={(e) => {
          if (e.target === e.currentTarget) handleResetView();
        }}
        style={{
          display: "block",
          width: "100%",
          height: "100%",
          cursor: isPanning ? "grabbing" : "grab",
        }}
      >
        <defs>
          <radialGradient id={`me-aura-${uid}`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="var(--ink-primary, #0d0d0d)" stopOpacity="0.09" />
            <stop offset="68%" stopColor="var(--ink-primary, #0d0d0d)" stopOpacity="0.03" />
            <stop offset="100%" stopColor="var(--ink-primary, #0d0d0d)" stopOpacity="0" />
          </radialGradient>
          <filter id={`pulse-glow-${uid}`} x="-80%" y="-80%" width="260%" height="260%">
            <feGaussianBlur stdDeviation="2.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Layer 1: Architectural Orbital Guide Rings */}
        <g aria-hidden="true" style={{ pointerEvents: "none" }}>
          <circle
            cx={0}
            cy={0}
            r={ASSISTANT_RADIUS}
            fill="none"
            stroke="var(--edge-hairline, rgba(13,13,13,0.07))"
            strokeWidth={1}
            strokeDasharray="2 4"
            opacity={0.9}
          />
          <circle
            cx={0}
            cy={0}
            r={INNER_RING_BASE}
            fill="none"
            stroke="var(--edge-hairline, rgba(13,13,13,0.075))"
            strokeWidth={1}
            opacity={0.95}
          />
          {layout.friends.length > 0 ? (
            <circle
              cx={0}
              cy={0}
              r={OUTER_RING_BASE}
              fill="none"
              stroke="var(--edge-hairline, rgba(13,13,13,0.08))"
              strokeWidth={1}
              strokeDasharray="4 6"
              opacity={0.9}
            />
          ) : null}
          {layout.hasRemoteBots ? (
            <circle
              cx={0}
              cy={0}
              r={OUTER_RING_BASE + REMOTE_ORBIT_OFFSET}
              fill="none"
              stroke="var(--edge-hairline, rgba(13,13,13,0.05))"
              strokeWidth={0.85}
              strokeDasharray="2 7"
              opacity={0.75}
            />
          ) : null}

          {/* Subtle orbital ring captions */}
          <text
            x={0}
            y={INNER_RING_BASE + 15}
            textAnchor="middle"
            fill="var(--ink-muted, #9a9a9a)"
            fontSize={9.5}
            fontWeight={500}
            letterSpacing="0.06em"
            opacity={0.55}
          >
            本地团队
          </text>
          {layout.friends.length > 0 ? (
            <text
              x={0}
              y={OUTER_RING_BASE + 16}
              textAnchor="middle"
              fill="var(--ink-muted, #9a9a9a)"
              fontSize={9.5}
              fontWeight={500}
              letterSpacing="0.06em"
              opacity={0.5}
            >
              好友网络 · P2P
            </text>
          ) : null}
        </g>

        {/* Layer 2: Translucent Group Nebula Cluster Rings */}
        <g>
          {layout.groups.map((pg) => {
            if (!pg.hasNebula) return null;
            const highlighted = isGroupHighlighted(pg.group.id);
            const isHovered = hoveredId === `group:${pg.group.id}`;
            const isSelectedFilter = activeGroupFilterId === pg.group.id;
            return (
              <g
                key={`nebula-${pg.group.id}`}
                style={{
                  opacity: highlighted ? 1 : 0.22,
                  transition: "opacity 220ms ease",
                  pointerEvents: "none",
                }}
              >
                <circle
                  cx={pg.nebulaX}
                  cy={pg.nebulaY}
                  r={pg.nebulaR}
                  fill={pg.accent}
                  fillOpacity={isSelectedFilter || isHovered ? 0.1 : 0.055}
                  stroke={pg.accent}
                  strokeOpacity={isSelectedFilter || isHovered ? 0.36 : 0.18}
                  strokeWidth={isSelectedFilter ? 1.5 : 1}
                  strokeDasharray="4 4"
                  style={{ transition: "fill-opacity 200ms ease, stroke-opacity 200ms ease" }}
                />
              </g>
            );
          })}
        </g>

        {/* Layer 3: Constellation Links & Animated Flowing Pulse Dots */}
        <g style={{ pointerEvents: "none" }}>
          {layout.edges.map((edge) => {
            const pathId = `cng-edge-${uid}-${edge.id}`;
            const highlighted = isEdgeHighlighted(edge);
            if (edge.kind === "cross-group" && !highlighted) {
              return null;
            }
            const isAssistant = edge.kind === "assistant";
            const isDashedBridge =
              edge.kind === "me-friend" ||
              edge.kind === "friend-bot" ||
              edge.kind === "cross-group";
            const strokeColor = edge.active
              ? edge.accent
              : isAssistant
                ? "rgba(217, 119, 6, 0.52)"
                : edge.kind === "cross-group"
                  ? edge.accent
                  : "var(--edge-strong, rgba(13,13,13,0.16))";
            const strokeWidth = edge.active
              ? 2
              : isAssistant
                ? 2
                : edge.kind === "me-group" || edge.kind === "group-bot"
                  ? 1.35
                  : 1.25;
            const dashArray =
              edge.kind === "me-friend"
                ? "5 5"
                : edge.kind === "friend-bot"
                  ? "3 3"
                  : edge.kind === "cross-group"
                    ? "4 4"
                    : undefined;

            return (
              <g
                key={edge.id}
                style={{
                  opacity: highlighted ? 1 : 0.22,
                  transition: "opacity 220ms ease",
                }}
              >
                <path
                  id={pathId}
                  d={edge.d}
                  fill="none"
                  stroke={strokeColor}
                  strokeWidth={strokeWidth}
                  strokeDasharray={dashArray}
                  strokeLinecap="round"
                  strokeOpacity={
                    edge.active ? 0.72 : isAssistant ? 0.85 : isDashedBridge ? 0.65 : 0.72
                  }
                />
                {edge.active && highlighted ? (
                  <>
                    <circle
                      r={6.5}
                      fill={edge.accent}
                      opacity={0.22}
                      filter={`url(#pulse-glow-${uid})`}
                    >
                      <animateMotion dur="1.75s" repeatCount="indefinite" rotate="auto">
                        <mpath href={`#${pathId}`} />
                      </animateMotion>
                    </circle>
                    <circle r={3.2} fill={edge.accent}>
                      <animateMotion dur="1.75s" repeatCount="indefinite" rotate="auto">
                        <mpath href={`#${pathId}`} />
                      </animateMotion>
                    </circle>
                    <circle r={2.2} fill={edge.accent} opacity={0.68}>
                      <animateMotion
                        dur="1.75s"
                        begin="0.875s"
                        repeatCount="indefinite"
                        rotate="auto"
                      >
                        <mpath href={`#${pathId}`} />
                      </animateMotion>
                    </circle>
                  </>
                ) : null}
              </g>
            );
          })}
        </g>

        {/* Layer 4: Center "Me" Node (0, 0) */}
        <g>
          {/* Subtle soft aura behind Me */}
          <circle cx={0} cy={0} r={meSize * 0.92} fill={`url(#me-aura-${uid})`} />
          <circle
            cx={0}
            cy={0}
            r={meSize * 0.62}
            fill="none"
            stroke="var(--edge-strong, rgba(13,13,13,0.12))"
            strokeWidth={1}
          />
          <foreignObject
            x={-68}
            y={-(meSize / 2 + 12)}
            width={136}
            height={meSize + 44}
            style={{ overflow: "visible" }}
          >
            <div
              {...({ xmlns: "http://www.w3.org/1999/xhtml" } as Record<string, string>)}
              style={{
                width: "100%",
                height: "100%",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "flex-start",
                paddingTop: 12,
              }}
            >
              <button
                type="button"
                aria-label={me.name || "我"}
                onClick={guardClick(onSelectMe)}
                onMouseEnter={() => setHoveredId("me")}
                onMouseLeave={() => setHoveredId((prev) => (prev === "me" ? null : prev))}
                style={{
                  border: 0,
                  padding: 3,
                  borderRadius: "34%",
                  background: "var(--bg-elevated, var(--m-bg, #ffffff))",
                  boxShadow:
                    hoveredId === "me"
                      ? "0 0 0 2px var(--ink-primary, #0d0d0d), var(--shadow-float, 0 8px 24px rgba(13,13,13,0.12))"
                      : "0 0 0 1px var(--edge-strong, rgba(13,13,13,0.12)), var(--shadow-float, 0 6px 18px rgba(13,13,13,0.08))",
                  cursor: onSelectMe ? "pointer" : "default",
                  transition: "transform 160ms ease, box-shadow 160ms ease",
                  transform: hoveredId === "me" ? "scale(1.05)" : "scale(1)",
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <PersonAvatar name={me.name || "我"} avatarUrl={me.avatarUrl} size={meSize} />
              </button>
              {renderNodeLabel(me.name || "我", {
                highlight: hoveredId === "me",
              })}
            </div>
          </foreignObject>
        </g>

        {/* Layer 5: Clickable Group Cluster Pills */}
        <g>
          {layout.groups.map((pg) => {
            const highlighted = isGroupHighlighted(pg.group.id);
            const isHovered = hoveredId === `group:${pg.group.id}`;
            const isActiveFilter = activeGroupFilterId === pg.group.id;
            const totalMembers = pg.memberBotIds.size + pg.memberFriendIds.size;
            return (
              <g
                key={`group-pill-${pg.group.id}`}
                style={{
                  opacity: highlighted ? 1 : 0.22,
                  transition: "opacity 220ms ease",
                }}
              >
                <foreignObject
                  x={pg.badgeX - 78}
                  y={pg.badgeY - 18}
                  width={156}
                  height={36}
                  style={{ overflow: "visible" }}
                >
                  <div
                    {...({ xmlns: "http://www.w3.org/1999/xhtml" } as Record<string, string>)}
                    style={{
                      width: "100%",
                      height: "100%",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    <button
                      type="button"
                      aria-label={`群组 ${pg.group.name}`}
                      onClick={guardClick(() => onSelectGroup?.(pg.group.id))}
                      onMouseEnter={() => setHoveredId(`group:${pg.group.id}`)}
                      onMouseLeave={() =>
                        setHoveredId((prev) =>
                          prev === `group:${pg.group.id}` ? null : prev,
                        )
                      }
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 5,
                        maxWidth: 148,
                        height: 28,
                        padding: "0 9px 0 5px",
                        borderRadius: 999,
                        cursor: onSelectGroup ? "pointer" : "default",
                        background:
                          "color-mix(in srgb, var(--bg-elevated, var(--m-bg, #ffffff)) 94%, transparent)",
                        border:
                          isHovered || isActiveFilter
                            ? `1.25px solid ${pg.accent}`
                            : "1px solid var(--edge-strong, rgba(13,13,13,0.12))",
                        boxShadow: "var(--shadow-float, 0 4px 14px rgba(13,13,13,0.08))",
                        color: "var(--ink-primary, var(--m-ink-1, #0d0d0d))",
                        fontSize: 11,
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                        transform: isHovered ? "scale(1.05)" : "scale(1)",
                        transition: "transform 160ms ease, border-color 160ms ease",
                      }}
                    >
                      <GroupAvatar
                        members={pg.memberBots.map(toBotAvatarSource)}
                        size={18}
                      />
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {pg.group.name}
                      </span>
                      {totalMembers > 0 ? (
                        <span
                          className="tp-tabular"
                          style={{
                            fontSize: 9.5,
                            fontWeight: 550,
                            color: "var(--ink-muted, var(--m-ink-3, #9a9a9a))",
                            flexShrink: 0,
                          }}
                        >
                          {totalMembers}
                        </span>
                      ) : null}
                    </button>
                  </div>
                </foreignObject>
              </g>
            );
          })}
        </g>

        {/* Layer 6: P2P Friend Nodes (Outer Ring) */}
        <g>
          {layout.friends.map((pf) => {
            const highlighted = isFriendHighlighted(pf.friend.id);
            const isHovered = hoveredId === `friend:${pf.friend.id}`;
            return (
              <g
                key={`friend-${pf.friend.id}`}
                style={{
                  opacity: highlighted ? 1 : 0.22,
                  transition: "opacity 220ms ease",
                }}
              >
                <foreignObject
                  x={pf.x - 66}
                  y={pf.y - (friendSize / 2 + 10)}
                  width={132}
                  height={friendSize + 44}
                  style={{ overflow: "visible" }}
                >
                  <div
                    {...({ xmlns: "http://www.w3.org/1999/xhtml" } as Record<string, string>)}
                    style={{
                      width: "100%",
                      height: "100%",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "flex-start",
                      paddingTop: 10,
                    }}
                  >
                    <button
                      type="button"
                      aria-label={`好友 ${pf.friend.name}`}
                      onClick={guardClick(() => onSelectFriend?.(pf.friend.id))}
                      onMouseEnter={() => setHoveredId(`friend:${pf.friend.id}`)}
                      onMouseLeave={() =>
                        setHoveredId((prev) =>
                          prev === `friend:${pf.friend.id}` ? null : prev,
                        )
                      }
                      style={{
                        border: 0,
                        padding: 2.5,
                        borderRadius: "34%",
                        background: "var(--bg-elevated, var(--m-bg, #ffffff))",
                        boxShadow: isHovered
                          ? "0 0 0 2px var(--ink-primary, #0d0d0d), var(--shadow-float, 0 8px 20px rgba(13,13,13,0.12))"
                          : pf.friend.online
                            ? "0 0 0 1.25px color-mix(in srgb, var(--status-online, #1f9d55) 45%, transparent), var(--shadow-xs, 0 1px 3px rgba(13,13,13,0.06))"
                            : "0 0 0 1px var(--edge-hairline, rgba(13,13,13,0.1)), var(--shadow-xs, 0 1px 3px rgba(13,13,13,0.05))",
                        cursor: onSelectFriend ? "pointer" : "default",
                        transform: isHovered ? "scale(1.06)" : "scale(1)",
                        transition: "transform 160ms ease, box-shadow 160ms ease",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <PersonAvatar
                        name={pf.friend.name}
                        avatarUrl={pf.friend.avatarUrl}
                        size={friendSize}
                        online={pf.friend.online}
                      />
                    </button>
                    {renderNodeLabel(pf.friend.name, {
                      online: pf.friend.online,
                      highlight: isHovered,
                    })}
                  </div>
                </foreignObject>
              </g>
            );
          })}
        </g>

        {/* Layer 7: Bot Nodes (Assistant, Local Team Bots, Shared Remote Bots) */}
        <g>
          {layout.bots.map((pb) => {
            const highlighted = isBotHighlighted(pb.bot.id);
            const isHovered = hoveredId === `bot:${pb.bot.id}`;
            const size =
              pb.ring === "assistant"
                ? assistantSize
                : pb.ring === "remote"
                  ? remoteBotSize
                  : localBotSize;
            const padTop = 16; // generous room for hats/crowns/hover bounce
            const subtitle =
              isHovered && (pb.bot.role || pb.bot.modelLabel)
                ? pb.bot.role || pb.bot.modelLabel
                : undefined;

            return (
              <g
                key={`bot-${pb.bot.id}`}
                style={{
                  opacity: highlighted ? 1 : 0.22,
                  transition: "opacity 220ms ease",
                }}
              >
                {/* Live pulsing SVG halo for busy/working bots */}
                {pb.working ? (
                  <g style={{ pointerEvents: "none" }}>
                    <circle
                      cx={pb.x}
                      cy={pb.y}
                      r={size * 0.62}
                      fill="none"
                      stroke={pb.accent}
                      strokeWidth={1.6}
                      opacity={0.45}
                    >
                      <animate
                        attributeName="r"
                        values={`${(size * 0.56).toFixed(1)};${(size * 0.86).toFixed(1)}`}
                        dur="1.8s"
                        repeatCount="indefinite"
                      />
                      <animate
                        attributeName="opacity"
                        values="0.55;0"
                        dur="1.8s"
                        repeatCount="indefinite"
                      />
                    </circle>
                  </g>
                ) : null}

                <foreignObject
                  x={pb.x - 68}
                  y={pb.y - (size / 2 + padTop)}
                  width={136}
                  height={size + padTop + 48}
                  style={{ overflow: "visible" }}
                >
                  <div
                    {...({ xmlns: "http://www.w3.org/1999/xhtml" } as Record<string, string>)}
                    style={{
                      width: "100%",
                      height: "100%",
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      justifyContent: "flex-start",
                      paddingTop: padTop,
                    }}
                  >
                    <button
                      type="button"
                      aria-label={pb.bot.name}
                      onClick={guardClick(() => onSelectBot?.(pb.bot.id))}
                      onMouseEnter={() => setHoveredId(`bot:${pb.bot.id}`)}
                      onMouseLeave={() =>
                        setHoveredId((prev) =>
                          prev === `bot:${pb.bot.id}` ? null : prev,
                        )
                      }
                      style={{
                        border: 0,
                        padding: 0,
                        background: "transparent",
                        cursor: onSelectBot ? "pointer" : "default",
                        transform: isHovered ? "scale(1.08)" : "scale(1)",
                        transition: "transform 160ms ease",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        overflow: "visible",
                      }}
                    >
                      <BotAvatar
                        bot={toBotAvatarSource(pb.bot)}
                        size={size}
                        state={pb.working ? "working" : "idle"}
                        playing={true}
                        title={null}
                      />
                    </button>
                    {renderNodeLabel(pb.bot.name, {
                      tag:
                        pb.ring === "assistant"
                          ? "助手"
                          : pb.ring === "remote"
                            ? "共享"
                            : undefined,
                      subtitle,
                      working: pb.working,
                      highlight: isHovered || pb.working,
                      accent: pb.accent,
                    })}
                  </div>
                </foreignObject>
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
