import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  CircleHelp,
  Folder,
  PanelLeftOpen,
  Quote,
  WandSparkles,
  X,
} from "lucide-react";
import { gateway } from "./core/gateway";
import {
  cacheKey,
  queryClient,
  useApi,
  useConnection,
  useSessions,
  useWorkspaces,
} from "./core/hooks";
import { useApp, viewFromPath, type View } from "./core/state";
import { idFor, isProjectScope } from "./core/types";
import { Sidebar } from "./components/Sidebar";
import { MaterialPanel } from "./components/MaterialPanel";
import {
  Button,
  ErrorState,
  FormField,
  IconButton,
  Loading,
  Modal,
} from "./components/ui";

function createPage(load: () => Promise<ComponentType>) {
  let loaded: ComponentType | undefined;
  let pending: Promise<{ default: ComponentType }> | undefined;
  const preload = () =>
    (pending ??= load().then(
      (page) => {
        loaded = page;
        return { default: page };
      },
      (error) => {
        pending = undefined;
        throw error;
      },
    ));
  const LazyPage = lazy(preload);
  function Page() {
    const [Content] = useState(() => loaded ?? LazyPage);
    return <Content />;
  }
  return { preload, Page };
}

const pages = {
  chat: createPage(() =>
    import("./pages/ChatPage").then((module) => module.ChatPage),
  ),
  library: createPage(() =>
    import("./pages/LibraryPage").then((module) => module.LibraryPage),
  ),
  figures: createPage(() =>
    import("./pages/FigureWorkspacePage").then(
      (module) => module.FigureWorkspacePage,
    ),
  ),
  apps: createPage(() =>
    import("./pages/AppsPage").then((module) => module.AppsPage),
  ),
  settings: createPage(() =>
    import("./pages/SettingsPage").then((module) => module.SettingsPage),
  ),
  tasks: createPage(() =>
    import("./pages/TasksPage").then((module) => module.TasksPage),
  ),
} satisfies Record<View, ReturnType<typeof createPage>>;

function preloadPage(view: View) {
  void pages[view].preload().catch(() => undefined);
}
const titles: Record<View, string> = {
  chat: "自由对话",
  library: "论文库",
  figures: "科研绘图",
  apps: "应用",
  settings: "设置",
  tasks: "日历",
};

