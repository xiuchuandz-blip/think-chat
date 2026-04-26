import { Router } from "express";
import { and, eq, inArray, desc } from "drizzle-orm";
import OpenAI from "openai";
import { db } from "@workspace/db";
import { conversations, messages } from "@workspace/db";
import { openrouter } from "@workspace/integrations-openrouter-ai";
import {
  CreateOpenrouterConversationBody,
  SendOpenrouterMessageBody,
  GetOpenrouterConversationParams,
  DeleteOpenrouterConversationParams,
  ListOpenrouterMessagesParams,
  SendOpenrouterMessageParams,
  UpdateOpenrouterMessageParams,
  UpdateOpenrouterMessageBody,
  DeleteOpenrouterMessageParams,
} from "@workspace/api-zod";

const router = Router();

// Test an external provider connection and fetch its model list
router.post("/openrouter/providers/test", async (req, res) => {
  const { baseUrl, apiKey } = req.body ?? {};
  if (!baseUrl || typeof baseUrl !== "string") {
    res.status(400).json({ error: "baseUrl is required" });
    return;
  }
  if (!apiKey || typeof apiKey !== "string") {
    res.status(400).json({ error: "apiKey is required" });
    return;
  }
  try {
    const client = new OpenAI({
      baseURL: baseUrl.replace(/\/+$/, ""),
      apiKey,
      dangerouslyAllowBrowser: false,
    });
    const response = await client.models.list();
    const models = response.data.map((m) => ({ id: m.id }));
    res.json({ ok: true, models });
  } catch (err: any) {
    const status: number = err?.status ?? err?.statusCode ?? 0;
    const msg: string =
      err?.message ??
      err?.error?.message ??
      String(err);
    res.status(502).json({ ok: false, error: msg, providerStatus: status });
  }
});

const MODEL_LABELS: Record<string, string> = {
  "google/gemini-3.1-pro-preview": "Gemini",
  "anthropic/claude-opus-4.6": "Claude",
};

function modelLabel(modelId: string | null | undefined): string {
  if (!modelId) return "AI";
  return MODEL_LABELS[modelId] ?? modelId.split("/").pop() ?? modelId;
}

// SSRF guard: only allow https (or http to non-private hosts) for user-supplied baseUrls.
// Prevents the server from being tricked into hitting cloud metadata, localhost, or
// internal addresses with the user's API key.
function validateBaseUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Base URL 不是合法的 URL。" };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, reason: "Base URL 仅支持 http(s) 协议。" };
  }
  const host = url.hostname.toLowerCase();
  // Block obvious local/private targets.
  const blockedHosts = new Set(["localhost", "0.0.0.0", "::", "::1", "metadata.google.internal"]);
  if (blockedHosts.has(host)) {
    return { ok: false, reason: "禁止指向本地或元数据主机。" };
  }
  // IPv4 private/loopback/link-local ranges.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4) {
    const [a, b] = [parseInt(ipv4[1], 10), parseInt(ipv4[2], 10)];
    if (
      a === 10 ||
      a === 127 ||
      a === 0 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return { ok: false, reason: "禁止指向私有/回环 IP。" };
    }
  }
  // IPv6 loopback / link-local / unique-local.
  if (host.startsWith("[")) {
    // bracketed IPv6 — strip brackets
    const v6 = host.slice(1, -1);
    if (v6 === "::1" || v6.startsWith("fe80:") || v6.startsWith("fc") || v6.startsWith("fd")) {
      return { ok: false, reason: "禁止指向私有/回环 IPv6。" };
    }
  }
  return { ok: true, url };
}

// Parse all roundtable model IDs from a conversation record.
// secondaryModel may be a plain string (legacy 2-model) or JSON array of extra models.
function getRoundtableModels(convo: { model: string; secondaryModel: string | null }): string[] {
  const models: string[] = [convo.model];
  if (convo.secondaryModel) {
    if (convo.secondaryModel.startsWith("[")) {
      try {
        const extra = JSON.parse(convo.secondaryModel);
        if (Array.isArray(extra)) models.push(...extra.filter((m: unknown) => typeof m === "string"));
      } catch { /* fallback below */ }
    } else {
      models.push(convo.secondaryModel);
    }
  }
  return models;
}

