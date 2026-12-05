import React from "react";

export interface ThreePaceEmojiMeta {
  emoji: string;
  label: string;
}

export const THREEPACE_QUICK_REACTIONS: readonly string[] = [
  "👍",
  "❤️",
  "😂",
  "🔥",
  "🎉",
  "👀",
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
    emojis: [
      "👍",
      "❤️",
      "😂",
      "🔥",
      "🎉",
      "👏",
      "🤯",
      "👀",
      "🙏",
      "💯",
      "🤔",
      "✨",
      "🚀",
      "⚡",
      "💪",
      "🤝",
      "🥳",
      "😢",
    ],
  },
  {
    id: "faces",
    label: "表情",
    emojis: [
      "😂",
      "🥳",
      "🤯",
      "🤔",
      "😢",
      "😍",
      "🤩",
      "😎",
      "😅",
      "🥹",
      "🫡",
      "😴",
      "😮",
      "😤",
      "🥺",
      "🤗",
      "😬",
      "🫠",
    ],
  },
  {
    id: "gestures",
    label: "手势",
    emojis: [
      "👍",
      "👏",
      "🙏",
      "💪",
      "🤝",
      "👌",
      "🙌",
      "✌️",
      "🤞",
      "🫶",
      "👋",
      "👊",
      "✍️",
      "👀",
      "🧠",
      "🤙",
      "👎",
      "☝️",
    ],
  },
  {
    id: "work",
    label: "工作与开发",
    emojis: [
      "🚀",
      "⚡",
      "🔥",
      "✨",
      "💡",
      "🎯",
      "🛠️",
      "🧪",
      "🐛",
      "📦",
      "🔒",
      "📈",
      "🎉",
      "☕",
      "💻",
      "📝",
      "📌",
      "🏆",
    ],
  },
  {
    id: "symbols",
    label: "符号",
    emojis: [
      "❤️",
      "💯",
      "✅",
      "❌",
      "⚠️",
      "❓",
      "❗",
      "⭐",
      "💎",
      "🔔",
      "⏳",
      "♻️",
      "➕",
      "➖",
      "🔴",
      "🟢",
      "🟡",
      "🔵",
    ],
  },
];

export const THREEPACE_EMOJI_LABELS: Record<string, string> = {
  "👍": "赞",
  "❤️": "喜欢",
  "😂": "笑哭",
  "🔥": "超赞",
  "🎉": "庆祝",
  "👏": "鼓掌",
  "🤯": "震撼",
  "👀": "在看",
  "🙏": "感谢",
  "💯": "满分",
  "🤔": "思考",
  "✨": "惊艳",
  "🚀": "起飞",
  "⚡": "闪电",
  "💪": "给力",
  "🤝": "达成一致",
  "🥳": "开心庆祝",
  "😢": "难过",
  "👌": "收到",
  "✅": "已搞定",
  "❌": "否决",
  "💡": "灵感",
  "😅": "汗颜",
  "🫡": "敬礼",
  "☕": "咖啡",
  "😍": "超爱",
  "🤩": "星星眼",
  "😎": "酷",
  "🥹": "感动",
  "😴": "困了",
  "😮": "惊讶",
  "😤": "加油冲",
  "🥺": "拜托",
  "🤗": "抱抱",
  "😬": "尴尬",
  "🫠": "融化",
  "🙌": "太棒了",
  "✌️": "耶",
  "🤞": "祈祷好运",
  "🫶": "比心",
  "👋": "打招呼",
  "👊": "碰拳",
  "✍️": "记录",
  "🧠": "有想法",
  "🤙": "稳",
  "👎": "踩",
  "☝️": "补充一点",
  "🎯": "精准",
  "🛠️": "修复构建",
  "🧪": "测试",
  "🐛": "Bug",
  "📦": "打包发布",
  "🔒": "安全锁定",
  "📈": "上涨",
  "💻": "开发",
  "📝": "笔记",
  "📌": "重点",
  "🏆": "冠军",
  "⚠️": "注意",
  "❓": "疑问",
  "❗": "重要",
  "⭐": "收藏",
  "💎": "精品",
  "🔔": "提醒",
  "⏳": "等待中",
  "♻️": "循环复用",
  "➕": "加一",
  "➖": "减一",
  "🔴": "红标",
  "🟢": "绿标",
  "🟡": "黄标",
  "🔵": "蓝标",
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

const APPLE_EMOJI_FONT =
  '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", "Twemoji Mozilla", sans-serif';

export function ThreePaceEmoji({ emoji, size = 20, className, style }: ThreePaceEmojiProps) {
  const key = normalizeEmojiKey(emoji);
  const label = THREEPACE_EMOJI_LABELS[key] ?? key;

  return (
    <span
      className={className}
      role="img"
      aria-label={label}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        fontFamily: APPLE_EMOJI_FONT,
        fontSize: Math.max(12, Math.round(size * 0.94)),
        lineHeight: 1,
        width: size,
        height: size,
        flexShrink: 0,
        userSelect: "none",
        WebkitFontSmoothing: "antialiased",
        textRendering: "optimizeLegibility",
        ...style,
      }}
    >
      {key}
    </span>
  );
}