export function App() {
  const state = useApp();
  const CurrentPage = pages[state.view].Page;
  const connection = useConnection();
  const sessions = useSessions();
  const workspaces = useWorkspaces();
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [secret, setSecret] = useState("");
  const session = sessions.data?.find((item) => item.key === state.activeKey);
  const newDraft = () => {
    useApp.setState({
      activeKey: null,
      draftProject: undefined,
      panel: null,
      composeIntent: undefined,
      composerDraft: undefined,
    });
    state.setView("chat");
  };
  useEffect(() => {
    const hash = location.hash || "#/";
    const separator = hash.indexOf("?");
    const parameters = new URLSearchParams(
      separator >= 0 ? hash.slice(separator + 1) : "",
    );
    const accessKey = parameters.get("bootstrapSecret");
    if (accessKey) {
      parameters.delete("bootstrapSecret");
      const rest = parameters.toString();
      history.replaceState(
        null,
        "",
        `${location.pathname}${location.search}${separator >= 0 ? hash.slice(0, separator) : hash}${rest ? `?${rest}` : ""}`,
      );
    }
    void gateway.connect(accessKey || undefined);
    let gatewayInstance = gateway.bootstrap?.terminal?.gatewayId;
    const off = gateway.onEvent((event) => {
      if (event.event === "ready") {
        const currentInstance = gateway.bootstrap?.terminal?.gatewayId;
        if (
          gatewayInstance &&
          currentInstance &&
          gatewayInstance !== currentInstance
        ) {
          queryClient.clear();
          useApp.setState({
            activeKey: null,
            draftProject: undefined,
            panel: null,
            live: {},
            optimistic: {},
          });
          if (useApp.getState().view === "chat")
            history.replaceState(null, "", "#/");
        }
        gatewayInstance = currentInstance;
        void queryClient.invalidateQueries({
          predicate: ({ queryKey }) =>
            queryKey[1] === "/api/sessions" || queryKey[1] === "/api/workspaces",
        });
        const active = useApp.getState().activeKey;
        if (active && idFor(active) !== event.chat_id)
          void gateway
            .commandAttached("attach", { chat_id: idFor(active) })
            .catch((error) =>
              state.showNotice(
                error instanceof Error ? error.message : "无法恢复对话",
              ),
            );
      }
      if (
        event.event === "session_updated" ||
        event.event === "sidebar_state_updated" ||
        event.event === "message_accepted" ||
        event.event === "turn_end" ||
        event.event === "error"
      )
        void queryClient.invalidateQueries({
          predicate: ({ queryKey }) =>
            typeof queryKey[1] === "string" &&
            (queryKey[1] === "/api/demo/quota" ||
              ((event.event === "session_updated" ||
                event.event === "sidebar_state_updated") &&
                (queryKey[1] === "/api/sessions" ||
                  queryKey[1].startsWith("/api/sessions/")))),
        });
    });
    const route = () => {
      const access = new URLSearchParams(location.hash.split("?")[1] || "");
      const incoming = access.get("bootstrapSecret");
      if (incoming) {
        access.delete("bootstrapSecret");
        const suffix = access.toString();
        history.replaceState(
          null,
          "",
          `${location.pathname}${location.search}${location.hash.split("?")[0]}${suffix ? `?${suffix}` : ""}`,
        );
        gateway.disconnect();
        void gateway.connect(incoming);
      }
      const hash = location.hash.slice(1);
      const path = hash.split("?")[0];
      const chat = /^\/chat\/(.+)$/.exec(path);
      if (
        path === "/skills" ||
        (path === "/settings" && hash.includes("section=skills"))
      ) {
        history.replaceState(null, "", "#/apps?section=skills");
        useApp.setState({ view: "apps" });
        return;
      }
      const next = viewFromPath(path);
      let active = useApp.getState().activeKey;
      if (chat) {
        try {
          active = decodeURIComponent(chat[1]);
        } catch {
          state.showNotice("对话地址无效。");
          return;
        }
      }
      useApp.setState({
        view: next,
        activeKey: active,
        mobileSidebar: false,
        ...(next === "figures" || (next === "library" && (path === "/wiki" || access.has("tab"))) || access.has("message") ||
          (useApp.getState().panel?.kind === "wiki-chat-save" && (next !== "chat" || active !== useApp.getState().activeKey))
          ? { panel: null, panelFull: false }
          : {}),
      });
      if (chat && gateway.status === "ready")
        void gateway
          .commandAttached("attach", { chat_id: idFor(active!) })
          .catch((error) => state.showNotice(String(error)));
    };
    const keyboard = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        window.dispatchEvent(new Event("scholarpilot.search"));
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === "o"
      ) {
        event.preventDefault();
        newDraft();
      }
      if (event.key === "Escape" && useApp.getState().panelFull)
        useApp.setState({ panelFull: false });
    };
    route();
    window.addEventListener("hashchange", route);
    window.addEventListener("popstate", route);
    window.addEventListener("keydown", keyboard);
    return () => {
      off();
      window.removeEventListener("hashchange", route);
      window.removeEventListener("popstate", route);
      window.removeEventListener("keydown", keyboard);
    };
  }, []);
  useEffect(() => {
    document.title = `${state.view === "chat" && session?.title ? session.title : titles[state.view]} · ScholarPilot`;
  }, [state.view, session?.title]);
  useEffect(() => {
    if (connection.status === "auth") setConnectionOpen(true);
  }, [connection.status]);
  useEffect(() => {
    const warm = () => {
      preloadPage("chat");
      preloadPage("library");
      preloadPage("figures");
      preloadPage("settings");
      preloadPage("tasks");
    };
    const timer = window.setTimeout(warm, 800);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!state.notice) return;
    const timer = setTimeout(() => useApp.setState({ notice: "" }), 6500);
    return () => clearTimeout(timer);
  }, [state.notice]);
  return (
    <ErrorBoundary>
      <div
        className={`app-shell ${state.sidebar ? "sidebar-is-open" : ""} ${state.panel ? "has-material" : ""}`}
      >
        <a
          className="skip-link"
          href="#main-content"
          onClick={(event) => {
            event.preventDefault();
            document.getElementById("main-content")?.focus();
          }}
        >
          跳到主要内容
        </a>
        <GlassOptics />
        <Sidebar onNavigationIntent={preloadPage} />
        <main className="main-workspace" id="main-content" tabIndex={-1}>
          <header className="app-header glass-chrome">
            <div className="header-leading">
              <IconButton
                icon={PanelLeftOpen}
                className="expand-sidebar"
                label="展开导航"
                onClick={() => {
                  if (innerWidth < 760)
                    useApp.setState({ mobileSidebar: true });
                  else state.setSidebar(true);
                }}
              />
              <span className="header-context">
                {state.view === "chat" &&
                isProjectScope(
                  session?.workspace_scope,
                  workspaces.data?.default_scope,
                ) ? (
                  <>
                    <Folder size={15} />
                    {session?.workspace_scope?.project_name || "课题对话"}
                  </>
                ) : state.view === "chat" ? (
                  state.draftProject?.name || "自由对话"
                ) : state.view === "figures" ? (
                  "论文库"
                ) : (
                  titles[state.view]
                )}
              </span>
              <span className="header-context-detail">
                {state.view === "chat"
                  ? session?.title && ` / ${session.title}`
                  : state.view === "figures"
                    ? "/ 科研绘图"
                    : null}
              </span>
            </div>
            <div className="header-actions">
              {state.view === "chat" && state.activeKey && (
                <>
                  <IconButton
                    icon={Quote}
                    label="证据托盘"
                    onClick={() =>
                      state.setPanel({
                        kind: "evidence",
                        title: "证据托盘",
                        sessionKey: state.activeKey!,
                      })
                    }
                  />
                  <IconButton
                    icon={WandSparkles}
                    label="当前对话的图稿"
                    onClick={() =>
                      state.setPanel({
                        kind: "figures",
                        title: "科研绘图",
                        sessionKey: state.activeKey!,
                      })
                    }
                  />
                </>
              )}
            </div>
          </header>
          <div className="workspace-body">
            <div className="center-surface">
              <div className="page-surface">
                <Suspense
                  fallback={<Loading label={`正在打开${titles[state.view]}`} />}
                >
                  <CurrentPage />
                </Suspense>
              </div>
            </div>
            <MaterialPanel />
          </div>
        </main>
        {state.notice && (
          <div className="toast glass" role="status">
            <span>{state.notice}</span>
            <IconButton
              icon={X}
              label="关闭提示"
              onClick={() => state.showNotice("")}
            />
          </div>
        )}
        <DemoQuotaPill onOpenSettings={() => { location.hash = "#/settings"; }} />
        <Modal
          open={connectionOpen}
          onOpenChange={setConnectionOpen}
          title="连接本机服务"
          description="ScholarPilot 使用本机科研服务保存资料、执行任务与调用模型。"
        >
          <div className="connection-summary">
            <span
              className={`status-dot ${connection.ready ? "online" : ""}`}
            />
            {connection.ready
              ? "服务已连接，可以开始研究。"
              : connection.status === "connecting"
                ? "正在连接本机服务…"
                : "本机服务尚未连接。"}
          </div>
          {connection.error && <ErrorState error={connection.error} />}
          <FormField label="服务访问密钥（如已配置）">
            <input
              type="password"
              value={secret}
              autoComplete="current-password"
              onChange={(event) => setSecret(event.target.value)}
              placeholder="未设置密钥时可留空"
            />
          </FormField>
          <div className="modal-footer">
            <Button onClick={() => setConnectionOpen(false)}>关闭</Button>
            <Button
              variant="primary"
              busy={connection.status === "connecting"}
              onClick={() => {
                void gateway.connect(secret).then(() => {
                  if (gateway.status === "ready") {
                    setConnectionOpen(false);
                    setSecret("");
                  }
                });
              }}
            >
              连接
            </Button>
          </div>
        </Modal>
      </div>
    </ErrorBoundary>
  );
}
function DemoQuotaPill({ onOpenSettings }: { onOpenSettings: () => void }) {
  const quota = useApi<{
    enabled: boolean;
    date?: string;
    chat?: { used: number; limit: number; remaining: number; exhausted?: boolean };
    figure?: { used: number; limit: number; remaining: number; exhausted?: boolean };
  }>("/api/demo/quota");

  useEffect(() => {
    const refresh = () => {
      void queryClient.invalidateQueries({
        queryKey: cacheKey("/api/demo/quota"),
        exact: true,
      });
    };
    window.addEventListener("scholarpilot.quota-refresh", refresh);
    return () => window.removeEventListener("scholarpilot.quota-refresh", refresh);
  }, []);

  if (!quota.data?.enabled || !quota.data.chat || !quota.data.figure) return null;
  const { chat, figure } = quota.data;
  const expired = chat.remaining <= 0 || figure.remaining <= 0;
  const low = !expired && (chat.remaining <= 3 || figure.remaining <= 2);

  return (
    <button
      type="button"
      className={`demo-quota-pill${expired ? " is-expired" : low ? " is-low" : ""}`}
      onClick={onOpenSettings}
      title="每日内嵌免费额度（东八区 0 点重置）；点此可在设置中添加个人浏览器 API Key（不扣内嵌对话额度）"
      aria-label={`今日剩余额度：对话 ${chat.remaining}/${chat.limit}，绘图 ${figure.remaining}/${figure.limit}`}
    >
      <span className="demo-quota-dot" aria-hidden="true" />
      <span className="demo-quota-item">
        对话 <strong>{chat.remaining}</strong>/{chat.limit}
      </span>
      <span className="demo-quota-sep" aria-hidden="true" />
      <span className="demo-quota-item">
        绘图 <strong>{figure.remaining}</strong>/{figure.limit}
      </span>
      {expired && <span className="demo-quota-expired">额度到期</span>}
    </button>
  );
}

function GlassOptics() {
  return (
    <svg className="glass-filters" aria-hidden="true">
      <defs>
        <filter
          id="glass-refraction"
          x="-8%"
          y="-8%"
          width="116%"
          height="116%"
          colorInterpolationFilters="sRGB"
        >
          <feTurbulence
            type="fractalNoise"
            baseFrequency=".009 .015"
            numOctaves="1"
            seed="12"
            result="noise"
          />
          <feGaussianBlur in="noise" stdDeviation="4" result="lens" />
          <feDisplacementMap
            in="SourceGraphic"
            in2="lens"
            scale="4"
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
    </svg>
  );
}
class ErrorBoundary extends Component<
  { children: ReactNode },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    return this.state.error ? (
      <div className="fatal-error">
        <h1>暂时无法打开这个页面</h1>
        <p>输入草稿会保留，刷新后可以继续。</p>
        <ErrorState error={this.state.error} />
        <Button onClick={() => location.reload()}>刷新页面</Button>
      </div>
    ) : (
      this.props.children
    );
  }
}
