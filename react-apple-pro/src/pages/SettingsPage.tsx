import { useEffect, useId, useRef, useState } from "react";
import {
  Activity,
  Check,
  Cpu,
  ExternalLink,
  Globe,
  Info,
  ShieldCheck,
  WandSparkles,
} from "lucide-react";
import { gateway } from "../core/gateway";
import {
  clearLocalImageModel,
  saveLocalImageModel,
  useLocalImageModel,
} from "../core/browser-store";
import { useAction, useApi, useSettings } from "../core/hooks";
import { useApp } from "../core/state";
import { object, query, rows, string, type ObjectValue } from "../core/types";
import {
  Badge,
  Button,
  ErrorState,
  FormField,
  Loading,
  PageHeading,
} from "../components/ui";
import { ModelSettings } from "../components/model-settings/ModelSettings";
import { TokenUsagePanel } from "../components/TokenUsagePanel";
import { CatalogSegments } from "../components/CatalogControls";

interface Field {
  key: string;
  label: string;
  type?: "text" | "number" | "checkbox" | "password";
  options?: { value: string; label: string }[];
  hint?: string;
  placeholder?: string;
  showWhen?: (values: ObjectValue) => boolean;
}
const imageRelayProvider = "image_relay";
const usesImageRelay = (values: ObjectValue) =>
  values.provider === imageRelayProvider;
const asConfig = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? object(value)
    : {};
