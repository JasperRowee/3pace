import type {
  ActionCardPayload,
  BotCallPolicy,
  ChatAttachment,
  DefaultResponderMode,
  FileContextCapsule,
  LocalFileNode,
  ProjectContentPolicy,
  SheetTab,
} from "@3pace/shared";

export interface MobileApiClient {
  baseUrl: string;
  sendMessage: (
    threadId: string,
    text: string,
    contextCapsule?: FileContextCapsule | null,
    attachments?: ChatAttachment[],
  ) => Promise<boolean>;
  stopThread: (threadId: string, botId?: string) => Promise<boolean>;
  uploadAttachment: (file: File) => Promise<ChatAttachment | null>;
  lookupP2pProfile: (irohNodeId: string) => Promise<{ name?: string; avatarUrl?: string | null; online?: boolean } | null>;
  updateMe: (patch: { name?: string; avatarUrl?: string | null }) => Promise<boolean>;
  updateThreadFlags: (
    threadId: string,
    patch: { hidden?: boolean; pinned?: boolean; markRead?: boolean },
  ) => Promise<boolean>;
  resolveActionCard: (
    cardId: string,
    resolution: Exclude<ActionCardPayload["status"], "pending">,
  ) => Promise<boolean>;
  installSkill: (skillId: string) => Promise<boolean>;
  revertReviewDiff: (diffId: string, decision?: "reverted" | "accepted") => Promise<boolean>;
  updateGroupMembers: (
    groupId: string,
    patch: {
      memberFriendIds?: string[];
      memberBotIds?: string[];
      defaultResponder?: DefaultResponderMode;
    },
  ) => Promise<boolean>;
  updateProject: (
    projectId: string,
    patch: { sharedMarkdown?: string; contentPolicy?: ProjectContentPolicy },
  ) => Promise<boolean>;
  updateBotPolicy: (botId: string, callPolicy: BotCallPolicy) => Promise<boolean>;
  addFriend: (payload: { name: string; irohNodeId: string; note?: string }) => Promise<boolean>;
  updateDoc: (
    docId: string,
    patch: { content?: string; sheets?: SheetTab[]; title?: string },
  ) => Promise<boolean>;
  runRoutine: (routineId: string) => Promise<boolean>;
  toggleRoutine: (routineId: string, enabled: boolean) => Promise<boolean>;
  markMiniAppSignedIn: (appId: string, sessionSignedIn: boolean) => Promise<boolean>;
  fetchMountedTree: (folderId: string) => Promise<LocalFileNode[]>;
  fetchLocalFileContent: (filePath: string, folderId?: string) => Promise<string | null>;
}

async function requestJson<T = unknown>(
  url: string,
  init?: RequestInit,
): Promise<{ ok: boolean; data: T | null }> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) return { ok: false, data: null };
    const text = await res.text();
    if (!text) return { ok: true, data: null };
    return { ok: true, data: JSON.parse(text) as T };
  } catch {
    return { ok: false, data: null };
  }
}

