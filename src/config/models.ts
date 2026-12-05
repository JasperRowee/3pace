import { useEffect, useState } from "react";

export interface FlagshipLineup {
  claude: string;
  claudeFast: string;
  openai: string;
  gemini: string;
  grok: string;
  source: "default" | "live";
}

export const DEFAULT_FLAGSHIPS: FlagshipLineup = {
  claude: "Claude Fable 5.2",
  claudeFast: "Claude Fable 5.2 Mini",
  openai: "GPT-6.2 Astra",
  gemini: "Gemini 4 Neon",
  grok: "Grok 4.7",
  source: "default",
};

const CACHE_KEY = "3pace_web_flagships_v1";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

interface OpenRouterModel {
  id?: string;
  name?: string;
  created?: number;
}

function cleanModelLabel(rawName: string, prefixRegex: RegExp): string {
  return rawName
    .replace(prefixRegex, "")
    .replace(/\s*\(free\)\s*/gi, "")
    .replace(/\s*:free$/i, "")
    .trim();
}

function pickNewest(
  models: OpenRouterModel[],
  idPrefix: string,
  excludeRegex: RegExp,
  stripPrefix: RegExp,
  fallback: string,
): string {
  const candidates = models
    .filter(
      (m) =>
        typeof m.id === "string" &&
        m.id.startsWith(idPrefix) &&
        !excludeRegex.test(m.id) &&
        typeof m.name === "string" &&
        m.name.trim().length > 0,
    )
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0));

  const top = candidates[0];
  if (!top?.name) return fallback;
  const cleaned = cleanModelLabel(top.name, stripPrefix);
  return cleaned.length > 0 && cleaned.length <= 28 ? cleaned : fallback;
}

let inflightPromise: Promise<FlagshipLineup> | null = null;

/**
 * Fetches latest public flagship model names from OpenRouter's CORS-enabled catalog
 * (no API key required) with 24h localStorage caching and instant built-in fallback.
 */
export async function fetchLatestFlagships(): Promise<FlagshipLineup> {
  if (typeof window === "undefined") return DEFAULT_FLAGSHIPS;

  try {
    const cachedRaw = window.localStorage.getItem(CACHE_KEY);
    if (cachedRaw) {
      const parsed = JSON.parse(cachedRaw) as { ts?: number; data?: FlagshipLineup };
      if (parsed?.ts && parsed?.data && Date.now() - parsed.ts < CACHE_TTL_MS) {
        return parsed.data;
      }
    }
  } catch {
    // Ignore storage issues
  }

  if (inflightPromise) return inflightPromise;

  inflightPromise = (async () => {
    try {
      const ctrl = new AbortController();
      const timeout = window.setTimeout(() => ctrl.abort(), 3500);
      const res = await fetch("https://openrouter.ai/api/v1/models", {
        headers: { Accept: "application/json" },
        signal: ctrl.signal,
      });
      window.clearTimeout(timeout);
      if (!res.ok) return DEFAULT_FLAGSHIPS;

      const json = (await res.json()) as { data?: OpenRouterModel[] };
      const list = Array.isArray(json?.data) ? json.data : [];
      if (list.length === 0) return DEFAULT_FLAGSHIPS;

      const lineup: FlagshipLineup = {
        claude: pickNewest(
          list,
          "anthropic/claude",
          /haiku|instant|beta|free/i,
          /^Anthropic:\s*/i,
          DEFAULT_FLAGSHIPS.claude,
        ),
        claudeFast: pickNewest(
          list,
          "anthropic/claude",
          /opus|instant|beta|free/i,
          /^Anthropic:\s*/i,
          DEFAULT_FLAGSHIPS.claudeFast,
        ),
        openai: pickNewest(
          list,
          "openai/gpt",
          /mini|nano|audio|realtime|search|image|oss|free/i,
          /^OpenAI:\s*/i,
          DEFAULT_FLAGSHIPS.openai,
        ),
        gemini: pickNewest(
          list,
          "google/gemini",
          /flash-lite|nano|gemma|embedding|image|free/i,
          /^Google:\s*/i,
          DEFAULT_FLAGSHIPS.gemini,
        ),
        grok: pickNewest(
          list,
          "x-ai/grok",
          /mini|vision|fast|free/i,
          /^xAI:\s*/i,
          DEFAULT_FLAGSHIPS.grok,
        ),
        source: "live",
      };

      try {
        window.localStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), data: lineup }));
      } catch {
        // Ignore quota errors
      }
      return lineup;
    } catch {
      return DEFAULT_FLAGSHIPS;
    } finally {
      inflightPromise = null;
    }
  })();

  return inflightPromise;
}

export function useFlagshipModels(): FlagshipLineup {
  const [lineup, setLineup] = useState<FlagshipLineup>(DEFAULT_FLAGSHIPS);

  useEffect(() => {
    let mounted = true;
    void fetchLatestFlagships().then((next) => {
      if (mounted) setLineup(next);
    });
    return () => {
      mounted = false;
    };
  }, []);

  return lineup;
}
