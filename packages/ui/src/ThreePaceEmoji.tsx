import React, { useId } from "react";

export interface ThreePaceEmojiMeta {
  emoji: string;
  label: string;
}

export const THREEPACE_QUICK_REACTIONS: readonly string[] = [
  "👍",
  "❤️",
  "👌",
  "😂",
  "🔥",
  "🤔",
];

export interface ThreePaceEmojiCategory {
  id: string;
  label: string;
  emojis: readonly string[];
}

export const THREEPACE_REACTION_CATEGORIES: readonly ThreePaceEmojiCategory[] = [
  {
    id: "frequent",
    label: "常用",
    emojis: ["👍", "❤️", "👌", "😂", "🔥", "🤔", "✅", "👏", "🎉", "👀", "💯", "🚀"],
  },
  {
    id: "mood",
    label: "情绪",
    emojis: ["😂", "🤔", "😅", "🤯", "🫡", "❤️"],
  },
  {
    id: "work",
    label: "协作",
    emojis: ["👌", "✅", "👍", "👏", "💡", "🚀", "👀", "💯", "🙏", "☕", "🎉", "🔥"],
  },
];

export const THREEPACE_EMOJI_LABELS: Record<string, string> = {
  "👍": "赞",
  "❤️": "喜欢",
  "👌": "收到",
  "😂": "笑哭",
  "🔥": "超赞",
  "🤔": "思考",
  "🎉": "庆祝",
  "👏": "鼓掌",
  "👀": "在看",
  "✅": "已搞定",
  "💯": "满分",
  "💡": "灵感",
  "🚀": "起飞",
  "🙏": "感谢",
  "😅": "汗颜",
  "🤯": "震撼",
  "🫡": "敬礼",
  "☕": "咖啡",
};

function normalizeEmojiKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "❤") return "❤️";
  return trimmed;
}

