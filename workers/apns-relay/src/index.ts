/**
 * 3pace Stateless APNs Push Relay (Cloudflare Workers Free Tier: 100,000 req/day)
 * Zero chat storage: signs ES256 JWT with your APNs .p8 secret and forwards to Apple APNs.
 */
export interface Env {
  APNS_TEAM_ID: string;
  APNS_KEY_ID: string;
  APNS_PRIVATE_KEY_P8: string;
  APNS_BUNDLE_ID?: string;
  RELAY_SHARED_SECRET?: string;
}

interface PushRequestBody {
  deviceToken?: string;
  pushToken?: string;
  bundleId?: string;
  sandbox?: boolean;
  title?: string;
  body?: string;
  threadId?: string;
  kind?: string;
  badge?: number;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToPkcs8(pem: string): ArrayBuffer {
  const clean = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

async function createApnsJwt(env: Env): Promise<string> {
  const header = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ alg: "ES256", kid: env.APNS_KEY_ID })));
  const claims = base64UrlEncode(
    new TextEncoder().encode(JSON.stringify({ iss: env.APNS_TEAM_ID, iat: Math.floor(Date.now() / 1000) })),
  );
  const signingInput = `${header}.${claims}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(env.APNS_PRIVATE_KEY_P8),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new TextEncoder().encode(signingInput),
  );
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function sendToApns(host: string, token: string, topic: string, jwt: string, apsPayload: unknown) {
  const res = await fetch(`https://${host}/3/device/${token}`, {
    method: "POST",
    headers: {
      authorization: `bearer ${jwt}`,
      "apns-topic": topic,
      "apns-push-type": "alert",
      "apns-priority": "10",
      "content-type": "application/json",
    },
    body: JSON.stringify(apsPayload),
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "GET") {
      return Response.json({ ok: true, service: "3pace-apns-relay" });
    }
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    if (env.RELAY_SHARED_SECRET) {
      const auth = request.headers.get("authorization") ?? "";
      if (auth !== `Bearer ${env.RELAY_SHARED_SECRET}`) {
        return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
      }
    }

    const body = (await request.json().catch(() => ({}))) as PushRequestBody;
    const token = (body.deviceToken ?? body.pushToken ?? "").trim();
    if (!token) {
      return Response.json({ ok: false, error: "deviceToken is required" }, { status: 400 });
    }
    const topic = (body.bundleId ?? env.APNS_BUNDLE_ID ?? "io.3pace.mobile").trim();
    const defaultCopyByKind: Record<string, { title: string; body: string }> = {
      mention: { title: "3pace", body: "有人在群里 @ 了你" },
      approval: { title: "3pace · 待确认", body: "有一项 AI 操作需要你确认" },
      inbox: { title: "3pace · 收件箱", body: "收到一条新的收件箱提醒" },
      test: { title: "3pace 推送测试", body: "云端免费中继推送正常 🎉" },
      message: { title: "3pace", body: "收到一条新消息" },
    };
    const fallbackCopy = defaultCopyByKind[body.kind ?? "message"] ?? defaultCopyByKind.message!;
    const apsPayload = {
      aps: {
        alert: { title: body.title || fallbackCopy.title, body: body.body || fallbackCopy.body },
        sound: "default",
        ...(typeof body.badge === "number" ? { badge: body.badge } : {}),
      },
      ...(body.threadId ? { threadId: body.threadId } : {}),
      ...(body.kind ? { kind: body.kind } : {}),
    };

    const jwt = await createApnsJwt(env);
    const primaryHost = body.sandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com";
    const first = await sendToApns(primaryHost, token, topic, jwt, apsPayload);
    if (first.ok) {
      return Response.json({ ok: true, status: first.status, environment: body.sandbox ? "sandbox" : "production" });
    }

    // Automatic Sandbox <-> Production fallback
    if (first.status === 400 || first.status === 403) {
      const altSandbox = !body.sandbox;
      const altHost = altSandbox ? "api.sandbox.push.apple.com" : "api.push.apple.com";
      const retry = await sendToApns(altHost, token, topic, jwt, apsPayload);
      if (retry.ok) {
        return Response.json({
          ok: true,
          status: retry.status,
          environment: altSandbox ? "sandbox" : "production",
          correctedSandbox: altSandbox,
        });
      }
      return Response.json({ ok: false, status: retry.status, error: retry.text }, { status: retry.status });
    }

    return Response.json({ ok: false, status: first.status, error: first.text }, { status: first.status });
  },
};
