export type ProviderModel = {
  rowId: string;
  id: string;
  label: string;
  selected?: boolean;
};

export type Provider = {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  models: ProviderModel[];
};

const BUILTIN_MODEL_IDS = new Set<string>([
  "google/gemini-3.1-pro-preview",
  "anthropic/claude-opus-4.6",
]);

export function isBuiltInModelId(id: string): boolean {
  return BUILTIN_MODEL_IDS.has(id);
}

const STORAGE_KEY = "ai-chat-providers";

export function loadProviders(): Provider[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (p) =>
          p &&
          typeof p.id === "string" &&
          typeof p.name === "string" &&
          typeof p.baseUrl === "string" &&
          typeof p.apiKey === "string" &&
          Array.isArray(p.models),
      )
      .map(
        (p): Provider => ({
          id: p.id,
          name: p.name,
          baseUrl: p.baseUrl,
          apiKey: p.apiKey,
          models: p.models.map((m: any) => ({
            rowId: typeof m?.rowId === "string" && m.rowId ? m.rowId : newModelRowId(),
            id: typeof m?.id === "string" ? m.id : "",
            label: typeof m?.label === "string" ? m.label : "",
            selected: typeof m?.selected === "boolean" ? m.selected : undefined,
          })),
        }),
      );
  } catch {
    return [];
  }
}

export function saveProviders(providers: Provider[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(providers));
  } catch {
    /* ignore quota errors */
  }
}

export function newProviderId(): string {
  return `prov-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function newModelRowId(): string {
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export type ResolvedModel = {
  modelId: string;
  label: string;
  providerId: string | null;
  providerName: string;
  baseUrl?: string;
  apiKey?: string;
};

export function findProviderForModel(
  providers: Provider[],
  modelId: string,
): Provider | null {
  // Built-in IDs always route through Replit OpenRouter (default integration).
  // This prevents accidental override if a user happens to add a custom model
  // with the same ID as a built-in.
  if (isBuiltInModelId(modelId)) return null;
  for (const p of providers) {
    if (p.models.some((m) => m.id === modelId)) return p;
  }
  return null;
}