function buildRoundtableSystemPrompt(
  selfModel: string,
  allModels: string[],
  baseSystemPrompt: string | null,
): string {
  const self = modelLabel(selfModel);
  const others = allModels.filter((m) => m !== selfModel);
  const otherDesc =
    others.length === 1
      ? `圆桌另一位 AI 是 ${modelLabel(others[0])}（模型 ID：${others[0]}）`
      : `圆桌其他 AI 有：${others.map((m) => `${modelLabel(m)}（${m}）`).join("、")}`;

  const otherLabels = others.map((m) => `[${modelLabel(m)}]`).join("、");

  const roundtable = `你正在参与一场"圆桌讨论"。务必严格遵守以下规则，绝不可违反：

【你的身份】
- 你是 ${self}（模型 ID：${selfModel}）。
- ${otherDesc}，它们和你是平等的协作者，不是你。
- 还有一位"召集人"，是真实的人类用户，由 TA 来引导讨论方向。

【上下文中的发言标签】
- 以"[召集人]"开头的消息，是人类的发言，请把它当作你要回应的对象或讨论的指令。
- 以 ${otherLabels} 开头的消息，是对应 AI 的发言，**绝对不是你说的话**。请阅读它们的观点。
- 没有任何标签、直接出现的助手消息，是你（${self}）自己之前说过的话。

【你的回复原则】
1. 直接以你自己的视角回复，不要在开头写"${self}："或任何身份标签。
2. 不要假装自己是其他模型，不要复述或冒用任何其他 AI 的发言。
3. 你可以同意、补充、或礼貌地反驳其他 AI 的观点；目标是互相查漏补缺，给召集人最完整、深入的思考。
4. 如果与其他 AI 意见不合，明确指出分歧点和你的依据，而不是含糊带过。`;

  if (baseSystemPrompt && baseSystemPrompt.trim()) {
    return `${baseSystemPrompt.trim()}\n\n---\n\n${roundtable}`;
  }
  return roundtable;
}

interface ChatMsg {
  role: "system" | "user" | "assistant";
  content: string;
}

function buildChatMessages(
  history: Array<{ role: string; content: string; model: string | null; hidden: boolean }>,
  convo: { mode: string; model: string; secondaryModel: string | null; systemPrompt: string | null },
  targetModel: string,
): ChatMsg[] {
  const visible = history.filter((m) => !m.hidden);
  const result: ChatMsg[] = [];

  if (convo.mode === "roundtable") {
    const allModels = getRoundtableModels(convo);
    result.push({
      role: "system",
      content: buildRoundtableSystemPrompt(targetModel, allModels, convo.systemPrompt),
    });
    for (const m of visible) {
      if (m.role === "user") {
        result.push({ role: "user", content: `[召集人]\n${m.content}` });
      } else if (m.role === "assistant") {
        const senderModel = m.model ?? convo.model;
        const isSelf = senderModel === targetModel;
        if (isSelf) {
          result.push({ role: "assistant", content: m.content });
        } else {
          result.push({ role: "user", content: `[${modelLabel(senderModel)}]\n${m.content}` });
        }
      }
    }
  } else {
    if (convo.systemPrompt && convo.systemPrompt.trim()) {
      result.push({ role: "system", content: convo.systemPrompt });
    }
    for (const m of visible) {
      if (m.role === "user" || m.role === "assistant") {
        result.push({ role: m.role, content: m.content });
      }
    }
  }

  return result;
}

router.get("/openrouter/conversations", async (req, res) => {
  const convos = await db
    .select()
    .from(conversations)
    .orderBy(desc(conversations.createdAt));
  res.json(convos);
});

router.post("/openrouter/conversations", async (req, res) => {
  const parsed = CreateOpenrouterConversationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const { title, model, systemPrompt, mode, secondaryModel } = parsed.data;
  const effectiveMode = mode ?? "single";
  if (effectiveMode === "roundtable") {
    if (!secondaryModel || secondaryModel === model) {
      res.status(400).json({
        error:
          "Roundtable mode requires a secondaryModel that differs from model",
      });
      return;
    }
  }
  const [convo] = await db
    .insert(conversations)
    .values({
      title,
      model,
      mode: effectiveMode,
      secondaryModel: effectiveMode === "roundtable" ? secondaryModel : null,
      systemPrompt: systemPrompt || null,
    })
    .returning();
  res.status(201).json(convo);
});

