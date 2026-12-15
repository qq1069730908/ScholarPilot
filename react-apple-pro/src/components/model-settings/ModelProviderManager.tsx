import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, Eye, EyeOff, Plus } from "lucide-react";
import { gateway } from "../../core/gateway";
import { useApi } from "../../core/hooks";
import {
  jsonField,
  parseRequest,
  requestDraft,
  requestFields,
  singleAPI,
  type OAuthFlow,
  type SaveSettings,
} from "../../core/model-settings";
import type {
  ModelAPI,
  ObjectValue,
  Provider,
  ProviderField,
  Settings,
} from "../../core/types";
import {
  Badge,
  Button,
  ExternalLink,
  FormField,
  IconButton,
  Modal,
} from "../ui";
import {
  Advanced,
  ModelAPIField,
  ProviderAPIFields,
  RequestFields,
} from "./ModelSettingsFields";
import { ProviderMark } from "./ProviderMark";

const customFields: ProviderField[] = [
  "extra_headers",
  "extra_query",
  "extra_body",
  "use_proxy",
  "thinking_style",
];
const thinkingStyles = ["thinking_type", "enable_thinking", "reasoning_split"];
type View =
  { kind: "list" | "add" | "custom" } | { kind: "provider"; name: string };
type ApplySettings = (value: Settings) => void;