const settingsTabs = [
  ["models", "模型与服务商", Cpu],
  ["usage", "Token 用量", Activity],
  ["research", "搜索与生成", WandSparkles],
  ["permissions", "权限与运行", ShieldCheck],
  ["about", "关于", Info],
] as const;
const settingsIcons = settingsTabs.map(([value, labelText, Icon]) => ({
  value,
  tooltip: labelText,
  label: (
    <span className="settings-tab-pill">
      <Icon size={17} strokeWidth={1.75} aria-hidden="true" />
      <span>{labelText}</span>
    </span>
  ),
}));
const settingsTabFromLocation = () => {
  const section = new URLSearchParams(location.hash.split("?")[1]).get(
    "section",
  );
  return settingsTabs.find(([key]) => key === section)?.[0] ?? "models";
};
export function SettingsPage() {
  const settings = useSettings();
  const action = useAction();
  const app = useApp();
  const [tab, setTab] = useState(settingsTabFromLocation);
  const panelId = useId();
  const page = useRef<HTMLElement>(null);
  useEffect(() => {
    const sync = () => setTab(settingsTabFromLocation());
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, []);
  const data = settings.data;
  const network = asConfig(data?.advanced);
  const imageSettings = asConfig(data?.image_generation);
  const imageProviders = rows(imageSettings.providers);
  const imageRelay = imageProviders.find(
    (provider) => provider.name === imageRelayProvider,
  );
  return (
    <section ref={page} className="content-page settings-page">
      <PageHeading
        title="设置"
        actions={
          <CatalogSegments
            label="设置分类"
            className="settings-nav glass glass-control"
            options={settingsIcons}
            value={tab}
            panelId={panelId}
            tabs
            onChange={(next) => {
              if (next === tab) return;
              page.current?.scrollTo({ top: 0 });
              setTab(next);
              history.replaceState(
                null,
                "",
                next === "models" ? "#/settings" : "#/settings?section=" + next,
              );
            }}
          />
        }
      />
      <div
        className="settings-content"
        role="tabpanel"
        id={panelId}
        aria-labelledby={`${panelId}-${tab}`}
        tabIndex={0}
      >
        {tab !== "usage" && settings.isLoading && <Loading />}
        {tab !== "usage" && settings.error && (
          <ErrorState
            error={settings.error}
            retry={() => void settings.refetch()}
          />
        )}
        {tab !== "usage" &&
          data?.apply_state &&
          data.apply_state.status !== "idle" &&
          data.apply_state.status !== "applied" && (
            <div className="inline-warning">
              配置生效状态：{data.apply_state.status}
              。请按当前网关提示处理重启或待生效配置。
            </div>
          )}
        {tab === "usage" && <TokenUsagePanel timeZone={data?.agent.timezone} />}
        {data && tab === "models" && <ModelSettings settings={data} />}
        {data && tab === "research" && (
          <>
            <LocalImageModelSettings />
            <ConfigEditor
              title="联网检索"
              action="settings.web_search.update"
              demoLocked={Boolean(data.demo_keys_locked)}
              data={{
                ...asConfig(data.web_search),
                use_jina_reader: asConfig(asConfig(data.web).fetch)
                  .use_jina_reader,
              }}
              fields={[
                {
                  key: "provider",
                  label: "搜索服务",
                  options: rows(asConfig(data.web_search).providers).map(
                    (value) => ({
                      value: string(value.name),
                      label: string(value.label, string(value.name)),
                    }),
                  ),
                },
                {
                  key: "api_key",
                  label: "API Key",
                  type: "password",
                  hint: "留空保持已有凭据",
                },
                { key: "base_url", label: "服务地址" },
                { key: "max_results", label: "结果上限", type: "number" },
                { key: "timeout", label: "超时（秒）", type: "number" },
                {
                  key: "use_jina_reader",
                  label: "使用增强网页读取",
                  type: "checkbox",
                },
              ]}
            />
            <ConfigEditor
              title="位图生成"
              description="科研绘图使用的图像生成模型。"
              action="settings.image_generation.update"
              demoLocked={Boolean(data.demo_keys_locked)}
              data={{
                ...imageSettings,
                api_base: string(imageRelay?.api_base),
              }}
              fields={[
                { key: "enabled", label: "启用图像生成", type: "checkbox" },
                {
                  key: "provider",
                  label: "生图服务商",
                  options: imageProviders.map((value) => ({
                    value: string(value.name),
                    label:
                      value.name === imageRelayProvider
                        ? "自定义中转（OpenAI 兼容）"
                        : string(value.label, string(value.name)),
                  })),
                },
                {
                  key: "api_base",
                  label: "中转 API 地址",
                  showWhen: usesImageRelay,
                  placeholder: "https://relay.example.com/v1",
                  hint: "支持填写 API 基址或完整的 /images/generations 地址。",
                },
                {
                  key: "api_key",
                  label: "中转 API Key",
                  type: "password",
                  showWhen: usesImageRelay,
                  hint: imageRelay?.api_key_hint
                    ? "已保存密钥，留空保留。"
                    : "中转服务要求鉴权时填写。",
                },
                {
                  key: "model",
                  label: "生图模型 ID",
                  placeholder: "填写服务商提供的图像模型 ID",
                },
                {
                  key: "default_aspect_ratio",
                  label: "默认画幅",
                  options: ["16:9", "4:3", "3:2", "1:1", "9:16"].map(
                    (value) => ({ value, label: value }),
                  ),
                },
                { key: "default_image_size", label: "图像尺寸" },
                {
                  key: "max_images_per_turn",
                  label: "每轮图片上限",
                  type: "number",
                },
              ]}
            />
            {data.transcription && (
              <ConfigEditor
                title="语音识别"
                description="语音识别完成后回填输入框，由你决定是否发送。"
                action="settings.transcription.update"
                data={asConfig(data.transcription)}
                fields={[
                  { key: "enabled", label: "启用语音识别", type: "checkbox" },
                  {
                    key: "provider",
                    label: "识别服务商",
                    options: rows(asConfig(data.transcription).providers).map(
                      (value) => ({
                        value: string(value.name),
                        label: string(value.label, string(value.name)),
                      }),
                    ),
                  },
                  { key: "model", label: "模型 ID" },
                  { key: "language", label: "语言（留空自动识别）" },
                  {
                    key: "max_duration_sec",
                    label: "最长时长（秒）",
                    type: "number",
                  },
                  {
                    key: "max_upload_mb",
                    label: "最大上传大小（MB）",
                    type: "number",
                  },
                ]}
              />
            )}
          </>
        )}
        {data && tab === "permissions" && (
          <>
            <ConfigEditor
              title="本机服务访问"
              action="settings.network_safety.update"
              data={network}
              fields={[
                {
                  key: "webui_allow_local_service_access",
                  label: "允许模型工具访问本机服务",
                  type: "checkbox",
                },
              ]}
            />
            <ApiServiceSettings data={asConfig(data.api)} />
            <div className="settings-section">
              <h2>运行信息</h2>
              <dl>
                {Object.entries(asConfig(data.runtime))
                  .filter(
                    ([, value]) =>
                      typeof value === "string" || typeof value === "number",
                  )
                  .map(([key, value]) => (
                    <div key={key}>
                      <dt>
                        {{
                          workspace_path: "默认工作区",
                          config_path: "配置文件",
                          gateway_host: "本机服务",
                          gateway_port: "服务端口",
                        }[key] || key}
                      </dt>
                      <dd>{String(value)}</dd>
                    </div>
                  ))}
              </dl>
            </div>
          </>
        )}
        {tab === "about" && (
          <div className="settings-section about-section">
            <div className="about-wordmark">
              ScholarPilot<span>个人科研助手</span>
            </div>
            <p>以问题为起点，以证据为依据。</p>
            <p className="muted">论文阅读、课题接续、实验分析与科研绘图。</p>
            <div className="settings-actions">
              <Button onClick={() => app.setView("apps")}>
                管理应用与技能
              </Button>
              <Button onClick={() => app.setView("tasks")}>
                任务与执行记录
              </Button>
            </div>
            <p className="muted">前端版本 0.1.0 · 本机部署</p>
          </div>
        )}
      </div>
    </section>
  );
}
function LocalImageModelSettings() {
  const saved = useLocalImageModel();
  const showNotice = useApp((state) => state.showNotice);
  const [apiBase, setApiBase] = useState(saved?.api_base ?? "");
  const [model, setModel] = useState(saved?.model ?? "");
  const [apiKey, setApiKey] = useState(saved?.api_key ?? "");
  const [error, setError] = useState("");

  useEffect(() => {
    setApiBase(saved?.api_base ?? "");
    setModel(saved?.model ?? "");
    setApiKey(saved?.api_key ?? "");
  }, [saved?.api_base, saved?.model, saved?.api_key]);

  return (
    <form
      className="settings-section"
      aria-label="我的浏览器自定义位图生成模型"
      onSubmit={(event) => {
        event.preventDefault();
        const base = apiBase.trim();
        const mdl = model.trim();
        const key = apiKey.trim();
        if (!base || !mdl || !key) {
          setError("请完整填写中转 API 地址、生图模型 ID 与 API Key。");
          return;
        }
        if (!/^https?:\/\//i.test(base)) {
          setError("API 地址必须以 https:// 或 http:// 开头。");
          return;
        }
        setError("");
        saveLocalImageModel({ api_base: base, model: mdl, api_key: key });
        showNotice("自定义生图模型已保存到当前浏览器本地，科研绘图将自动优先使用且不扣内嵌绘图额度。");
      }}
    >
      <h2>
        我的浏览器位图生成模型 <Badge tone="blue">默认开启 · 仅存本机</Badge>
      </h2>
      <p className="muted">
        无需配置即可直接使用云端默认内嵌生图模型；如需使用自己的 OpenAI 兼容生图
        API（中转站），可在此配置。密钥仅存当前浏览器本地，绝不写入服务器，多人完全隔离。
      </p>
      {error && (
        <p className="inline-warning" role="alert">
          {error}
        </p>
      )}
      <div className="form-grid">
        <FormField
          label="OpenAI 兼容生图 API 地址"
          hint="支持填写 API 基址（如 https://relay.example.com/v1）"
        >
          <input
            type="url"
            placeholder="https://relay.example.com/v1"
            value={apiBase}
            onChange={(e) => setApiBase(e.target.value)}
          />
        </FormField>
        <FormField label="生图模型 ID">
          <input
            type="text"
            placeholder="例如：gpt-image-1 / gpt-image-2.5-sunburst"
            value={model}
            onChange={(e) => setModel(e.target.value)}
          />
        </FormField>
        <FormField label="个人 API Key（仅存本机浏览器）">
          <input
            type="password"
            autoComplete="new-password"
            placeholder="sk-..."
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
          />
        </FormField>
      </div>
      <div className="form-actions" style={{ display: "flex", gap: 10, marginTop: 12 }}>
        <Button type="submit" variant="primary">
          保存到本机浏览器
        </Button>
        {saved && (
          <Button
            type="button"
            onClick={() => {
              clearLocalImageModel();
              setError("");
              showNotice("已清除本机自定义生图模型，已恢复使用云端内嵌模型。");
            }}
          >
            恢复默认内嵌模型
          </Button>
        )}
      </div>
    </form>
  );
}

export function ConfigEditor({
  title,
  description,
  data,
  fields,
  action: actionName,
  demoLocked = false,
}: {
  title: string;
  description?: string;
  data: ObjectValue;
  fields: Field[];
  action: string;
  demoLocked?: boolean;
}) {
  const [draft, setDraft] = useState<ObjectValue>({});
  const action = useAction();
  const values = { ...data, ...draft };
  const visibleFields = fields.filter(
    (field) => !field.showWhen || field.showWhen(values),
  );
  return (
    <form
      className="settings-section"
      onSubmit={(event) => {
        event.preventDefault();
        if (demoLocked) return;
        void action.run(async () => {
          const payload: ObjectValue = {};
          for (const field of visibleFields) {
            const value = values[field.key];
            if (field.type === "password") {
              if (
                typeof draft[field.key] === "string" &&
                String(draft[field.key]).trim()
              )
                payload[field.key] = draft[field.key];
            } else if (value !== undefined && value !== null)
              payload[field.key] =
                field.type === "number"
                  ? Number(value)
                  : field.type === "checkbox"
                    ? !!value
                    : value;
          }
          await gateway.mutate(actionName, payload);
          setDraft({});
        }, "配置已保存，请留意生效状态。");
      }}
    >
      <h2>
        {title} {demoLocked && <Badge tone="blue">演示用</Badge>}
      </h2>
      {description && <p className="muted">{description}</p>}
      {demoLocked && (
        <p className="inline-warning">
          当前为演示模式，API Key 已内嵌，不允许更改。
        </p>
      )}
      <div className="form-grid">
        {visibleFields.map((field) => {
          const value = values[field.key];
          const update = (value: unknown) =>
            setDraft((current) => ({ ...current, [field.key]: value }));
          return (
            <FormField key={field.key} label={field.label} hint={field.hint}>
              {field.type === "checkbox" ? (
                <input
                  type="checkbox"
                  checked={!!value}
                  onChange={(event) => update(event.target.checked)}
                />
              ) : field.options ? (
                <select
                  value={string(value)}
                  onChange={(event) => update(event.target.value)}
                >
                  <option value="">请选择</option>
                  {field.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={field.type || "text"}
                  placeholder={
                    demoLocked && field.type === "password"
                      ? "已内嵌（演示模式不允许更改）"
                      : field.placeholder
                  }
                  disabled={demoLocked}
                  min={field.type === "number" ? 0 : undefined}
                  value={
                    field.type === "password"
                      ? string(draft[field.key])
                      : value == null
                        ? ""
                        : String(value)
                  }
                  autoComplete={
                    field.type === "password" ? "new-password" : undefined
                  }
                  onChange={(event) =>
                    update(
                      field.type === "number"
                        ? event.target.value === ""
                          ? ""
                          : Number(event.target.value)
                        : event.target.value,
                    )
                  }
                />
              )}
            </FormField>
          );
        })}
      </div>
      <Button
        type="submit"
        variant="primary"
        busy={action.busy}
        disabled={demoLocked}
      >
        {demoLocked ? "已内嵌密钥（演示用）" : "保存设置"}
      </Button>
    </form>
  );
}
function ApiServiceSettings({ data }: { data: ObjectValue }) {
  const status = useApi<ObjectValue>("/api/settings/api-service");
  const action = useAction();
  const [key, setKey] = useState("");
  const running = status.data?.running === true;
  const config = status.data || data;
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [timeout, setTimeoutValue] = useState("");
  return (
    <div className="settings-section">
      <div className="section-heading">
        <h2>外部客户端 API</h2>
        <Badge tone={running ? "blue" : ""}>
          {running ? "运行中" : "已停止"}
        </Badge>
      </div>
      <p className="muted">
        供其他客户端连接的独立服务，与当前对话连接分别管理。
      </p>
      {status.error && <ErrorState error={status.error} />}
      <div className="form-grid">
        <FormField label="监听地址">
          <input
            value={host || string(config.host)}
            onChange={(event) => setHost(event.target.value)}
          />
        </FormField>
        <FormField label="服务端口">
          <input
            type="number"
            min={1}
            max={65535}
            value={port || String(config.port || "")}
            onChange={(event) => setPort(event.target.value)}
          />
        </FormField>
        <FormField label="请求超时（秒）">
          <input
            type="number"
            min={1}
            value={timeout || String(config.timeout || "")}
            onChange={(event) => setTimeoutValue(event.target.value)}
          />
        </FormField>
      </div>
      <FormField label="访问密钥" hint="留空保持已有配置">
        <input
          type="password"
          autoComplete="new-password"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </FormField>
      <Button
        disabled={!status.data}
        busy={action.busy}
        onClick={() =>
          void action.run(async () => {
            await gateway.mutate(
              `settings.api_service.${running ? "stop" : "start"}`,
              running
                ? {}
                : {
                    host: host || config.host,
                    port: Number(port || config.port),
                    timeout: Number(timeout || config.timeout),
                    ...(key ? { api_key: key } : {}),
                  },
            );
            setKey("");
          })
        }
      >
        {running ? "停止服务" : "启动本机 API 服务"}
      </Button>
    </div>
  );
}
