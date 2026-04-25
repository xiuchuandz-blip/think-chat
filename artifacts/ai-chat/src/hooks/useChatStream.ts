import { useState, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getListOpenrouterMessagesQueryKey, getSendOpenrouterMessageUrl } from "@workspace/api-client-react";

interface UseChatStreamOptions {
  onFinish?: (modelId?: string) => void;
  onError?: (error: Error) => void;
}

interface SendOpts {
  targetModel?: string;
  provider?: { baseUrl: string; apiKey: string };
}

// Parse OpenAI-compatible SSE stream from a Response and yield text deltas.
async function* parseOpenAIStream(
  response: Response,
  signal: AbortSignal
): AsyncGenerator<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("No readable stream");
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  try {
    while (true) {
      if (signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith("data:")) continue;
        const payload = trimmed.slice(5).trim();
        if (payload === "[DONE]") return;
        try {
          const parsed = JSON.parse(payload);
          const delta = parsed?.choices?.[0]?.delta?.content;
          if (typeof delta === "string" && delta.length > 0) yield delta;
        } catch {
          // skip malformed lines
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export function useChatStream({ onFinish, onError }: UseChatStreamOptions = {}) {
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamedContent, setStreamedContent] = useState("");
  const [streamingModel, setStreamingModel] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const queryClient = useQueryClient();

  const stopStream = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsStreaming(false);
    setStreamingModel(null);
  }, []);

  const sendMessage = useCallback(
    async (content: string, conversationId: number, opts: SendOpts = {}) => {
      if (!conversationId) return;

      stopStream();
      setIsStreaming(true);
      setStreamedContent("");
      setStreamingModel(opts.targetModel ?? null);
      setStreamError(null);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      const refreshMessages = () => {
        queryClient.invalidateQueries({
          queryKey: getListOpenrouterMessagesQueryKey(conversationId),
        });
      };

      // ── Browser-direct path for custom external providers ──────────────────
      if (opts.provider) {
        try {
          // 1. Save user message & get built chat history from backend
          const prepRes = await fetch(
            `/api/openrouter/conversations/${conversationId}/browser-stream-prepare`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ content, targetModel: opts.targetModel }),
              signal: controller.signal,
            }
          );
          if (!prepRes.ok) {
            const err = await prepRes.json().catch(() => ({}));
            throw new Error(err?.error ?? `准备失败 HTTP ${prepRes.status}`);
          }
          const { chatMessages, effectiveTarget } = await prepRes.json();

          // 2. Stream directly from browser → external provider (bypasses Replit IP)
          const baseUrl = opts.provider.baseUrl.replace(/\/+$/, "");
          const aiRes = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${opts.provider.apiKey}`,
            },
            body: JSON.stringify({
              model: effectiveTarget,
              messages: chatMessages,
              stream: true,
              max_tokens: 8192,
            }),
            signal: controller.signal,
          });

          if (!aiRes.ok) {
            let errBody = "";
            try { errBody = await aiRes.text(); } catch { /* ignore */ }
            throw new Error(`${aiRes.status} ${aiRes.statusText}${errBody ? `: ${errBody.slice(0, 200)}` : ""}`);
          }

          // 3. Parse OpenAI-compatible SSE stream
          let fullResponse = "";
          for await (const delta of parseOpenAIStream(aiRes, controller.signal)) {
            fullResponse += delta;
            setStreamedContent((prev) => prev + delta);
          }

          // 4. Persist AI reply via backend
          if (fullResponse.trim()) {
            await fetch(
              `/api/openrouter/conversations/${conversationId}/browser-stream-save`,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ content: fullResponse, model: effectiveTarget }),
              }
            );
          }

          refreshMessages();
          setIsStreaming(false);
          setStreamingModel(null);
          if (onFinish) onFinish(effectiveTarget);
        } catch (error) {
          if (error instanceof Error && error.name === "AbortError") {
            console.log("Stream aborted");
          } else {
            const msg = error instanceof Error ? error.message : "Unknown error";
            setStreamError(msg);
            if (onError) onError(error as Error);
          }
          refreshMessages();
        } finally {
          setIsStreaming(false);
          setStreamingModel(null);
        }
        return;
      }

      // ── Standard backend SSE path (built-in OpenRouter models) ────────────
      try {
        const response = await fetch(getSendOpenrouterMessageUrl(conversationId), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content,
            ...(opts.targetModel ? { targetModel: opts.targetModel } : {}),
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error("Failed to send message");
        }

        const reader = response.body?.getReader();
        const decoder = new TextDecoder("utf-8");

        if (!reader) throw new Error("No readable stream available");

        let done = false;
        let finishedModel: string | undefined = opts.targetModel;
        while (!done) {
          const { value, done: readerDone } = await reader.read();
          done = readerDone;

          if (value) {
            const chunk = decoder.decode(value, { stream: true });
            const lines = chunk.split("\n");

            for (const line of lines) {
              if (line.startsWith("data: ")) {
                try {
                  const data = JSON.parse(line.slice(6));
                  if (data.content) {
                    setStreamedContent((prev) => prev + data.content);
                  }
                  if (data.error) {
                    setStreamError(data.error);
                    done = true;
                  }
                  if (data.done) {
                    if (data.model) finishedModel = data.model;
                    done = true;
                  }
                } catch (e) {
                  console.error("Failed to parse SSE chunk:", e);
                }
              }
            }
          }
        }

        refreshMessages();
        setIsStreaming(false);
        setStreamingModel(null);
        if (onFinish) onFinish(finishedModel);
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          console.log("Stream aborted");
        } else {
          const msg = error instanceof Error ? error.message : "Unknown error";
          setStreamError(msg);
          if (onError) onError(error as Error);
        }
        refreshMessages();
      } finally {
        setIsStreaming(false);
        setStreamingModel(null);
      }
    },
    [stopStream, queryClient, onFinish, onError]
  );

  const clearError = useCallback(() => setStreamError(null), []);

  return {
    sendMessage,
    isStreaming,
    streamedContent,
    streamingModel,
    streamError,
    clearError,
    stopStream,
  };
}
