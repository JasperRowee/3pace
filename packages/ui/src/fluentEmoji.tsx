import React, { type CSSProperties } from "react";

export const QUICK_FLUENT_EMOJIS = ["👍", "❤️", "👌"] as const;

export const FLUENT_EMOJI_PICKER_LIST = [
  "👌",
  "👍",
  "❤️",
  "🎉",
  "😂",
  "🔥",
  "👀",
  "🤝",
  "🙌",
  "💪",
  "🫡",
  "🙏",
  "✨",
  "🚀",
  "🎯",
  "⚡",
  "🧠",
  "📝",
  "📌",
  "💡",
  "✅",
  "❌",
  "⚠️",
  "💯",
  "😎",
  "🥳",
  "😊",
  "🥹",
  "🤔",
  "🤯",
  "😅",
  "🙈",
  "😮",
  "😢",
  "😡",
  "❤️‍🔥",
  "👏",
  "🤞",
  "✌️",
  "🫶",
  "☕",
  "🍵",
  "🛠️",
  "🐛",
  "📦",
  "🔒",
  "🔔",
  "💬",
] as const;

export const FLUENT_EMOJI_LABELS: Record<string, string> = {
  "👌": "没问题",
  "👍": "赞",
  "❤️": "喜欢",
  "🎉": "庆祝",
  "😂": "笑哭",
  "🔥": "火热",
  "👀": "围观",
  "🤝": "合作",
  "🙌": "欢呼",
  "💪": "加油",
  "🫡": "收到",
  "🙏": "感谢",
  "✨": "很棒",
  "🚀": "起飞",
  "🎯": "精准",
  "⚡": "高效",
  "🧠": "高明",
  "📝": "记下来",
  "📌": "置顶",
  "💡": "灵感",
  "✅": "已完成",
  "❌": "暂不行",
  "⚠️": "注意",
  "💯": "满分",
  "😎": "很酷",
  "🥳": "太好了",
  "😊": "微笑",
  "🥹": "感动",
  "🤔": "思考",
  "🤯": "震撼",
  "😅": "擦汗",
  "🙈": "捂眼",
  "😮": "惊讶",
  "😢": "难过",
  "😡": "生气",
  "❤️‍🔥": "超赞",
  "👏": "鼓掌",
  "🤞": "祈愿",
  "✌️": "耶",
  "🫶": "比心",
  "☕": "咖啡",
  "🍵": "喝茶",
  "🛠️": "排查中",
  "🐛": "Bug",
  "📦": "打包交付",
  "🔒": "锁定",
  "🔔": "提醒",
  "💬": "讨论",
};

function normalizeEmojiKey(emoji: string): string {
  return emoji.trim().replace(/\uFE0F/g, "");
}

const KNOWN_FLUENT_EMOJIS = new Set<string>(
  FLUENT_EMOJI_PICKER_LIST.map((emoji) => normalizeEmojiKey(emoji)),
);

export function hasFluentEmoji(emoji: string): boolean {
  const key = normalizeEmojiKey(emoji);
  return KNOWN_FLUENT_EMOJIS.has(key);
}

export interface FluentEmojiProps {
  emoji: string;
  size?: number;
  className?: string;
  style?: CSSProperties;
}

export function FluentEmoji({
  emoji,
  size = 16,
  className,
  style,
}: FluentEmojiProps) {
  return (
    <span
      aria-hidden="true"
      className={className}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        fontSize: size,
        lineHeight: 1,
        fontFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif',
        fontStyle: "normal",
        fontWeight: 400,
        flexShrink: 0,
        userSelect: "none",
        ...style,
      }}
    >
      {emoji}
    </span>
  );
}