export interface ThreePaceEmojiProps {
  emoji: string;
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

export function ThreePaceEmoji({ emoji, size = 20, className, style }: ThreePaceEmojiProps) {
  const uid = useId().replace(/:/g, "");
  const key = normalizeEmojiKey(emoji);
  const label = THREEPACE_EMOJI_LABELS[key] ?? key;

  const svgProps: React.SVGProps<SVGSVGElement> = {
    width: size,
    height: size,
    viewBox: "0 0 32 32",
    fill: "none",
    role: "img",
    "aria-label": label,
    className,
    style: {
      display: "inline-block",
      verticalAlign: "middle",
      flexShrink: 0,
      ...style,
    },
  };

  switch (key) {
    case "👍":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-bg`} x1="4" y1="3" x2="28" y2="29" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFE066" />
              <stop offset="100%" stopColor="#F59E0B" />
            </linearGradient>
            <linearGradient id={`${uid}-cuff`} x1="4" y1="14" x2="10" y2="27" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#60A5FA" />
              <stop offset="100%" stopColor="#2563EB" />
            </linearGradient>
          </defs>
          <rect x="3.5" y="14" width="6.2" height="12.5" rx="2.6" fill={`url(#${uid}-cuff)`} />
          <path
            d="M10.5 14.5L14.2 6.8C14.8 5.4 16.5 4.8 17.8 5.5C18.9 6.1 19.3 7.5 18.8 8.8L17.4 12.2H23.8C25.9 12.2 27.4 14.1 26.9 16.2L25.4 23.3C25 25.2 23.3 26.5 21.4 26.5H12.2C11.2 26.5 10.5 25.7 10.5 24.8V14.5Z"
            fill={`url(#${uid}-bg)`}
          />
          <path
            d="M15.2 8.2C15.6 7.3 16.6 6.9 17.3 7.3"
            stroke="#FFFBEB"
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity="0.78"
          />
          <circle cx="6.6" cy="23.2" r="1.15" fill="#DBEAFE" />
        </svg>
      );

    case "❤️":
      return (
        <svg {...svgProps}>
          <defs>
            <radialGradient id={`${uid}-h`} cx="35%" cy="28%" r="72%">
              <stop offset="0%" stopColor="#FF7A99" />
              <stop offset="52%" stopColor="#F43F5E" />
              <stop offset="100%" stopColor="#BE123C" />
            </radialGradient>
          </defs>
          <path
            d="M16 27.6C15.4 27.6 14.8 27.3 14.3 26.9C8.2 22.1 4 18.1 4 12.5C4 8.3 7.2 5.2 11.1 5.2C13.3 5.2 15.1 6.3 16 7.8C16.9 6.3 18.7 5.2 20.9 5.2C24.8 5.2 28 8.3 28 12.5C28 18.1 23.8 22.1 17.7 26.9C17.2 27.3 16.6 27.6 16 27.6Z"
            fill={`url(#${uid}-h)`}
          />
          <ellipse cx="10.4" cy="10.2" rx="2.7" ry="1.6" transform="rotate(-30 10.4 10.2)" fill="#FFE4E6" opacity="0.65" />
        </svg>
      );

    case "👌":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-ok`} x1="4" y1="3" x2="28" y2="29" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#34D399" />
              <stop offset="100%" stopColor="#059669" />
            </linearGradient>
          </defs>
          <circle cx="16" cy="16" r="13" fill={`url(#${uid}-ok)`} />
          <ellipse cx="12" cy="8.5" rx="5.2" ry="2.2" fill="#A7F3D0" opacity="0.4" />
          <text
            x="16"
            y="20.4"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="12.2"
            fontWeight="800"
            fontFamily="-apple-system, BlinkMacSystemFont, 'SF Pro Rounded', sans-serif"
            letterSpacing="-0.5"
          >
            OK
          </text>
        </svg>
      );

    case "😂":
      return (
        <svg {...svgProps}>
          <defs>
            <radialGradient id={`${uid}-f`} cx="35%" cy="28%" r="72%">
              <stop offset="0%" stopColor="#FFF08A" />
              <stop offset="65%" stopColor="#FBBF24" />
              <stop offset="100%" stopColor="#EA8A0C" />
            </radialGradient>
            <linearGradient id={`${uid}-t`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7DD3FC" />
              <stop offset="100%" stopColor="#0284C7" />
            </linearGradient>
          </defs>
          <circle cx="16" cy="16" r="13" fill={`url(#${uid}-f)`} />
          <path d="M9.4 13.4C10.2 11.7 12.1 11.7 13 13.4" stroke="#78350F" strokeWidth="2" strokeLinecap="round" />
          <path d="M19 13.4C19.9 11.7 21.8 11.7 22.6 13.4" stroke="#78350F" strokeWidth="2" strokeLinecap="round" />
          <path d="M10.2 17.8C10.2 21.4 12.8 24 16 24C19.2 24 21.8 21.4 21.8 17.8H10.2Z" fill="#7C2D12" />
          <path d="M11.6 17.8H20.4V19.7C20.4 20.1 20 20.4 19.6 20.4H12.4C12 20.4 11.6 20.1 11.6 19.7V17.8Z" fill="#FFFFFF" />
          <path d="M6.2 17.2C4.5 18.6 4.7 21.4 6.6 21.8C8.2 22.1 9.2 20.4 8.4 18.6L6.2 17.2Z" fill={`url(#${uid}-t)`} />
          <path d="M25.8 17.2C27.5 18.6 27.3 21.4 25.4 21.8C23.8 22.1 22.8 20.4 23.6 18.6L25.8 17.2Z" fill={`url(#${uid}-t)`} />
        </svg>
      );

    case "🔥":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-fl`} x1="16" y1="3" x2="16" y2="29" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FDE047" />
              <stop offset="45%" stopColor="#FB923C" />
              <stop offset="100%" stopColor="#EF4444" />
            </linearGradient>
            <linearGradient id={`${uid}-core`} x1="16" y1="14" x2="16" y2="27" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FEF9C3" />
              <stop offset="100%" stopColor="#FACC15" />
            </linearGradient>
          </defs>
          <path
            d="M17.2 3.4C17.2 3.4 22.4 7.7 22.4 12.8C22.4 14.3 21.8 15.6 21.2 16.5C22.5 15.6 23.4 14.1 23.8 12.6C25.8 14.8 26.8 17.5 26.4 20.4C25.8 25.1 21.7 28.6 16.4 28.6C10.5 28.6 6 24.4 6 18.8C6 14.4 8.6 10.7 11.4 8.4C11.2 10.6 12.1 12.1 13.2 13C12.5 9.2 14.2 5.4 17.2 3.4Z"
            fill={`url(#${uid}-fl)`}
          />
          <path
            d="M16.2 15.4C18.6 17.6 20.4 20 20.1 22.8C19.8 25.3 18 27 15.9 27C13.6 27 11.8 25.2 11.9 22.7C12 20.2 14.1 18.2 16.2 15.4Z"
            fill={`url(#${uid}-core)`}
          />
        </svg>
      );

    case "🤔":
      return (
        <svg {...svgProps}>
          <defs>
            <radialGradient id={`${uid}-th`} cx="35%" cy="28%" r="72%">
              <stop offset="0%" stopColor="#FFF08A" />
              <stop offset="65%" stopColor="#FBBF24" />
              <stop offset="100%" stopColor="#EA8A0C" />
            </radialGradient>
          </defs>
          <circle cx="16" cy="15.4" r="12.4" fill={`url(#${uid}-th)`} />
          <path d="M9.6 10.8C10.8 9.8 12.5 9.8 13.7 10.6" stroke="#78350F" strokeWidth="1.7" strokeLinecap="round" />
          <path d="M18.4 11.4C19.7 11 21.2 11.2 22.3 11.9" stroke="#78350F" strokeWidth="1.7" strokeLinecap="round" />
          <rect x="10.7" y="13" width="2.4" height="3.8" rx="1.2" fill="#451A03" />
          <rect x="19" y="13.4" width="2.4" height="3.8" rx="1.2" fill="#451A03" />
          <path d="M12.6 21C14.3 20 17.1 20 19.2 20.8" stroke="#78350F" strokeWidth="1.9" strokeLinecap="round" />
          <path d="M8.8 25.8C8.8 23.8 10.6 22.8 12.5 23.3L14.4 23.8C15.4 24.1 15.7 25.3 15 26.2L13.5 28C11.2 28.4 8.8 27.6 8.8 25.8Z" fill="#F59E0B" stroke="#B45309" strokeWidth="1.2" />
        </svg>
      );

    case "✅":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-ck`} x1="4" y1="3" x2="28" y2="29" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#4ADE80" />
              <stop offset="100%" stopColor="#16A34A" />
            </linearGradient>
          </defs>
          <rect x="3.5" y="3.5" width="25" height="25" rx="8.5" fill={`url(#${uid}-ck)`} />
          <path d="M10.2 16.4L14.2 20.3L22.2 11.8" stroke="#FFFFFF" strokeWidth="3.1" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case "👏":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-cl`} x1="6" y1="6" x2="26" y2="27" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FDE68A" />
              <stop offset="100%" stopColor="#F59E0B" />
            </linearGradient>
          </defs>
          <path d="M11.5 5L12.6 8.4" stroke="#F59E0B" strokeWidth="2" strokeLinecap="round" />
          <path d="M17.4 4.2L16.7 7.8" stroke="#FB923C" strokeWidth="2" strokeLinecap="round" />
          <path d="M6.4 8.8L9.2 10.6" stroke="#FBBF24" strokeWidth="2" strokeLinecap="round" />
          <path
            d="M11.4 13.8L16.8 8.4C17.8 7.4 19.4 7.5 20.2 8.5C20.9 9.4 20.7 10.7 19.8 11.6L22.4 9.8C23.4 9.1 24.8 9.4 25.4 10.4C26 11.4 25.7 12.7 24.7 13.4L25.6 13.2C26.7 13 27.6 14 27.2 15.2L24.5 22.8C23.3 26.2 19.6 28 16.2 26.8L11.2 25C8.5 24 7.1 21 8.1 18.2L9.6 14.8C10 14.1 10.7 13.8 11.4 13.8Z"
            fill={`url(#${uid}-cl)`}
          />
          <path d="M13 18.2L18.5 12.8" stroke="#FEF3C7" strokeWidth="1.5" strokeLinecap="round" opacity="0.8" />
        </svg>
      );

    case "🎉":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-pt`} x1="5" y1="27" x2="21" y2="11" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F59E0B" />
              <stop offset="100%" stopColor="#F43F5E" />
            </linearGradient>
          </defs>
          <path d="M5.4 26.6L11.2 11.6L20.4 20.8L5.4 26.6Z" fill={`url(#${uid}-pt)`} strokeLinejoin="round" />
          <path d="M9.6 15.8L16.2 22.4" stroke="#FEF08A" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="22.5" cy="9.2" r="2.2" fill="#38BDF8" />
          <circle cx="26.4" cy="15.4" r="1.8" fill="#A855F7" />
          <circle cx="15.8" cy="6.6" r="1.8" fill="#34D399" />
          <path d="M19.5 13.5C21.5 12.2 23.5 12.4 25 11" stroke="#F43F5E" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );

    case "👀":
      return (
        <svg {...svgProps}>
          <ellipse cx="10.8" cy="16" rx="5.8" ry="8.2" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1.4" />
          <ellipse cx="21.4" cy="16" rx="5.8" ry="8.2" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1.4" />
          <circle cx="12.6" cy="16.4" r="3.2" fill="#0F172A" />
          <circle cx="23.2" cy="16.4" r="3.2" fill="#0F172A" />
          <circle cx="11.6" cy="15" r="1.1" fill="#FFFFFF" />
          <circle cx="22.2" cy="15" r="1.1" fill="#FFFFFF" />
        </svg>
      );

    case "💯":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-hun`} x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FB7185" />
              <stop offset="100%" stopColor="#E11D48" />
            </linearGradient>
          </defs>
          <rect x="2.8" y="4.5" width="26.4" height="23" rx="7.5" fill={`url(#${uid}-hun)`} />
          <text
            x="16"
            y="18.6"
            textAnchor="middle"
            fill="#FFFFFF"
            fontSize="11.6"
            fontWeight="850"
            fontFamily="-apple-system, BlinkMacSystemFont, 'SF Pro Rounded', sans-serif"
            letterSpacing="-0.6"
          >
            100
          </text>
          <path d="M8.2 21.8H23.8" stroke="#FFE4E6" strokeWidth="1.8" strokeLinecap="round" />
          <path d="M10.4 24.4H21.6" stroke="#FFE4E6" strokeWidth="1.5" strokeLinecap="round" opacity="0.82" />
        </svg>
      );

    case "💡":
      return (
        <svg {...svgProps}>
          <defs>
            <radialGradient id={`${uid}-lb`} cx="45%" cy="38%" r="62%">
              <stop offset="0%" stopColor="#FEF9C3" />
              <stop offset="65%" stopColor="#FACC15" />
              <stop offset="100%" stopColor="#F59E0B" />
            </radialGradient>
          </defs>
          <path d="M16 2.8V5.2M6.4 7.2L8.2 8.9M25.6 7.2L23.8 8.9" stroke="#FBBF24" strokeWidth="2" strokeLinecap="round" />
          <path
            d="M16 6.8C11.4 6.8 8 10.3 8 14.7C8 17.5 9.5 19.7 11.4 21.3C11.9 21.8 12.2 22.4 12.3 23.2H19.7C19.8 22.4 20.1 21.8 20.6 21.3C22.5 19.7 24 17.5 24 14.7C24 10.3 20.6 6.8 16 6.8Z"
            fill={`url(#${uid}-lb)`}
          />
          <rect x="12.2" y="23.8" width="7.6" height="2.4" rx="1.2" fill="#94A3B8" />
          <rect x="13.4" y="26.7" width="5.2" height="2.2" rx="1.1" fill="#64748B" />
        </svg>
      );

    case "🚀":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-rk`} x1="8" y1="24" x2="26" y2="6" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#E2E8F0" />
              <stop offset="100%" stopColor="#FFFFFF" />
            </linearGradient>
            <linearGradient id={`${uid}-fn`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#6366F1" />
              <stop offset="100%" stopColor="#EC4899" />
            </linearGradient>
          </defs>
          <path d="M7.5 24.5C5.6 24.8 4.8 27 4.8 27C4.8 27 7 26.2 7.5 24.5Z" fill="#F97316" />
          <path d="M9.8 22.4C7.2 22.8 5.6 25.8 5.6 25.8C5.6 25.8 9 24.4 9.8 22.4Z" fill="#FACC15" />
          <path d="M11 16.5L6.5 18L9.5 21L13.5 19.5" fill={`url(#${uid}-fn)`} />
          <path d="M15.5 21L14 25.5L11 22.5L12.5 18.5" fill={`url(#${uid}-fn)`} />
          <path
            d="M26.8 5.2C21.5 5.2 16.6 8.2 13.4 12.6L10.8 16.2L15.8 21.2L19.4 18.6C23.8 15.4 26.8 10.5 26.8 5.2Z"
            fill={`url(#${uid}-rk)`}
            stroke="#CBD5E1"
            strokeWidth="0.9"
          />
          <circle cx="19.8" cy="12.2" r="2.6" fill="#38BDF8" stroke="#0284C7" strokeWidth="1.2" />
        </svg>
      );

    case "🙏":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-pr`} x1="10" y1="6" x2="22" y2="27" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FDE68A" />
              <stop offset="100%" stopColor="#F59E0B" />
            </linearGradient>
          </defs>
          <path d="M16 3.5V6.5M10.5 5.6L12 7.8M21.5 5.6L20 7.8" stroke="#FBBF24" strokeWidth="1.8" strokeLinecap="round" />
          <path
            d="M15.4 8.2C14.1 8.4 13.3 9.7 13 11.4L10.4 22.8C10.1 24.4 11.3 26 13 26H15.4V8.2Z"
            fill={`url(#${uid}-pr)`}
          />
          <path
            d="M16.6 8.2C17.9 8.4 18.7 9.7 19 11.4L21.6 22.8C21.9 24.4 20.7 26 19 26H16.6V8.2Z"
            fill={`url(#${uid}-pr)`}
          />
          <rect x="8.8" y="24.2" width="14.4" height="3.8" rx="1.9" fill="#3B82F6" />
        </svg>
      );

    case "😅":
      return (
        <svg {...svgProps}>
          <defs>
            <radialGradient id={`${uid}-sw`} cx="35%" cy="28%" r="72%">
              <stop offset="0%" stopColor="#FFF08A" />
              <stop offset="65%" stopColor="#FBBF24" />
              <stop offset="100%" stopColor="#EA8A0C" />
            </radialGradient>
          </defs>
          <circle cx="16" cy="16" r="13" fill={`url(#${uid}-sw)`} />
          <path d="M9.6 13.8C10.5 12.1 12.3 12.1 13.2 13.8" stroke="#78350F" strokeWidth="2" strokeLinecap="round" />
          <path d="M18.8 13.8C19.7 12.1 21.5 12.1 22.4 13.8" stroke="#78350F" strokeWidth="2" strokeLinecap="round" />
          <path d="M11 18.6C11.4 21.6 13.5 23.4 16 23.4C18.5 23.4 20.6 21.6 21 18.6H11Z" fill="#7C2D12" />
          <path d="M12.2 18.6H19.8V20.2H12.2V18.6Z" fill="#FFFFFF" />
          <path d="M24.6 6.2C24.6 6.2 27.6 10 27.6 12C27.6 13.7 26.3 15 24.6 15C22.9 15 21.6 13.7 21.6 12C21.6 10 24.6 6.2 24.6 6.2Z" fill="#38BDF8" />
        </svg>
      );

    case "🤯":
      return (
        <svg {...svgProps}>
          <defs>
            <radialGradient id={`${uid}-mb`} cx="35%" cy="35%" r="72%">
              <stop offset="0%" stopColor="#FFF08A" />
              <stop offset="100%" stopColor="#F59E0B" />
            </radialGradient>
            <linearGradient id={`${uid}-cl`} x1="6" y1="3" x2="26" y2="14" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#F472B6" />
              <stop offset="100%" stopColor="#FB7185" />
            </linearGradient>
          </defs>
          <circle cx="16" cy="18.6" r="10.4" fill={`url(#${uid}-mb)`} />
          <path
            d="M8.5 12.6C7 10.6 8.2 7.5 11 7.6C12 4.8 15.8 4 18 6C20.5 4.6 24.2 6.8 23.5 9.8C25.5 10.6 25.2 13.5 22.8 13.8H9.5C8.9 13.8 8.7 13.1 8.5 12.6Z"
            fill={`url(#${uid}-cl)`}
          />
          <circle cx="12.2" cy="18.4" r="1.5" fill="#451A03" />
          <circle cx="19.8" cy="18.4" r="1.5" fill="#451A03" />
          <ellipse cx="16" cy="23.4" rx="2.8" ry="2.4" fill="#7C2D12" />
        </svg>
      );

    case "🫡":
      return (
        <svg {...svgProps}>
          <defs>
            <radialGradient id={`${uid}-sl`} cx="35%" cy="28%" r="72%">
              <stop offset="0%" stopColor="#FFF08A" />
              <stop offset="65%" stopColor="#FBBF24" />
              <stop offset="100%" stopColor="#EA8A0C" />
            </radialGradient>
          </defs>
          <circle cx="15.2" cy="16.4" r="12.2" fill={`url(#${uid}-sl)`} />
          <rect x="10.4" y="13.8" width="2.4" height="3.8" rx="1.2" fill="#451A03" />
          <rect x="17.8" y="13.8" width="2.4" height="3.8" rx="1.2" fill="#451A03" />
          <path d="M12.2 21.4C13.8 22.5 16.6 22.5 18.2 21.4" stroke="#78350F" strokeWidth="1.9" strokeLinecap="round" />
          <path d="M19.8 10.6L26.8 12.4C27.9 12.7 28.4 13.8 27.9 14.8L26.6 17.2C26.1 18.1 25 18.5 24 18.1L19.4 16" fill="#F59E0B" stroke="#B45309" strokeWidth="1.3" strokeLinejoin="round" />
        </svg>
      );

    case "☕":
      return (
        <svg {...svgProps}>
          <defs>
            <linearGradient id={`${uid}-cf`} x1="6" y1="12" x2="24" y2="27" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#E2E8F0" />
            </linearGradient>
          </defs>
          <path d="M11.8 9.2C11.2 7.6 12.6 6.4 12.2 4.8" stroke="#94A3B8" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M16.4 8.8C15.8 7.2 17.2 6 16.8 4.4" stroke="#94A3B8" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M21.8 14.8H24.2C26 14.8 27.2 16 27.2 17.8C27.2 19.6 26 21 24.2 21H21.8" stroke="#CBD5E1" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M6.4 13.2H22.2V20.4C22.2 24.4 19 27.2 14.3 27.2C9.6 27.2 6.4 24.4 6.4 20.4V13.2Z" fill={`url(#${uid}-cf)`} stroke="#CBD5E1" strokeWidth="1" />
          <ellipse cx="14.3" cy="13.2" rx="7.9" ry="2.4" fill="#78350F" />
        </svg>
      );

    default:
      return (
        <span
          className={className}
          role="img"
          aria-label={label}
          style={{
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: Math.round(size * 0.88),
            lineHeight: 1,
            width: size,
            height: size,
            flexShrink: 0,
            ...style,
          }}
        >
          {key}
        </span>
      );
  }
}