export function createMobileApi(
  apiBase = "http://127.0.0.1:19300",
  onRefresh?: () => Promise<void>,
): MobileApiClient {
  const base = apiBase.replace(/\/+$/, "");

  const refresh = async () => {
    if (onRefresh) {
      try {
        await onRefresh();
      } catch {
        // Ignore transient refresh errors
      }
    }
  };

  return {
    baseUrl: base,

    async sendMessage(threadId, text, contextCapsule, attachments) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}/messages`, {
        method: "POST",
        body: JSON.stringify({
          text,
          contextCapsule: contextCapsule ?? null,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
        }),
      });
      await refresh();
      return res.ok;
    },

    async stopThread(threadId, botId) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}/stop`, {
        method: "POST",
        body: JSON.stringify(botId ? { botId } : {}),
      });
      await refresh();
      return res.ok;
    },

    async uploadAttachment(file) {
      const dataBase64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      }).catch(() => "");
      if (!dataBase64) return null;
      const res = await requestJson<{ ok?: boolean; attachment?: ChatAttachment }>(`${base}/api/attachments`, {
        method: "POST",
        body: JSON.stringify({
          name: file.name,
          mimeType: file.type || "application/octet-stream",
          dataBase64,
        }),
      });
      return res.ok && res.data?.attachment ? res.data.attachment : null;
    },

    async lookupP2pProfile(irohNodeId) {
      const res = await requestJson<{
        ok?: boolean;
        profile?: { name?: string; avatarUrl?: string | null };
        name?: string;
        avatarUrl?: string | null;
        online?: boolean;
      }>(`${base}/api/p2p/profile/lookup`, {
        method: "POST",
        body: JSON.stringify({ irohNodeId }),
      });
      if (!res.ok || !res.data) return null;
      const p = res.data.profile ?? res.data;
      return { name: p.name, avatarUrl: p.avatarUrl ?? null, online: res.data.online };
    },

    async updateMe(patch) {
      const res = await requestJson(`${base}/api/me`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async updateThreadFlags(threadId, patch) {
      const res = await requestJson(`${base}/api/threads/${encodeURIComponent(threadId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async resolveActionCard(cardId, resolution) {
      const res = await requestJson(
        `${base}/api/action-cards/${encodeURIComponent(cardId)}/resolve`,
        {
          method: "POST",
          body: JSON.stringify({ resolution, decision: resolution, status: resolution }),
        },
      );
      await refresh();
      return res.ok;
    },

    async installSkill(skillId) {
      const res = await requestJson(`${base}/api/skills/${encodeURIComponent(skillId)}/install`, {
        method: "POST",
        body: JSON.stringify({ installed: true }),
      });
      await refresh();
      return res.ok;
    },

    async revertReviewDiff(diffId, decision = "reverted") {
      const action = decision === "reverted" ? "revert" : "accept";
      const res = await requestJson(`${base}/api/reviews/${encodeURIComponent(diffId)}/resolve`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      await refresh();
      return res.ok;
    },

    async updateGroupMembers(groupId, patch) {
      const res = await requestJson(`${base}/api/groups/${encodeURIComponent(groupId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async updateProject(projectId, patch) {
      const res = await requestJson(`${base}/api/projects/${encodeURIComponent(projectId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async updateBotPolicy(botId, callPolicy) {
      const res = await requestJson(`${base}/api/bots/${encodeURIComponent(botId)}`, {
        method: "PATCH",
        body: JSON.stringify({ callPolicy }),
      });
      await refresh();
      return res.ok;
    },

    async addFriend(payload) {
      const res = await requestJson(`${base}/api/friends`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      await refresh();
      return res.ok;
    },

    async updateDoc(docId, patch) {
      const res = await requestJson(`${base}/api/docs/${encodeURIComponent(docId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      await refresh();
      return res.ok;
    },

    async runRoutine(routineId) {
      const res = await requestJson(`${base}/api/routines/${encodeURIComponent(routineId)}/run`, {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refresh();
      return res.ok;
    },

    async toggleRoutine(routineId, enabled) {
      const res = await requestJson(`${base}/api/routines/${encodeURIComponent(routineId)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled }),
      });
      await refresh();
      return res.ok;
    },

    async markMiniAppSignedIn(appId, sessionSignedIn) {
      const res = await requestJson(`${base}/api/mini-apps/${encodeURIComponent(appId)}`, {
        method: "PATCH",
        body: JSON.stringify({ sessionSignedIn }),
      });
      await refresh();
      return res.ok;
    },

    async fetchMountedTree(folderId) {
      const res = await requestJson<{ tree?: LocalFileNode[]; nodes?: LocalFileNode[] }>(
        `${base}/api/folders/${encodeURIComponent(folderId)}/tree`,
      );
      if (!res.ok || !res.data) return [];
      return res.data.tree ?? res.data.nodes ?? [];
    },

    async fetchLocalFileContent(filePath, folderId) {
      const fid = folderId ?? "fld_3pace";
      const qs = new URLSearchParams({ path: filePath });
      const res = await requestJson<{ content?: string }>(
        `${base}/api/folders/${encodeURIComponent(fid)}/file?${qs.toString()}`,
      );
      if (res.ok && res.data && typeof res.data.content === "string") {
        return res.data.content;
      }
      return null;
    },
  };
}
