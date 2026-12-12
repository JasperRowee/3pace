import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";
import { handleRemoteWebRtcRoutes } from "../routes/remote-webrtc.ts";
import {
  RemoteWebRtcSignalingStore,
  WEBRTC_MAX_CANDIDATE_BYTES,
  WEBRTC_MAX_ICE_CANDIDATES_PER_SIDE,
  WEBRTC_MAX_SDP_BYTES,
  remoteWebRtcSignaling,
} from "../runtime/remote-webrtc-signaling.ts";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    try {
      await fn?.();
    } catch {
      // ignore
    }
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("RemoteWebRtcSignalingStore", () => {
  it("handles offer/answer exchange, listPendingOffers lifecycle, and incremental ICE sinceSeq", async () => {
    const store = new RemoteWebRtcSignalingStore({ ttlMs: 60_000 });
    cleanups.push(() => store.dispose());

    const sid = "sess_webrtc_1";
    const offerRes = store.postSignal(sid, {
      role: "viewer",
      kind: "offer",
      sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n",
      display: 0,
    });
    expect(offerRes.ok).toBe(true);

    // Pending offers includes the unanswered offer
    const pendingBefore = store.listPendingOffers();
    expect(pendingBefore).toHaveLength(1);
    expect(pendingBefore[0]?.sessionId).toBe(sid);
    expect(pendingBefore[0]?.display).toBe(0);
    expect(pendingBefore[0]?.offer.sdp).toContain("v=0");

    // Viewer posts 2 ICE candidates
    const c1 = store.postSignal(sid, { role: "viewer", kind: "ice", candidate: { candidate: "cand-v1", sdpMid: "0" } });
    const c2 = store.postSignal(sid, { role: "viewer", kind: "ice", candidate: { candidate: "cand-v2", sdpMid: "0" } });
    expect(c1.seq).toBe(1);
    expect(c2.seq).toBe(2);

    // Host polls with sinceSeq=0 → gets offer + both candidates
    const hostPoll1 = await store.pollSignals(sid, { role: "host", sinceSeq: 0 });
    expect(hostPoll1.offer?.sdp).toContain("v=0");
    expect(hostPoll1.candidates.map((c) => c.seq)).toEqual([1, 2]);
    expect(hostPoll1.lastSeq).toBe(2);

    // Viewer posts 3rd candidate; host polls sinceSeq=2 → gets only seq 3
    store.postSignal(sid, { role: "viewer", kind: "ice", candidate: { candidate: "cand-v3", sdpMid: "0" } });
    const hostPoll2 = await store.pollSignals(sid, { role: "host", sinceSeq: 2, haveSdp: true });
    expect(hostPoll2.candidates.map((c) => c.seq)).toEqual([3]);
    expect(hostPoll2.lastSeq).toBe(3);

    // Host posts answer → clears from listPendingOffers
    const ansRes = store.postSignal(sid, {
      role: "host",
      kind: "answer",
      sdp: "v=0\r\no=- 2 2 IN IP4 127.0.0.1\r\n",
    });
    expect(ansRes.ok).toBe(true);
    expect(store.listPendingOffers()).toHaveLength(0);

    // Host posts ICE candidate; viewer polls
    store.postSignal(sid, { role: "host", kind: "ice", candidate: { candidate: "cand-h1", sdpMid: "0" } });
    const viewerPoll = await store.pollSignals(sid, { role: "viewer", sinceSeq: 0 });
    expect(viewerPoll.answer?.sdp).toContain("o=- 2 2");
    expect(viewerPoll.candidates).toHaveLength(1);
    expect(viewerPoll.candidates[0]?.seq).toBe(1);
  });

  it("wakes long-poll waiters immediately when a signal or close arrives", async () => {
    const store = new RemoteWebRtcSignalingStore();
    cleanups.push(() => store.dispose());

    const sid = "sess_longpoll";
    store.postSignal(sid, { role: "viewer", kind: "offer", sdp: "v=0\r\n" });

    const start = Date.now();
    const pollPromise = store.pollSignals(sid, { role: "viewer", sinceSeq: 0, waitMs: 2_000 });

    setTimeout(() => {
      store.postSignal(sid, { role: "host", kind: "answer", sdp: "v=0\r\nanswer\r\n" });
    }, 25);

    const res = await pollPromise;
    const elapsed = Date.now() - start;
    expect(res.answer?.sdp).toBe("v=0\r\nanswer\r\n");
    expect(elapsed).toBeLessThan(600);

    // Long-poll wakeup on closeSession
    const closeStart = Date.now();
    const closePoll = store.pollSignals(sid, { role: "viewer", sinceSeq: 0, waitMs: 2_000, haveSdp: true });
    setTimeout(() => {
      store.closeSession(sid);
    }, 25);
    const closedRes = await closePoll;
    expect(closedRes.closed).toBe(true);
    expect(Date.now() - closeStart).toBeLessThan(600);
  });

  it("enforces SDP size, candidate size, and ICE candidate count limits", () => {
    const store = new RemoteWebRtcSignalingStore();
    cleanups.push(() => store.dispose());

    const sid = "sess_limits";
    const hugeSdp = "a".repeat(WEBRTC_MAX_SDP_BYTES + 1);
    const sdpRes = store.postSignal(sid, { role: "viewer", kind: "offer", sdp: hugeSdp });
    expect(sdpRes.ok).toBe(false);
    expect(sdpRes.statusCode).toBe(413);

    const hugeCand = { candidate: "x".repeat(WEBRTC_MAX_CANDIDATE_BYTES + 1) };
    const candRes = store.postSignal(sid, { role: "viewer", kind: "ice", candidate: hugeCand });
    expect(candRes.ok).toBe(false);
    expect(candRes.statusCode).toBe(413);

    for (let i = 0; i < WEBRTC_MAX_ICE_CANDIDATES_PER_SIDE; i++) {
      const r = store.postSignal(sid, { role: "viewer", kind: "ice", candidate: { i } });
      expect(r.ok).toBe(true);
    }
    const overflow = store.postSignal(sid, { role: "viewer", kind: "ice", candidate: { i: 999 } });
    expect(overflow.ok).toBe(false);
    expect(overflow.statusCode).toBe(429);
  });

  it("refreshes updatedAt on pollSignals so active sessions do not expire mid-stream", async () => {
    const store = new RemoteWebRtcSignalingStore({ ttlMs: 1_000 });
    cleanups.push(() => store.dispose());

    const sid = "sess_keepalive";
    store.postSignal(sid, { role: "viewer", kind: "offer", sdp: "v=0\r\n" });
    store.postSignal(sid, { role: "host", kind: "answer", sdp: "v=0\r\nans\r\n" });

    // Poll refreshes updatedAt to current wall-clock time
    const t0 = Date.now();
    await new Promise((r) => setTimeout(r, 30));
    const pollRes = await store.pollSignals(sid, { role: "host", sinceSeq: 0, waitMs: 0, haveSdp: true });
    expect(pollRes.closed).toBe(false);

    // Pruning at t0 + 1010ms should NOT remove the mailbox because pollSignals refreshed updatedAt > t0 + 20ms
    const removed = store.pruneExpired(t0 + 1_010);
    expect(removed).toBe(0);

    // Subsequent postSignal still succeeds on the active mailbox
    const iceRes = store.postSignal(sid, { role: "viewer", kind: "ice", candidate: { candidate: "c1" } });
    expect(iceRes.ok).toBe(true);
  });

  it("creates a closed tombstone when closeSession is called on a missing or expired mailbox and never resurrects it", async () => {
    const store = new RemoteWebRtcSignalingStore({ ttlMs: 500 });
    cleanups.push(() => store.dispose());

    // 1. Missing mailbox → closeSession creates closed tombstone
    const missingSid = "sess_missing_tombstone";
    expect(store.closeSession(missingSid)).toBe(true);

    const pollMissing = await store.pollSignals(missingSid, { role: "host", sinceSeq: 0, waitMs: 500 });
    expect(pollMissing.closed).toBe(true);

    // postSignal must NOT resurrect the closed tombstone
    const postAfterClose = store.postSignal(missingSid, { role: "viewer", kind: "offer", sdp: "v=0\r\n" });
    expect(postAfterClose.ok).toBe(false);
    expect(postAfterClose.statusCode).toBe(410);
    expect(postAfterClose.closed).toBe(true);

    // 2. Expired mailbox → pruneExpired removes it, then closeSession creates closed tombstone
    const expiredSid = "sess_expired_tombstone";
    store.postSignal(expiredSid, { role: "viewer", kind: "offer", sdp: "v=0\r\n" });
    expect(store.pruneExpired(Date.now() + 1_000)).toBe(1);

    expect(store.closeSession(expiredSid)).toBe(true);
    const pollExpired = await store.pollSignals(expiredSid, { role: "viewer", sinceSeq: 0, waitMs: 500 });
    expect(pollExpired.closed).toBe(true);
  });
});

