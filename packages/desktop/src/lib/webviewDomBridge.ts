import type { ServerEvent } from "@3pace/shared";
import type { ElectronWebviewElement } from "../env.d.ts";

export type MiniAppDomCmdEvent = Extract<ServerEvent, { type: "mini_app_dom_cmd" }>;

export async function executeWebviewDomCommand(
  el: ElectronWebviewElement,
  ev: MiniAppDomCmdEvent,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  try {
    const action = String(ev.action ?? "");

    if (action === "navigate") {
      const targetUrl = (ev.url ?? "").trim();
      if (!/^https?:\/\//i.test(targetUrl)) {
        return { ok: false, error: `Blocked non-HTTP(S) URL: ${targetUrl}` };
      }
      await el.loadURL(targetUrl);
      return { ok: true, result: { navigated: true, url: targetUrl } };
    }

    if (typeof el.executeJavaScript !== "function") {
      return { ok: false, error: "WebView executeJavaScript API is unavailable" };
    }

    if (action === "read_page") {
      const result = await el.executeJavaScript(`(() => {
        const text = (document.body?.innerText || "").slice(0, 12000);
        const inputs = Array.from(document.querySelectorAll("input, textarea, select")).slice(0, 40).map((node) => ({
          tag: node.tagName.toLowerCase(),
          type: node.getAttribute("type") || "",
          name: node.getAttribute("name") || "",
          id: node.id || "",
          placeholder: node.getAttribute("placeholder") || "",
        }));
        const buttons = Array.from(document.querySelectorAll("button, a, [role='button']")).slice(0, 50).map((node) => ({
          tag: node.tagName.toLowerCase(),
          id: node.id || "",
          text: (node.textContent || "").trim().slice(0, 80),
          href: node.getAttribute("href") || "",
        }));
        return { title: document.title || "", url: window.location.href, text, inputs, buttons };
      })()`);
      return { ok: true, result };
    }

    if (action === "click") {
      const selJson = JSON.stringify(ev.selector ?? "");
      const textJson = JSON.stringify(ev.text ?? "");
      const located = (await el.executeJavaScript(`(() => {
        const selector = ${selJson};
        const matchText = ${textJson}.trim().toLowerCase();
        let target = selector ? document.querySelector(selector) : null;
        if (!target && matchText) {
          const candidates = Array.from(document.querySelectorAll("button, a, [role='button'], input[type='submit']"));
          target = candidates.find((n) => (n.textContent || n.getAttribute("value") || "").trim().toLowerCase().includes(matchText)) || null;
        }
        if (!target) return { found: false, error: "Element not found" };
        target.scrollIntoView({ block: "center", inline: "center" });
        const rect = target.getBoundingClientRect();
        return {
          found: true,
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          width: rect.width,
          height: rect.height,
          tagName: target.tagName.toLowerCase(),
          text: (target.textContent || "").trim().slice(0, 120),
        };
      })()`)) as {
        found?: boolean;
        x?: number;
        y?: number;
        width?: number;
        height?: number;
        tagName?: string;
        text?: string;
        error?: string;
      } | null;

      if (!located?.found) {
        return { ok: false, result: located, error: located?.error || "Element not found" };
      }

      const sendTrusted =
        window.threePaceDesktop?.sendTrustedWebContentsClick ?? window.threePace?.sendTrustedWebContentsClick;
      if (
        typeof el.getWebContentsId === "function" &&
        typeof sendTrusted === "function" &&
        typeof located.width === "number" &&
        typeof located.height === "number" &&
        located.width > 0 &&
        located.height > 0 &&
        typeof located.x === "number" &&
        typeof located.y === "number"
      ) {
        try {
          const wcId = el.getWebContentsId();
          const trustedRes = await sendTrusted(wcId, Math.round(located.x), Math.round(located.y));
          if (trustedRes?.ok) {
            return {
              ok: true,
              result: {
                clicked: true,
                trusted: true,
                tagName: located.tagName,
                text: located.text,
              },
            };
          }
        } catch {
          // Fall through to synthetic click fallback
        }
      }

      const fallbackResult = await el.executeJavaScript(`(() => {
        const selector = ${selJson};
        const matchText = ${textJson}.trim().toLowerCase();
        let target = selector ? document.querySelector(selector) : null;
        if (!target && matchText) {
          const candidates = Array.from(document.querySelectorAll("button, a, [role='button'], input[type='submit']"));
          target = candidates.find((n) => (n.textContent || n.getAttribute("value") || "").trim().toLowerCase().includes(matchText)) || null;
        }
        if (!target) return { clicked: false, error: "Element not found" };
        target.scrollIntoView({ block: "center", inline: "center" });
        target.click();
        return { clicked: true, trusted: false, tagName: target.tagName.toLowerCase(), text: (target.textContent || "").trim().slice(0, 120) };
      })()`);
      const parsed = fallbackResult as { clicked?: boolean; error?: string } | null;
      return parsed?.clicked === false
        ? { ok: false, result: fallbackResult, error: parsed.error || "Element not found" }
        : { ok: true, result: fallbackResult };
    }

    if (action === "type" || action === "fill") {
      const selJson = JSON.stringify(ev.selector ?? "");
      const valJson = JSON.stringify(ev.text ?? "");
      const result = await el.executeJavaScript(`(() => {
        const target = ${selJson} ? document.querySelector(${selJson}) : document.activeElement;
        if (!target || !("value" in target || target.isContentEditable)) {
          return { typed: false, error: "Input element not found" };
        }
        target.focus();
        const val = ${valJson};
        if ("value" in target) {
          const proto = target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          if (setter) setter.call(target, val);
          else target.value = val;
          target.dispatchEvent(new Event("input", { bubbles: true }));
          target.dispatchEvent(new Event("change", { bubbles: true }));
        } else if (target.isContentEditable) {
          target.textContent = val;
          target.dispatchEvent(new Event("input", { bubbles: true }));
        }
        return { typed: true, length: val.length };
      })()`);
      const parsed = result as { typed?: boolean; error?: string } | null;
      return parsed?.typed === false
        ? { ok: false, result, error: parsed.error || "Input element not found" }
        : { ok: true, result };
    }

    if (action === "eval") {
      const script = (ev.script ?? "").trim();
      if (!script) return { ok: true, result: null };
      const wrapped = `(async () => { return (${script}); })()`;
      try {
        const result = await el.executeJavaScript(wrapped);
        return { ok: true, result };
      } catch {
        const stmtResult = await el.executeJavaScript(`(async () => { ${script} })()`);
        return { ok: true, result: stmtResult };
      }
    }

    return { ok: false, error: `Unsupported DOM action: ${action}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
