import React, { useState, useEffect, useMemo, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useListOpenrouterConversations,
  useCreateOpenrouterConversation,
  useDeleteOpenrouterConversation,
  usePatchOpenrouterConversation,
  useImportOpenrouterConversation,
  useListOpenrouterMessages,
  getListOpenrouterConversationsQueryKey,
  getListOpenrouterMessagesQueryKey,
  getGetOpenrouterConversationQueryKey,
  useGetOpenrouterConversation,
  type ConversationExportPayload,
} from "@workspace/api-client-react";
import { useChatStream } from "@/hooks/useChatStream";
import { useTheme } from "@/hooks/useTheme";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Input } from "@/components/ui/input";
import {
  Plus, MessageSquare, Trash2, Send, Loader2, Bot, User, BrainCircuit, Square,
  Sun, Moon, Image as ImageIcon, ImageOff, Settings2, Settings, ChevronDown, ChevronUp,
  ChevronsDownUp, ChevronsUpDown, Code2, Type as TypeIcon, Eye, EyeOff, Users,
  Sparkles, MoreVertical, Copy, Check, FileDown, Globe, Bookmark, BookmarkCheck, Pencil,
} from "lucide-react";
import { ModelAvatar, getModelFamily, getModelFamilyColors } from "@/components/ModelAvatar";
import { SettingsDialog } from "@/components/SettingsDialog";
import {
  type Provider,
  loadProviders,
  findProviderForModel,
} from "@/lib/providers";
import {
  useUpdateOpenrouterMessage,
  useDeleteOpenrouterMessage,
} from "@workspace/api-client-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
  SelectGroup, SelectLabel, SelectSeparator,
} from "@/components/ui/select";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeRaw from "rehype-raw";
import { MessageOutline } from "@/components/MessageOutline";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type TextHighlight = { id: string; messageId: number; text: string };

type HastNode = { type: string; value?: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] };
type HastSeg = { text: string; hlId: string | null };

function splitByHighlights(text: string, highlights: TextHighlight[]): HastSeg[] {
  let segs: HastSeg[] = [{ text, hlId: null }];
  for (const hl of highlights) {
    if (!hl.text) continue;
    const next: HastSeg[] = [];
    for (const seg of segs) {
      if (seg.hlId !== null) { next.push(seg); continue; }
      const parts = seg.text.split(hl.text);
      for (let i = 0; i < parts.length; i++) {
        if (parts[i]) next.push({ text: parts[i], hlId: null });
        if (i < parts.length - 1) next.push({ text: hl.text, hlId: hl.id });
      }
    }
    segs = next;
  }
  return segs;
}

function processHastNode(node: HastNode, highlights: TextHighlight[], insideCode = false) {
  if (!node.children) return;
  const isCode = node.tagName === "code" || node.tagName === "pre";
  const newChildren: HastNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && !insideCode && !isCode && child.value) {
      const segs = splitByHighlights(child.value, highlights);
      if (segs.length === 1 && segs[0].hlId === null) {
        newChildren.push(child);
      } else {
        for (const seg of segs) {
          if (seg.hlId !== null) {
            newChildren.push({ type: "element", tagName: "mark", properties: { className: ["chat-hl"], "data-hl-id": seg.hlId }, children: [{ type: "text", value: seg.text }] });
          } else {
            newChildren.push({ type: "text", value: seg.text });
          }
        }
      }
    } else {
      newChildren.push(child);
      processHastNode(child, highlights, insideCode || isCode);
    }
  }
  node.children = newChildren;
}

function makeHighlightPlugin(highlights: TextHighlight[]) {
  return () => (tree: HastNode) => {
    if (highlights.length) processHastNode(tree, highlights);
  };
}

const MODELS = [
  { id: "google/gemini-3.1-pro-preview", name: "Gemini 3.1 Pro", short: "Gemini", contextWindow: 1_000_000 },
  { id: "anthropic/claude-opus-4.6", name: "Claude Opus 4.6", short: "Claude", contextWindow: 200_000 },
];

const GEMINI_ID = "google/gemini-3.1-pro-preview";
const CLAUDE_ID = "anthropic/claude-opus-4.6";

const DEFAULT_CONTEXT = 200_000;

function getModelMeta(id: string | null | undefined) {
  return MODELS.find((m) => m.id === id);
}

// 5-color palette cycling for roundtable participants
const ROUNDTABLE_TONES = [
  { ring: "ring-sky-500/30",     bg: "bg-sky-500/10",     text: "text-sky-700 dark:text-sky-400",         border: "border-sky-500/30"     },
  { ring: "ring-amber-500/30",   bg: "bg-amber-500/10",   text: "text-amber-700 dark:text-amber-400",     border: "border-amber-500/30"   },
  { ring: "ring-emerald-500/30", bg: "bg-emerald-500/10", text: "text-emerald-700 dark:text-emerald-400", border: "border-emerald-500/30" },
  { ring: "ring-violet-500/30",  bg: "bg-violet-500/10",  text: "text-violet-700 dark:text-violet-400",   border: "border-violet-500/30"  },
  { ring: "ring-rose-500/30",    bg: "bg-rose-500/10",    text: "text-rose-700 dark:text-rose-400",       border: "border-rose-500/30"    },
] as const;

const DEFAULT_TONE = { ring: "ring-primary/20", bg: "bg-primary/10", text: "text-primary", border: "border-primary/20" };

type Tone = { ring: string; bg: string; text: string; border: string };

function modelToneByIndex(index: number): Tone {
  if (index < 0) return DEFAULT_TONE;
  return ROUNDTABLE_TONES[index % ROUNDTABLE_TONES.length] as Tone;
}

// Parse secondaryModel (plain string or JSON array) into full list of roundtable model IDs
function getRoundtableModelList(conv: { model: string; secondaryModel?: string | null } | null): string[] {
  if (!conv) return [];
  const models: string[] = [conv.model];
  if (conv.secondaryModel) {
    if (conv.secondaryModel.startsWith("[")) {
      try {
        const extra = JSON.parse(conv.secondaryModel);
        if (Array.isArray(extra)) models.push(...extra.filter((m: unknown) => typeof m === "string"));
      } catch { /* fallback: treat as plain model id */ }
    } else {
      models.push(conv.secondaryModel);
    }
  }
  return models;
}

function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 1.7 + other / 4);
}

