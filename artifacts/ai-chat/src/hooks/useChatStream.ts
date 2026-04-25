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

      try {
        const response = await fetch(getSendOpenrouterMessageUrl(conversationId), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            content,
            ...(opts.targetModel ? { targetModel: opts.targetModel } : {}),
            ...(opts.provider ? { provider: opts.provider } : {}),
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          throw new Error("Failed to send message");
        }

        const reader = response.body?.getReader();
        const decoder = new TextDecoder("utf-8");

        if (!reader) {
          throw new Error("No readable stream available");
        }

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