router.get("/openrouter/conversations/:id", async (req, res) => {
  const parsed = GetOpenrouterConversationParams.safeParse({
    id: parseInt(req.params.id),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const { id } = parsed.data;
  const [convo] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, id));
  if (!convo) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }
  const msgs = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, id))
    .orderBy(messages.createdAt);
  res.json({ ...convo, messages: msgs });
});

// Update conversation model(s) — supports mid-conversation switching.
router.patch("/openrouter/conversations/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const { model, secondaryModel, title } = req.body ?? {};
  const patch: Record<string, unknown> = {};
  if (model !== undefined) {
    if (typeof model !== "string" || !model) {
      res.status(400).json({ error: "model must be a non-empty string" }); return;
    }
    patch.model = model;
    patch.secondaryModel = typeof secondaryModel === "string" ? secondaryModel : null;
  }
  if (title !== undefined) {
    if (typeof title !== "string" || !title.trim()) {
      res.status(400).json({ error: "title must be a non-empty string" }); return;
    }
    patch.title = title.trim();
  }
  if (Object.keys(patch).length === 0) {
    res.status(400).json({ error: "Nothing to update" }); return;
  }
  const [updated] = await db
    .update(conversations)
    .set(patch)
    .where(eq(conversations.id, id))
    .returning();
  if (!updated) { res.status(404).json({ error: "Conversation not found" }); return; }
  res.json(updated);
});

router.delete("/openrouter/conversations/:id", async (req, res) => {
  const parsed = DeleteOpenrouterConversationParams.safeParse({
    id: parseInt(req.params.id),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const { id } = parsed.data;
  const [deleted] = await db
    .delete(conversations)
    .where(eq(conversations.id, id))
    .returning();
  if (!deleted) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }
  res.status(204).end();
});

// ── Export a full conversation as portable JSON ────────────────────────────
router.get("/openrouter/conversations/:id/export", async (req, res) => {
  const id = parseInt(req.params.id);
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }

  const [convo] = await db.select().from(conversations).where(eq(conversations.id, id));
  if (!convo) { res.status(404).json({ error: "Conversation not found" }); return; }

  const msgs = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, id))
    .orderBy(messages.createdAt);

  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    conversation: {
      title: convo.title,
      model: convo.model,
      secondaryModel: convo.secondaryModel ?? null,
      mode: convo.mode,
      systemPrompt: convo.systemPrompt ?? null,
    },
    messages: msgs.map((m) => ({
      role: m.role,
      content: m.content,
      model: m.model ?? null,
      hidden: m.hidden,
    })),
  };

  res.json(payload);
});

// ── Import a single conversation from portable JSON ────────────────────────
router.post("/openrouter/conversations/import", async (req, res) => {
  const body = req.body;
  if (!body || body.version !== 1 || !body.conversation || !Array.isArray(body.messages)) {
    res.status(400).json({ error: "Invalid export format" });
    return;
  }

  const conv = body.conversation;
  if (!conv.title || !conv.model || !conv.mode) {
    res.status(400).json({ error: "Missing required conversation fields" });
    return;
  }

  const [newConvo] = await db
    .insert(conversations)
    .values({
      title: conv.title,
      model: conv.model,
      secondaryModel: conv.secondaryModel ?? null,
      mode: conv.mode,
      systemPrompt: conv.systemPrompt ?? null,
    })
    .returning();

  if (body.messages.length > 0) {
    await db.insert(messages).values(
      body.messages.map((m: { role: string; content: string; model?: string | null; hidden?: boolean }) => ({
        conversationId: newConvo.id,
        role: m.role,
        content: m.content,
        model: m.model ?? null,
        hidden: m.hidden ?? false,
      })),
    );
  }

  res.status(201).json({ id: newConvo.id, title: newConvo.title });
});

