import React from "react";

type AvatarSize = "sm" | "md";

interface ModelAvatarProps {
  modelId: string | null | undefined;
  size?: AvatarSize;
  className?: string;
}

// Returns which "family" a model belongs to
export function getModelFamily(modelId: string | null | undefined): "gemini" | "claude" | "openai" | "deepseek" | "default" {
  if (!modelId) return "default";
  const id = modelId.toLowerCase();
  if (id.includes("gemini") || id.startsWith("google/")) return "gemini";
  if (id.includes("claude") || id.startsWith("anthropic/")) return "claude";
  if (id.includes("gpt") || id.startsWith("openai/") || id.includes("o1") || id.includes("o3") || id.includes("o4")) return "openai";
  if (id.includes("deepseek")) return "deepseek";
  return "default";
}

export function getModelFamilyColors(family: ReturnType<typeof getModelFamily>) {
  switch (family) {
    case "gemini":   return { bg: "bg-blue-500/12 dark:bg-blue-500/20",       ring: "ring-blue-500/35",    border: "border-blue-500/30",    text: "text-blue-600 dark:text-blue-400" };
    case "claude":   return { bg: "bg-amber-500/12 dark:bg-amber-500/20",     ring: "ring-amber-500/35",   border: "border-amber-500/30",   text: "text-amber-600 dark:text-amber-400" };
    case "openai":   return { bg: "bg-emerald-500/12 dark:bg-emerald-500/20", ring: "ring-emerald-500/35", border: "border-emerald-500/30", text: "text-emerald-600 dark:text-emerald-400" };
    case "deepseek": return { bg: "bg-indigo-500/12 dark:bg-indigo-500/20",   ring: "ring-indigo-500/35",  border: "border-indigo-500/30",  text: "text-indigo-600 dark:text-indigo-400" };
    default:         return { bg: "bg-primary/10",                             ring: "ring-primary/20",     border: "border-primary/20",     text: "text-primary" };
  }
}

// ── Gemini "G" mark ─────────────────────────────────────────────────────────
function GeminiIcon({ size }: { size: AvatarSize }) {
  const s = size === "sm" ? 14 : 18;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="gem-grad" x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4285F4" />
          <stop offset="50%" stopColor="#9B72CB" />
          <stop offset="100%" stopColor="#EA4335" />
        </linearGradient>
      </defs>
      {/* Four-pointed star / sparkle — Gemini's iconic shape */}
      <path
        d="M12 2C12 2 13.5 8.5 19 12C13.5 15.5 12 22 12 22C12 22 10.5 15.5 5 12C10.5 8.5 12 2 12 2Z"
        fill="url(#gem-grad)"
      />
    </svg>
  );
}

// ── Claude stylised "C" ──────────────────────────────────────────────────────
function ClaudeIcon({ size }: { size: AvatarSize }) {
  const s = size === "sm" ? 14 : 18;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="12" cy="12" r="10" fill="#D97706" opacity="0.15" />
      <path
        d="M16.5 8.5C15.2 7 13.2 6.5 11 7C8 7.8 6 10.5 6.5 13.5C7 16.5 9.8 18.5 12.8 18C14.8 17.6 16.4 16.3 17 14.5"
        stroke="#D97706"
        strokeWidth="2.2"
        strokeLinecap="round"
        fill="none"
      />
      {/* dot accent */}
      <circle cx="17.2" cy="8.8" r="1.4" fill="#F59E0B" />
    </svg>
  );
}

// ── OpenAI "bloom" mark ──────────────────────────────────────────────────────
function OpenAIIcon({ size }: { size: AvatarSize }) {
  const s = size === "sm" ? 14 : 18;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      {/* Simplified OpenAI logo path */}
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 3a9 9 0 100 18A9 9 0 0012 3zm0 2a7 7 0 110 14A7 7 0 0112 5zm0 2a5 5 0 100 10A5 5 0 0012 7zm0 2a3 3 0 110 6A3 3 0 0112 9z"
        fill="#10B981"
        opacity="0.9"
      />
    </svg>
  );
}

// ── DeepSeek wave mark ───────────────────────────────────────────────────────
function DeepSeekIcon({ size }: { size: AvatarSize }) {
  const s = size === "sm" ? 14 : 18;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="ds-grad" x1="2" y1="12" x2="22" y2="12" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#6366F1" />
          <stop offset="100%" stopColor="#818CF8" />
        </linearGradient>
      </defs>
      {/* D-shape + wave inside */}
      <path
        d="M7 4h5c3.9 0 7 3.1 7 8s-3.1 8-7 8H7V4z"
        stroke="url(#ds-grad)"
        strokeWidth="2"
        fill="none"
      />
      <path
        d="M10.5 10.5c1-1 2 1 3 0s2-1 2-1"
        stroke="url(#ds-grad)"
        strokeWidth="1.8"
        strokeLinecap="round"
        fill="none"
      />
      <path
        d="M10.5 13.5c1-1 2 1 3 0s2-1 2-1"
        stroke="url(#ds-grad)"
        strokeWidth="1.8"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}

// ── Generic fallback ─────────────────────────────────────────────────────────
function DefaultIcon({ size }: { size: AvatarSize }) {
  const s = size === "sm" ? 14 : 16;
  return (
    <svg width={s} height={s} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="12" cy="8" r="4" stroke="currentColor" strokeWidth="2" />
      <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// ── Main exported component ──────────────────────────────────────────────────
export function ModelAvatar({ modelId, size = "md", className = "" }: ModelAvatarProps) {
  const family = getModelFamily(modelId);
  const colors = getModelFamilyColors(family);
  const dim = size === "sm" ? "w-6 h-6" : "w-8 h-8";

  return (
    <div
      className={`${dim} rounded-full flex items-center justify-center flex-shrink-0 ring-1 ${colors.bg} ${colors.ring} ${className}`}
      title={modelId ?? "AI"}
    >
      {family === "gemini"   && <GeminiIcon size={size} />}
      {family === "claude"   && <ClaudeIcon size={size} />}
      {family === "openai"   && <OpenAIIcon size={size} />}
      {family === "deepseek" && <DeepSeekIcon size={size} />}
      {family === "default"  && (
        <span className={`${colors.text}`}>
          <DefaultIcon size={size} />
        </span>
      )}
    </div>
  );
}