export function ModelProviderManager({
  settings,
  initial,
  save,
  apply,
  selected,
  close,
}: {
  settings: Settings;
  initial?: string;
  save: SaveSettings;
  apply: ApplySettings;
  selected?: (provider: string) => void;
  close: () => void;
}) {
  const [view, setView] = useState<View>(() =>
    initial
      ? { kind: "provider", name: initial }
      : { kind: selected ? "add" : "list" },
  );
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState(false);
  const [flow, setFlow] = useState<OAuthFlow>();
  const [error, setError] = useState("");
  const provider =
    view.kind === "provider"
      ? settings.providers.find(({ name }) => name === view.name)
      : undefined;
  const normalize = (s: string) => s.toLowerCase().replace(/[\s_.-]+/g, "");
  const providers = settings.providers.filter(
    (item) =>
      (view.kind === "add"
        ? !item.configured && item.name !== "custom"
        : item.configured) &&
      normalize(item.name + " " + item.label).includes(normalize(filter)),
  );
  const go = (next: View) => {
    setView(next);
    setError("");
    setFilter("");
  };
  const finish = (name: string) => {
    if (selected) {
      selected(name);
      close();
    } else go({ kind: "list" });
  };
  const back = () => {
    if (initial) close();
    else
      go({
        kind:
          view.kind === "custom" || (provider && !provider.configured)
            ? "add"
            : "list",
      });
  };
  const login = async (service: Provider, logout = false) => {
    if (busy) return;
    const remote =
      Boolean(gateway.bootstrap?.host_compatibility) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    let popup: Window | null = null;
    if (!logout && !remote && service.name === "xai_grok") {
      popup = window.open("about:blank", "_blank");
      if (popup) popup.opener = null;
    }
    setError("");
    setBusy(true);
    try {
      const update = await gateway.mutate<Settings | OAuthFlow>(
        "settings.provider.oauth_" + (logout ? "logout" : "login"),
        {
          provider: service.name,
          ...(!logout && remote && service.name === "openai_codex"
            ? { remote_browser: true }
            : {}),
        },
        120000,
      );
      if (update.status === "authorization_required") {
        const authorization = update as OAuthFlow;
        if (
          popup &&
          !popup.closed &&
          /^https?:\/\//i.test(authorization.authorization_url)
        ) {
          popup.location.href = authorization.authorization_url;
        }
        setFlow(authorization);
      } else {
        popup?.close();
        apply(update as Settings);
        if (!logout && selected) finish(service.name);
      }
    } catch (failure) {
      popup?.close();
      setError(
        failure instanceof Error ? failure.message : "无法更新账号授权。",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Modal
        open
        className="model-settings-dialog"
        onOpenChange={(open) => {
          if (!open && !busy && !flow) close();
        }}
        title={
          provider?.label ??
          (view.kind === "custom"
            ? "添加自定义服务商"
            : view.kind === "add"
              ? "添加服务商"
              : "管理服务商")
        }
      >
        <div className="model-provider-manager">
          {view.kind !== "list" && !initial && (
            <Button
              variant="ghost"
              className="model-back"
              disabled={busy}
              onClick={view.kind === "add" ? () => go({ kind: "list" }) : back}
            >
              <ArrowLeft size={16} />
              返回
            </Button>
          )}
          {(view.kind === "list" || view.kind === "add") && (
            <>
              <FormField label="搜索服务商">
                <input
                  type="search"
                  placeholder="输入名称"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                />
              </FormField>
              <div
                className="model-provider-list"
                aria-label={
                  view.kind === "list" ? "已配置的服务商" : "可添加的服务商"
                }
              >
                {providers.map((item) => (
                  <button
                    type="button"
                    key={item.name}
                    onClick={() => go({ kind: "provider", name: item.name })}
                  >
                    <ProviderMark name={item.name} />
                    <span>
                      <strong>{item.label}</strong>
                      <small>
                        {item.auth_type === "oauth"
                          ? item.oauth_account || "OAuth 账号"
                          : item.api_key_hint ||
                            item.api_base ||
                            (item.is_custom ? "自定义服务商" : "API 连接")}
                      </small>
                    </span>
                    <ChevronRight size={15} />
                  </button>
                ))}
                {!providers.length && (
                  <p className="muted">
                    {filter ? "没有匹配的服务商。" : "暂无服务商。"}
                  </p>
                )}
              </div>
              <div className="modal-footer">
                <Button
                  variant="primary"
                  onClick={() =>
                    go({ kind: view.kind === "list" ? "add" : "custom" })
                  }
                >
                  <Plus size={16} />
                  {view.kind === "list" ? "添加服务商" : "自定义服务商"}
                </Button>
              </div>
            </>
          )}
          {(provider || view.kind === "custom") && (
            <ProviderEditor
              key={provider?.name ?? "custom"}
              provider={provider}
              settings={settings}
              save={save}
              finish={finish}
              cancel={back}
              oauthBusy={busy}
              onLogin={login}
              onBusy={setBusy}
            />
          )}
          {error && (
            <p className="inline-warning" role="alert">
              {error}
            </p>
          )}
        </div>
      </Modal>
      {flow && (
        <ProviderOAuthDialog
          flow={flow}
          onClose={() => setFlow(undefined)}
          apply={(value) => {
            apply(value);
            setFlow(undefined);
            if (selected) finish(flow.provider);
          }}
        />
      )}
    </>
  );
}

function makeProviderDraft(provider?: Provider) {
  return {
    name: provider?.is_custom ? provider.label : "",
    api_key: "",
    api_base: provider?.api_base ?? provider?.default_api_base ?? "",
    api: (provider
      ? (provider.api ?? null)
      : singleAPI("chat_completions")) as ModelAPI | null,
    use_proxy: provider?.use_proxy ?? false,
    thinking_style: provider?.thinking_style ?? "",
    region: provider?.region ?? "",
    profile: provider?.profile ?? "",
    ...requestDraft(provider),
  };
}

function ProviderEditor({
  provider,
  settings,
  save,
  finish,
  cancel,
  oauthBusy,
  onLogin,
  onBusy,
}: {
  provider?: Provider;
  settings: Settings;
  save: SaveSettings;
  finish: (name: string) => void;
  cancel: () => void;
  oauthBusy: boolean;
  onLogin: (provider: Provider, logout?: boolean) => Promise<void>;
  onBusy: (value: boolean) => void;
}) {
  const [form, setForm] = useState(() => makeProviderDraft(provider));
  const [saved, setSaved] = useState(() => makeProviderDraft(provider));
  const [keyVisible, setKeyVisible] = useState(false);
  const [editingKey, setEditingKey] = useState(
    !provider?.configured || !provider.api_key_hint,
  );
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState("");
  const [showProxy, setShowProxy] = useState(false);
  const [proxy, setProxy] = useState(
    String(settings.runtime_config?.["network.proxy"] ?? ""),
  );
  const featureName =
    provider?.name === "bedrock"
      ? "bedrock"
      : provider?.name === "azure_openai"
        ? "azure"
        : undefined;
  const features = useApi<{
    features: {
      name: string;
      installed: boolean;
      install_supported?: boolean;
    }[];
  }>(featureName ? "/api/settings/nanobot-features" : null);
  const feature = features.data?.features.find(
    (item) => item.name === featureName,
  );
  const change = <K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K],
  ) => setForm((current) => ({ ...current, [key]: value }));
  const isOAuth = provider?.auth_type === "oauth";
  const creating = !provider;
  const fields = provider?.advanced_fields ?? (creating ? customFields : []);
  const supportsAPI =
    provider?.provider_api_configurable ??
    (creating && settings.provider_api_configuration_supported);
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const busy = saving || oauthBusy;
  const keyRequired =
    provider &&
    !isOAuth &&
    !provider.configured &&
    (provider.api_key_required ?? true) &&
    !form.api_key.trim();
  const optionalMissing =
    provider &&
    !isOAuth &&
    !provider.configured &&
    provider.api_key_required === false &&
    !Object.values(form).some((value) =>
      typeof value === "string" ? value.trim() : value === true,
    );
  const invalid =
    keyRequired ||
    optionalMissing ||
    ((creating || provider.is_custom) && !form.name.trim()) ||
    (creating && !form.api_base.trim()) ||
    (isOAuth && !dirty);
  const requestOption =
    provider?.name === "openai_codex"
      ? { label: "快速模式", priority: true }
      : provider?.name === "xai_grok"
        ? { label: "X Search", tool: "x_search", enabled: true }
        : provider?.name === "openai" && provider.provider_api_configurable
          ? { label: "OpenAI 网页搜索", tool: "web_search" }
          : undefined;
  let extraBody: ObjectValue | undefined;
  try {
    extraBody = parseRequest("extra_body", form.extra_body);
  } catch {
    /* Show validation when saving. */
  }
  const matchesTool = (entry: unknown) => {
    if (!entry || typeof entry !== "object" || !("type" in entry)) return false;
    return (
      entry.type === requestOption?.tool ||
      (requestOption?.tool === "web_search" &&
        typeof entry.type === "string" &&
        entry.type.startsWith("web_search_"))
    );
  };
  const optionEnabled = requestOption?.priority
    ? extraBody?.service_tier === "priority"
    : extraBody && Object.hasOwn(extraBody, "tools")
      ? Array.isArray(extraBody.tools) && extraBody.tools.some(matchesTool)
      : !!requestOption?.enabled;
  const setRequestOption = (enabled: boolean) => {
    if (!extraBody || !requestOption) return;
    const next = { ...extraBody };
    if (requestOption.priority) {
      if (enabled) next.service_tier = "priority";
      else if (next.service_tier === "priority") delete next.service_tier;
    } else {
      const list = Array.isArray(next.tools)
        ? next.tools.filter((entry: unknown) => !matchesTool(entry))
        : [];
      if (enabled) list.push({ type: requestOption.tool });
      if (list.length || requestOption.enabled) next.tools = list;
      else delete next.tools;
    }
    setForm((current) => ({
      ...current,
      extra_body: jsonField(next),
      api:
        provider?.name === "openai" && enabled
          ? singleAPI("responses")
          : current.api,
    }));
  };
  const run = async (action: () => Promise<void>) => {
    if (lock.current || busy) return;
    lock.current = true;
    setSaving(true);
    onBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "无法保存服务商。");
    } finally {
      lock.current = false;
      setSaving(false);
      onBusy(false);
    }
  };
  const installFeature = async () => {
    if (!featureName || feature?.installed) return;
    const result = await gateway.mutate<{
      features?: { name: string; installed: boolean }[];
    }>("settings.feature.enable", { name: featureName }, 180000);
    await features.refetch();
    if (
      result.features &&
      !result.features.find((item) => item.name === featureName)?.installed
    ) {
      throw new Error("服务商支持组件安装失败。");
    }
  };
  const persist = () =>
    run(async () => {
      const payload: ObjectValue = provider
        ? { provider: provider.name }
        : { name: form.name.trim() };
      if (!isOAuth) {
        if (form.api_key.trim()) payload.api_key = form.api_key.trim();
        if (provider?.is_custom) payload.display_name = form.name.trim();
        if (creating || form.api_base !== saved.api_base)
          payload.api_base = form.api_base.trim();
        if (
          supportsAPI &&
          (creating || JSON.stringify(form.api) !== JSON.stringify(saved.api))
        )
          payload.api = form.api;
      }
      for (const field of fields) {
        if (!creating && form[field] === saved[field]) continue;
        const value = form[field];
        if (
          field === "extra_headers" ||
          field === "extra_query" ||
          field === "extra_body"
        )
          payload[field] = parseRequest(field, form[field]);
        else payload[field] = typeof value === "string" ? value.trim() : value;
      }
      await installFeature();
      const result = await save(
        "settings.provider." + (creating ? "create" : "update"),
        payload,
      );
      if (provider?.configured && isOAuth) {
        setSaved(form);
      } else finish(result.created_provider ?? provider?.name ?? "");
    });
  return (
    <form
      className="model-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (!invalid) void persist();
      }}
    >
      {feature && !feature.installed && (
        <div className="model-feature-row">
          <p className="muted">此服务商需要安装 {feature.name} 支持组件。</p>
          <Button
            type="button"
            disabled={busy || feature.install_supported === false}
            onClick={() => void run(installFeature)}
          >
            安装组件
          </Button>
        </div>
      )}
      {provider && isOAuth ? (
        <div className="model-oauth-status">
          <div>
            <Badge tone={provider.configured ? "blue" : ""}>
              {provider.configured ? "已登录" : "未登录"}
            </Badge>
            {provider.oauth_account && <p>{provider.oauth_account}</p>}
          </div>
          <div className="model-row-actions">
            {provider.configured && (
              <Button
                type="button"
                variant="ghost"
                disabled={busy}
                onClick={() => void onLogin(provider, true)}
              >
                退出登录
              </Button>
            )}
            <Button
              type="button"
              disabled={busy || dirty || !provider.oauth_login_supported}
              onClick={() => void onLogin(provider)}
            >
              {provider.configured ? "重新登录" : "登录账号"}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {(creating || provider?.is_custom) && (
            <FormField label="服务商名称">
              <input
                value={form.name}
                disabled={busy}
                onChange={(event) => change("name", event.target.value)}
                required
              />
            </FormField>
          )}
          <div className="model-key-field">
            <FormField
              label="API Key"
              hint={
                provider?.api_key_hint ? "留空会保留已保存的密钥。" : undefined
              }
            >
              {editingKey ? (
                <input
                  type={keyVisible ? "text" : "password"}
                  value={form.api_key}
                  disabled={busy}
                  onChange={(event) => change("api_key", event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
              ) : (
                <input readOnly value={provider?.api_key_hint ?? ""} />
              )}
            </FormField>
            {editingKey ? (
              <IconButton
                type="button"
                icon={keyVisible ? EyeOff : Eye}
                disabled={busy}
                label={keyVisible ? "隐藏输入的 API Key" : "显示输入的 API Key"}
                onClick={() => setKeyVisible(!keyVisible)}
              />
            ) : (
              <Button
                type="button"
                disabled={busy}
                onClick={() => setEditingKey(true)}
              >
                更换密钥
              </Button>
            )}
          </div>
          <FormField label="API 地址">
            <input
              value={form.api_base}
              disabled={busy}
              placeholder={
                provider?.default_api_base || "https://api.example.com/v1"
              }
              onChange={(event) => change("api_base", event.target.value)}
              spellCheck={false}
              autoComplete="off"
              required={creating}
            />
          </FormField>
        </>
      )}
      {requestOption && (
        <label className="model-check">
          <input
            type="checkbox"
            checked={optionEnabled}
            disabled={busy || !extraBody}
            onChange={(event) => setRequestOption(event.target.checked)}
          />
          {requestOption.label}
        </label>
      )}
      {(fields.length > 0 || supportsAPI) && (
        <Advanced>
          {supportsAPI &&
            (provider?.name === "openai" ? (
              <ModelAPIField
                label="默认请求 API"
                supported={["chat_completions", "responses"]}
                value={form.api}
                onChange={(value) => change("api", value)}
              />
            ) : (
              <ProviderAPIFields
                value={form.api}
                onChange={(value) => change("api", value)}
              />
            ))}
          <RequestFields supported={fields} draft={form} onChange={change} />
          {fields.includes("thinking_style") && (
            <FormField label="推理参数格式">
              <select
                value={form.thinking_style}
                onChange={(event) =>
                  change("thinking_style", event.target.value)
                }
              >
                <option value="">默认</option>
                {form.thinking_style &&
                  !thinkingStyles.includes(form.thinking_style) && (
                    <option>{form.thinking_style}</option>
                  )}
                {thinkingStyles.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            </FormField>
          )}
          {fields.includes("region") && (
            <FormField label="AWS 区域">
              <input
                value={form.region}
                onChange={(event) => change("region", event.target.value)}
                placeholder="us-east-1"
              />
            </FormField>
          )}
          {fields.includes("profile") && (
            <FormField label="AWS 配置文件">
              <input
                value={form.profile}
                onChange={(event) => change("profile", event.target.value)}
                placeholder="default"
              />
            </FormField>
          )}
          {fields.includes("use_proxy") && (
            <>
              <label className="model-check">
                <input
                  type="checkbox"
                  checked={form.use_proxy}
                  onChange={(event) =>
                    change("use_proxy", event.target.checked)
                  }
                />
                使用全局网络代理
              </label>
              {settings.runtime_config &&
                !String(
                  settings.runtime_config["network.proxy"] ?? "",
                ).trim() &&
                !showProxy && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setShowProxy(true)}
                  >
                    配置全局代理
                  </Button>
                )}
              {showProxy && (
                <div className="model-provider-select">
                  <FormField label="全局代理地址">
                    <input
                      value={proxy}
                      onChange={(event) => setProxy(event.target.value)}
                      placeholder="http://127.0.0.1:7890"
                    />
                  </FormField>
                  <Button
                    type="button"
                    disabled={busy || !proxy.trim()}
                    onClick={() =>
                      void run(async () => {
                        await save("settings.runtime_config.update", {
                          values: { "network.proxy": proxy.trim() },
                        });
                        setShowProxy(false);
                      })
                    }
                  >
                    保存代理
                  </Button>
                </div>
              )}
            </>
          )}
        </Advanced>
      )}
      {error && (
        <p className="inline-warning" role="alert">
          {error}
        </p>
      )}
      <div className="modal-footer">
        <Button type="button" disabled={busy} onClick={cancel}>
          取消
        </Button>
        {(!isOAuth || fields.length > 0) && (
          <Button
            type="submit"
            variant="primary"
            busy={saving}
            disabled={invalid || oauthBusy}
          >
            {provider?.configured || isOAuth ? "保存服务商" : "添加服务商"}
          </Button>
        )}
      </div>
    </form>
  );
}