// ── Bulk import all conversations from a full-DB backup JSON ───────────────
// Accepts format: { version:1, conversations:[...], messages:[...] }
// where columns are snake_case (from pg/psql direct export)
router.post("/openrouter/conversations/bulk-import", async (req, res) => {
  const body = req.body;
  if (
    !body ||
    body.version !== 1 ||
    !Array.isArray(body.conversations) ||
    !Array.isArray(body.messages)
  ) {
    res.status(400).json({ error: "Invalid bulk export format" });
    return;
  }

  const results: Array<{ oldId: number; newId: number; title: string }> = [];

  for (const conv of body.conversations) {
    const title = conv.title ?? "Imported";
    const model = conv.model ?? "google/gemini-3.1-pro-preview";
    const mode = conv.mode ?? "single";
    const secondaryModel = conv.secondary_model ?? conv.secondaryModel ?? null;
    const systemPrompt = conv.system_prompt ?? conv.systemPrompt ?? null;

    const [newConvo] = await db
      .insert(conversations)
      .values({ title, model, secondaryModel, mode, systemPrompt })
      .returning();

    const convMsgs = body.messages.filter(
      (m: { conversation_id?: number; conversationId?: number }) =>
        (m.conversation_id ?? m.conversationId) === conv.id,
    );

    if (convMsgs.length > 0) {
      // Infer model for assistant messages that have no stored model field.
      // Single mode → primary model; roundtable → alternate primary / secondary in order.
      const roundtableModels = getRoundtableModels(newConvo);
      let assistantTurn = 0;
      await db.insert(messages).values(
        convMsgs.map((m: { role: string; content: string; model?: string | null; hidden?: boolean }) => {
          let inferredModel: string | null = m.model ?? null;
          if (m.role === "assistant" && inferredModel === null) {
            if (roundtableModels.length >= 2) {
              // Roundtable: cycle through all participant models in order
              inferredModel = roundtableModels[assistantTurn % roundtableModels.length];
            } else {
              // Single / legacy: all assistant messages belong to the primary model
              inferredModel = newConvo.model;
            }
          }
          if (m.role === "assistant") assistantTurn++;
          return {
            conversationId: newConvo.id,
            role: m.role,
            content: m.content,
            model: inferredModel,
            hidden: m.hidden ?? false,
          };
        }),
      );
    }

    results.push({ oldId: conv.id, newId: newConvo.id, title });
  }

  res.status(201).json({ imported: results.length, conversations: results });
});

router.get("/openrouter/conversations/:id/messages", async (req, res) => {
  const parsed = ListOpenrouterMessagesParams.safeParse({
    id: parseInt(req.params.id),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const { id } = parsed.data;
  const msgs = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, id))
    .orderBy(messages.createdAt);
  res.json(msgs);
});

router.patch("/openrouter/messages/:messageId", async (req, res) => {
  const paramsParsed = UpdateOpenrouterMessageParams.safeParse({
    messageId: parseInt(req.params.messageId),
  });
  if (!paramsParsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const bodyParsed = UpdateOpenrouterMessageBody.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const [updated] = await db
    .update(messages)
    .set({ hidden: bodyParsed.data.hidden })
    .where(eq(messages.id, paramsParsed.data.messageId))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Message not found" });
    return;
  }
  res.json(updated);
});