function formatTokens(n: number): string {
  if (n < 1000) return `${n}`;
  if (n < 10_000) return `${(n / 1000).toFixed(2)}k`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

// Render plain text with text-span highlights as React nodes (safe, no innerHTML)
function renderPlainWithHighlights(
  text: string,
  highlights: Array<{ id: string; text: string }>,
): React.ReactNode {
  if (!highlights.length) return text;
  type Seg = { text: string; hlId?: string };
  let segments: Seg[] = [{ text }];
  for (const hl of highlights) {
    if (!hl.text) continue;
    const expanded: Seg[] = [];
    for (const seg of segments) {
      if (seg.hlId) { expanded.push(seg); continue; }
      const parts = seg.text.split(hl.text);
      for (let i = 0; i < parts.length; i++) {
        if (parts[i]) expanded.push({ text: parts[i] });
        if (i < parts.length - 1) expanded.push({ text: hl.text, hlId: hl.id });
      }
    }
    segments = expanded;
  }
  return segments.map((seg, i) =>
    seg.hlId
      ? <mark key={i} className="chat-hl" data-hl-id={seg.hlId}>{seg.text}</mark>
      : <React.Fragment key={i}>{seg.text}</React.Fragment>
  );
}

function formatRelativeTime(input: string | Date): string {
  const t = typeof input === "string" ? new Date(input).getTime() : input.getTime();
  if (!Number.isFinite(t)) return "";
  const diff = Date.now() - t;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  const d = new Date(t);
  const now = new Date();
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

type SystemPreset = { id: string; name: string; content: string };
const SYSTEM_PRESETS_KEY = "system-presets";

function loadSystemPresets(): SystemPreset[] {
  try {
    const raw = localStorage.getItem(SYSTEM_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is SystemPreset =>
        p && typeof p.id === "string" && typeof p.name === "string" && typeof p.content === "string",
    );
  } catch {
    return [];
  }
}

function saveSystemPresets(presets: SystemPreset[]) {
  try {
    localStorage.setItem(SYSTEM_PRESETS_KEY, JSON.stringify(presets));
  } catch {
    /* ignore quota errors */
  }
}

export function ChatPage() {
  const queryClient = useQueryClient();
  const { theme, background, toggleTheme, setBackground } = useTheme();
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);
  const draftKey = (id: number | null) => `chat-draft:${id ?? "new"}`;
  const [input, setInput] = useState<string>(() => {
    try {
      return localStorage.getItem(`chat-draft:new`) || "";
    } catch {
      return "";
    }
  });
  const [selectedModel, setSelectedModel] = useState(MODELS[0].id);
  const [conversationMode, setConversationMode] = useState<"single" | "roundtable">("single");
  const [roundtableModels, setRoundtableModels] = useState<string[]>([MODELS[0].id, MODELS[1]?.id ?? MODELS[0].id]);
  const [changingModelOpen, setChangingModelOpen] = useState(false);
  const [draftModels, setDraftModels] = useState<string[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const importFileRef = useRef<HTMLInputElement>(null);
  const [systemPrompt, setSystemPrompt] = useState("");
  const [showSystemPrompt, setShowSystemPrompt] = useState(false);
  const [systemPresets, setSystemPresets] = useState<SystemPreset[]>(() => loadSystemPresets());
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [savePresetOpen, setSavePresetOpen] = useState(false);
  const [savePresetName, setSavePresetName] = useState("");
  const [pendingDeletePresetId, setPendingDeletePresetId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [collapsedMsgs, setCollapsedMsgs] = useState<Set<number>>(new Set());

  // Per-conversation highlighted messages, persisted in localStorage
  const [highlightedMsgs, setHighlightedMsgs] = useState<Set<number>>(() => new Set());

  // Load/save highlights whenever active conversation changes
  useEffect(() => {
    if (!activeConversationId) { setHighlightedMsgs(new Set()); return; }
    try {
      const raw = localStorage.getItem(`highlights-${activeConversationId}`);
      setHighlightedMsgs(raw ? new Set(JSON.parse(raw) as number[]) : new Set());
    } catch { setHighlightedMsgs(new Set()); }
  }, [activeConversationId]);

  const toggleHighlight = (id: number) => {
    setHighlightedMsgs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      try {
        if (activeConversationId)
          localStorage.setItem(`highlights-${activeConversationId}`, JSON.stringify([...next]));
      } catch {}
      return next;
    });
  };

  // ── Text-span highlights ────────────────────────────────────────────────
  const [textHighlights, setTextHighlights] = useState<TextHighlight[]>([]);
  const [selectionPopup, setSelectionPopup] = useState<{ messageId: number; x: number; y: number; text: string } | null>(null);
  const [highlightPanelOpen, setHighlightPanelOpen] = useState(false);

  useEffect(() => {
    setSelectionPopup(null);
    if (!activeConversationId) { setTextHighlights([]); return; }
    try {
      const raw = localStorage.getItem(`text-spans-${activeConversationId}`);
      setTextHighlights(raw ? (JSON.parse(raw) as TextHighlight[]) : []);
    } catch { setTextHighlights([]); }
  }, [activeConversationId]);

  const saveTextHighlights = (hs: TextHighlight[]) => {
    try {
      if (activeConversationId)
        localStorage.setItem(`text-spans-${activeConversationId}`, JSON.stringify(hs));
    } catch {}
  };

  const addTextHighlight = (hl: TextHighlight) => {
    setTextHighlights((prev) => {
      const next = [...prev, hl];
      saveTextHighlights(next);
      return next;
    });
  };

  const removeTextHighlight = (id: string) => {
    setTextHighlights((prev) => {
      const next = prev.filter((h) => h.id !== id);
      saveTextHighlights(next);
      return next;
    });
  };

  // Dismiss selection popup when clicking outside of it
  useEffect(() => {
    if (!selectionPopup) return;
    const handler = (e: MouseEvent) => {
      const popup = document.querySelector("[data-popup='text-highlight']");
      if (popup && popup.contains(e.target as Node)) return;
      setSelectionPopup(null);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [selectionPopup]);

  // Handle text selection inside a message bubble
  const handleMsgMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
    const sel = window.getSelection();
    const selectedText = sel?.toString().trim() ?? "";
    if (!selectedText || selectedText.length < 2) { setSelectionPopup(null); return; }
    // Walk up to find data-msg-id
    let el: Element | null = sel!.anchorNode?.parentElement ?? null;
    while (el && !el.getAttribute("data-msg-id")) el = el.parentElement;
    const msgId = el ? parseInt(el.getAttribute("data-msg-id") ?? "", 10) : NaN;
    if (!Number.isFinite(msgId)) { setSelectionPopup(null); return; }
    setSelectionPopup({ messageId: msgId, text: selectedText, x: e.clientX, y: e.clientY });
  };

  // Scroll to and flash a highlight span
  const navigateToHighlight = (hl: TextHighlight) => {
    const msgEl = document.querySelector(`[data-msg-id="${hl.messageId}"]`);
    if (msgEl) msgEl.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => {
      const markEl = document.querySelector(`mark[data-hl-id="${hl.id}"]`);
      if (markEl) {
        markEl.scrollIntoView({ behavior: "smooth", block: "center" });
        markEl.classList.remove("chat-hl-flash");
        void (markEl as HTMLElement).offsetWidth; // reflow
        markEl.classList.add("chat-hl-flash");
      }
    }, 350);
  };

  const toggleCollapse = (id: number) => {
    setCollapsedMsgs((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const isLongMessage = (content: string) =>
    content.length > 200 || (content.match(/\n/g) || []).length >= 3;

  const [pendingDeleteId, setPendingDeleteId] = useState<number | null>(null);

  const [providers, setProviders] = useState<Provider[]>(() => loadProviders());
  const [settingsOpen, setSettingsOpen] = useState(false);

  const allModels = useMemo(() => {
    const builtin = MODELS.map((m) => ({
      id: m.id,
      name: m.name,
      providerName: "Replit OpenRouter",
      providerId: null as string | null,
    }));
    const custom = providers.flatMap((p) =>
      p.models
        .filter((m) => m.id.trim().length > 0 && m.selected !== false)
        .map((m) => ({
          id: m.id,
          name: m.label?.trim() || m.id,
          providerName: p.name || "未命名",
          providerId: p.id,
        })),
    );
    return [...builtin, ...custom];
  }, [providers]);

  const getModelDisplay = (id: string | null | undefined) => {
    if (!id) return null;
    const builtin = getModelMeta(id);
    if (builtin) return { name: builtin.name, short: builtin.short, contextWindow: builtin.contextWindow };
    const prov = findProviderForModel(providers, id);
    if (prov) {
      const m = prov.models.find((mm) => mm.id === id);
      const label = m?.label?.trim() || id;
      return { name: label, short: label, contextWindow: undefined as number | undefined };
    }
    return { name: id, short: id, contextWindow: undefined };
  };

  const getProviderConfigForModel = (
    modelId: string | null | undefined,
  ): { baseUrl: string; apiKey: string } | undefined => {
    if (!modelId) return undefined;
    const prov = findProviderForModel(providers, modelId);
    if (!prov) return undefined;
    if (!prov.baseUrl || !prov.apiKey) return undefined;
    return { baseUrl: prov.baseUrl, apiKey: prov.apiKey };
  };

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [inputMono, setInputMono] = useState<boolean>(() => {
    try {
      return localStorage.getItem("input-mono") === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem("input-mono", inputMono ? "1" : "0");
    } catch {}
  }, [inputMono]);

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const value = ta.value;
      const indent = "  ";

      if (e.shiftKey) {
        const lineStart = value.lastIndexOf("\n", start - 1) + 1;
        const before = value.slice(0, lineStart);
        const lineRest = value.slice(lineStart);
        if (lineRest.startsWith(indent)) {
          const next = before + lineRest.slice(indent.length);
          setInput(next);
          requestAnimationFrame(() => {
            ta.selectionStart = Math.max(lineStart, start - indent.length);
            ta.selectionEnd = Math.max(lineStart, end - indent.length);
          });
        } else if (lineRest.startsWith("\t")) {
          const next = before + lineRest.slice(1);
          setInput(next);
          requestAnimationFrame(() => {
            ta.selectionStart = Math.max(lineStart, start - 1);
            ta.selectionEnd = Math.max(lineStart, end - 1);
          });
        }
      } else {
        if (start !== end) {
          const lineStart = value.lastIndexOf("\n", start - 1) + 1;
          const block = value.slice(lineStart, end);
          const indented = block.replace(/^/gm, indent);
          const next = value.slice(0, lineStart) + indented + value.slice(end);
          setInput(next);
          requestAnimationFrame(() => {
            ta.selectionStart = start + indent.length;
            ta.selectionEnd = end + indent.length * (block.split("\n").length);
          });
        } else {
          const next = value.slice(0, start) + indent + value.slice(end);
          setInput(next);
          requestAnimationFrame(() => {
            ta.selectionStart = ta.selectionEnd = start + indent.length;
          });
        }
      }
    }
  };

  // Load draft when switching conversations
  useEffect(() => {
    try {
      const saved = localStorage.getItem(draftKey(activeConversationId));
      setInput(saved || "");
    } catch {
      setInput("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConversationId]);

  // Persist input to localStorage as user types
  useEffect(() => {
    try {
      const key = draftKey(activeConversationId);
      if (input) localStorage.setItem(key, input);
      else localStorage.removeItem(key);
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input, activeConversationId]);

  const { data: conversations, isLoading: isLoadingConversations } = useListOpenrouterConversations();
  const { data: messages, isLoading: isLoadingMessages } = useListOpenrouterMessages(
    activeConversationId as number,
    { query: { enabled: !!activeConversationId } },
  );
  const { data: activeConversation } = useGetOpenrouterConversation(
    activeConversationId as number,
    { query: { enabled: !!activeConversationId } },
  );

  const createConversation = useCreateOpenrouterConversation({
    mutation: {
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: getListOpenrouterConversationsQueryKey() });
        setActiveConversationId(data.id);
      },
    },
  });

  const deleteConversation = useDeleteOpenrouterConversation({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListOpenrouterConversationsQueryKey() });
        setActiveConversationId(null);
      },
    },
  });

  const patchConversation = usePatchOpenrouterConversation({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListOpenrouterConversationsQueryKey() });
        if (activeConversationId) {
          queryClient.invalidateQueries({
            queryKey: getGetOpenrouterConversationQueryKey(activeConversationId),
          });
        }
      },
    },
  });

  const importConversation = useImportOpenrouterConversation({
    mutation: {
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: getListOpenrouterConversationsQueryKey() });
        setActiveConversationId(data.id);
        setImportOpen(false);
        setImportText("");
        setImportError(null);
      },
      onError: () => setImportError("导入失败，请检查 JSON 格式是否正确。"),
    },
  });

  const handleBulkImport = async (parsed: { version: 1; conversations: unknown[]; messages: unknown[] }) => {
    try {
      const res = await fetch("/api/openrouter/conversations/bulk-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed),
      });
      if (!res.ok) {
        const msg = res.status === 413
          ? "文件过大，请联系管理员调整上传限制。"
          : await res.text();
        throw new Error(msg);
      }
      const result = await res.json() as { imported: number; conversations: Array<{ newId: number; title: string }> };
      setImportOpen(false);
      setImportText("");
      setImportError(null);
      // Force-refetch the sidebar list, then navigate to the first imported conversation
      await queryClient.invalidateQueries({ queryKey: getListOpenrouterConversationsQueryKey() });
      await queryClient.refetchQueries({ queryKey: getListOpenrouterConversationsQueryKey() });
      if (result.imported > 0 && result.conversations.length > 0) {
        setActiveConversationId(result.conversations[0].newId);
      }
    } catch {
      setImportError("批量导入失败，请检查 JSON 格式。");
    }
  };

  const { sendMessage, isStreaming, streamedContent, streamingModel, streamError, clearError, stopStream } = useChatStream();

  const updateMessage = useUpdateOpenrouterMessage({
    mutation: {
      onSuccess: () => {
        if (activeConversationId) {
          queryClient.invalidateQueries({
            queryKey: getListOpenrouterMessagesQueryKey(activeConversationId),
          });
        }
      },
    },
  });

  const toggleHidden = (msgId: number, currentHidden: boolean) => {
    updateMessage.mutate({ messageId: msgId, data: { hidden: !currentHidden } });
  };

  const deleteMessage = useDeleteOpenrouterMessage({
    mutation: {
      onSuccess: () => {
        if (activeConversationId) {
          queryClient.invalidateQueries({
            queryKey: getListOpenrouterMessagesQueryKey(activeConversationId),
          });
        }
      },
    },
  });

  const [pendingDeleteMsgId, setPendingDeleteMsgId] = useState<number | null>(null);
  const [copiedId, setCopiedId] = useState<number | "all" | null>(null);

  const formatMessageMarkdown = (m: {
    role: string;
    content: string;
    model?: string | null;
    hidden?: boolean;
  }): string => {
    const label =
      m.role === "user"
        ? "User"
        : m.role === "system"
          ? "System"
          : (m.model && getModelMeta(m.model)?.short) || "Assistant";
      const tag = m.hidden ? " _(hidden from context)_" : "";
    return `### ${label}${tag}\n\n${m.content}\n`;
  };

  const downloadConversationJson = async () => {
    if (!activeConversationId) return;
    try {
      const data = await fetch(`/api/openrouter/conversations/${activeConversationId}/export`);
      const json = await data.json() as ConversationExportPayload;
      const blob = new Blob([JSON.stringify(json, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `chat-${json.conversation.title.replace(/[^a-z0-9\u4e00-\u9fa5]/gi, "-").slice(0, 40)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // silently ignore
    }
  };

  const buildAllMarkdown = (): string => {
    if (!activeConversation || !messages) return "";
    const header = `# ${activeConversation.title}\n`;
    const meta: string[] = [];
    if (isRoundtable) {
      const names = rtModels.map((id) => getModelDisplay(id)?.short ?? id.split("/").pop() ?? id);
      meta.push(`> 模式：圆桌 · ${names.join(" × ")}`);
    } else {
      meta.push(`> 模型：${getModelMeta(activeConversation.model)?.name ?? activeConversation.model}`);
    }
    if (activeSystemPrompt) {
      meta.push(`> 系统提示：${activeSystemPrompt.replace(/\n/g, " ")}`);
    }
    const body = messages
      .map((m) => formatMessageMarkdown(m))
      .join("\n---\n\n");
    return `${header}\n${meta.join("\n")}\n\n---\n\n${body}`;
  };

  const writeToClipboard = async (text: string, id: number | "all") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    } catch {
      // Fallback: temporarily insert a textarea
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
        setCopiedId(id);
        setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
      } finally {
        document.body.removeChild(ta);
      }
    }
  };

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, streamedContent, isStreaming]);

  const handleNewChat = () => {
    setActiveConversationId(null);
    setSystemPrompt("");
    setActivePresetId(null);
    setShowSystemPrompt(false);
    setConversationMode("single");
  };

  // Unified send. In roundtable, targetModel decides who replies.
  // Empty content lets the user "pass the turn" without typing.
  const handleSendAs = async (targetModel?: string) => {
    const trimmed = input.trim();
    let targetConversationId = activeConversationId;

    // Need either input OR an existing conversation (for "pass turn" cases)
    if (!targetConversationId && !trimmed) return;

    if (!targetConversationId) {
      const title = trimmed.substring(0, 50);
      try {
        const isRoundtableMode = conversationMode === "roundtable";
        const rtList = isRoundtableMode && roundtableModels.length >= 2 ? roundtableModels : roundtableModels.slice(0, 1);
        const newConv = await createConversation.mutateAsync({
          data: {
            title,
            model: isRoundtableMode ? (rtList[0] ?? MODELS[0].id) : selectedModel,
            secondaryModel: isRoundtableMode && rtList.length > 1 ? JSON.stringify(rtList.slice(1)) : null,
            mode: conversationMode,
            systemPrompt: systemPrompt.trim() || null,
          },
        });
        targetConversationId = newConv.id;
        setActiveConversationId(newConv.id);
      } catch (err) {
        console.error("Failed to create conversation", err);
        return;
      }
    }

    const content = input;
    setInput("");
    try {
      localStorage.removeItem(draftKey(null));
      if (targetConversationId) localStorage.removeItem(draftKey(targetConversationId));
    } catch {}

    if (targetConversationId && content.trim()) {
      queryClient.setQueryData(
        getListOpenrouterMessagesQueryKey(targetConversationId),
        (old: any) => [
          ...(old || []),
          {
            id: Date.now(),
            conversationId: targetConversationId,
            role: "user",
            content,
            hidden: false,
            createdAt: new Date().toISOString(),
          },
        ],
      );
    }

    const modelForRequest = targetModel ?? activeConversation?.model ?? selectedModel;
    const providerCfg = getProviderConfigForModel(modelForRequest);

    sendMessage(content, targetConversationId, {
      ...(targetModel ? { targetModel } : {}),
      ...(providerCfg ? { provider: providerCfg } : {}),
    });
  };

  const handleSend = () => handleSendAs();

  const proseClass = theme === "dark" ? "prose-invert" : "";
  const activeSystemPrompt = activeConversation?.systemPrompt;

  const isRoundtable = activeConversation?.mode === "roundtable";

  // All model IDs participating in the active roundtable conversation
  const rtModels = useMemo(
    () => (isRoundtable && activeConversation ? getRoundtableModelList(activeConversation) : []),
    [isRoundtable, activeConversation],
  );

  // Token totals only count visible (non-hidden) messages
  const totalTokens = useMemo(() => {
    if (!messages) return 0;
    let total = estimateTokens(activeSystemPrompt || "");
    for (const m of messages) {
      if (m.hidden) continue;
      total += estimateTokens(m.content);
    }
    return total;
  }, [messages, activeSystemPrompt]);

  const ratioColor = (r: number) =>
    r >= 0.8
      ? "bg-destructive/15 text-destructive border-destructive/30"
      : r >= 0.5
        ? "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30"
        : "bg-muted/60 text-muted-foreground border-border";

  return (
    <div className="ink-bg flex h-screen bg-background text-foreground overflow-hidden font-sans">
      {/* Sidebar */}
      <div className="w-64 flex-shrink-0 border-r border-border bg-sidebar/80 backdrop-blur-md flex flex-col">
        <div className="p-4 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-2 font-semibold tracking-tight">
            <BrainCircuit className="w-5 h-5 text-primary" />
            <span>Think</span>
          </div>
        </div>

        <div className="p-4">
          <Button
            className="w-full justify-start shadow-sm"
            onClick={handleNewChat}
            data-testid="button-new-chat"
            variant={!activeConversationId ? "default" : "outline"}
          >
            <Plus className="w-4 h-4 mr-2" />
            New Chat
          </Button>
        </div>

        <ScrollArea className="flex-1 px-2">
          {isLoadingConversations ? (
            <div className="flex justify-center p-4">
              <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
            </div>
          ) : conversations && conversations.length > 0 ? (
            <div className="space-y-0.5 pb-4 pt-1">
              {!activeConversationId && (
                <div className="px-2 pb-1 text-[10px] font-medium tracking-wider uppercase text-muted-foreground/60 select-none">
                  历史对话
                </div>
              )}
              {conversations.map((conv) => {
                const isActive = activeConversationId === conv.id;
                return (
                  <div
                    key={conv.id}
                    className={`group relative flex items-center gap-2 pl-3 pr-1.5 py-2 rounded-lg cursor-pointer transition-all duration-150 ${
                      isActive
                        ? "bg-accent/80 text-accent-foreground shadow-sm"
                        : "hover:bg-muted/60 text-foreground/80 hover:text-foreground"
                    }`}
                    onClick={() => setActiveConversationId(conv.id)}
                    data-testid={`card-conversation-${conv.id}`}
                  >
                    {isActive && (
                      <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r-full bg-primary" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className={`truncate text-sm leading-snug ${isActive ? "font-medium" : ""}`}>
                        {conv.title || "新对话"}
                      </div>
                      {conv.createdAt && (
                        <div className="truncate text-[10px] text-muted-foreground/70 mt-0.5">
                          {formatRelativeTime(conv.createdAt)}
                        </div>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="opacity-0 group-hover:opacity-70 hover:!opacity-100 focus:opacity-100 hover:bg-destructive/10 h-6 w-6 flex-shrink-0 transition-opacity"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPendingDeleteId(conv.id);
                      }}
                      data-testid={`button-delete-conv-${conv.id}`}
                      title="删除该对话"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-muted-foreground hover:text-destructive" />
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground/70 select-none">
              还没有对话
              <br />
              点击上方「New Chat」开始
            </div>
          )}
        </ScrollArea>

        <div className="p-3 border-t border-border flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={toggleTheme}
              className="flex-1 justify-start text-xs"
              data-testid="button-toggle-theme"
            >
              {theme === "dark" ? <Sun className="w-4 h-4 mr-2" /> : <Moon className="w-4 h-4 mr-2" />}
              {theme === "dark" ? "Light" : "Dark"}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setBackground(background === "ink" ? "none" : "ink")}
              className="flex-1 justify-start text-xs"
              data-testid="button-toggle-bg"
            >
              {background === "ink" ? <ImageOff className="w-4 h-4 mr-2" /> : <ImageIcon className="w-4 h-4 mr-2" />}
              {background === "ink" ? "Plain" : "Ink"}
            </Button>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => { setImportText(""); setImportError(null); setImportOpen(true); }}
            className="w-full justify-start text-xs text-muted-foreground hover:text-foreground"
          >
            <FileDown className="w-4 h-4 mr-2 rotate-180" />
            导入对话 JSON
          </Button>
          {/* Hidden file input */}
          <input
            ref={importFileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const reader = new FileReader();
              reader.onload = (ev) => {
                setImportText((ev.target?.result as string) ?? "");
                setImportError(null);
              };
              reader.readAsText(file);
              e.target.value = "";
            }}
          />
        </div>
      </div>

      {/* Main */}
      <div className="flex-1 flex flex-col min-w-0 relative">
        <header className="h-14 border-b border-border flex items-center justify-between px-6 bg-background/70 backdrop-blur-md z-10">
          <div className="font-medium text-sm flex items-center gap-2 min-w-0">
            {activeConversation ? (
              <>
                {editingTitle ? (
                  <Input
                    autoFocus
                    className="h-7 text-sm px-2 w-48 min-w-0"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={() => {
                      const trimmed = titleDraft.trim();
                      if (trimmed && trimmed !== activeConversation.title) {
                        patchConversation.mutate({ id: activeConversation.id, data: { title: trimmed } });
                      }
                      setEditingTitle(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") { (e.target as HTMLInputElement).blur(); }
                      if (e.key === "Escape") { setEditingTitle(false); }
                    }}
                  />
                ) : (
                  <button
                    type="button"
                    className="group flex items-center gap-1 text-foreground truncate hover:text-foreground/80 transition-colors max-w-[200px]"
                    title="点击编辑标题"
                    onClick={() => { setTitleDraft(activeConversation.title); setEditingTitle(true); }}
                  >
                    <span className="truncate">{activeConversation.title}</span>
                    <Pencil className="w-3 h-3 flex-shrink-0 opacity-0 group-hover:opacity-40 transition-opacity" />
                  </button>
                )}
                {isRoundtable ? (
                  <span className="px-2 py-0.5 rounded-full bg-gradient-to-r from-sky-500/15 to-amber-500/15 border border-border text-xs flex items-center gap-1 flex-shrink-0 flex-wrap">
                    <Users className="w-3 h-3 flex-shrink-0" />
                    圆桌：
                    {rtModels.map((mId, i) => (
                      <span key={mId} className={`font-semibold ${modelToneByIndex(i).text}`}>
                        {getModelDisplay(mId)?.short ?? mId.split("/").pop() ?? mId}
                        {i < rtModels.length - 1 && <span className="opacity-50 mx-0.5">×</span>}
                      </span>
                    ))}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground text-xs flex-shrink-0">
                    {getModelDisplay(activeConversation.model)?.name || activeConversation.model}
                  </span>
                )}
                {activeSystemPrompt && (
                  <span
                    className="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-xs flex items-center gap-1 flex-shrink-0"
                    title={activeSystemPrompt}
                  >
                    <Settings2 className="w-3 h-3" />
                    角色已设定
                  </span>
                )}
              </>
            ) : (
              <span className="text-muted-foreground">New Conversation</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {activeConversation && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs gap-1.5 text-destructive border-destructive/30 hover:bg-destructive/10 hover:text-destructive"
                onClick={() => activeConversationId && setPendingDeleteId(activeConversationId)}
                data-testid="button-delete-current-conv"
                title="删除当前对话（含所有消息）"
              >
                <Trash2 className="w-3.5 h-3.5" />
                删除对话
              </Button>
            )}
            {activeConversation && messages && messages.length > 0 && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs gap-1.5"
                  onClick={() => writeToClipboard(buildAllMarkdown(), "all")}
                  data-testid="button-copy-all-markdown"
                  title="将整段对话复制为 Markdown 文本"
                >
                  {copiedId === "all" ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <FileDown className="w-3.5 h-3.5" />
                  )}
                  {copiedId === "all" ? "已复制" : "导出 Markdown"}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs gap-1.5"
                  onClick={downloadConversationJson}
                  title="下载完整对话 JSON，可导入到另一个相同项目"
                >
                  <FileDown className="w-3.5 h-3.5" />
                  导出 JSON
                </Button>
                {/* Token badge — single, showing most-restrictive context window */}
                {(() => {
                  const modelIds = isRoundtable ? rtModels : [activeConversation?.model ?? ""];
                  const limit = Math.min(...modelIds.map((mId) => getModelMeta(mId)?.contextWindow ?? DEFAULT_CONTEXT));
                  const ratio = totalTokens / limit;
                  const color = ratioColor(ratio);
                  const tooltipModels = modelIds.map((mId) => {
                    const m = getModelMeta(mId);
                    return `${m?.short ?? mId}（上限 ${(m?.contextWindow ?? DEFAULT_CONTEXT).toLocaleString()}）`;
                  }).join("、");
                  return (
                    <span
                      className={`px-2.5 py-1 rounded-full text-xs font-mono border flex items-center gap-1.5 ${color}`}
                      title={`对话 Token 估算：${totalTokens.toLocaleString()} / ${limit.toLocaleString()}（约 ${(ratio * 100).toFixed(1)}%）\n${tooltipModels}`}
                    >
                      <span className="opacity-70">≈</span>
                      <span className="font-semibold">{formatTokens(totalTokens)}</span>
                      <span className="opacity-60">/ {formatTokens(limit)}</span>
                    </span>
                  );
                })()}
              </>
            )}
            {activeConversation && textHighlights.length > 0 && (
              <Button
                size="sm"
                variant={highlightPanelOpen ? "secondary" : "outline"}
                className="h-7 text-xs gap-1"
                onClick={() => setHighlightPanelOpen((v) => !v)}
                title="标注导航"
              >
                <Bookmark className="w-3 h-3" />
                标注 {textHighlights.length > 0 && <span className="font-bold">{textHighlights.length}</span>}
              </Button>
            )}
            {activeConversation && (
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs gap-1"
                onClick={() => setChangingModelOpen(true)}
                title={isRoundtable ? "调整圆桌成员" : "切换模型"}
              >
                <Settings2 className="w-3 h-3" />
                换模型
              </Button>
            )}
            {!activeConversation && (
              <div className="flex items-center gap-2">
                {conversationMode === "single" ? (
                  <>
                    <span className="text-xs text-muted-foreground">Model</span>
                    <Select value={selectedModel} onValueChange={setSelectedModel}>
                      <SelectTrigger className="w-[220px] h-8 text-xs" data-testid="select-model">
                        <SelectValue placeholder="Select model" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectLabel className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
                            Replit OpenRouter
                          </SelectLabel>
                          {MODELS.map((m) => (
                            <SelectItem key={m.id} value={m.id} data-testid={`option-model-${m.id}`}>
                              {m.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                        {providers.map((p) => {
                          const valid = p.models.filter((m) => m.id.trim().length > 0 && m.selected !== false);
                          if (valid.length === 0) return null;
                          return (
                            <SelectGroup key={p.id}>
                              <SelectSeparator />
                              <SelectLabel className="text-[10px] uppercase tracking-wider text-muted-foreground/70 flex items-center gap-1">
                                <Globe className="w-3 h-3" />
                                {p.name || "未命名"}
                              </SelectLabel>
                              {valid.map((m) => (
                                <SelectItem
                                  key={m.rowId}
                                  value={m.id}
                                  data-testid={`option-model-${m.id}`}
                                >
                                  {m.label?.trim() || m.id}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  </>
                ) : null}
              </div>
            )}
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              onClick={() => setSettingsOpen(true)}
              data-testid="button-open-settings"
              title="API 来源设置"
            >
              <Settings className="w-4 h-4" />
            </Button>
          </div>
        </header>

        {/* Selection-to-highlight popup */}
        {selectionPopup && (
          <div
            data-popup="text-highlight"
            className="fixed z-50 flex items-center gap-1"
            style={{ left: selectionPopup.x - 36, top: selectionPopup.y - 40 }}
          >
            <button
              type="button"
              className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium bg-amber-400 text-amber-950 shadow-lg hover:bg-amber-300 transition-colors"
              onMouseDown={(e) => {
                e.preventDefault();
                const id = Math.random().toString(36).slice(2);
                addTextHighlight({ id, messageId: selectionPopup.messageId, text: selectionPopup.text });
                setSelectionPopup(null);
                window.getSelection()?.removeAllRanges();
              }}
            >
              <Bookmark className="w-3 h-3" />
              高亮
            </button>
            <button
              type="button"
              className="p-1 rounded text-xs bg-muted text-muted-foreground hover:bg-muted/80 shadow"
              onMouseDown={() => setSelectionPopup(null)}
            >
              ×
            </button>
          </div>
        )}

        {/* Highlight navigation panel */}
        {highlightPanelOpen && activeConversation && (
          <div className="absolute right-0 top-14 bottom-0 w-72 border-l border-border bg-background/97 backdrop-blur-md z-20 flex flex-col shadow-xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-border flex-shrink-0">
              <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                标注 · {textHighlights.length} 处
              </span>
              <button type="button" className="text-muted-foreground hover:text-foreground transition-colors text-sm" onClick={() => setHighlightPanelOpen(false)}>×</button>
            </div>
            {textHighlights.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-xs text-muted-foreground/60 p-4 text-center">
                还没有标注<br />选中文字后点「高亮」按钮即可添加
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto">
                {textHighlights.map((hl, idx) => {
                  const msgRole = messages?.find(m => m.id === hl.messageId)?.role;
                  return (
                    <div key={hl.id} className="group border-b border-border/50 last:border-0">
                      <button
                        type="button"
                        className="w-full text-left px-4 py-3 hover:bg-accent/50 transition-colors"
                        onClick={() => navigateToHighlight(hl)}
                      >
                        <div className="flex items-start gap-2">
                          <span className="flex-shrink-0 mt-0.5 text-[10px] font-mono text-muted-foreground/50 w-4 text-right">{idx + 1}</span>
                          <div className="min-w-0 flex-1">
                            <span className="text-xs leading-relaxed line-clamp-3 block">
                              {hl.text.length <= 200
                                ? <mark className="chat-hl">{hl.text}</mark>
                                : <><mark className="chat-hl">{hl.text.slice(0, 200)}</mark>…</>
                              }
                            </span>
                            <span className="text-[10px] text-muted-foreground/50 mt-1 block">
                              {msgRole === "user" ? "你" : "助手"}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="opacity-0 group-hover:opacity-60 hover:!opacity-100 text-destructive transition-opacity flex-shrink-0 text-sm leading-none mt-0.5"
                            onClick={(e) => { e.stopPropagation(); removeTextHighlight(hl.id); }}
                            title="删除标注"
                          >×</button>
                        </div>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div
          className="flex-1 overflow-y-auto p-6"
          ref={(el) => {
            scrollRef.current = el;
            setScrollEl(el);
          }}
          onMouseUp={handleMsgMouseUp}
        >
          {!activeConversationId && (
            <div className="min-h-full flex flex-col items-center justify-center text-center max-w-xl mx-auto space-y-4 py-8">
              <div className="w-20 h-20 rounded-full bg-primary/10 ring-1 ring-primary/20 flex items-center justify-center mb-2 shadow-sm">
                <BrainCircuit className="w-10 h-10 text-primary" />
              </div>
              <h2 className="text-3xl font-serif font-semibold tracking-tight">Ready to think?</h2>
              <p className="text-muted-foreground leading-relaxed">
                Choose a model and let the conversation flow like ink on paper.
              </p>

              {/* Mode toggle: single vs roundtable */}
              <div className="flex items-center gap-2 pt-1">
                <Button
                  type="button"
                  variant={conversationMode === "single" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setConversationMode("single")}
                  data-testid="button-mode-single"
                  className="text-xs"
                >
                  <Bot className="w-3.5 h-3.5 mr-1.5" />
                  单模型
                </Button>
                <Button
                  type="button"
                  variant={conversationMode === "roundtable" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setConversationMode("roundtable")}
                  data-testid="button-mode-roundtable"
                  className="text-xs"
                >
                  <Users className="w-3.5 h-3.5 mr-1.5" />
                  圆桌模式
                </Button>
              </div>

              {/* Roundtable model picker */}
              {conversationMode === "roundtable" && (
                <div className="w-full max-w-sm space-y-2 -mt-1">
                  <p className="text-xs text-muted-foreground/80 leading-relaxed">
                    选择参与圆桌的模型（2-5 个），可以来自任意 API 来源。
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {roundtableModels.map((mId, i) => {
                      const label = getModelDisplay(mId)?.short ?? mId.split("/").pop() ?? mId;
                      const tone = modelToneByIndex(i);
                      return (
                        <Select
                          key={i}
                          value={mId}
                          onValueChange={(v) => {
                            if (v && v !== mId) {
                              setRoundtableModels((m) => m.map((x, j) => j === i ? v : x));
                            }
                          }}
                        >
                          <SelectTrigger className={`inline-flex items-center gap-1 h-6 px-2 text-xs font-medium border rounded-full w-auto [&>svg]:hidden cursor-pointer ${tone.bg} ${tone.border} ${tone.text}`}>
                            {label}
                            <ChevronDown className="w-3 h-3 opacity-50 ml-0.5" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              <SelectLabel className="text-[10px] text-muted-foreground/70">替换为</SelectLabel>
                              {allModels.filter((m) => m.id === mId || !roundtableModels.includes(m.id)).map((m) => (
                                <SelectItem key={m.id} value={m.id}>
                                  {m.name}
                                  <span className="ml-1.5 text-muted-foreground text-[10px]">{m.providerName}</span>
                                </SelectItem>
                              ))}
                            </SelectGroup>
                            {roundtableModels.length > 2 && (
                              <>
                                <SelectSeparator />
                                <div
                                  className="relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-xs text-destructive hover:bg-accent"
                                  onClick={() => setRoundtableModels((m) => m.filter((_, j) => j !== i))}
                                >
                                  <Trash2 className="w-3.5 h-3.5 mr-2" /> 移除此槽
                                </div>
                              </>
                            )}
                          </SelectContent>
                        </Select>
                      );
                    })}
                    {roundtableModels.length < 5 && (
                      <Select
                        value=""
                        onValueChange={(v) => {
                          if (v && !roundtableModels.includes(v)) {
                            setRoundtableModels((m) => [...m, v]);
                          }
                        }}
                      >
                        <SelectTrigger className="inline-flex items-center gap-1 h-6 px-2 text-xs border border-dashed border-border rounded-full text-muted-foreground hover:text-foreground hover:border-foreground/30 transition-colors w-auto [&>svg]:hidden">
                          <Plus className="w-3 h-3" /> 添加模型
                        </SelectTrigger>
                        <SelectContent>
                          {allModels.filter((m) => !roundtableModels.includes(m.id)).map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                              {m.name}
                              <span className="ml-1.5 text-muted-foreground text-[10px]">{m.providerName}</span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                  {roundtableModels.length >= 2 && (
                    <p className="text-[10px] text-muted-foreground/60">
                      每次发送时选择由哪个模型回应，模型会互相看到对方的发言。
                    </p>
                  )}
                </div>
              )}

              {/* System prompt configurator */}
              <div className="w-full pt-4">
                <button
                  type="button"
                  onClick={() => setShowSystemPrompt((s) => !s)}
                  className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1 transition-colors"
                  data-testid="button-toggle-system-prompt"
                >
                  <Settings2 className="w-3.5 h-3.5" />
                  角色设定（可选）
                  {showSystemPrompt ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>

                {showSystemPrompt && (
                  <div className="mt-3 space-y-2 text-left">
                    <div className="flex items-center gap-2">
                      <Select
                        value={activePresetId ?? "__none"}
                        onValueChange={(v) => {
                          if (v === "__none") {
                            setActivePresetId(null);
                            setSystemPrompt("");
                            return;
                          }
                          const preset = systemPresets.find((p) => p.id === v);
                          if (preset) {
                            setActivePresetId(preset.id);
                            setSystemPrompt(preset.content);
                          }
                        }}
                      >
                        <SelectTrigger className="flex-1 h-9 text-xs" data-testid="select-preset">
                          <SelectValue placeholder="选择已保存的设定…" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none">不使用设定</SelectItem>
                          {systemPresets.length === 0 ? (
                            <div className="px-2 py-1.5 text-xs text-muted-foreground select-none">
                              还没有保存的设定
                            </div>
                          ) : (
                            systemPresets.map((p) => (
                              <SelectItem key={p.id} value={p.id}>
                                {p.name}
                              </SelectItem>
                            ))
                          )}
                        </SelectContent>
                      </Select>
                      {activePresetId && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-9 w-9 flex-shrink-0 text-muted-foreground hover:text-destructive"
                          onClick={() => setPendingDeletePresetId(activePresetId)}
                          title="删除当前设定"
                          data-testid="button-delete-preset"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      )}
                    </div>
                    <Textarea
                      value={systemPrompt}
                      onChange={(e) => setSystemPrompt(e.target.value)}
                      placeholder="在这里写下角色设定，例如：你是一位资深心理咨询师，用温暖、共情的语气回复…"
                      className="min-h-[120px] text-sm bg-card/80 border-border resize-y"
                      data-testid="textarea-system-prompt"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs text-muted-foreground">
                        此设定将贯穿当前对话的全部消息。
                      </p>
                      <div className="flex items-center gap-1.5 flex-shrink-0">
                        {activePresetId && (() => {
                          const preset = systemPresets.find((p) => p.id === activePresetId);
                          const dirty = preset && preset.content !== systemPrompt;
                          if (!dirty) return null;
                          return (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 text-xs"
                              onClick={() => {
                                const updated = systemPresets.map((p) =>
                                  p.id === activePresetId ? { ...p, content: systemPrompt } : p,
                                );
                                setSystemPresets(updated);
                                saveSystemPresets(updated);
                              }}
                              data-testid="button-update-preset"
                            >
                              更新「{preset.name}」
                            </Button>
                          );
                        })()}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs"
                          disabled={!systemPrompt.trim()}
                          onClick={() => {
                            setSavePresetName("");
                            setSavePresetOpen(true);
                          }}
                          data-testid="button-save-preset"
                        >
                          保存为新设定…
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {activeConversationId && isLoadingMessages ? (
            <div className="flex justify-center p-8">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : activeConversationId ? (
            <div className="max-w-5xl mx-auto space-y-6 pb-40">
              {messages?.map((msg) => {
                const isUser = msg.role === "user";
                const canCollapse = isLongMessage(msg.content);
                const isCollapsed = canCollapse && collapsedMsgs.has(msg.id);
                const isHidden = !!msg.hidden;
                const isHighlighted = highlightedMsgs.has(msg.id);
                const msgModelId = !isUser && msg.model ? msg.model : null;
                const rtIdx = isRoundtable && msgModelId ? rtModels.indexOf(msgModelId) : -1;
                // In roundtable, use position-based palette; in single, use model-family colors
                const familyColors = msgModelId ? getModelFamilyColors(getModelFamily(msgModelId)) : null;
                const tone: Tone = isUser
                  ? DEFAULT_TONE
                  : isRoundtable && rtIdx >= 0
                    ? modelToneByIndex(rtIdx)
                    : familyColors
                      ? familyColors
                      : DEFAULT_TONE;
                const msgLabel = msgModelId ? (getModelDisplay(msgModelId)?.short ?? msgModelId.split("/").pop() ?? msgModelId) : null;
                return (
                  <div
                    key={msg.id}
                    data-msg-id={msg.id}
                    className={`flex gap-4 scroll-mt-4 transition-opacity ${
                      isUser ? "justify-end" : "justify-start"
                    } ${isHidden ? "opacity-50" : ""} ${isHighlighted ? "relative" : ""}`}
                  >
                    {/* Highlight left-bar indicator */}
                    {isHighlighted && !isUser && (
                      <div className="absolute -left-2 top-0 bottom-0 w-0.5 rounded-full bg-yellow-400/80" />
                    )}
                    {!isUser && (
                      <ModelAvatar modelId={msgModelId} size="md" />
                    )}
                    <div
                      className={`max-w-[85%] min-w-0 rounded-2xl px-4 py-3 group/bubble relative ${
                        isUser
                          ? `bg-primary/10 text-foreground border shadow-sm ${isHighlighted ? "border-yellow-400/70 ring-1 ring-yellow-400/40" : "border-primary/20"}`
                          : isRoundtable
                            ? `${tone.bg} backdrop-blur-sm border ${isHighlighted ? "border-yellow-400/70 ring-1 ring-yellow-400/40" : tone.border} text-foreground shadow-sm`
                            : familyColors
                              ? `${familyColors.bg} backdrop-blur-sm border ${isHighlighted ? "border-yellow-400/70 ring-1 ring-yellow-400/40" : familyColors.ring} text-foreground shadow-sm`
                              : `bg-card/70 backdrop-blur-sm border text-foreground shadow-sm ${isHighlighted ? "border-yellow-400/70 ring-1 ring-yellow-400/40" : "border-border"}`
                      }`}
                    >
                      {/* Model label + hide toggle row */}
                      <div className="flex items-center justify-between gap-2 mb-1.5 -mt-0.5">
                        <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider opacity-70">
                          {!isUser && msgLabel && (
                            <span className={tone.text}>{msgLabel}</span>
                          )}
                          {isHidden && (
                            <span className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border normal-case tracking-normal">
                              已隐藏 · 不参与上下文
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-0.5">
                          {/* Bookmark / highlight quick button */}
                          <button
                            type="button"
                            title={isHighlighted ? "取消标记" : "标记此消息"}
                            onClick={() => toggleHighlight(msg.id)}
                            className={`p-1 rounded transition-all ${
                              isHighlighted
                                ? "opacity-80 text-yellow-400 hover:opacity-100"
                                : "opacity-0 group-hover/bubble:opacity-40 hover:!opacity-80 text-yellow-400"
                            }`}
                          >
                            {isHighlighted
                              ? <BookmarkCheck className="w-3.5 h-3.5" />
                              : <Bookmark className="w-3.5 h-3.5" />
                            }
                          </button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              title="消息操作"
                              data-testid={`button-message-actions-${msg.id}`}
                              className="opacity-0 group-hover/bubble:opacity-60 hover:!opacity-100 transition-opacity p-1 rounded hover:bg-background/50"
                            >
                              <MoreVertical className="w-3.5 h-3.5" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-44">
                            <DropdownMenuItem
                              onClick={() =>
                                writeToClipboard(formatMessageMarkdown(msg), msg.id)
                              }
                              data-testid={`button-copy-md-${msg.id}`}
                            >
                              {copiedId === msg.id ? (
                                <Check className="w-4 h-4 mr-2 text-emerald-500" />
                              ) : (
                                <Copy className="w-4 h-4 mr-2" />
                              )}
                              {copiedId === msg.id ? "已复制" : "复制为 Markdown"}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() => toggleHidden(msg.id, isHidden)}
                              data-testid={`button-toggle-hidden-${msg.id}`}
                            >
                              {isHidden ? (
                                <Eye className="w-4 h-4 mr-2" />
                              ) : (
                                <EyeOff className="w-4 h-4 mr-2" />
                              )}
                              {isHidden ? "重新加入上下文" : "从上下文隐藏"}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() => setPendingDeleteMsgId(msg.id)}
                              data-testid={`button-delete-message-${msg.id}`}
                              disabled={isStreaming}
                              className="text-destructive focus:text-destructive"
                            >
                              <Trash2 className="w-4 h-4 mr-2" />
                              {isStreaming ? "回复中无法删除" : "删除消息"}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                        </div>{/* end button-group */}
                      </div>{/* end header row */}

                      <div className="relative">
                        {(() => {
                          const msgHls = textHighlights.filter(h => h.messageId === msg.id);
                          return (
                            <div
                              className={`${isHidden ? "line-through decoration-muted-foreground/40" : ""} ${
                                isCollapsed ? "max-h-[5rem] overflow-hidden" : ""
                              }`}
                            >
                              {isUser ? (
                                <p className="text-sm leading-relaxed whitespace-pre-wrap">
                                  {renderPlainWithHighlights(msg.content, msgHls)}
                                </p>
                              ) : (
                                <div className={`chat-md prose ${proseClass} prose-sm max-w-none`}>
                                  <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, makeHighlightPlugin(msgHls)]}>{msg.content}</ReactMarkdown>
                                </div>
                              )}
                            </div>
                          );
                        })()}
                        {isCollapsed && (
                          <div
                            className="absolute inset-x-0 bottom-0 h-10 pointer-events-none rounded-b"
                            style={{
                              background: isUser
                                ? "linear-gradient(to top, hsl(var(--primary) / 0.18), transparent)"
                                : "linear-gradient(to top, hsl(var(--card) / 0.9), transparent)",
                            }}
                          />
                        )}
                      </div>
                      {canCollapse && (
                        <button
                          type="button"
                          onClick={() => toggleCollapse(msg.id)}
                          data-testid={`button-collapse-${msg.id}`}
                          className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                          title={isCollapsed ? "展开全部内容" : "折叠为 3 行"}
                        >
                          {isCollapsed ? (
                            <>
                              <ChevronsUpDown className="w-3 h-3" />
                              展开全文
                            </>
                          ) : (
                            <>
                              <ChevronsDownUp className="w-3 h-3" />
                              折叠
                            </>
                          )}
                        </button>
                      )}
                    </div>
                    {isUser && (
                      <div className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center flex-shrink-0">
                        <User className="w-4 h-4 text-muted-foreground" />
                      </div>
                    )}
                  </div>
                );
              })}

              {isStreaming && streamedContent && (() => {
                const strmIdx = isRoundtable && streamingModel ? rtModels.indexOf(streamingModel) : -1;
                const sTone = isRoundtable && strmIdx >= 0 ? modelToneByIndex(strmIdx) : DEFAULT_TONE;
                const sFamilyColors = streamingModel ? getModelFamilyColors(getModelFamily(streamingModel)) : null;
                const sLabel = streamingModel ? (getModelDisplay(streamingModel)?.short ?? streamingModel.split("/").pop() ?? streamingModel) : null;
                return (
                  <div className="flex gap-4 justify-start">
                    <ModelAvatar modelId={streamingModel} size="md" />
                    <div className={`max-w-[85%] min-w-0 rounded-2xl px-4 py-3 ${
                      isRoundtable
                        ? `${sTone.bg} backdrop-blur-sm border ${sTone.border}`
                        : sFamilyColors
                          ? `${sFamilyColors.bg} backdrop-blur-sm border ${sFamilyColors.ring}`
                          : "bg-card/70 backdrop-blur-sm border border-border"
                    } text-foreground shadow-sm`}>
                      {sLabel && (
                        <div className={`text-[10px] font-medium uppercase tracking-wider mb-1.5 -mt-0.5 ${isRoundtable ? sTone.text : sFamilyColors ? sFamilyColors.text : "text-muted-foreground"}`}>
                          {sLabel}
                        </div>
                      )}
                      <div className={`chat-md prose ${proseClass} prose-sm max-w-none`}>
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamedContent}</ReactMarkdown>
                        <span className={`inline-block w-1.5 h-4 ml-1 animate-pulse align-middle rounded-sm ${sTone.text} bg-current`} />
                      </div>
                    </div>
                  </div>
                );
              })()}

              {streamError && !isStreaming && (
                <div className="flex gap-4 justify-start">
                  <ModelAvatar modelId={streamingModel} size="md" />
                  <div className="max-w-[85%] rounded-2xl px-4 py-3 bg-destructive/10 border border-destructive/30 text-foreground shadow-sm">
                    <div className="text-sm">
                      <strong className="text-destructive">连接模型失败：</strong>
                      <span className="ml-1 text-muted-foreground">{streamError}</span>
                    </div>
                    <div className="text-xs text-muted-foreground mt-2">
                      你的消息已保存，可以重新发送一条消息再试。
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="mt-2 h-7 text-xs"
                      onClick={clearError}
                      data-testid="button-dismiss-error"
                    >
                      关闭
                    </Button>
                  </div>
                </div>
              )}

              {isStreaming && !streamedContent && (
                <div className="flex gap-4 justify-start">
                  <ModelAvatar modelId={streamingModel} size="md" />
                  <div className="rounded-2xl px-4 py-3 bg-card/70 backdrop-blur-sm border border-border">
                    <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                  </div>
                </div>
              )}
            </div>
          ) : null}
        </div>

        {/* Input */}
        <div className="p-4 bg-background/60 backdrop-blur-md border-t border-border absolute bottom-0 left-0 right-0">
          <div className="max-w-5xl mx-auto rounded-xl border border-border bg-card/80 shadow-sm focus-within:ring-2 focus-within:ring-primary/40 transition">
            <Textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleInputKeyDown}
              placeholder="Type your message... (Enter 换行 · Tab 缩进 · 点下方按钮发送)"
              className={`w-full border-0 bg-transparent shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 min-h-[88px] max-h-[60vh] resize-y px-4 py-3 leading-relaxed ${
                inputMono ? "font-mono text-[13px]" : "text-sm"
              }`}
              style={{ tabSize: 2, MozTabSize: 2 } as React.CSSProperties}
              spellCheck={!inputMono}
              autoCapitalize={inputMono ? "off" : undefined}
              autoCorrect={inputMono ? "off" : undefined}
              rows={3}
              data-testid="input-message"
              disabled={isStreaming}
            />
            <div className="flex items-center justify-between gap-2 px-2 py-2 border-t border-border/60">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setInputMono((v) => !v)}
                  title={inputMono ? "切换为常规字体（适合中文聊天）" : "切换为等宽字体（适合粘贴代码）"}
                  data-testid="button-toggle-mono"
                  className="h-7 px-2 rounded-md text-[11px] flex items-center gap-1 text-muted-foreground hover:text-foreground hover:bg-muted/70 transition-colors flex-shrink-0"
                >
                  {inputMono ? (
                    <>
                      <Code2 className="w-3 h-3" /> 等宽
                    </>
                  ) : (
                    <>
                      <TypeIcon className="w-3 h-3" /> 常规
                    </>
                  )}
                </button>
                {input.length > 0 && (
                  <span className="text-[10px] text-muted-foreground/70 select-none truncate">
                    {input.length} 字
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                {isStreaming && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-9 px-3 rounded-lg shadow-sm border-destructive/60 text-destructive hover:bg-destructive/10"
                    onClick={stopStream}
                    title="中断当前生成"
                  >
                    <Square className="w-3.5 h-3.5 mr-1 fill-current" />
                    停止
                  </Button>
                )}
                {(isRoundtable ||
                  (!activeConversationId && conversationMode === "roundtable")) ? (
                  <>
                    {(isRoundtable ? rtModels : roundtableModels).map((mId, i) => {
                      const tone = modelToneByIndex(i);
                      const label = getModelDisplay(mId)?.short ?? mId.split("/").pop() ?? mId;
                      return (
                        <Button
                          key={mId}
                          size="sm"
                          variant="outline"
                          style={{}}
                          className={`h-9 px-3 rounded-lg shadow-sm ${tone.border} ${tone.text}`}
                          onClick={() => handleSendAs(mId)}
                          disabled={isStreaming || (!activeConversationId && !input.trim())}
                          title={!input.trim() && activeConversationId ? `不输入消息，直接让 ${label} 接续上一轮` : `让 ${label} 回应`}
                        >
                          {isStreaming && streamingModel === mId ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5 mr-1" />
                          )}
                          {label}
                        </Button>
                      );
                    })}
                  </>
                ) : (
                  <Button
                    size="sm"
                    className="h-9 px-4 rounded-lg shadow gap-1.5"
                    onClick={handleSend}
                    disabled={!input.trim() || isStreaming}
                    data-testid="button-send"
                  >
                    {isStreaming ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Send className="w-4 h-4" />
                    )}
                    发送
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>

        {activeConversationId && messages && messages.length > 0 && (
          <MessageOutline
            messages={messages.map((m) => ({ id: m.id, role: m.role, content: m.content }))}
            scrollContainer={scrollEl}
          />
        )}
      </div>

      <AlertDialog
        open={pendingDeleteId !== null}
        onOpenChange={(open) => !open && setPendingDeleteId(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除该对话？</AlertDialogTitle>
            <AlertDialogDescription>
              {(() => {
                const target = conversations?.find((c) => c.id === pendingDeleteId);
                return (
                  <>
                    确定要删除「<span className="font-medium text-foreground">{target?.title || "New Chat"}</span>」吗？
                    <br />
                    所有相关消息将被永久移除，此操作无法撤销。
                  </>
                );
              })()}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete">取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-delete"
              onClick={() => {
                if (pendingDeleteId !== null) {
                  deleteConversation.mutate({ id: pendingDeleteId });
                  setPendingDeleteId(null);
                }
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={savePresetOpen} onOpenChange={setSavePresetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>保存为新设定</AlertDialogTitle>
            <AlertDialogDescription>
              给这个角色设定起一个名字，方便以后快速调用。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input
            value={savePresetName}
            onChange={(e) => setSavePresetName(e.target.value)}
            placeholder="例如：心理咨询师 / 翻译助手"
            autoFocus
            data-testid="input-preset-name"
            onKeyDown={(e) => {
              if (e.key === "Enter" && savePresetName.trim() && systemPrompt.trim()) {
                e.preventDefault();
                const newPreset: SystemPreset = {
                  id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
                  name: savePresetName.trim(),
                  content: systemPrompt,
                };
                const updated = [...systemPresets, newPreset];
                setSystemPresets(updated);
                saveSystemPresets(updated);
                setActivePresetId(newPreset.id);
                setSavePresetOpen(false);
              }
            }}
          />
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={!savePresetName.trim() || !systemPrompt.trim()}
              data-testid="button-confirm-save-preset"
              onClick={() => {
                if (!savePresetName.trim() || !systemPrompt.trim()) return;
                const newPreset: SystemPreset = {
                  id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
                  name: savePresetName.trim(),
                  content: systemPrompt,
                };
                const updated = [...systemPresets, newPreset];
                setSystemPresets(updated);
                saveSystemPresets(updated);
                setActivePresetId(newPreset.id);
                setSavePresetOpen(false);
              }}
            >
              保存
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingDeletePresetId !== null}
        onOpenChange={(open) => !open && setPendingDeletePresetId(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除该设定？</AlertDialogTitle>
            <AlertDialogDescription>
              {(() => {
                const target = systemPresets.find((p) => p.id === pendingDeletePresetId);
                return (
                  <>
                    确定要删除「<span className="font-medium text-foreground">{target?.name}</span>」吗？
                    <br />
                    此操作无法撤销，但已使用此设定的对话不会受到影响。
                  </>
                );
              })()}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-delete-preset"
              onClick={() => {
                if (pendingDeletePresetId === null) return;
                const updated = systemPresets.filter((p) => p.id !== pendingDeletePresetId);
                setSystemPresets(updated);
                saveSystemPresets(updated);
                if (activePresetId === pendingDeletePresetId) {
                  setActivePresetId(null);
                }
                setPendingDeletePresetId(null);
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingDeleteMsgId !== null}
        onOpenChange={(open) => !open && setPendingDeleteMsgId(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除这条消息？</AlertDialogTitle>
            <AlertDialogDescription>
              该消息将被永久移除，此操作无法撤销。后续模型回复将无法看到这条内容。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="button-cancel-delete-message">
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="button-confirm-delete-message"
              disabled={deleteMessage.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (pendingDeleteMsgId !== null && !deleteMessage.isPending) {
                  const id = pendingDeleteMsgId;
                  setPendingDeleteMsgId(null);
                  deleteMessage.mutate({ messageId: id });
                }
              }}
            >
              {deleteMessage.isPending ? (
                <>
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  删除中…
                </>
              ) : (
                "删除"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ─── Import Conversation Dialog ─── */}
      <AlertDialog open={importOpen} onOpenChange={setImportOpen}>
        <AlertDialogContent className="max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>导入对话</AlertDialogTitle>
            <AlertDialogDescription>
              粘贴从同一项目导出的 JSON，或选择本地 .json 文件，即可完整还原对话记录（含角色、模型、隐藏状态）。
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-3 py-1">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5 text-xs"
              onClick={() => importFileRef.current?.click()}
            >
              <FileDown className="w-3.5 h-3.5 rotate-180" />
              选择 JSON 文件
            </Button>

            <textarea
              className="w-full h-40 rounded-md border border-border bg-muted/30 px-3 py-2 text-xs font-mono resize-none focus:outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground/50"
              placeholder='粘贴 JSON 内容（格式：{ "version": 1, "conversation": {...}, "messages": [...] }）'
              value={importText}
              onChange={(e) => { setImportText(e.target.value); setImportError(null); }}
            />

            {importText && (() => {
              try {
                const parsed = JSON.parse(importText);
                if (parsed.version !== 1) {
                  return <p className="text-xs text-destructive">格式不正确，缺少 version 字段。</p>;
                }
                // Bulk format: { conversations: [...], messages: [...] }
                if (Array.isArray(parsed.conversations) && Array.isArray(parsed.messages)) {
                  return (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400">
                      ✓ 检测到完整数据库备份：{parsed.conversations.length} 个对话，共 {parsed.messages.length} 条消息，将全部导入。
                    </p>
                  );
                }
                // Single format: { conversation: {...}, messages: [...] }
                if (parsed.conversation && Array.isArray(parsed.messages)) {
                  return (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400">
                      ✓ 检测到 "{parsed.conversation.title}"，共 {parsed.messages.length} 条消息（{parsed.conversation.mode} 模式）
                    </p>
                  );
                }
                return <p className="text-xs text-destructive">格式不正确，请检查是否为完整导出文件。</p>;
              } catch {
                return <p className="text-xs text-destructive">JSON 解析失败，请检查格式。</p>;
              }
            })()}

            {importError && <p className="text-xs text-destructive">{importError}</p>}
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => { setImportText(""); setImportError(null); }}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={!importText.trim() || importConversation.isPending}
              onClick={() => {
                try {
                  const parsed = JSON.parse(importText);
                  // Bulk format
                  if (Array.isArray(parsed.conversations) && Array.isArray(parsed.messages)) {
                    handleBulkImport(parsed);
                  } else {
                    // Single format
                    importConversation.mutate({ data: parsed as ConversationExportPayload });
                  }
                } catch {
                  setImportError("JSON 解析失败，请检查格式。");
                }
              }}
            >
              {importConversation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null}
              导入
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* ─── Model Switcher Dialog ─── */}
      <AlertDialog
        open={changingModelOpen}
        onOpenChange={(open) => {
          if (open && activeConversation) {
            setDraftModels(isRoundtable ? rtModels : [activeConversation.model]);
          }
          setChangingModelOpen(open);
        }}
      >
        <AlertDialogContent className="max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{isRoundtable ? "调整圆桌成员" : "切换模型"}</AlertDialogTitle>
            <AlertDialogDescription>
              {isRoundtable
                ? "选择 2-5 个模型参与圆桌，可以来自任意 API 来源。"
                : "选择一个新模型接续对话，已有消息不会改变。"}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {/* Single mode: one model select */}
          {!isRoundtable && (
            <div className="py-2">
              <Select value={draftModels[0] ?? ""} onValueChange={(v) => setDraftModels([v])}>
                <SelectTrigger className="w-full text-sm" data-testid="select-change-model">
                  <SelectValue placeholder="选择模型" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectLabel className="text-[10px] uppercase tracking-wider text-muted-foreground/70">
                      Replit OpenRouter
                    </SelectLabel>
                    {MODELS.map((m) => (
                      <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                    ))}
                  </SelectGroup>
                  {providers.map((p) => {
                    const valid = p.models.filter((m) => m.id.trim().length > 0 && m.selected !== false);
                    if (valid.length === 0) return null;
                    return (
                      <SelectGroup key={p.id}>
                        <SelectSeparator />
                        <SelectLabel className="text-[10px] uppercase tracking-wider text-muted-foreground/70 flex items-center gap-1">
                          <Globe className="w-3 h-3" />
                          {p.name || "未命名"}
                        </SelectLabel>
                        {valid.map((m) => (
                          <SelectItem key={m.rowId} value={m.id}>{m.label?.trim() || m.id}</SelectItem>
                        ))}
                      </SelectGroup>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
          )}

          {/* Roundtable mode: select-per-slot picker */}
          {isRoundtable && (
            <div className="py-2 space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {draftModels.map((mId, i) => {
                  const label = getModelDisplay(mId)?.short ?? mId.split("/").pop() ?? mId;
                  const tone = modelToneByIndex(i);
                  return (
                    <Select
                      key={i}
                      value={mId}
                      onValueChange={(v) => {
                        if (v && v !== mId) {
                          setDraftModels((m) => m.map((x, j) => j === i ? v : x));
                        }
                      }}
                    >
                      <SelectTrigger className={`inline-flex items-center gap-1 h-6 px-2 text-xs font-medium border rounded-full w-auto [&>svg]:hidden cursor-pointer ${tone.bg} ${tone.border} ${tone.text}`}>
                        {label}
                        <ChevronDown className="w-3 h-3 opacity-50 ml-0.5" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectLabel className="text-[10px] text-muted-foreground/70">替换为</SelectLabel>
                          {allModels.filter((m) => m.id === mId || !draftModels.includes(m.id)).map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                              {m.name}
                              <span className="ml-1.5 text-muted-foreground text-[10px]">{m.providerName}</span>
                            </SelectItem>
                          ))}
                        </SelectGroup>
                        {draftModels.length > 2 && (
                          <>
                            <SelectSeparator />
                            <div
                              className="relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-xs text-destructive hover:bg-accent"
                              onClick={() => setDraftModels((m) => m.filter((_, j) => j !== i))}
                            >
                              <Trash2 className="w-3.5 h-3.5 mr-2" /> 移除此槽
                            </div>
                          </>
                        )}
                      </SelectContent>
                    </Select>
                  );
                })}
                {draftModels.length < 5 && (
                  <Select value="" onValueChange={(v) => { if (v && !draftModels.includes(v)) setDraftModels((m) => [...m, v]); }}>
                    <SelectTrigger className="inline-flex items-center gap-1 h-6 px-2 text-xs border border-dashed border-border rounded-full text-muted-foreground hover:text-foreground hover:border-foreground/30 transition-colors w-auto [&>svg]:hidden">
                      <Plus className="w-3 h-3" /> 添加模型
                    </SelectTrigger>
                    <SelectContent>
                      {allModels.filter((m) => !draftModels.includes(m.id)).map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.name}
                          <span className="ml-1.5 text-muted-foreground text-[10px]">{m.providerName}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            </div>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={draftModels.length === 0 || (isRoundtable && draftModels.length < 2) || patchConversation.isPending}
              onClick={() => {
                if (!activeConversation) return;
                const newModel = draftModels[0] ?? activeConversation.model;
                const newSecondary = isRoundtable && draftModels.length > 1 ? JSON.stringify(draftModels.slice(1)) : null;
                patchConversation.mutate({
                  id: activeConversation.id,
                  data: { model: newModel, secondaryModel: newSecondary },
                });
                setChangingModelOpen(false);
              }}
            >
              {patchConversation.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-1" /> : null}
              确认切换
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        onProvidersChange={setProviders}
      />
    </div>
  );
}