function ProviderOAuthDialog({
  flow,
  apply,
  onClose,
}: {
  flow: OAuthFlow;
  apply: ApplySettings;
  onClose: () => void;
}) {
  const [response, setResponse] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const complete = useRef(apply);
  complete.current = apply;
  const active = useRef(true);
  const identity = { provider: flow.provider, flow_id: flow.flow_id };
  const device = flow.completion_input === "device_code";
  const callback = flow.completion_input === "callback_url";
  useEffect(() => {
    active.current = true;
    let done = false;
    let timer: number;
    const poll = async () => {
      try {
        const value = await gateway.mutate<Settings | { status: "pending" }>(
          "settings.provider.oauth_complete",
          { provider: flow.provider, flow_id: flow.flow_id },
        );
        if (done || !active.current) return;
        if (value.status === "pending") timer = window.setTimeout(poll, 1000);
        else complete.current(value as Settings);
      } catch (failure) {
        if (!done && active.current)
          setError(failure instanceof Error ? failure.message : "授权未完成。");
      }
    };
    timer = window.setTimeout(poll, 1000);
    return () => {
      active.current = false;
      done = true;
      window.clearTimeout(timer);
    };
  }, [flow]);
  const close = () => {
    active.current = false;
    void gateway
      .mutate("settings.provider.oauth_complete", { ...identity, cancel: true })
      .catch(() => {});
    onClose();
  };
  const submit = async () => {
    if (!response.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const value = await gateway.mutate<Settings | { status: "pending" }>(
        "settings.provider.oauth_complete",
        { ...identity, authorization_response: response.trim() },
      );
      if (active.current && value.status !== "pending")
        apply(value as Settings);
    } catch (failure) {
      if (active.current)
        setError(failure instanceof Error ? failure.message : "授权失败。");
    } finally {
      if (active.current) setBusy(false);
    }
  };
  return (
    <Modal
      open
      className="model-settings-dialog"
      title="授权模型服务商"
      onOpenChange={(open) => !open && close()}
      description={
        device
          ? "打开授权页面并输入设备码，登录后会自动完成连接。"
          : callback
            ? "登录后将完整的回调地址粘贴到这里，或等待本机自动接收。"
            : "打开授权页面登录，按服务商提示完成认证。"
      }
    >
      <form
        className="model-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <ExternalLink href={flow.authorization_url}>打开授权页面</ExternalLink>
        {device ? (
          <div className="model-provider-select">
            <FormField label="设备码">
              <input readOnly value={flow.user_code ?? ""} />
            </FormField>
            <Button
              type="button"
              onClick={() => {
                void navigator.clipboard
                  .writeText(flow.user_code ?? "")
                  .catch(() => setError("可选中设备码后手动复制。"));
              }}
            >
              复制
            </Button>
          </div>
        ) : (
          <FormField label={callback ? "回调地址" : "授权码"}>
            <input
              value={response}
              onChange={(event) => setResponse(event.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </FormField>
        )}
        {error && (
          <p className="inline-warning" role="alert">
            {error}
          </p>
        )}
        <div className="modal-footer">
          <Button type="button" onClick={close}>
            取消授权
          </Button>
          {!device && (
            <Button
              type="submit"
              variant="primary"
              busy={busy}
              disabled={!response.trim()}
            >
              完成授权
            </Button>
          )}
        </div>
      </form>
    </Modal>
  );
}
