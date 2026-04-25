import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { CheckCircle2, Loader2, Plus, Trash2, ChevronRight, Eye, EyeOff, XCircle } from "lucide-react";
import {
  type Provider,
  type ProviderModel,
  loadProviders,
  saveProviders,
  newProviderId,
  newModelRowId,
} from "@/lib/providers";

type TestState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "success"; count: number }
  | { status: "error"; message: string };

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onProvidersChange?: (providers: Provider[]) => void;
}

export function SettingsDialog({
  open,
  onOpenChange,
  onProvidersChange,
}: SettingsDialogProps) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [testState, setTestState] = useState<TestState>({ status: "idle" });
  const testAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      const loaded = loadProviders();
      setProviders(loaded);
      setActiveId(loaded[0]?.id ?? null);
      setShowKey(false);
      setTestState({ status: "idle" });
    }
  }, [open]);

  const persist = (next: Provider[]) => {
    setProviders(next);
    saveProviders(next);
    onProvidersChange?.(next);
  };

  const active = providers.find((p) => p.id === activeId) ?? null;

  const switchActive = (id: string) => {
    setActiveId(id);
    setTestState({ status: "idle" });
  };

  const testConnection = async () => {
    if (!active) return;
    testAbortRef.current?.abort();
    const ctrl = new AbortController();
    testAbortRef.current = ctrl;
    setTestState({ status: "loading" });
    try {
      const baseUrl = active.baseUrl.replace(/\/+$/, "");
      const res = await fetch(`${baseUrl}/models`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${active.apiKey}`,
          "Content-Type": "application/json",
        },
        signal: ctrl.signal,
      });
      const data = await res.json();
      if (!res.ok) {
        const msg =
          typeof data?.error === "string"
            ? data.error
            : data?.error?.message ?? `HTTP ${res.status}`;
        setTestState({ status: "error", message: msg });
        return;
      }
      const fetched: { id: string }[] = data.data ?? [];
      const newModels: ProviderModel[] = fetched.map((m) => ({
        rowId: newModelRowId(),
        id: m.id,
        label: "",
      }));
      updateActive({ models: newModels });
      setTestState({ status: "success", count: newModels.length });
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      setTestState({ status: "error", message: (err as Error).message ?? "网络错误" });
    }
  };

  const addProvider = () => {
    const newP: Provider = {
      id: newProviderId(),
      name: "新的 API 来源",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "",
      models: [],
    };
    const next = [...providers, newP];
    persist(next);
    setActiveId(newP.id);
  };

  const removeProvider = (id: string) => {
    const next = providers.filter((p) => p.id !== id);
    persist(next);
    if (activeId === id) setActiveId(next[0]?.id ?? null);
  };

  const updateActive = (patch: Partial<Provider>) => {
    if (!active) return;
    persist(providers.map((p) => (p.id === active.id ? { ...p, ...patch } : p)));
  };

  const updateModel = (rowId: string, patch: Partial<ProviderModel>) => {
    if (!active) return;
    const newModels = active.models.map((m) =>
      m.rowId === rowId ? { ...m, ...patch } : m,
    );
    updateActive({ models: newModels });
  };

  const addModel = () => {
    if (!active) return;
    updateActive({
      models: [...active.models, { rowId: newModelRowId(), id: "", label: "" }],
    });
  };

  const removeModel = (rowId: string) => {
    if (!active) return;
    updateActive({ models: active.models.filter((m) => m.rowId !== rowId) });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl p-0 gap-0 overflow-hidden">
        <DialogHeader className="px-6 pt-6 pb-3 border-b border-border">
          <DialogTitle>API 来源设置</DialogTitle>
          <DialogDescription>
            添加任意 OpenAI 协议兼容的 API 服务（OpenAI、智谱、DeepSeek、Together 等）。配置仅保存在你本地浏览器；发送消息时，本应用会把所选来源的 Base URL 与 API Key 一起发到本应用的后端，由后端再转发到该来源。
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-[220px_1fr] h-[480px]">
          <div className="border-r border-border bg-muted/30 flex flex-col">
            <ScrollArea className="flex-1 px-2 py-3">
              <div className="space-y-1">
                <div className="px-2 py-1.5 rounded-md text-xs text-muted-foreground select-none">
                  内置：Replit OpenRouter（默认 Gemini / Claude）
                </div>
                {providers.length === 0 && (
                  <div className="px-2 py-3 text-xs text-muted-foreground/70 select-none">
                    还没有自定义来源
                  </div>
                )}
                {providers.map((p) => (
                  <div
                    key={p.id}
                    onClick={() => switchActive(p.id)}
                    className={`group flex items-center gap-1.5 px-2 py-1.5 rounded-md cursor-pointer text-sm ${
                      activeId === p.id
                        ? "bg-accent text-accent-foreground"
                        : "hover:bg-muted/70"
                    }`}
                    data-testid={`provider-item-${p.id}`}
                  >
                    <span className="flex-1 truncate">{p.name || "（未命名）"}</span>
                    <ChevronRight className="w-3 h-3 opacity-50" />
                  </div>
                ))}
              </div>
            </ScrollArea>
            <div className="p-2 border-t border-border">
              <Button
                onClick={addProvider}
                size="sm"
                variant="outline"
                className="w-full justify-start"
                data-testid="button-add-provider"
              >
                <Plus className="w-4 h-4 mr-1.5" />
                添加 API 来源
              </Button>
            </div>
          </div>

          <ScrollArea className="px-6 py-5">
            {!active ? (
              <div className="h-full flex items-center justify-center text-sm text-muted-foreground">
                左侧选择或新建一个 API 来源
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">基础信息</h3>
                  <Button
                    onClick={() => removeProvider(active.id)}
                    size="sm"
                    variant="ghost"
                    className="h-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                    data-testid="button-delete-provider"
                  >
                    <Trash2 className="w-3.5 h-3.5 mr-1" />
                    删除此来源
                  </Button>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="prov-name">名称（仅用于你识别）</Label>
                  <Input
                    id="prov-name"
                    value={active.name}
                    onChange={(e) => updateActive({ name: e.target.value })}
                    placeholder="例如：我的 OpenAI / 公司 DeepSeek"
                    data-testid="input-provider-name"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="prov-url">Base URL</Label>
                  <Input
                    id="prov-url"
                    value={active.baseUrl}
                    onChange={(e) => { updateActive({ baseUrl: e.target.value }); setTestState({ status: "idle" }); }}
                    placeholder="https://api.openai.com/v1"
                    data-testid="input-provider-baseurl"
                  />
                  <p className="text-xs text-muted-foreground">
                    OpenAI 兼容协议的完整 base URL，通常以 <code>/v1</code> 结尾。
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="prov-key">API Key</Label>
                  <div className="relative">
                    <Input
                      id="prov-key"
                      type={showKey ? "text" : "password"}
                      value={active.apiKey}
                      onChange={(e) => { updateActive({ apiKey: e.target.value }); setTestState({ status: "idle" }); }}
                      placeholder="sk-..."
                      data-testid="input-provider-apikey"
                      className="pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      title={showKey ? "隐藏" : "显示"}
                    >
                      {showKey ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <Button
                    onClick={testConnection}
                    disabled={testState.status === "loading" || !active.baseUrl || !active.apiKey}
                    size="sm"
                    variant="outline"
                    data-testid="button-test-connection"
                  >
                    {testState.status === "loading" ? (
                      <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                    ) : null}
                    测试连接 &amp; 拉取模型
                  </Button>
                  {testState.status === "success" && (
                    <span className="flex items-center gap-1 text-xs text-green-500">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      成功，已拉取 {testState.count} 个模型
                    </span>
                  )}
                  {testState.status === "error" && (
                    <span className="flex items-center gap-1 text-xs text-destructive">
                      <XCircle className="w-3.5 h-3.5" />
                      {testState.message}
                    </span>
                  )}
                </div>

                <div className="pt-2 border-t border-border">
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-sm font-medium">可用模型</h3>
                    <Button
                      onClick={addModel}
                      size="sm"
                      variant="outline"
                      className="h-8"
                      data-testid="button-add-model"
                    >
                      <Plus className="w-3.5 h-3.5 mr-1" />
                      添加模型
                    </Button>
                  </div>
                  {active.models.length === 0 ? (
                    <div className="text-xs text-muted-foreground py-3 text-center">
                      还没有模型。点上方「添加模型」加入要使用的模型 ID。
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {active.models.map((m, idx) => (
                        <div
                          key={m.rowId}
                          className="flex items-center gap-2"
                          data-testid={`model-row-${idx}`}
                        >
                          <Input
                            value={m.id}
                            onChange={(e) =>
                              updateModel(m.rowId, { id: e.target.value })
                            }
                            placeholder="模型 ID（例如 gpt-4o-mini）"
                            className="flex-1 text-xs font-mono"
                            data-testid={`input-model-id-${idx}`}
                          />
                          <Input
                            value={m.label}
                            onChange={(e) =>
                              updateModel(m.rowId, { label: e.target.value })
                            }
                            placeholder="显示名"
                            className="w-32 text-xs"
                            data-testid={`input-model-label-${idx}`}
                          />
                          <Button
                            onClick={() => removeModel(m.rowId)}
                            size="icon"
                            variant="ghost"
                            className="h-9 w-9 text-muted-foreground hover:text-destructive flex-shrink-0"
                            title="删除此模型"
                            data-testid={`button-remove-model-${idx}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      ))}
                      <p className="text-xs text-muted-foreground pt-1">
                        模型 ID 必须与该服务实际支持的名称一致；显示名仅用于下拉框显示。
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}
          </ScrollArea>
        </div>

        <DialogFooter className="px-6 py-3 border-t border-border bg-muted/20">
          <Button onClick={() => onOpenChange(false)} data-testid="button-close-settings">
            完成
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