describe("handleRemoteWebRtcRoutes", () => {
  async function startRouteTestServer() {
    const dir = makeTempDir("3pace-rtc-routes-");
    const store = new ThreePaceStore(dir);
    const signaling = new RemoteWebRtcSignalingStore();
    cleanups.push(() => {
      signaling.dispose();
      store.close();
    });

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const method = (req.method || "GET").toUpperCase();
      const handled = await handleRemoteWebRtcRoutes(
        {
          store,
          signaling,
          remoteAccess: {
            tunnelEnabled: false,
            customDomain: "",
            pairToken: "test-token",
            requireLanAuth: true,
            remoteControlEnabled: true,
          },
        },
        req,
        res,
        method,
        url.pathname,
        url,
      );
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });

    let port = 0;
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        port = (server.address() as AddressInfo).port;
        resolve();
      });
    });
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    return { baseUrl: `http://127.0.0.1:${port}`, signaling };
  }

  it("rejects untrusted remote HTTP actors with 403 and allows local actor signaling", async () => {
    const { baseUrl } = await startRouteTestServer();

    // Untrusted/remote actor via X-Forwarded-For is rejected with 403
    const remotePending = await fetch(`${baseUrl}/api/remote-control/rtc-pending`, {
      headers: { "X-Forwarded-For": "203.0.113.42" },
    });
    expect(remotePending.status).toBe(403);

    const remotePost = await fetch(`${baseUrl}/api/remote-control/rtc-signal`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.42",
      },
      body: JSON.stringify({ sessionId: "s1", role: "viewer", kind: "offer", sdp: "v=0\r\n" }),
    });
    expect(remotePost.status).toBe(403);

    // Local actor posts offer
    const postOffer = await fetch(`${baseUrl}/api/remote-control/rtc-signal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "local_s1", role: "viewer", kind: "offer", sdp: "v=0\r\noffer\r\n" }),
    });
    expect(postOffer.status).toBe(200);

    // Host lists pending offers
    const pendingRes = await fetch(`${baseUrl}/api/remote-control/rtc-pending`);
    expect(pendingRes.status).toBe(200);
    const pendingJson = (await pendingRes.json()) as { ok: boolean; offers: Array<{ sessionId: string }> };
    expect(pendingJson.ok).toBe(true);
    expect(pendingJson.offers.map((o) => o.sessionId)).toEqual(["local_s1"]);

    // Host posts answer + ICE
    const postAnswer = await fetch(`${baseUrl}/api/remote-control/rtc-signal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "local_s1", role: "host", kind: "answer", sdp: "v=0\r\nanswer\r\n" }),
    });
    expect(postAnswer.status).toBe(200);

    const postIce = await fetch(`${baseUrl}/api/remote-control/rtc-signal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "local_s1",
        role: "host",
        kind: "ice",
        candidate: { candidate: "host-cand-1", sdpMid: "0" },
      }),
    });
    expect(postIce.status).toBe(200);

    // Viewer polls answer + ICE
    const pollRes = await fetch(`${baseUrl}/api/remote-control/rtc-signal?sessionId=local_s1&role=viewer&since=0`);
    expect(pollRes.status).toBe(200);
    const pollJson = (await pollRes.json()) as {
      ok: boolean;
      answer: { sdp: string } | null;
      candidates: Array<{ seq: number; candidate: { candidate: string } }>;
    };
    expect(pollJson.ok).toBe(true);
    expect(pollJson.answer?.sdp).toBe("v=0\r\nanswer\r\n");
    expect(pollJson.candidates).toHaveLength(1);
    expect(pollJson.candidates[0]?.candidate.candidate).toBe("host-cand-1");
  });
});

describe("P2P /api/p2p/remote-control/rtc-signal authorization", () => {
  it("rejects non-existent, unapproved, and wrong-caller sessions, and allows active approved sessions", async () => {
    const dir = makeTempDir("3pace-p2p-rtc-");
    const store = new ThreePaceStore(dir);
    cleanups.push(() => store.close());

    const friendNodeId = "iroh_peer_alice_001";
    const attackerNodeId = "iroh_peer_mallory_999";

    store.mutate("add_friend_for_rtc_test", (draft) => {
      draft.friends.push({
        id: "friend_alice",
        name: "Alice",
        irohNodeId: friendNodeId,
        dmThreadId: "dm_friend_alice",
        status: "online",
        remoteControlPolicy: "ask",
        addedAt: Date.now(),
      });
    });

    const sync = new P2pSyncCoordinator(store);

    // 1. Non-existent session rejected (404)
    const missing = await sync.handleIncomingRemoteControlRtcSignal(
      { op: "post", sessionId: "nonexistent_sid", role: "viewer", kind: "offer", sdp: "v=0\r\n" },
      friendNodeId,
    );
    expect(missing.ok).toBe(false);
    expect(missing.statusCode).toBe(404);

    // 2. Request session (status is "pending" under "ask" policy) → signaling rejected (403)
    const reqRes = sync.handleIncomingRemoteControlRequest(
      { fromNodeId: friendNodeId, fromName: "Alice" },
      friendNodeId,
    );
    expect(reqRes.ok).toBe(true);
    expect(reqRes.status).toBe("pending");
    const sessionId = reqRes.sessionId!;
    cleanups.push(() => {
      remoteWebRtcSignaling.closeSession(sessionId);
    });

    const unapproved = await sync.handleIncomingRemoteControlRtcSignal(
      { op: "post", sessionId, role: "viewer", kind: "offer", sdp: "v=0\r\n" },
      friendNodeId,
    );
    expect(unapproved.ok).toBe(false);
    expect(unapproved.statusCode).toBe(403);

    // 3. Approve session → wrong caller still rejected (403)
    const approveRes = sync.respondIncomingRemoteControlSession(sessionId, "approve");
    expect(approveRes.ok).toBe(true);

    const wrongCaller = await sync.handleIncomingRemoteControlRtcSignal(
      { op: "post", sessionId, role: "viewer", kind: "offer", sdp: "v=0\r\n" },
      attackerNodeId,
    );
    expect(wrongCaller.ok).toBe(false);
    expect(wrongCaller.statusCode).toBe(403);

    // 4. Approved caller posts offer & polls answer cleanly
    const postOffer = await sync.handleIncomingRemoteControlRtcSignal(
      { op: "post", sessionId, role: "viewer", kind: "offer", sdp: "v=0\r\np2p-offer\r\n" },
      friendNodeId,
    );
    expect(postOffer.ok).toBe(true);

    remoteWebRtcSignaling.postSignal(sessionId, {
      role: "host",
      kind: "answer",
      sdp: "v=0\r\np2p-answer\r\n",
    });

    const pollAns = await sync.handleIncomingRemoteControlRtcSignal(
      { op: "poll", sessionId, role: "viewer", sinceSeq: 0, waitMs: 0 },
      friendNodeId,
    );
    expect(pollAns.ok).toBe(true);
    expect((pollAns.answer as { sdp: string } | null)?.sdp).toBe("v=0\r\np2p-answer\r\n");

    // 5. Ending session closes WebRTC signaling mailbox and rejects further P2P signaling
    sync.handleIncomingRemoteControlEnd({ sessionId }, friendNodeId);
    const afterEnd = await sync.handleIncomingRemoteControlRtcSignal(
      { op: "poll", sessionId, role: "viewer", sinceSeq: 0, waitMs: 0 },
      friendNodeId,
    );
    expect(afterEnd.ok).toBe(false);
    expect(afterEnd.statusCode).toBe(403);
  });
});
