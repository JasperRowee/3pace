import React from "react";
import type { EngineAccountStatus } from "@3pace/shared";

export type UnifiedBrandId = "claude" | "chatgpt" | "gemini";

export interface UnifiedBrandGroup {
  brand: UnifiedBrandId;
  displayName: string;
  models: Array<{ id: string; label: string; engine: string }>;
}

export function engineToBrand(engineId: string): UnifiedBrandId | null {
  const id = engineId.toLowerCase();
  if (id.includes("claude")) return "claude";
  if (id.includes("codex") || id.includes("openai") || id.includes("chatgpt")) return "chatgpt";
  if (id.includes("gemini") || id.includes("antigravity")) return "gemini";
  return null;
}

export function brandDisplayName(brand: UnifiedBrandId): string {
  if (brand === "claude") return "Claude";
  if (brand === "chatgpt") return "ChatGPT";
  return "Gemini";
}

export function isEngineLoggedIn(eng: EngineAccountStatus): boolean {
  if (eng.accounts && eng.accounts.length > 0) {
    if (eng.accounts.some((a) => a.authenticated || a.apiKeyConfigured)) return true;
  }
  return Boolean(eng.available || eng.apiKeyConfigured);
}

/**
 * Collapses raw server engines into at most 3 clean logged-in user brands:
 * ChatGPT, Claude, Gemini — hiding unauthenticated engines and technical aliases
 * like "OpenAI API" or "Antigravity".
 */
export function buildUnifiedBrandGroups(engines: EngineAccountStatus[]): UnifiedBrandGroup[] {
  const map = new Map<
    UnifiedBrandId,
    { displayName: string; seenModels: Set<string>; models: Array<{ id: string; label: string; engine: string }> }
  >();

  for (const eng of engines) {
    if (!isEngineLoggedIn(eng)) continue;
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
      const id = (typeof item === "string" ? item : item.id).trim();
      const label = (typeof item === "string" ? item : item.label || item.id).trim();
      if (!id || bucket.seenModels.has(id.toLowerCase())) continue;
      bucket.seenModels.add(id.toLowerCase());
      bucket.models.push({ id, label, engine: eng.engine });
    }
  }

  const order: UnifiedBrandId[] = ["claude", "chatgpt", "gemini"];
  return order
    .map((brand) => {
      const b = map.get(brand);
      if (!b || b.models.length === 0) return null;
      return { brand, displayName: b.displayName, models: b.models };
    })
    .filter((x): x is UnifiedBrandGroup => Boolean(x));
}

export function BrandLogoIcon({ brand, size = 15 }: { brand: UnifiedBrandId; size?: number }) {
  if (brand === "claude") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path
          d="M12 2.2v19.6M4.9 5.5l14.2 13M19.1 5.5l-14.2 13M2.2 12h19.6"
          stroke="#D97757"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (brand === "chatgpt") {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path
          d="M21.2 10.2a5.4 5.4 0 0 0-.47-4.44 5.5 5.5 0 0 0-5.9-2.64A5.4 5.4 0 0 0 10.75 1.3a5.5 5.5 0 0 0-5.24 3.8 5.4 5.4 0 0 0-3.62 2.63 5.5 5.5 0 0 0 .68 6.44 5.4 5.4 0 0 0 .47 4.44 5.5 5.5 0 0 0 5.9 2.64 5.4 5.4 0 0 0 4.08 1.82 5.5 5.5 0 0 0 5.24-3.8 5.4 5.4 0 0 0 3.62-2.63 5.5 5.5 0 0 0-.68-6.44Z"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="12" r="2.6" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <defs>
        <linearGradient id="tp-gemini-brand" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1A73E8" />
          <stop offset="55%" stopColor="#4285F4" />
          <stop offset="100%" stopColor="#669DF6" />
        </linearGradient>
      </defs>
      <path
        d="M12 2C12.7 7.6 16.4 11.3 22 12C16.4 12.7 12.7 16.4 12 22C11.3 16.4 7.6 12.7 2 12C7.6 11.3 11.3 7.6 12 2Z"
        fill="url(#tp-gemini-brand)"
      />
    </svg>
  );
}
