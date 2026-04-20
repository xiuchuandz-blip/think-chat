import { useState, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getListOpenrouterMessagesQueryKey, getSendOpenrouterMessageUrl } from "@workspace/api-client-react";

interface UseChatStreamOptions {
  onFinish?: () => void;
  onError?: (error: Error) => void;
}

export function useChatStream({ onFinish, onError }: UseChatStreamOptions = {}) {
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamedContent, setStreamedContent] = useState("");
  const [streamError, setStreamError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const queryClient = useQueryClient();

  const stopStream = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsStreaming(false);
  }, []);

  const sendMessage = useCallback(
    async (content: string, conversationId: number) => {
      if (!conversationId) return;

      stopStream();
      setIsStreaming(true);
      setStreamedContent("");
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
          body: JSON.stringify({ content }),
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
                  if (data.done) {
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
        if (onFinish) onFinish();
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          console.log("Stream aborted");
        } else {
          const msg = error instanceof Error ? error.message : "Unknown error";
          setStreamError(msg);
          if (onError) onError(error as Error);
        }
        // Always refresh from server so we don't show stale optimistic data
        refreshMessages();
      } finally {
        setIsStreaming(false);
      }
    },
    [stopStream, queryClient, onFinish, onError]
  );

  const clearError = useCallback(() => setStreamError(null), []);

  return {
    sendMessage,
    isStreaming,
    streamedContent,
    streamError,
    clearError,
    stopStream,
  };
}
