import { useEffect, useRef, useState } from "react";
import { Bot, User, PanelRightClose, PanelRightOpen } from "lucide-react";
import { Button } from "@/components/ui/button";

type OutlineMessage = {
  id: number;
  role: string;
  content: string;
};

function makePreview(content: string): string {
  if (!content) return "(空消息)";
  const cleaned = content
    .replace(/```[\s\S]*?```/g, "「代码块」")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#+\s*/gm, "")
    .replace(/^[*\-+]\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "「图片」")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 80 ? cleaned.slice(0, 80) + "…" : cleaned;
}

export function MessageOutline({
  messages,
  scrollContainer,
}: {
  messages: OutlineMessage[];
  scrollContainer: HTMLElement | null;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [activeId, setActiveId] = useState<number | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    if (!scrollContainer || messages.length === 0) return;
    if (observerRef.current) observerRef.current.disconnect();

    const visible = new Map<number, number>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const idAttr = e.target.getAttribute("data-msg-id");
          if (!idAttr) continue;
          const id = Number(idAttr);
          if (e.isIntersecting) {
            visible.set(id, e.intersectionRatio);
          } else {
            visible.delete(id);
          }
        }
        if (visible.size > 0) {
          let bestId: number | null = null;
          let bestRatio = -1;
          for (const [id, ratio] of visible.entries()) {
            if (ratio > bestRatio) {
              bestRatio = ratio;
              bestId = id;
            }
          }
          setActiveId(bestId);
        }
      },
      { root: scrollContainer, threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    observerRef.current = observer;

    const elements = scrollContainer.querySelectorAll("[data-msg-id]");
    elements.forEach((el) => observer.observe(el));

    return () => observer.disconnect();
  }, [scrollContainer, messages.length]);

  const scrollTo = (id: number) => {
    const el = scrollContainer?.querySelector(`[data-msg-id="${id}"]`) as HTMLElement | null;
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      setActiveId(id);
    }
  };

  if (messages.length < 2) return null;

  return (
    <div
      className={`hidden xl:flex flex-col absolute top-16 bottom-32 right-3 z-20 pointer-events-none ${
        collapsed ? "w-10" : "w-56"
      } transition-[width] duration-200 [&_button]:pointer-events-auto [&_a]:pointer-events-auto`}
    >
      <div className="flex items-center justify-between mb-2 px-1">
        {!collapsed && (
          <span className="text-xs font-medium text-muted-foreground select-none">
            对话目录 · {messages.length}
          </span>
        )}
        <Button
          size="icon"
          variant="ghost"
          className="h-7 w-7 ml-auto"
          onClick={() => setCollapsed((c) => !c)}
          data-testid="button-toggle-outline"
          title={collapsed ? "展开目录" : "收起目录"}
        >
          {collapsed ? (
            <PanelRightOpen className="w-4 h-4" />
          ) : (
            <PanelRightClose className="w-4 h-4" />
          )}
        </Button>
      </div>

      {!collapsed && (
        <div className="flex-1 overflow-y-auto rounded-lg bg-card/60 backdrop-blur-md border border-border shadow-sm p-2 space-y-1">
          {messages.map((msg, idx) => {
            const isUser = msg.role === "user";
            const isActive = msg.id === activeId;
            return (
              <button
                key={msg.id}
                type="button"
                onClick={() => scrollTo(msg.id)}
                data-testid={`outline-item-${msg.id}`}
                className={`w-full text-left rounded-md px-2 py-1.5 text-xs leading-snug transition-colors flex gap-1.5 items-start group ${
                  isActive
                    ? "bg-primary/15 ring-1 ring-primary/40 text-foreground"
                    : "hover:bg-muted/70 text-muted-foreground hover:text-foreground"
                }`}
              >
                <div
                  className={`flex-shrink-0 mt-0.5 w-4 h-4 rounded-full flex items-center justify-center ${
                    isUser
                      ? "bg-secondary"
                      : "bg-primary/15 ring-1 ring-primary/30"
                  }`}
                >
                  {isUser ? (
                    <User className="w-2.5 h-2.5" />
                  ) : (
                    <Bot className="w-2.5 h-2.5 text-primary" />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-[10px] uppercase tracking-wide opacity-60 mb-0.5">
                    {isUser ? "你" : "AI"} · #{idx + 1}
                  </div>
                  <div className="line-clamp-2 break-words">
                    {makePreview(msg.content)}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
