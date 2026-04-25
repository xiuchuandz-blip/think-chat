import { useEffect, useMemo, useRef, useState } from "react";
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
import { CheckCircle2, ChevronDown, ChevronRight, Eye, EyeOff, Loader2, Plus, Trash2, XCircle } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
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
  const [modelPopoverOpen, setModelPopoverOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState("");
  const [newModelId, setNewModelId] = useState("");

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
    setModelSearch("");
    setModelPopoverOpen(false);
    setNewModelId("");
  };

  const filteredModels = useMemo(() => {
    if (!active) return [];
    const q = modelSearch.trim().toLowerCase();
    if (!q) return active.models;
    return active.models.filter((m) => m.id.toLowerCase().includes(q));
  }, [active, modelSearch]);

  const selectedCount = active?.models.filter((m) => m.selected !== false).length ?? 0;

  const testConnection = async () => {
    if (!active) return;
    testAbortRef.current?.abort();
    const ctrl = new AbortController();
    testAbortRef.current = ctrl;
    setTestState({ status: "loading" });
    try {
      const res = await fetch("/api/openrouter/providers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: active.baseUrl, apiKey: active.apiKey }),
        signal: ctrl.signal,
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        const providerStatus: number = data?.providerStatus ?? 0;
        const rawMsg =
          typeof data?.error === "string"
            ? data.error
            : `HTTP ${res.status}`;
        const hint =
          providerStatus === 403
            ? "（该服务可能屏蔽了 Replit 服务器 IP。请手动输入模型 ID。）"
            : providerStatus === 401
            ? "（API Key 无效或未授权）"
            : "";
        setTestState({ status: "error", message: hint ? `${rawMsg} ${hint}` : rawMsg });
        return;
      }
      const fetched: { id: string }[] = data.models ?? [];
      const newModels: ProviderModel[] = fetched.map((m) => ({
        rowId: newModelRowId(),
        id: m.id,
        label: "",
        selected: false,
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

  const addManualModel = () => {
    if (!active || !newModelId.trim()) return;
    updateActive({
      models: [...active.models, { rowId: newModelRowId(), id: newModelId.trim(), label: "", selected: true }],
    });
    setNewModelId("");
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
                      已拉取 {testState.count} 个，请在下方勾选要使用的模型
                    </span>
                  )}
                  {testState.status === "error" && (
                    <span className="flex items-center gap-1 text-xs text-destructive">
                      <XCircle className="w-3.5 h-3.5" />
                      {testState.message}
                    </span>
                  )}
                </div>

                <div className="pt-2 border-t border-border space-y-2">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-medium">
                      可用模型
                      {active.models.length > 0 && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          已选 {selectedCount} / 共 {active.models.length}
                        </span>
                      )}
                    </h3>
                  </div>

                  {active.models.length === 0 ? (
                    <div className="text-xs text-muted-foreground py-2 text-center">
                      点上方「测试连接 & 拉取模型」自动获取，或手动添加。
                    </div>
                  ) : (
                    <Popover open={modelPopoverOpen} onOpenChange={setModelPopoverOpen}>
                      <PopoverTrigger asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          className="w-full justify-between text-xs h-8"
                          data-testid="button-model-picker"
                        >
                          <span className="truncate">
                            {selectedCount === 0
                              ? "点击勾选要使用的模型"
                              : active.models
                                  .filter((m) => m.selected !== false)
                                  .slice(0, 3)
                                  .map((m) => m.id)
                                  .join("、") + (selectedCount > 3 ? ` 等 ${selectedCount} 个` : "")}
                          </span>
                          <ChevronDown className="w-3.5 h-3.5 ml-2 flex-shrink-0 opacity-60" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent className="w-[340px] p-0" align="start" data-testid="model-popover">
                        <div className="px-3 py-2 border-b">
                          <Input
                            placeholder="搜索模型 ID..."
                            value={modelSearch}
                            onChange={(e) => setModelSearch(e.target.value)}
                            className="h-7 text-xs"
                          />
                        </div>
                        <ScrollArea className="h-52">
                          <div className="px-1 py-1 space-y-0.5">
                            {filteredModels.length === 0 ? (
                              <div className="py-4 text-center text-xs text-muted-foreground">无匹配模型</div>
                            ) : (
                              filteredModels.map((m) => (
                                <div
                                  key={m.rowId}
                                  className="group flex items-center gap-2 px-2 py-1.5 rounded hover:bg-muted/50"
                                >
                                  <Checkbox
                                    id={`mc-${m.rowId}`}
                                    checked={m.selected !== false}
                                    onCheckedChange={(checked) =>
                                      updateModel(m.rowId, { selected: !!checked })
                                    }
                                  />
                                  <label
                                    htmlFor={`mc-${m.rowId}`}
                                    className="text-xs font-mono flex-1 truncate cursor-pointer"
                                  >
                                    {m.id || "(空)"}
                                  </label>
                                  <Button
                                    onClick={() => removeModel(m.rowId)}
                                    size="icon"
                                    variant="ghost"
                                    className="h-5 w-5 flex-shrink-0 opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive"
                                    title="删除"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </Button>
                                </div>
                              ))
                            )}
                          </div>
                        </ScrollArea>
                        <div className="px-3 py-2 border-t flex gap-2">
                          <Input
                            placeholder="手动输入模型 ID..."
                            value={newModelId}
                            onChange={(e) => setNewModelId(e.target.value)}
                            onKeyDown={(e) => e.key === "Enter" && addManualModel()}
                            className="h-7 text-xs flex-1 font-mono"
                          />
                          <Button
                            onClick={addManualModel}
                            disabled={!newModelId.trim()}
                            size="sm"
                            className="h-7 text-xs px-3"
                          >
                            <Plus className="w-3 h-3 mr-1" />
                            添加
                          </Button>
                        </div>
                      </PopoverContent>
                    </Popover>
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
