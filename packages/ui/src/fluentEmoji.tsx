import React, { type CSSProperties } from "react";

export const QUICK_FLUENT_EMOJIS = ["👍", "❤️", "🎉"] as const;

export const FLUENT_EMOJI_PICKER_LIST = [
  "👍",
  "❤️",
  "🎉",
  "😂",
  "🔥",
  "👀",
  "🚀",
  "👏",
  "✨",
  "🙏",
  "💯",
  "💡",
  "✅",
  "🤔",
  "😮",
  "😢",
] as const;

export const FLUENT_EMOJI_LABELS: Record<string, string> = {
  "👍": "赞",
  "❤️": "喜欢",
  "🎉": "庆祝",
  "😂": "笑哭",
  "🔥": "火热",
  "👀": "围观",
  "🚀": "起飞",
  "👏": "鼓掌",
  "✨": "很棒",
  "🙏": "感谢",
  "💯": "满分",
  "💡": "灵感",
  "✅": "已完成",
  "🤔": "思考",
  "😮": "惊讶",
  "😢": "难过",
};

function normalizeEmojiKey(emoji: string): string {
  return emoji.trim().replace(/\uFE0F/g, "");
}

const FLUENT_EMOJI_RENDERERS: Record<string, () => React.ReactNode> = {
  // 👍 Thumbs Up
  "👍": () => (
    <>
      {/* Wrist / Palm Base */}
      <path
        d="M5.5 14.5C5.5 13.4 6.4 12.5 7.5 12.5H10.5V26.5H7.5C6.4 26.5 5.5 25.6 5.5 24.5V14.5Z"
        fill="#E08B1B"
      />
      {/* Main Hand & Thumb */}
      <path
        d="M10.5 12.8L14.4 6.2C15 5.1 16.3 4.6 17.5 5C18.9 5.5 19.6 7 19.1 8.4L17.9 11.5H23.7C25.3 11.5 26.5 12.8 26.3 14.4L25.1 23.4C24.8 25.2 23.3 26.5 21.5 26.5H11.5C10.9 26.5 10.5 26.1 10.5 25.5V12.8Z"
        fill="#FFB02E"
      />
      {/* Finger separation accents (flat warm amber) */}
      <rect x="20.2" y="15.2" width="5.4" height="1.3" rx="0.65" fill="#E08B1B" opacity="0.55" />
      <rect x="19.9" y="18.8" width="5.2" height="1.3" rx="0.65" fill="#E08B1B" opacity="0.55" />
      <rect x="19.5" y="22.3" width="4.8" height="1.3" rx="0.65" fill="#E08B1B" opacity="0.55" />
      {/* Subtle flat highlight on thumb */}
      <path
        d="M15.6 7.4C15.9 6.8 16.6 6.6 17.1 6.9"
        stroke="#FFD670"
        strokeWidth="1.4"
        strokeLinecap="round"
        fill="none"
      />
    </>
  ),

  // ❤️ Red Heart
  "❤": () => (
    <>
      <path
        d="M16 27.6C15.5 27.6 15 27.4 14.6 27.1C9.5 23.1 4 18.2 4 11.9C4 7.7 7.2 4.6 11.1 4.6C13.3 4.6 15.1 5.7 16 7.2C16.9 5.7 18.7 4.6 20.9 4.6C24.8 4.6 28 7.7 28 11.9C28 18.2 22.5 23.1 17.4 27.1C17 27.4 16.5 27.6 16 27.6Z"
        fill="#F8312F"
      />
      <path
        d="M9.3 8.1C8 8.9 7.2 10.3 7.2 11.9"
        stroke="#FF7875"
        strokeWidth="2.1"
        strokeLinecap="round"
        fill="none"
      />
    </>
  ),

  // 🎉 Party Popper
  "🎉": () => (
    <>
      {/* Popper Cone */}
      <path
        d="M5.4 26.6C4.9 26.9 4.3 26.4 4.6 25.8L10.3 11.6L20.4 21.7L5.4 26.6Z"
        fill="#FFB02E"
      />
      {/* Stripes on Cone */}
      <path d="M8.5 16.1L15.9 23.5L13.1 24.4L7.4 18.7L8.5 16.1Z" fill="#FF6723" />
      <path d="M6.4 21.3L10.5 25.4L8.1 26.1L5.6 23.6L6.4 21.3Z" fill="#FF6723" />
      {/* Cone Opening */}
      <ellipse
        cx="15.35"
        cy="16.65"
        rx="2.3"
        ry="7.1"
        transform="rotate(-45 15.35 16.65)"
        fill="#D92B2B"
      />
      {/* Confetti Ribbons & Shapes */}
      <path
        d="M15.8 11.8C16.5 9.2 18.4 7.5 21 6.8"
        stroke="#0074BA"
        strokeWidth="2.2"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d="M19.8 16.2C22.4 15.6 24.7 13.7 25.8 11.2"
        stroke="#00D26A"
        strokeWidth="2.2"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d="M18.4 13.4C20.2 12.1 22.1 10.9 24.1 10.3"
        stroke="#F8312F"
        strokeWidth="1.9"
        strokeLinecap="round"
        fill="none"
      />
      <circle cx="14.2" cy="7.2" r="1.8" fill="#8D65C5" />
      <circle cx="25.2" cy="17.2" r="1.7" fill="#F8312F" />
      <rect
        x="22.4"
        y="5.2"
        width="3.2"
        height="3.2"
        rx="0.7"
        transform="rotate(20 24 6.8)"
        fill="#FFB02E"
      />
      <circle cx="21.6" cy="21.4" r="1.4" fill="#0074BA" />
    </>
  ),

  // 😂 Face with Tears of Joy
  "😂": () => (
    <>
      <circle cx="16" cy="16" r="12.5" fill="#FFB02E" />
      {/* Happy squinting eyes */}
      <path
        d="M9.6 13.2L12.6 11.7L9.8 10.2"
        stroke="#402A32"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <path
        d="M22.4 13.2L19.4 11.7L22.2 10.2"
        stroke="#402A32"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      {/* Open laughing mouth */}
      <path
        d="M9.4 16.5C9.4 16.1 9.8 15.8 10.2 15.8H21.8C22.2 15.8 22.6 16.1 22.6 16.5C22.3 21.1 19.6 24 16 24C12.4 24 9.7 21.1 9.4 16.5Z"
        fill="#6A3142"
      />
      {/* Upper teeth */}
      <path d="M10.4 16.5H21.6V18.4C21.6 18.8 21.2 19 20.8 19H11.2C10.8 19 10.4 18.8 10.4 18.4V16.5Z" fill="#FFFFFF" />
      {/* Tongue */}
      <path d="M12.5 22.4C13.5 21.1 14.7 20.6 16 20.6C17.3 20.6 18.5 21.1 19.5 22.4C18.5 23.4 17.3 24 16 24C14.7 24 13.5 23.4 12.5 22.4Z" fill="#FF6B7B" />
      {/* Left & Right Tears */}
      <path
        d="M8.8 14.1C6.5 14.3 4.3 15.7 3.7 17.8C3.2 19.4 4.2 20.9 5.7 21.2C7.2 21.4 8.5 20.4 8.9 18.8C9.2 17.5 9.2 15.7 8.8 14.1Z"
        fill="#00A6ED"
      />
      <path
        d="M23.2 14.1C25.5 14.3 27.7 15.7 28.3 17.8C28.8 19.4 27.8 20.9 26.3 21.2C24.8 21.4 23.5 20.4 23.1 18.8C22.8 17.5 22.8 15.7 23.2 14.1Z"
        fill="#00A6ED"
      />
    </>
  ),

  // 🔥 Fire
  "🔥": () => (
    <>
      <path
        d="M16.4 3.6C16.8 7.4 14.7 9.6 13.3 11.4C12.3 12.6 11.9 13.9 12.1 15.2C10.8 14.4 10.1 13 10.3 11.2C7.5 13.4 6.2 16.5 6.5 19.8C6.9 24.4 10.9 28 16 28C21.5 28 25.6 24.1 25.6 18.9C25.6 14.4 23.2 11.1 20.6 8.3C18.9 6.6 17.6 5.1 16.4 3.6Z"
        fill="#F8312F"
      />
      <path
        d="M16.8 10.4C16.8 12.8 15.4 14.2 14.5 15.5C13.7 16.6 13.5 17.9 13.9 19C12.9 18.4 12.4 17.3 12.6 16.1C10.5 17.7 9.8 19.9 10.1 22.2C10.5 25.4 13 27.6 16.1 27.6C19.8 27.6 22.5 24.9 22.5 21.2C22.5 17.6 20.3 14.7 16.8 10.4Z"
        fill="#FF7A1A"
      />
      <path
        d="M16.1 17.3C14.1 19.3 13 21.3 13.2 23.5C13.4 25.6 14.7 27.2 16.2 27.2C18.2 27.2 19.6 25.5 19.6 23.2C19.6 21 18.3 19.2 16.1 17.3Z"
        fill="#FFD02F"
      />
    </>
  ),

  // 👀 Eyes
  "👀": () => (
    <>
      {/* Left eye */}
      <ellipse cx="10.2" cy="16" rx="6.1" ry="9.4" fill="#FFFFFF" stroke="#D5CEDE" strokeWidth="1.2" />
      <ellipse cx="8.2" cy="16.4" rx="3.1" ry="4.1" fill="#2B2630" />
      <circle cx="9.2" cy="14.7" r="1.05" fill="#FFFFFF" />
      {/* Right eye */}
      <ellipse cx="21.8" cy="16" rx="6.1" ry="9.4" fill="#FFFFFF" stroke="#D5CEDE" strokeWidth="1.2" />
      <ellipse cx="19.8" cy="16.4" rx="3.1" ry="4.1" fill="#2B2630" />
      <circle cx="20.8" cy="14.7" r="1.05" fill="#FFFFFF" />
    </>
  ),

  // 🚀 Rocket
  "🚀": () => (
    <>
      {/* Exhaust Flame */}
      <path d="M9.6 22.4L5.2 26.8C5 27 4.7 26.9 4.8 26.6L6.6 19.6L12.4 25.4L5.4 27.2" fill="#FF6723" />
      <path d="M8.8 21.6L5.8 26.2L10.4 23.2L8.8 21.6Z" fill="#FFD02F" />
      {/* Side Fins */}
      <path d="M12.2 13.4L6.8 14.8L5.4 18.6L10.4 19.2L12.2 13.4Z" fill="#F8312F" />
      <path d="M18.6 19.8L17.2 25.2L13.4 26.6L12.8 21.6L18.6 19.8Z" fill="#F8312F" />
      {/* Fuselage */}
      <path
        d="M26.6 5.4C22.4 5.5 17.9 7.6 14.4 11.1L9.6 15.9L16.1 22.4L20.9 17.6C24.4 14.1 26.5 9.6 26.6 5.4Z"
        fill="#F3EEF8"
      />
      {/* Lower Fuselage Shade */}
      <path
        d="M26.6 5.4L12.8 19.2L16.1 22.4L20.9 17.6C24.4 14.1 26.5 9.6 26.6 5.4Z"
        fill="#DDD5E8"
      />
      {/* Red Nose Cone */}
      <path d="M26.6 5.4C24.4 5.5 22.2 6.2 20.2 7.3L24.7 11.8C25.8 9.8 26.5 7.6 26.6 5.4Z" fill="#F8312F" />
      {/* Engine Nozzle */}
      <path d="M10.4 16.7L15.3 21.6L13.4 23.5L8.5 18.6L10.4 16.7Z" fill="#5A5263" />
      {/* Window */}
      <circle cx="18.6" cy="13.4" r="3" fill="#4A5568" />
      <circle cx="18.6" cy="13.4" r="2" fill="#00A6ED" />
    </>
  ),

  // 👏 Clapping Hands
  "👏": () => (
    <>
      {/* Motion rays */}
      <path d="M12.5 4.2L13.6 7.4" stroke="#FF6723" strokeWidth="2" strokeLinecap="round" />
      <path d="M17.8 3.6L17.4 7" stroke="#FF6723" strokeWidth="2" strokeLinecap="round" />
      <path d="M22.5 5.4L20.5 8.1" stroke="#FF6723" strokeWidth="2" strokeLinecap="round" />
      {/* Back hand */}
      <path
        d="M15.4 9.2L22.6 16.4C24.9 18.7 24.9 22.4 22.6 24.7C20.3 27 16.6 27 14.3 24.7L9.3 19.7C8.6 19 8.6 17.9 9.3 17.2L10.3 16.2L13.1 10.2C13.6 9.1 14.6 8.4 15.4 9.2Z"
        fill="#E08B1B"
      />
      {/* Front hand */}
      <path
        d="M12.2 10.6L19.8 18.2C22 20.4 22 24 19.8 26.2C17.6 28.4 14 28.4 11.8 26.2L6.6 21C5.9 20.3 5.9 19.2 6.6 18.5L10.4 11.3C10.9 10.3 11.6 10 12.2 10.6Z"
        fill="#FFB02E"
      />
      {/* Thumb accent */}
      <path
        d="M11.6 14.2L16.3 18.9"
        stroke="#E08B1B"
        strokeWidth="1.4"
        strokeLinecap="round"
        opacity="0.6"
      />
    </>
  ),

  // ✨ Sparkles
  "✨": () => (
    <>
      {/* Main large 4-point star */}
      <path
        d="M13 5C13.7 10.4 15.6 12.3 21 13C15.6 13.7 13.7 15.6 13 21C12.3 15.6 10.4 13.7 5 13C10.4 12.3 12.3 10.4 13 5Z"
        fill="#FFB02E"
      />
      {/* Top-right star */}
      <path
        d="M23.5 4.5C23.9 7.3 24.7 8.1 27.5 8.5C24.7 8.9 23.9 9.7 23.5 12.5C23.1 9.7 22.3 8.9 19.5 8.5C22.3 8.1 23.1 7.3 23.5 4.5Z"
        fill="#FFD02F"
      />
      {/* Bottom-right star */}
      <path
        d="M22 17C22.5 20.5 23.5 21.5 27 22C23.5 22.5 22.5 23.5 22 27C21.5 23.5 20.5 22.5 17 22C20.5 21.5 21.5 20.5 22 17Z"
        fill="#FF9F1C"
      />
    </>
  ),

  // 🙏 Folded Hands
  "🙏": () => (
    <>
      {/* Left palm */}
      <path
        d="M15.8 6.4C15.8 5.4 14.7 4.9 13.9 5.5L8.2 18.5C7.7 19.7 8.1 21.1 9.2 21.8L12.6 24H15.8V6.4Z"
        fill="#FFB02E"
      />
      {/* Right palm */}
      <path
        d="M16.2 6.4C16.2 5.4 17.3 4.9 18.1 5.5L23.8 18.5C24.3 19.7 23.9 21.1 22.8 21.8L19.4 24H16.2V6.4Z"
        fill="#F39A1F"
      />
      {/* Center crease */}
      <rect x="15.5" y="6.2" width="1" height="17.8" fill="#D97B12" opacity="0.65" />
      {/* Blue sleeves */}
      <path d="M5 23.4L11.5 20.5L13.8 27H5V23.4Z" fill="#0074BA" />
      <path d="M27 23.4L20.5 20.5L18.2 27H27V23.4Z" fill="#005B94" />
    </>
  ),

  // 💯 Hundred Points
  "💯": () => (
    <>
      {/* "1" */}
      <path
        d="M7.8 9.2L5.2 19.6"
        stroke="#F8312F"
        strokeWidth="3.1"
        strokeLinecap="round"
      />
      {/* First "0" */}
      <ellipse
        cx="14.4"
        cy="14.4"
        rx="3.3"
        ry="5.3"
        transform="rotate(11 14.4 14.4)"
        fill="none"
        stroke="#F8312F"
        strokeWidth="2.9"
      />
      {/* Second "0" */}
      <ellipse
        cx="23.2"
        cy="14.4"
        rx="3.3"
        ry="5.3"
        transform="rotate(11 23.2 14.4)"
        fill="none"
        stroke="#F8312F"
        strokeWidth="2.9"
      />
      {/* Double underline */}
      <path
        d="M5.4 23.2C11.4 22.2 19.2 22.1 26.4 23"
        stroke="#F8312F"
        strokeWidth="2.4"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d="M6.8 26.8C12.4 26 19.2 25.9 25.2 26.6"
        stroke="#F8312F"
        strokeWidth="2.4"
        strokeLinecap="round"
        fill="none"
      />
    </>
  ),

  // 💡 Light Bulb
  "💡": () => (
    <>
      {/* Bulb glass */}
      <path
        d="M16 4C11 4 7 8 7 13C7 16.3 8.8 19.1 11.4 20.7C11.8 21 12 21.4 12 21.9V22.5H20V21.9C20 21.4 20.2 21 20.6 20.7C23.2 19.1 25 16.3 25 13C25 8 21 4 16 4Z"
        fill="#FFD02F"
      />
      {/* Flat shine highlight */}
      <path
        d="M11 10.6C11.6 8.8 13.1 7.6 15 7.3"
        stroke="#FFF4B8"
        strokeWidth="2"
        strokeLinecap="round"
        fill="none"
      />
      {/* Inner filament */}
      <path
        d="M13.5 14.5L15 16.5L16 14.5L17 16.5L18.5 14.5"
        stroke="#E08B1B"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
      <path d="M14.5 16.5V22.5M17.5 16.5V22.5" stroke="#E08B1B" strokeWidth="1.3" />
      {/* Screw base */}
      <rect x="11.5" y="22.2" width="9" height="2.2" rx="1.1" fill="#B4ACBC" />
      <rect x="12" y="24.8" width="8" height="2" rx="1" fill="#8E8599" />
      <path d="M13.6 26.8H18.4C18.1 28 17.2 28.6 16 28.6C14.8 28.6 13.9 28 13.6 26.8Z" fill="#5A5263" />
    </>
  ),

  // ✅ Check Mark Button
  "✅": () => (
    <>
      <rect x="3.5" y="3.5" width="25" height="25" rx="6.5" fill="#00D26A" />
      <path
        d="M10.2 16.4L14.2 20.4L22.2 11.8"
        stroke="#FFFFFF"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    </>
  ),

  // 🤔 Thinking Face
  "🤔": () => (
    <>
      <circle cx="16" cy="15.5" r="12" fill="#FFB02E" />
      {/* Asymmetrical brows */}
      <path d="M9.6 11.2C10.5 10.1 12 9.8 13.3 10.4" stroke="#402A32" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      <path d="M18.8 11.8C20 11.4 21.4 11.5 22.4 12.1" stroke="#402A32" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      {/* Eyes looking slightly up-left */}
      <circle cx="11.7" cy="13.9" r="1.7" fill="#402A32" />
      <circle cx="20.3" cy="14.2" r="1.7" fill="#402A32" />
      {/* Slight tilted pensive mouth */}
      <path d="M13.2 19.6C15 19.1 17 19.1 18.8 19.8" stroke="#402A32" strokeWidth="1.7" strokeLinecap="round" fill="none" />
      {/* Thinking hand on chin */}
      <path
        d="M7.6 22.8L10.3 20.3C10.9 19.7 11.9 19.8 12.4 20.4C12.8 21 12.7 21.8 12.1 22.3L11.5 22.8H17.4C18.3 22.8 19 23.4 19 24.3C19 25.1 18.3 25.7 17.4 25.7H15.2C15.6 26.6 15.1 27.9 13.8 28.2L9.8 28.8C8.3 29 7 27.9 6.8 26.4L6.6 24.7C6.5 23.9 6.9 23.3 7.6 22.8Z"
        fill="#E8921F"
      />
    </>
  ),

  // 😮 Face with Open Mouth
  "😮": () => (
    <>
      <circle cx="16" cy="16" r="12.5" fill="#FFB02E" />
      {/* Raised eyebrows */}
      <path d="M9.6 10.6C10.4 9.5 11.9 9.2 13.1 9.8" stroke="#402A32" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      <path d="M22.4 10.6C21.6 9.5 20.1 9.2 18.9 9.8" stroke="#402A32" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      {/* Eyes */}
      <circle cx="11.7" cy="14" r="1.8" fill="#402A32" />
      <circle cx="20.3" cy="14" r="1.8" fill="#402A32" />
      {/* Open O mouth */}
      <ellipse cx="16" cy="21.4" rx="3.1" ry="3.8" fill="#402A32" />
      <ellipse cx="16" cy="23.1" rx="1.8" ry="1.2" fill="#F8312F" opacity="0.85" />
    </>
  ),

  // 😢 Crying Face
  "😢": () => (
    <>
      <circle cx="16" cy="16" r="12.5" fill="#FFB02E" />
      {/* Worried brows */}
      <path d="M9.4 11.7C10.5 11.4 11.7 10.8 12.6 9.8" stroke="#402A32" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      <path d="M22.6 11.7C21.5 11.4 20.3 10.8 19.4 9.8" stroke="#402A32" strokeWidth="1.6" strokeLinecap="round" fill="none" />
      {/* Eyes */}
      <circle cx="11.7" cy="14.4" r="1.75" fill="#402A32" />
      <circle cx="20.3" cy="14.4" r="1.75" fill="#402A32" />
      {/* Sad mouth */}
      <path
        d="M12.2 22.2C13.2 20.4 14.5 19.7 16 19.7C17.5 19.7 18.8 20.4 19.8 22.2"
        stroke="#402A32"
        strokeWidth="1.85"
        strokeLinecap="round"
        fill="none"
      />
      {/* Teardrop */}
      <path
        d="M21.2 16.4C21.2 16.4 24.4 19.8 24.4 22.1C24.4 23.9 23 25.2 21.2 25.2C19.4 25.2 18 23.9 18 22.1C18 19.8 21.2 16.4 21.2 16.4Z"
        fill="#00A6ED"
      />
    </>
  ),
};

export function hasFluentEmoji(emoji: string): boolean {
  const key = normalizeEmojiKey(emoji);
  return Object.prototype.hasOwnProperty.call(FLUENT_EMOJI_RENDERERS, key);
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
  const key = normalizeEmojiKey(emoji);
  const renderGlyph = FLUENT_EMOJI_RENDERERS[key];

  if (!renderGlyph) {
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
          fontSize: Math.round(size * 0.85),
          lineHeight: 1,
          flexShrink: 0,
          userSelect: "none",
          ...style,
        }}
      >
        {emoji}
      </span>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={className}
      style={{
        display: "inline-block",
        verticalAlign: "middle",
        flexShrink: 0,
        userSelect: "none",
        ...style,
      }}
    >
      {renderGlyph()}
    </svg>
  );
}
