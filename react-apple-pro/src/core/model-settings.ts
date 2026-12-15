import type {
  ModelAPI,
  ModelPreset,
  ModelRequestAPI,
  ObjectValue,
  Provider,
  ProviderRequestAPI,
  RequestField,
  Settings,
} from "./types";

export const modelAPIs: ModelRequestAPI[] = [
  "chat_completions",
  "responses",
  "anthropic_messages",
];
export const apiLabels: Record<ProviderRequestAPI, string> = {
  chat_completions: "Chat Completions",
  responses: "Responses",
  anthropic_messages: "Anthropic Messages",
  bedrock_converse: "Bedrock Converse",
  transcription: "语音转录",
};
export const requestFields = [
  ["extra_headers", "额外请求头"],
  ["extra_query", "额外查询参数"],
  ["extra_body", "额外请求体"],
] as const;

export type RequestDraft = Record<RequestField, string>;
type SavedRequest = Partial<Record<RequestField, ObjectValue | null>>;
export const requestDraft = (value?: SavedRequest): RequestDraft => ({
  extra_headers: jsonField(value?.extra_headers),
  extra_query: jsonField(value?.extra_query),
  extra_body: jsonField(value?.extra_body),
});

export function jsonField(value: ObjectValue | null | undefined) {
  return value && Object.keys(value).length
    ? JSON.stringify(value, null, 2)
    : "";
}

export function parseRequest(field: RequestField, value: string): ObjectValue {
  const label = requestFields.find(([key]) => key === field)?.[1];
  let data: unknown = {};
  try {
    if (value.trim()) data = JSON.parse(value);
  } catch {
    throw new Error(`${label}需要填写有效的 JSON 对象。`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new Error(`${label}需要填写有效的 JSON 对象。`);
  if (
    field !== "extra_body" &&
    Object.values(data).some((entry) => typeof entry !== "string")
  )
    throw new Error(`${label}的值必须为字符串。`);
  return data as ObjectValue;
}

export const preferredAPI = (api?: ModelAPI | null) =>
  api?.preferred_api ?? api?.supported_apis[0];
export const singleAPI = (api: ModelRequestAPI): ModelAPI => ({
  supported_apis: [api],
  preferred_api: api,
});

export function providerFor(
  settings: Settings,
  preset: Pick<ModelPreset, "provider" | "resolved_provider">,
) {
  return settings.providers.find(
    ({ name }) =>
      name ===
      (preset.provider === "auto" ? preset.resolved_provider : preset.provider),
  );
}

export function chatProviders(settings: Settings) {
  return settings.providers.filter(
    (provider) => provider.configured && provider.model_selectable !== false,
  );
}

export function suggestPresetName(model: string, presets: ModelPreset[]) {
  const leaf = model.trim().split("/").filter(Boolean).at(-1);
  if (!leaf) return "";
  const root = (leaf.toLowerCase() === "default" ? "model" : leaf).slice(0, 48);
  const names = new Set(presets.map(({ name }) => name.toLowerCase()));
  let candidate = root;
  for (let index = 2; names.has(candidate.toLowerCase()); index++) {
    const suffix = ` ${index}`;
    candidate = root.slice(0, 48 - suffix.length) + suffix;
  }
  return candidate;
}

export function tokenBudget(text: string) {
  const match = text
    .trim()
    .replace(/,/g, "")
    .match(/^(\d+(?:\.\d+)?)\s*([km])?$/i);
  if (!match) return NaN;
  return (
    Number(match[1]) * ({ k: 1000, m: 1000000 }[match[2]?.toLowerCase()] ?? 1)
  );
}

export interface CatalogModel {
  id: string;
  label?: string | null;
  context_window?: number | null;
  reasoning_efforts?: string[];
}

export interface ModelCatalog {
  models: CatalogModel[];
  message?: string | null;
}

export interface OAuthFlow {
  status: "authorization_required";
  provider: string;
  flow_id: string;
  authorization_url: string;
  completion_input?: "authorization_code" | "callback_url" | "device_code";
  user_code?: string;
}

export type SaveSettings = (
  action: string,
  payload: ObjectValue,
) => Promise<Settings>;

export const providerName = (
  provider: Provider | undefined,
  fallback: string,
) => provider?.label || fallback;
