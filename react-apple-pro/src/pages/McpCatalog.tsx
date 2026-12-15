import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink, LogIn, Plug } from "lucide-react";
import {
  CatalogDialog,
  CatalogSearch,
  CatalogSegments,
} from "../components/CatalogControls";
import { Button, ErrorState, FormField } from "../components/ui";
import { cacheKey, useApi } from "../core/hooks";
import { useApp } from "../core/state";
import { object, query, type AppInfo, type ObjectValue } from "../core/types";

export interface MCP extends AppInfo {
  required_fields?: {
    name: string;
    label: string;
    secret: boolean;
    required: boolean;
    configured: boolean;
    placeholder?: string;
  }[];
  runtime_status?: string;
  configured?: boolean;
  transport?: string;
  auth?: string;
  error?: string;
  docs_url?: string;
  connection_summary?: string;
  use_proxy?: boolean;
  enabled_tools?: string[];
  tool_names?: string[];
}

export type CatalogAction = (
  action: string,
  payload: ObjectValue,
) => Promise<ObjectValue | undefined>;
type CatalogOperations = { run: CatalogAction; ready: boolean; busy: boolean };

export const mcpConfigured = (item: MCP) =>
  item.enabled ?? !!(item.installed && item.configured);
export const mcpReady = (item: MCP) =>
  item.enabled ?? (mcpConfigured(item) && item.runtime_status === "connected");

const transports = [
  { value: "stdio", label: "STDIO" },
  { value: "streamableHttp", label: "HTTP" },
  { value: "sse", label: "SSE" },
] as const;
type Transport = (typeof transports)[number]["value"];

const authModes = [
  { value: "none", label: "无" },
  { value: "oauth", label: "OAuth" },
  { value: "headers", label: "请求头" },
] as const;
type AuthMode = (typeof authModes)[number]["value"];

const addModes = [
  {
    value: "custom",
    label: (
      <>
        <Plug size={13} aria-hidden />
        自定义
      </>
    ),
  },
  {
    value: "import",
    label: (
      <>
        <LogIn size={13} aria-hidden />
        导入
      </>
    ),
  },
] as const;
type AddMode = (typeof addModes)[number]["value"];