router.delete("/openrouter/messages/:messageId", async (req, res) => {
  const parsed = DeleteOpenrouterMessageParams.safeParse({
    messageId: parseInt(req.params.messageId),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const [deleted] = await db
    .delete(messages)
    .where(eq(messages.id, parsed.data.messageId))
    .returning();
  if (!deleted) {
    res.status(404).json({ error: "Message not found" });
    return;
  }
  res.status(204).end();
});

// Browser-direct streaming helper: saves user msg & returns built chat messages
// so the browser can call the external provider directly (avoiding Replit IP blocks).
router.post("/openrouter/conversations/:id/browser-stream-prepare", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const { content, targetModel } = req.body ?? {};

  const [convo] = await db.select().from(conversations).where(eq(conversations.id, id));
  if (!convo) { res.status(404).json({ error: "Conversation not found" }); return; }

  if (content && typeof content === "string" && content.trim().length > 0) {
    const [lastMsg] = await db
      .select().from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(desc(messages.createdAt)).limit(1);
    const isDuplicate = lastMsg && lastMsg.role === "user" && lastMsg.content === content;
    if (!isDuplicate) {
      await db.insert(messages).values({ conversationId: id, role: "user", content, hidden: false });
    }
  }

  const history = await db.select().from(messages)
    .where(eq(messages.conversationId, id)).orderBy(messages.createdAt);

  const allowedModels = new Set([convo.model, convo.secondaryModel].filter(Boolean) as string[]);
  const effectiveTarget =
    typeof targetModel === "string" && allowedModels.has(targetModel) ? targetModel : convo.model;

  const chatMessages = buildChatMessages(history, convo, effectiveTarget);
  res.json({ ok: true, chatMessages, effectiveTarget });
});

// Browser-direct streaming helper: saves AI reply after browser streamed it.
router.post("/openrouter/conversations/:id/browser-stream-save", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const { content, model } = req.body ?? {};
  if (typeof content !== "string" || !content.trim()) {
    res.status(400).json({ error: "content required" }); return;
  }
  await db.insert(messages).values({
    conversationId: id,
    role: "assistant",
    content,
    model: typeof model === "string" ? model : null,
    hidden: false,
  });
  res.json({ ok: true });
});

router.post("/openrouter/conversations/:id/messages", async (req, res) => {
  const paramsParsed = SendOpenrouterMessageParams.safeParse({
    id: parseInt(req.params.id),
  });
  if (!paramsParsed.success) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const bodyParsed = SendOpenrouterMessageBody.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }

  const { id } = paramsParsed.data;
  const { content, targetModel, provider } = bodyParsed.data;

  // Validate user-supplied custom-provider baseUrl to prevent SSRF.
  if (provider) {
    const v = validateBaseUrl(provider.baseUrl);
    if (!v.ok) {
      res.status(400).json({ error: `自定义 API 来源无效：${v.reason}` });
      return;
    }
  }

  const [convo] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, id));
  if (!convo) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }

  const allowedModels = new Set([convo.model, convo.secondaryModel].filter(Boolean) as string[]);
  const effectiveTarget =
    targetModel && allowedModels.has(targetModel) ? targetModel : convo.model;

  // Only insert a user message if content is non-empty AND it isn't an exact duplicate
  // of the most recent user message (idempotent retry after a failed stream).
  if (content && content.trim().length > 0) {
    const [lastMsg] = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, id))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    const isDuplicateRetry =
      lastMsg && lastMsg.role === "user" && lastMsg.content === content;
    if (!isDuplicateRetry) {
      await db.insert(messages).values({
        conversationId: id,
        role: "user",
        content,
        hidden: false,
      });
    }
  }

  const history = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, id))
    .orderBy(messages.createdAt);

  const chatMessages = buildChatMessages(history, convo, effectiveTarget);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");

  let fullResponse = "";

  // Choose AI client: custom user-provided OpenAI-compatible endpoint, or default Replit integration.
  const aiClient = provider
    ? new OpenAI({ baseURL: provider.baseUrl, apiKey: provider.apiKey })
    : openrouter;
  const isOpenRouter = !provider;

  try {
    const stream = await aiClient.chat.completions.create({
      model: effectiveTarget,
      max_tokens: 8192,
      messages: chatMessages,
      stream: true,
      ...(isOpenRouter && effectiveTarget.startsWith("anthropic/")
        ? {
            provider: {
              order: ["Anthropic", "AWS Bedrock"],
            },
          }
        : {}),
    });

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) {
        fullResponse += delta;
        res.write(`data: ${JSON.stringify({ content: delta })}\n\n`);
      }
    }

    await db.insert(messages).values({
      conversationId: id,
      role: "assistant",
      content: fullResponse,
      model: effectiveTarget,
      hidden: false,
    });

    res.write(`data: ${JSON.stringify({ done: true, model: effectiveTarget })}\n\n`);
    res.end();
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : "Unknown error";
    res.write(`data: ${JSON.stringify({ error: errMsg })}\n\n`);
    res.end();
  }
});

export default router;
