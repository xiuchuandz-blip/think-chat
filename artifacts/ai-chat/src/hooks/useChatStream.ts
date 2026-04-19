import { useState, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getListOpenrouterMessagesQueryKey, getSendOpenrouterMessageUrl } from "@workspace/api-client-react";

interface UseChatStreamOptions {
  conversationId: number | null;
  onFinish?: () => void;
  onError?: (error: Error) => void;
}

export function useChatStream({ conversationId, onFinish, onError }: UseChatStreamOptions) {
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamedContent, setStreamedContent] = useState("");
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
    async (content: string) => {
      if (!conversationId) return;

      stopStream();
      setIsStreaming(true);
      setStreamedContent("");

      const controller = new AbortController();
      abortControllerRef.current = controller;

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
        
        // Refresh messages after stream is complete
        queryClient.invalidateQueries({
          queryKey: getListOpenrouterMessagesQueryKey(conversationId),
        });
        
        setIsStreaming(false);
        if (onFinish) onFinish();
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          console.log("Stream aborted");
        } else {
          setIsStreaming(false);
          if (onError) onError(error as Error);
        }
      } finally {
        setIsStreaming(false);
      }
    },
    [conversationId, stopStream, queryClient, onFinish, onError]
  );

  return {
    sendMessage,
    isStreaming,
    streamedContent,
    stopStream,
  };
}