export function McpAdd({ run, ready, busy }: CatalogOperations) {
  const [mode, setMode] = useState<AddMode | null>(null);
  const [transport, setTransport] = useState<Transport>("stdio");
  const [auth, setAuth] = useState<AuthMode>("none");
  const [values, setValues] = useState<Record<string, string>>({});
  const [config, setConfig] = useState("");
  const [useProxy, setUseProxy] = useState(false);
  const local = transport === "stdio";
  const field = (key: string, label: string, placeholder?: string) => (
    <FormField label={label}>
      <input
        value={values[key] || ""}
        placeholder={placeholder}
        onChange={(event) =>
          setValues((old) => ({ ...old, [key]: event.target.value }))
        }
      />
    </FormField>
  );

  async function save() {
    const fields = [
      "name",
      "env",
      "tool_timeout",
      ...(local
        ? ["command", "args", "cwd"]
        : ["url", ...(auth === "headers" ? ["headers"] : [])]),
    ];
    const payload = Object.fromEntries(
      fields
        .filter((key) => values[key]?.trim())
        .map((key) => [key, values[key].trim()]),
    );
    if (
      !(await run("settings.mcp.custom", {
        ...payload,
        transport,
        auth: !local && auth === "oauth" ? "oauth" : "",
        use_proxy: !local && useProxy,
      }))
    )
      return;
    setMode(null);
    setValues({});
    setAuth("none");
    setTransport("stdio");
    setUseProxy(false);
  }

  return (
    <section className="catalog-panel catalog-add" aria-label="添加 MCP">
      <div className="catalog-add-heading">
        <span className="catalog-icon">
          <Plug size={17} aria-hidden />
        </span>
        <span className="catalog-identity">
          <strong>添加 MCP</strong>
          <span>连接自定义 MCP 或导入已有配置</span>
        </span>
        {addModes.map((item) => (
          <Button
            key={item.value}
            aria-expanded={mode === item.value}
            onClick={() => setMode(mode === item.value ? null : item.value)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      {mode === "custom" && (
        <form
          className="catalog-form catalog-add-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="catalog-form-fields">
            {field("name", "名称", "例如 my-mcp")}
            <div className="catalog-labeled-control">
              <span>传输方式</span>
              <CatalogSegments
                label="传输方式"
                options={transports}
                value={transport}
                onChange={setTransport}
              />
            </div>
            {local
              ? field("command", "启动命令", "例如 npx")
              : field(
                  "url",
                  "服务地址",
                  transport === "sse"
                    ? "https://example.com/sse"
                    : "https://example.com/mcp",
                )}
          </div>
          {!local && (
            <div className="catalog-labeled-control">
              <span>认证方式</span>
              <CatalogSegments
                label="认证方式"
                options={authModes}
                value={auth}
                onChange={setAuth}
              />
            </div>
          )}
          {!local &&
            auth === "headers" &&
            field("headers", "请求头", '{ "Authorization": "Bearer …" }')}
          {!local && auth === "oauth" && (
            <p className="muted">保存后可在连接页完成账号授权。</p>
          )}
          {!local && (
            <label className="catalog-check">
              <input
                type="checkbox"
                checked={useProxy}
                onChange={(event) => setUseProxy(event.target.checked)}
              />
              使用代理
            </label>
          )}
          <details className="catalog-advanced">
            <summary>高级设置</summary>
            <div className="catalog-form-fields">
              {local && field("args", "启动参数", '["-y", "mcp-server"]')}
              {field("env", "环境变量", '{ "KEY": "value" }')}
              {field("tool_timeout", "工具超时（秒）", "30")}
              {local && field("cwd", "工作目录")}
            </div>
          </details>
          <div className="catalog-actions">
            <Button
              type="submit"
              variant="primary"
              busy={busy}
              disabled={
                !ready ||
                !values.name?.trim() ||
                !(local ? values.command : values.url)?.trim()
              }
            >
              保存 MCP 服务
            </Button>
          </div>
        </form>
      )}
      {mode === "import" && (
        <div className="catalog-form catalog-add-form">
          <FormField label="粘贴 MCP 配置">
            <textarea
              rows={7}
              value={config}
              onChange={(event) => setConfig(event.target.value)}
              placeholder={'{ "mcpServers": { … } }'}
            />
          </FormField>
          <div className="catalog-actions">
            <Button
              disabled={!ready || busy}
              onClick={async () => {
                if (await run("settings.mcp.import_cursor", {})) setMode(null);
              }}
            >
              从 Cursor 导入
            </Button>
            <Button
              variant="primary"
              disabled={!ready || !config.trim()}
              busy={busy}
              onClick={async () => {
                if (!(await run("settings.mcp.import", { config }))) return;
                setMode(null);
                setConfig("");
              }}
            >
              导入配置
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

const detailTabs = [
  { value: "overview", label: "总览" },
  { value: "tools", label: "工具" },
  { value: "connection", label: "连接" },
] as const;
type DetailTab = (typeof detailTabs)[number]["value"];
interface OAuthFlow {
  flow_id: string;
  status: string;
  authorization_url?: string;
  completion_input?: string;
  error?: string;
}

const oauthMessages: Record<string, string> = {
  starting: "正在准备授权。",
  authorization_required: "请在服务商页面完成授权。",
  connecting: "正在连接 MCP 服务。",
  authorized: "授权已完成，请检查服务连接。",
  cancelled: "授权已取消。",
  failed: "授权失败，可以重新发起。",
};

export function McpDetails({
  item,
  tab,
  onTabChange,
  onClose,
  onRemove,
  icon,
  run,
  busy,
  ready,
}: CatalogOperations & {
  item: MCP;
  tab: DetailTab;
  onTabChange: (tab: DetailTab) => void;
  onClose: () => void;
  onRemove: () => void;
  icon: ReactNode;
}) {
  const queryClient = useQueryClient();
  const showNotice = useApp((state) => state.showNotice);
  const [values, setValues] = useState<Record<string, string>>({});
  const [toolSearch, setToolSearch] = useState("");
  const [draftTools, setDraftTools] = useState<string[] | null>(null);
  const [inventory, setInventory] = useState(item.tool_names || []);
  const inspectionRequested = useRef(false);
  const [flow, setFlow] = useState<OAuthFlow | null>(null);
  const [callback, setCallback] = useState("");
  const oauthStatus = useApi<OAuthFlow>(
    flow
      ? "/api/settings/mcp-oauth/status?" + query({ flow_id: flow.flow_id })
      : null,
    undefined,
    2000,
  );
  const currentFlow = oauthStatus.data || flow;
  const authorizing =
    !!currentFlow &&
    ["starting", "authorization_required", "connecting"].includes(
      currentFlow.status,
    );
  useEffect(() => {
    if (oauthStatus.data?.status !== "connected") return;
    setFlow(null);
    setCallback("");
    showNotice("MCP 已连接");
    void queryClient.invalidateQueries({
      queryKey: cacheKey("/api/settings/mcp-presets"),
    });
  }, [oauthStatus.data?.status, queryClient, showNotice]);
  useEffect(() => {
    if (item.tool_names?.length) setInventory(item.tool_names);
  }, [item.tool_names]);

  const name = item.display_name || item.name;
  const configured = mcpConfigured(item);
  const connected = mcpReady(item);
  const state =
    item.enabled === true
      ? "已启用"
      : connected
        ? "已连接"
        : item.runtime_status === "connecting"
          ? "连接中"
          : item.runtime_status === "failed"
            ? "连接失败"
            : configured
              ? "已配置"
              : "未连接";
  const fields = item.required_fields || [];
  const canConnect = fields.every(
    (field) =>
      !field.required || field.configured || !!values[field.name]?.trim(),
  );
  const oauth = item.auth === "oauth" || item.transport === "oauth";
  const toolNames = [
    ...new Set([
      ...inventory,
      ...(item.enabled_tools || []).filter((tool) => tool !== "*"),
    ]),
  ];
  const allowed = draftTools ?? item.enabled_tools ?? ["*"];
  const allTools = allowed.includes("*");
  const blocked = !ready || busy;
  const mutate = (action: string, payload: ObjectValue = {}) =>
    run("settings.mcp." + action, { name: item.name, ...payload });
  const inspect = async () => {
    inspectionRequested.current = true;
    const result = await mutate("test");
    const tools = result?.last_action && object(result.last_action).tool_names;
    if (Array.isArray(tools)) {
      setInventory(
        tools.filter((name): name is string => typeof name === "string"),
      );
    }
  };
  useEffect(() => {
    if (
      tab === "tools" &&
      configured &&
      !blocked &&
      !item.error &&
      !inventory.length &&
      !inspectionRequested.current
    ) {
      void inspect();
    }
  });

  async function connect() {
    const payload = Object.fromEntries(
      Object.entries(values).filter(([, value]) => value.trim()),
    );
    if (oauth) {
      const result = await mutate("oauth_start", payload);
      if (typeof result?.flow_id === "string")
        setFlow(result as unknown as OAuthFlow);
    } else if (await mutate(configured ? "reconnect" : "enable", payload)) {
      setValues({});
    }
  }

  return (
    <CatalogDialog
      open
      onClose={() => {
        if (authorizing && currentFlow)
          void run("settings.mcp.oauth_cancel", {
            flow_id: currentFlow.flow_id,
          });
        onClose();
      }}
      title={name}
      description={item.description}
      icon={icon}
      status={
        <span
          className="catalog-pill"
          data-active={connected}
          data-error={item.runtime_status === "failed"}
        >
          {state}
        </span>
      }
    >
      <div className="catalog-dialog-tabs">
        <CatalogSegments
          label="MCP 管理"
          tabs
          options={detailTabs}
          value={tab}
          onChange={onTabChange}
        />
      </div>
      <div className="catalog-dialog-body">
        {tab === "overview" && (
          <>
            <section className="catalog-about">
              <h3>简介</h3>
              <p>{item.description || name}</p>
              {item.docs_url && /^https?:\/\//i.test(item.docs_url) && (
                <a href={item.docs_url} target="_blank" rel="noreferrer">
                  打开文档 <ExternalLink size={13} aria-hidden />
                </a>
              )}
            </section>
            <dl className="catalog-metrics">
              <div>
                <dt>状态</dt>
                <dd>{state}</dd>
              </div>
              <div>
                <dt>传输方式</dt>
                <dd>
                  {transports.find(({ value }) => value === item.transport)
                    ?.label ||
                    item.transport ||
                    "—"}
                </dd>
              </div>
            </dl>
            {item.error && <ErrorState error={item.error} />}
          </>
        )}
        {tab === "tools" && (
          <>
            <div className="catalog-form-choice">
              <strong>工具范围</strong>
              <Button disabled={blocked || !configured} onClick={inspect}>
                检查连接
              </Button>
            </div>
            <p className="muted">
              {allTools ? "允许所有工具" : "已选 " + allowed.length + " 项工具"}
            </p>
            {toolNames.length ? (
              <>
                <CatalogSearch
                  label="搜索工具名称"
                  value={toolSearch}
                  onChange={setToolSearch}
                />
                <div className="catalog-tool-checks">
                  <label className="catalog-check">
                    <input
                      type="checkbox"
                      checked={allTools}
                      disabled={blocked || !configured}
                      onChange={(event) =>
                        setDraftTools(event.target.checked ? ["*"] : [])
                      }
                    />
                    允许所有工具
                  </label>
                  {toolNames
                    .filter((tool) =>
                      tool
                        .toLowerCase()
                        .includes(toolSearch.trim().toLowerCase()),
                    )
                    .map((tool) => (
                      <label key={tool} className="catalog-check">
                        <input
                          type="checkbox"
                          checked={allTools || allowed.includes(tool)}
                          disabled={blocked || !configured}
                          onChange={(event) => {
                            const next = (
                              allTools ? toolNames : allowed
                            ).filter((entry) => entry !== tool);
                            if (event.target.checked) next.push(tool);
                            setDraftTools(
                              next.length === toolNames.length ? ["*"] : next,
                            );
                          }}
                        />
                        {tool}
                      </label>
                    ))}
                </div>
                <div className="catalog-actions">
                  <Button
                    disabled={draftTools === null}
                    onClick={() => setDraftTools(null)}
                  >
                    重置
                  </Button>
                  <Button
                    variant="primary"
                    disabled={blocked || !configured || draftTools === null}
                    onClick={async () => {
                      if (await mutate("tools", { enabled_tools: allowed }))
                        setDraftTools(null);
                    }}
                  >
                    保存工具范围
                  </Button>
                </div>
              </>
            ) : (
              <p className="catalog-panel catalog-detail-empty">
                {configured
                  ? "检查连接后会在此列出可用工具。"
                  : "连接服务后可查看可用工具。"}
              </p>
            )}
          </>
        )}
        {tab === "connection" && (
          <form
            className="catalog-form"
            onSubmit={(event) => {
              event.preventDefault();
              void connect();
            }}
          >
            <section className="catalog-about">
              <h3>连接配置</h3>
              <p>
                {item.connection_summary ||
                  (oauth
                    ? "通过服务商授权连接 MCP。"
                    : "配置并连接此 MCP 服务。")}
              </p>
            </section>
            {item.error && <ErrorState error={item.error} />}
            {fields.map((field) => (
              <FormField
                label={field.label}
                key={field.name}
                hint={field.configured ? "已有配置，留空保持不变" : undefined}
              >
                <input
                  autoComplete="off"
                  type={field.secret ? "password" : "text"}
                  placeholder={field.placeholder}
                  value={values[field.name] || ""}
                  onChange={(event) =>
                    setValues((old) => ({
                      ...old,
                      [field.name]: event.target.value,
                    }))
                  }
                />
              </FormField>
            ))}
            {configured && item.transport && item.transport !== "stdio" && (
              <label className="catalog-check">
                <input
                  type="checkbox"
                  checked={!!item.use_proxy}
                  disabled={blocked}
                  onChange={(event) =>
                    void mutate("proxy", { use_proxy: event.target.checked })
                  }
                />
                使用代理
              </label>
            )}
            {currentFlow && (
              <section className="catalog-about catalog-oauth">
                <h3>账号授权</h3>
                <p role="status">{oauthMessages[currentFlow.status]}</p>
                {currentFlow.error && <ErrorState error={currentFlow.error} />}
                {currentFlow.authorization_url &&
                  /^https?:\/\//i.test(currentFlow.authorization_url) && (
                    <a
                      href={currentFlow.authorization_url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      打开服务商授权页 <ExternalLink size={13} aria-hidden />
                    </a>
                  )}
                {authorizing &&
                  currentFlow.completion_input === "callback_url" && (
                    <FormField label="授权回调地址">
                      <input
                        type="url"
                        value={callback}
                        onChange={(event) => setCallback(event.target.value)}
                      />
                    </FormField>
                  )}
                <div className="catalog-actions">
                  <Button
                    type="button"
                    disabled={blocked}
                    onClick={async () => {
                      if (
                        await run("settings.mcp.oauth_cancel", {
                          flow_id: currentFlow.flow_id,
                        })
                      )
                        setFlow(null);
                    }}
                  >
                    取消授权
                  </Button>
                  {currentFlow.completion_input === "callback_url" && (
                    <Button
                      type="button"
                      disabled={blocked || !callback.trim()}
                      onClick={() =>
                        void run("settings.mcp.oauth_complete", {
                          flow_id: currentFlow.flow_id,
                          callback_url: callback.trim(),
                        })
                      }
                    >
                      完成授权
                    </Button>
                  )}
                </div>
              </section>
            )}
            <div className="catalog-actions">
              {configured && (
                <>
                  <Button
                    type="button"
                    variant="danger"
                    disabled={blocked}
                    onClick={onRemove}
                  >
                    移除
                  </Button>
                  <Button
                    type="button"
                    disabled={blocked}
                    onClick={() => void mutate("disable")}
                  >
                    停用
                  </Button>
                  <Button type="button" disabled={blocked} onClick={inspect}>
                    检查连接
                  </Button>
                </>
              )}
              <Button
                type="submit"
                variant="primary"
                disabled={blocked || !canConnect || authorizing}
              >
                {oauth ? "授权连接" : configured ? "重新连接" : "连接"}
              </Button>
            </div>
          </form>
        )}
      </div>
    </CatalogDialog>
  );
}
