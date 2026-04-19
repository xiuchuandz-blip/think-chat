import React, { useState, useEffect, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { 
  useListOpenrouterConversations, 
  useCreateOpenrouterConversation, 
  useDeleteOpenrouterConversation,
  useListOpenrouterMessages,
  getListOpenrouterConversationsQueryKey,
  getGetOpenrouterConversationQueryKey,
  getListOpenrouterMessagesQueryKey,
  useGetOpenrouterConversation
} from "@workspace/api-client-react";
import { useChatStream } from "@/hooks/useChatStream";
import { useTheme } from "@/hooks/useTheme";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Plus, MessageSquare, Trash2, Send, Loader2, Bot, User, BrainCircuit, Sun, Moon, Image as ImageIcon, ImageOff } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const MODELS = [
  { id: "google/gemini-3.1-pro-preview", name: "Gemini 3.1 Pro" },
  { id: "anthropic/claude-opus-4.6", name: "Claude Opus 4.6" }
];

export function ChatPage() {
  const queryClient = useQueryClient();
  const { theme, background, toggleTheme, setBackground } = useTheme();
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);
  const [input, setInput] = useState("");
  const [selectedModel, setSelectedModel] = useState(MODELS[0].id);
  const scrollRef = useRef<HTMLDivElement>(null);

  const { data: conversations, isLoading: isLoadingConversations } = useListOpenrouterConversations();
  const { data: messages, isLoading: isLoadingMessages } = useListOpenrouterMessages(activeConversationId as number, {
    query: { enabled: !!activeConversationId }
  });
  const { data: activeConversation } = useGetOpenrouterConversation(activeConversationId as number, {
    query: { enabled: !!activeConversationId }
  });

  const createConversation = useCreateOpenrouterConversation({
    mutation: {
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: getListOpenrouterConversationsQueryKey() });
        setActiveConversationId(data.id);
      }
    }
  });

  const deleteConversation = useDeleteOpenrouterConversation({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListOpenrouterConversationsQueryKey() });
        setActiveConversationId(null);
      }
    }
  });

  const { sendMessage, isStreaming, streamedContent } = useChatStream({
    conversationId: activeConversationId,
  });

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, streamedContent, isStreaming]);

  const handleSend = async () => {
    if (!input.trim()) return;
    let targetConversationId = activeConversationId;

    if (!targetConversationId) {
      const title = input.trim().substring(0, 50);
      try {
        const newConv = await createConversation.mutateAsync({
          data: { title, model: selectedModel }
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

    if (targetConversationId) {
      queryClient.setQueryData(
        getListOpenrouterMessagesQueryKey(targetConversationId),
        (old: any) => [...(old || []), { id: Date.now(), conversationId: targetConversationId, role: "user", content, createdAt: new Date().toISOString() }]
      );
    }

    sendMessage(content);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const proseClass = theme === "dark" ? "prose-invert" : "";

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
            onClick={() => setActiveConversationId(null)}
            data-testid="button-new-chat"
            variant={!activeConversationId ? "default" : "outline"}
          >
            <Plus className="w-4 h-4 mr-2" />
            New Chat
          </Button>
        </div>

        <ScrollArea className="flex-1 px-2">
          {isLoadingConversations ? (
            <div className="flex justify-center p-4"><Loader2 className="w-4 h-4 animate-spin text-muted-foreground" /></div>
          ) : (
            <div className="space-y-1 pb-4">
              {conversations?.map((conv) => (
                <div
                  key={conv.id}
                  className={`group flex items-center justify-between p-2 rounded-md cursor-pointer transition-colors ${
                    activeConversationId === conv.id
                      ? "bg-accent text-accent-foreground"
                      : "hover:bg-muted text-muted-foreground hover:text-foreground"
                  }`}
                  onClick={() => setActiveConversationId(conv.id)}
                  data-testid={`card-conversation-${conv.id}`}
                >
                  <div className="flex items-center gap-2 overflow-hidden">
                    <MessageSquare className="w-4 h-4 flex-shrink-0" />
                    <span className="truncate text-sm">{conv.title || "New Chat"}</span>
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="opacity-0 group-hover:opacity-100 h-6 w-6"
                    onClick={(e) => {
                      e.stopPropagation();
                      deleteConversation.mutate({ id: conv.id });
                    }}
                    data-testid={`button-delete-conv-${conv.id}`}
                  >
                    <Trash2 className="w-3 h-3 text-muted-foreground hover:text-destructive" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>

        {/* Theme + background controls */}
        <div className="p-3 border-t border-border flex items-center justify-between gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={toggleTheme}
            className="flex-1 justify-start text-xs"
            data-testid="button-toggle-theme"
            title={theme === "dark" ? "Switch to light" : "Switch to dark"}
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
            title={background === "ink" ? "Hide ink background" : "Show ink background"}
          >
            {background === "ink" ? <ImageOff className="w-4 h-4 mr-2" /> : <ImageIcon className="w-4 h-4 mr-2" />}
            {background === "ink" ? "Plain" : "Ink"}
          </Button>
        </div>
      </div>

      {/* Main Chat Area */}
      <div className="flex-1 flex flex-col min-w-0 relative">
        {/* Header */}
        <header className="h-14 border-b border-border flex items-center justify-between px-6 bg-background/70 backdrop-blur-md z-10">
          <div className="font-medium text-sm">
            {activeConversation ? (
              <div className="flex items-center gap-2">
                <span className="text-foreground">{activeConversation.title}</span>
                <span className="px-2 py-0.5 rounded-full bg-secondary text-secondary-foreground text-xs">
                  {MODELS.find(m => m.id === activeConversation.model)?.name || activeConversation.model}
                </span>
              </div>
            ) : (
              <span className="text-muted-foreground">New Conversation</span>
            )}
          </div>

          {!activeConversation && (
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">Model</span>
              <Select value={selectedModel} onValueChange={setSelectedModel}>
                <SelectTrigger className="w-[180px] h-8 text-xs" data-testid="select-model">
                  <SelectValue placeholder="Select model" />
                </SelectTrigger>
                <SelectContent>
                  {MODELS.map(m => (
                    <SelectItem key={m.id} value={m.id} data-testid={`option-model-${m.id}`}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </header>

        {/* Chat Messages */}
        <div className="flex-1 overflow-y-auto p-6" ref={scrollRef}>
          {!activeConversationId && (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-4">
              <div className="w-20 h-20 rounded-full bg-primary/10 ring-1 ring-primary/20 flex items-center justify-center mb-2 shadow-sm">
                <BrainCircuit className="w-10 h-10 text-primary" />
              </div>
              <h2 className="text-3xl font-serif font-semibold tracking-tight">Ready to think?</h2>
              <p className="text-muted-foreground leading-relaxed">
                Choose a model and let the conversation flow like ink on paper.
              </p>
            </div>
          )}

          {activeConversationId && isLoadingMessages ? (
            <div className="flex justify-center p-8">
              <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <div className="max-w-3xl mx-auto space-y-6 pb-24">
              {messages?.map((msg) => (
                <div key={msg.id} className={`flex gap-4 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                  {msg.role === 'assistant' && (
                    <div className="w-8 h-8 rounded-full bg-primary/10 ring-1 ring-primary/20 flex items-center justify-center flex-shrink-0">
                      <Bot className="w-4 h-4 text-primary" />
                    </div>
                  )}
                  <div className={`max-w-[85%] rounded-2xl px-4 py-3 ${
                    msg.role === 'user'
                      ? 'bg-primary/10 text-foreground border border-primary/20 shadow-sm'
                      : 'bg-card/70 backdrop-blur-sm border border-border text-foreground shadow-sm'
                  }`}>
                    <div className={`prose ${proseClass} prose-sm max-w-none prose-p:my-2 prose-pre:my-2`}>
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {msg.content}
                      </ReactMarkdown>
                    </div>
                  </div>
                  {msg.role === 'user' && (
                    <div className="w-8 h-8 rounded-full bg-secondary flex items-center justify-center flex-shrink-0">
                      <User className="w-4 h-4 text-muted-foreground" />
                    </div>
                  )}
                </div>
              ))}

              {isStreaming && streamedContent && (
                <div className="flex gap-4 justify-start">
                  <div className="w-8 h-8 rounded-full bg-primary/10 ring-1 ring-primary/20 flex items-center justify-center flex-shrink-0">
                    <Bot className="w-4 h-4 text-primary" />
                  </div>
                  <div className="max-w-[85%] rounded-2xl px-4 py-3 bg-card/70 backdrop-blur-sm border border-border text-foreground shadow-sm">
                    <div className={`prose ${proseClass} prose-sm max-w-none prose-p:my-2 prose-pre:my-2`}>
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>
                        {streamedContent}
                      </ReactMarkdown>
                      <span className="inline-block w-1.5 h-4 ml-1 bg-primary animate-pulse align-middle rounded-sm" />
                    </div>
                  </div>
                </div>
              )}

              {isStreaming && !streamedContent && (
                <div className="flex gap-4 justify-start">
                  <div className="w-8 h-8 rounded-full bg-primary/10 ring-1 ring-primary/20 flex items-center justify-center flex-shrink-0">
                    <Bot className="w-4 h-4 text-primary" />
                  </div>
                  <div className="rounded-2xl px-4 py-3 bg-card/70 backdrop-blur-sm border border-border">
                    <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Input Area */}
        <div className="p-4 bg-background/60 backdrop-blur-md border-t border-border absolute bottom-0 left-0 right-0">
          <div className="max-w-3xl mx-auto relative">
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Type your message..."
              className="w-full pr-14 bg-card/80 border-border focus-visible:ring-primary h-12 rounded-xl shadow-sm"
              data-testid="input-message"
              disabled={isStreaming}
            />
            <Button
              size="icon"
              className="absolute right-1 top-1 h-10 w-10 rounded-lg shadow"
              onClick={handleSend}
              disabled={!input.trim() || isStreaming}
              data-testid="button-send"
            >
              {isStreaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
