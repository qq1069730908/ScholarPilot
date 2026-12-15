export type ObjectValue = Record<string, unknown>;
export interface Scope {
  project_path: string;
  project_name?: string;
  access_mode: "restricted" | "full";
  sandbox_status?: { summary: string; enforced: boolean; level: string };
}
export interface Project {
  path: string;
  name: string;
}
export interface Workspaces {
  default_scope: Scope;
  default_access_mode: "default" | "full";
  recent_projects?: Project[];
  favorite_projects?: Project[];
  controls: {
    can_change_project: boolean;
    can_browse_directories?: boolean;
    can_pick_native_directory?: boolean;
    can_resolve_project?: boolean;
    can_manage_favorites?: boolean;
    can_remove_project?: boolean;
  };
}
export interface Session {
  key: string;
  title?: string;
  preview?: string;
  created_at: string;
  updated_at: string;
  workspace_scope?: Scope;
  project_locked?: boolean;
  recovery_state?: Recovery;
  run_started_at?: number;
  handle?: string;
  model_preset?: string | null;
}
export interface Recovery {
  recovery_id: string;
  can_continue?: boolean;
  status?: string;
  reason?: string;
}
export interface WireEvent extends ObjectValue {
  event: string;
  chat_id?: string;
  turn_id?: string;
  stream_id?: string;
  projection_id?: string;
  turn_seq?: number;
  text?: string;
  kind?: string;
  created_at_ms?: number;
}
export interface ThreadSnapshot {
  schemaVersion: number;
  projection: "events";
  events: WireEvent[];
  revision?: string;
  active_turn_id?: string | null;
  completed_turn_ids?: string[];
  page?: {
    before_cursor?: string;
    after_cursor?: string;
    has_more_before?: boolean;
    has_more_after?: boolean;
    truncated_oversized_turn?: boolean;
    user_message_offset?: number;
  };
  workspace_scope?: Scope;
}
export interface Bootstrap {
  token?: string;
  api_token?: string;
  ws_url?: string;
  ws_path: string;
  model_name?: string;
  terminal?: { gatewayId?: string; webui?: { capabilities?: string[] } };
  host_compatibility?: ObjectValue;
  limits?: {
    message?: { max_text_bytes?: number };
    attachments?: {
      max_count?: number;
      max_file_bytes?: number;
      max_total_bytes?: number;
    };
  };
  runtime_capabilities?: ObjectValue;
}
export interface Upload {
  path: string;
  token: string;
}
export type ModelRequestAPI = "chat_completions" | "responses" | "anthropic_messages";
export type ProviderRequestAPI = ModelRequestAPI | "bedrock_converse" | "transcription";
export interface ModelAPI {
  supported_apis: ModelRequestAPI[];
  preferred_api?: ModelRequestAPI | null;
}
export type RequestField = "extra_headers" | "extra_query" | "extra_body";
interface RequestOverrides {
  extra_headers?: ObjectValue | null;
  extra_query?: ObjectValue | null;
  extra_body?: ObjectValue | null;
}
export interface ModelPreset extends RequestOverrides {
  name: string;
  model: string;
  provider: string;
  active: boolean;
  is_default: boolean;
  reasoning_effort?: string | null;
  resolved_provider?: string | null;
  context_window_tokens?: number;
  max_tokens?: number;
  temperature?: number;
  api?: ModelAPI | null;
  reasoning_effort_values?: string[];
}
export type ProviderField = RequestField | "use_proxy" | "thinking_style" | "region" | "profile";
export interface Provider extends RequestOverrides {
  name: string;
  label: string;
  configured: boolean;
  api_key_hint?: string | null;
  api_base?: string | null;
  default_api_base?: string | null;
  auth_type?: string;
  is_custom?: boolean;
  api_key_required?: boolean;
  model_selectable?: boolean;
  model_catalog?: string;
  request_apis?: ProviderRequestAPI[];
  api?: ModelAPI | null;
  provider_api_configurable?: boolean;
  model_api_configurable?: boolean;
  oauth_account?: string | null;
  oauth_expires_at?: number | null;
  oauth_login_supported?: boolean;
  use_proxy?: boolean;
  advanced_fields?: ProviderField[];
  thinking_style?: string | null;
  region?: string | null;
  profile?: string | null;
}
export interface Settings {
  agent: {
    model: string;
    provider: string;
    model_preset?: string | null;
    timezone?: string;
    max_tokens?: number;
    context_window_tokens?: number;
    temperature?: number;
    reasoning_effort?: string | null;
    resolved_provider?: string | null;
  };
  model_presets: ModelPreset[];
  providers: Provider[];
  model_call_order?: string[];
  model_call_order_editable?: boolean;
  model_configuration_migratable?: boolean;
  model_api_resolution_supported?: boolean;
  model_request_overrides_supported?: boolean;
  provider_api_configuration_supported?: boolean;
  created_model_preset?: string;
  created_provider?: string;
  runtime_config?: ObjectValue;
  apply_state?: { status: string; sections: string[] };
  runtime_capabilities?: ObjectValue;
  demo_keys_locked?: boolean;
  [key: string]: unknown;
}
export interface AppInfo {
  name: string;
  display_name?: string;
  description?: string;
  logo_url?: string | null;
  installed?: boolean;
  available?: boolean;
  enabled?: boolean;
  status?: string;
  install_supported?: boolean;
  [key: string]: unknown;
}
export interface Skill extends AppInfo {
  title?: string;
  content?: string;
  source?: string;
}
export interface FigureAsset {
  asset_id?: string;
  id?: string;
  role: string;
  mime?: string;
  format?: string;
  name?: string;
  width?: number;
  height?: number;
}
export interface FigureVersion {
  version_id?: string;
  id?: string;
  created_at?: string;
  mode?: string;
  assets: FigureAsset[];
  design_summary?: string;
  outline?: import("./figure-draft").FigureModule[];
  extraction?: import("./figure-draft").FigureExtraction;
  style?: import("./figure-draft").FigureStyle;
  parent_version_id?: string | null;
  bitmap_edit?: "local" | "redraw";
  editable?: {
    status: "queued" | "running" | "completed" | "failed";
    error?: { message: string };
    quality?: {
      similarity?: number;
      reference_style?: { status?: string; checks?: Record<string, { rating?: string; note?: string }> };
    };
  };
  [key: string]: unknown;
}
export interface FigureTask {
  figure_id?: string;
  id?: string;
  instruction?: string;
  mode: "svg" | "bitmap";
  status: string;
  revision?: number;
  draft?: import("./figure-draft").FigureDraft;
  draft_title?: string;
  preview_asset_id?: string;
  version_count?: number;
  current_version_id?: string;
  versions?: FigureVersion[];
  references?: ObjectValue[];
  design_summary?: string | ObjectValue;
  error?: { code?: string; message: string; retryable?: boolean };
  [key: string]: unknown;
}
export interface Capabilities {
  available?: boolean;
  modes?: ObjectValue;
  providers?: unknown;
  library_authorizations?: unknown;
  [key: string]: unknown;
}
export interface Media {
  reference?: string;
  path?: string;
  name?: string;
  url?: string;
  mime?: string;
}

export const object = (value: unknown): ObjectValue => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("服务器返回了无法识别的数据。");
  return value as ObjectValue;
};
export const string = (value: unknown, fallback = "") =>
  typeof value === "string" ? value : fallback;
export const rows = (value: unknown): ObjectValue[] =>
  Array.isArray(value)
    ? value.filter(
        (v): v is ObjectValue =>
          v !== null && typeof v === "object" && !Array.isArray(v),
      )
    : [];
export const keyFor = (id: string) => `websocket:${id}`;
export const idFor = (key: string) =>
  key.startsWith("websocket:") ? key.slice(10) : key;
export const segment = encodeURIComponent;
export const query = (
  params: Record<string, string | number | undefined | null>,
) =>
  new URLSearchParams(
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, String(v)]),
  ).toString();
export const fileName = (path: string) =>
  path.replaceAll("\\", "/").split("/").at(-1) || path;
export function sameWorkspace(first?: string, second?: string) {
  if (!first || !second) return false;
  const normalize = (path: string) => {
    const clean = path.replaceAll("\\", "/").replace(/\/+$/, "");
    return /^[a-z]:/i.test(clean) ? clean.toLowerCase() : clean;
  };
  return normalize(first) === normalize(second);
}
export const isProjectScope = (
  scope: Scope | undefined,
  defaultScope: Scope | undefined,
) =>
  !!scope &&
  !!defaultScope &&
  !sameWorkspace(scope.project_path, defaultScope.project_path);
