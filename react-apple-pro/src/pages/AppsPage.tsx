import { useEffect, useState, type ReactNode } from "react";
import {
  Atom,
  BookOpen,
  Box,
  ChartNoAxesCombined,
  Check,
  ClipboardCheck,
  Database,
  FileText,
  FolderSearch,
  GitCompareArrows,
  Grid2X2,
  Highlighter,
  ListFilter,
  Map,
  Network,
  NotebookPen,
  PenTool,
  Plug,
  Quote,
  Sigma,
  Sparkles,
  Table2,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { gateway } from "../core/gateway";
import { useAction, useApi, useConnection } from "../core/hooks";
import { useApp } from "../core/state";
import {
  object,
  segment,
  string,
  type AppInfo,
  type ObjectValue,
  type Skill,
} from "../core/types";
import {
  Button,
  Dropdown,
  Empty,
  ErrorState,
  Loading,
  Modal,
  PageHeading,
} from "../components/ui";
import { Markdown } from "../components/Markdown";
import { SkillDiscovery } from "./SkillDiscovery";
import {
  CatalogDialog,
  CatalogSearch,
  CatalogSegments,
} from "../components/CatalogControls";
import {
  McpAdd,
  McpDetails,
  mcpConfigured,
  mcpReady,
  type MCP,
  type CatalogAction,
} from "./McpCatalog";

const appTabs = [
  { value: "ready", label: "已就绪" },
  { value: "apps", label: "应用" },
  { value: "skills", label: "技能" },
  { value: "mcp", label: "MCP" },
] as const;
type AppTab = (typeof appTabs)[number]["value"];
type SkillView = "installed" | "discover";
type CapabilityKind = "app" | "skill" | "mcp";

const capabilityIcons: Record<string, LucideIcon> = {
  "paper-reading": BookOpen,
  "experiment-analysis": ChartNoAxesCombined,
  "experiment-review": ClipboardCheck,
  "research-dossier": FolderSearch,
  "scientific-figures": Workflow,
  "literature-comparison": GitCompareArrows,
  "prediction-audit": ClipboardCheck,
  "research-stats": ChartNoAxesCombined,
  consensus: BookOpen,
  scite: Quote,
  readwise: Highlighter,
  deepnote: NotebookPen,
  "hugging-face": Database,
  wolfram: Sigma,
  xmind: Network,
  drawio: Workflow,
  pdfium: FileText,
  csvkit: Table2,
  zotero: BookOpen,
  inkscape: PenTool,
  openrefine: ListFilter,
  qgis: Map,
  unimol_tools: Atom,
};

const fallbackIcons = { app: Box, skill: Sparkles, mcp: Plug };
const catalogLogos: Record<string, string> = {
  consensus: "consensus.svg",
  deepnote: "deepnote.png",
  drawio: "drawio.svg",
  "hugging-face": "hugging-face.svg",
  inkscape: "inkscape.svg",
  openrefine: "openrefine.svg",
  qgis: "qgis.png",
  readwise: "readwise.png",
  scite: "scite.svg",
  wolfram: "wolfram.svg",
  xmind: "xmind.svg",
  zotero: "zotero.ico",
};

function CatalogIcon({
  name,
  kind,
  logoUrl,
}: {
  name: string;
  kind: CapabilityKind;
  logoUrl?: string | null;
}) {
  const key = name.toLowerCase().replace(/^cli-app-/, "");
  const [failedLogo, setFailedLogo] = useState<string>();
  const local = Object.hasOwn(catalogLogos, key)
    ? import.meta.env.BASE_URL + "catalog-logos/" + catalogLogos[key]
    : undefined;
  const provided =
    key !== "research-stats" &&
    logoUrl &&
    /^(?:https:\/\/|\/(?![/\\])|data:image\/(?:png|webp|svg\+xml|gif|jpeg)[;,])/i.test(
      logoUrl,
    ) &&
    !/[?&]domain=(?:www\.)?github\.com(?:[&/]|$)/i.test(logoUrl)
      ? logoUrl
      : undefined;
  const logo = local || provided;
  const showLogo = logo && logo !== failedLogo;
  const Icon = Object.hasOwn(capabilityIcons, key)
    ? capabilityIcons[key]
    : fallbackIcons[kind];
  return (
    <span className="catalog-icon" data-brand={!!showLogo} aria-hidden="true">
      {showLogo ? (
        <img
          src={logo}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setFailedLogo(logo)}
        />
      ) : (
        <Icon size={18} strokeWidth={1.65} />
      )}
    </span>
  );
}

function CatalogIdentity({
  item,
  kind,
  iconName = item.name,
}: {
  item: AppInfo;
  kind: CapabilityKind;
  iconName?: string;
}) {
  return (
    <>
      <CatalogIcon name={iconName} kind={kind} logoUrl={item.logo_url} />
      <span className="catalog-identity">
        <strong>{item.display_name || item.name}</strong>
        <span title={item.description}>{item.description}</span>
      </span>
    </>
  );
}

function appTabFromLocation(): AppTab {
  const section = new URLSearchParams(location.hash.split("?")[1]).get(
    "section",
  );
  return appTabs.find(({ value }) => value === section)?.value ?? "ready";
}

const skillViews = [
  { value: "installed", label: "已安装" },
  { value: "discover", label: "发现" },
] as const;
const skillGroups = [
  { label: "自定义", test: (skill: Skill) => skill.source === "workspace" },
  { label: "内置", test: (skill: Skill) => skill.source === "builtin" },
  {
    label: "其他",
    test: (skill: Skill) =>
      skill.source !== "workspace" && skill.source !== "builtin",
  },
];
type SkillFilter = "all" | "enabled" | "disabled";
type RemoveTarget = { title: string; action: string; name: string };

export function AppsPage() {
  const app = useApp();
  const { ready } = useConnection();
  const action = useAction();
  const [tab, setTab] = useState<AppTab>(appTabFromLocation);
  const [skillView, setSkillView] = useState<SkillView>("installed");
  const [skillFilter, setSkillFilter] = useState<SkillFilter>("all");
  const [skillSearch, setSkillSearch] = useState("");
  const [toolSearch, setToolSearch] = useState("");
  const [detailName, setDetailName] = useState<string | null>(null);
  const [mcpName, setMcpName] = useState<string | null>(null);
  const [mcpTab, setMcpTab] = useState<"overview" | "tools" | "connection">(
    "overview",
  );
  const [deleting, setDeleting] = useState<RemoveTarget | null>(null);

  useEffect(() => {
    const sync = () => setTab(appTabFromLocation());
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => {
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("popstate", sync);
    };
  }, []);
  const apps = useApi<{ apps: AppInfo[] }>("/api/settings/cli-apps");
  const skills = useApi<{ skills: Skill[] }>("/api/webui/skills");
  const mcp = useApi<{ presets: MCP[] }>("/api/settings/mcp-presets");
  const showingDiscovery = tab === "skills" && skillView === "discover";
  const detail = useApi<Skill & { raw_markdown: string }>(
    detailName ? "/api/webui/skills/" + segment(detailName) : null,
  );

  const run: CatalogAction = (name, payload) =>
    action.run(async () => {
      const result = await gateway.mutate<ObjectValue>(name, payload, 150000);
      if (result.last_action && typeof result.last_action === "object") {
        const last = object(result.last_action);
        if (last.ok === false)
          throw new Error(string(last.message, "操作未完成，请查看详情。"));
        if (typeof last.message === "string") app.showNotice(last.message);
      }
      return result;
    });
  const matches = (item: AppInfo, search: string) =>
    [
      item.name,
      item.display_name,
      item.description,
      item.category,
      item.requires,
      item.entry_point,
      item.source,
    ].some(
      (value) =>
        typeof value === "string" &&
        value.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
    );
  const byName = (a: AppInfo, b: AppInfo) =>
    (a.display_name || a.name).localeCompare(b.display_name || b.name, "zh-CN");
  const appList = (apps.data?.apps || [])
    .filter(
      (item) =>
        matches(item, toolSearch) && (tab !== "ready" || item.installed),
    )
    .sort(
      (a, b) => Number(!!b.installed) - Number(!!a.installed) || byName(a, b),
    );
  const mcpList = (mcp.data?.presets || [])
    .filter(
      (item) =>
        matches(item, toolSearch) &&
        (tab === "ready"
          ? mcpReady(item)
          : (item.source === "agent-plugin") === (tab === "apps")),
    )
    .sort((a, b) => Number(mcpReady(b)) - Number(mcpReady(a)) || byName(a, b));

  const allSkills = skills.data?.skills || [];
  const matchedSkills = allSkills.filter((item) => matches(item, skillSearch));
  const enabledCount = matchedSkills.filter(
    (item) => item.enabled !== false,
  ).length;
  const skillList = matchedSkills.filter(
    (item) =>
      skillFilter === "all" ||
      (item.enabled !== false) === (skillFilter === "enabled"),
  );
  const skillFilters = [
    {
      value: "all",
      label: (
        <>
          全部 <small>{matchedSkills.length}</small>
        </>
      ),
    },
    {
      value: "enabled",
      label: (
        <>
          已启用 <small>{enabledCount}</small>
        </>
      ),
    },
    {
      value: "disabled",
      label: (
        <>
          已停用 <small>{matchedSkills.length - enabledCount}</small>
        </>
      ),
    },
  ] as const;
  const selectedSkill =
    allSkills.find((item) => item.name === detailName) || detail.data;
  const selectedMcp = mcp.data?.presets.find((item) => item.name === mcpName);
  const status = (item: Skill) =>
    item.enabled === false
      ? "已停用"
      : item.available === false
        ? "缺少依赖"
        : "已启用";
  const queries =
    tab === "skills"
      ? showingDiscovery
        ? []
        : [skills]
      : tab === "ready" || tab === "apps"
        ? [apps, mcp]
        : [mcp];
  const loading = queries.some((result) => result.isLoading);
  const empty = (title: string) =>
    !loading &&
    !queries.some((result) => result.error) && (
      <Empty icon={Grid2X2} title={ready ? title : "等待连接本机服务"} />
    );

  const openMcp = (item: MCP, next: "overview" | "connection") => {
    setMcpTab(next);
    setMcpName(item.name);
  };
  const appRows =
    tab === "ready" || tab === "apps"
      ? appList.map((item) => (
          <article className="catalog-tool-row" key={"app:" + item.name}>
            <span className="catalog-tool-identity">
              <CatalogIdentity item={item} kind="app" />
            </span>
            {item.installed ? (
              <Dropdown
                trigger={
                  <Button
                    variant="ghost"
                    aria-label={"管理 " + (item.display_name || item.name)}
                  >
                    管理
                  </Button>
                }
                items={[
                  {
                    label: "检查",
                    onSelect: () =>
                      void run("settings.cli_app.test", { name: item.name }),
                  },
                  {
                    label: "更新",
                    onSelect: () =>
                      void run("settings.cli_app.update", { name: item.name }),
                  },
                  {
                    label: "卸载",
                    danger: true,
                    onSelect: () =>
                      setDeleting({
                        title: "卸载 " + (item.display_name || item.name),
                        action: "settings.cli_app.uninstall",
                        name: item.name,
                      }),
                  },
                ]}
              />
            ) : (
              <Button
                variant="ghost"
                disabled={!ready || action.busy || !item.install_supported}
                onClick={() =>
                  void run("settings.cli_app.install", { name: item.name })
                }
              >
                {item.install_supported ? "安装" : "需要外部配置"}
              </Button>
            )}
          </article>
        ))
      : [];
  const mcpRows =
    tab !== "skills"
      ? mcpList.map((item) => {
          const configured = mcpConfigured(item);
          const name = item.display_name || item.name;
          return (
            <article className="catalog-tool-row" key={"mcp:" + item.name}>
              <button
                className="catalog-tool-identity"
                type="button"
                aria-label={"查看 " + name}
                onClick={() => openMcp(item, "overview")}
              >
                <CatalogIdentity item={item} kind="mcp" />
              </button>
              <Button
                variant="ghost"
                aria-label={(configured ? "管理 " : "连接 ") + name}
                onClick={() =>
                  openMcp(item, configured ? "overview" : "connection")
                }
              >
                {configured && <Plug size={13} aria-hidden />}
                {configured ? "管理" : "连接"}
              </Button>
            </article>
          );
        })
      : [];
  const toolRows = [...appRows, ...mcpRows];

  return (
    <section className="content-page apps-page" aria-label="应用目录">
      <PageHeading title="应用" />
      <div className="catalog-shell">
        <CatalogSegments
          label="应用目录"
          tabs
          options={appTabs}
          value={tab}
          onChange={(next) => {
            if (next === tab) return;
            setTab(next);
            setToolSearch("");
            history.replaceState(
              null,
              "",
              next === "ready" ? "#/apps" : "#/apps?section=" + next,
            );
          }}
        />
        {tab === "skills" ? (
          <CatalogSegments
            label="技能来源"
            options={skillViews}
            value={skillView}
            onChange={setSkillView}
          />
        ) : (
          <CatalogSearch
            label="搜索工具"
            value={toolSearch}
            onChange={setToolSearch}
          />
        )}
        {loading && <Loading label="正在加载能力目录" />}
        {queries.map((result, index) =>
          result.error ? <ErrorState key={index} error={result.error} /> : null,
        )}

        {tab !== "skills" &&
          (toolRows.length > 0 ? (
            <section
              className="catalog-panel catalog-tools"
              aria-label={
                tab === "mcp"
                  ? "MCP 工具"
                  : tab === "apps"
                    ? "应用工具"
                    : "已就绪工具"
              }
            >
              <header className="catalog-tools-heading">
                <h2>
                  {tab === "mcp"
                    ? "MCP 工具"
                    : tab === "apps"
                      ? "应用工具"
                      : "已就绪工具"}
                </h2>
                <span>{toolRows.length}</span>
              </header>
              <div className="catalog-tool-list">{toolRows}</div>
            </section>
          ) : (
            empty(toolSearch ? "没有匹配的工具" : "暂无工具")
          ))}

        {tab === "skills" && !showingDiscovery && skills.data && (
          <section
            className="catalog-panel catalog-skills"
            aria-label="已安装技能"
          >
            <div className="catalog-skill-toolbar">
              <CatalogSearch
                label="搜索已安装技能"
                value={skillSearch}
                onChange={setSkillSearch}
              />
              <CatalogSegments
                label="按启用状态筛选"
                options={skillFilters}
                value={skillFilter}
                onChange={setSkillFilter}
              />
            </div>
            {skillGroups.map(({ label, test }) => {
              const items = skillList.filter(test);
              if (!items.length) return null;
              return (
                <section className="catalog-skill-group" key={label}>
                  <h2>
                    {label} <small>{items.length}</small>
                  </h2>
                  {items.map((item) => (
                    <button
                      className="catalog-skill-row"
                      key={item.name}
                      type="button"
                      onClick={() => setDetailName(item.name)}
                    >
                      <CatalogIdentity item={item} kind="skill" />
                      <span
                        className="catalog-skill-status"
                        data-active={status(item) === "已启用"}
                      >
                        {status(item) === "已启用" && (
                          <Check size={13} aria-hidden />
                        )}
                        {status(item)}
                      </span>
                    </button>
                  ))}
                </section>
              );
            })}
            {!skillList.length &&
              empty(
                skillSearch
                  ? "没有匹配的技能"
                  : skillFilter === "disabled"
                    ? "暂无已停用技能"
                    : "暂无技能",
              )}
          </section>
        )}
        {showingDiscovery && (
          <SkillDiscovery
            installedSkills={allSkills}
            ready={ready}
            busy={action.busy}
            run={run}
            renderIdentity={(item) => (
              <CatalogIdentity
                item={{ ...item, description: item.description || item.source }}
                kind="skill"
                iconName={item.skill_id}
              />
            )}
          />
        )}
        {tab === "mcp" && <McpAdd run={run} busy={action.busy} ready={ready} />}
      </div>

      <CatalogDialog
        drawer
        open={!!detailName}
        onClose={() => setDetailName(null)}
        title={selectedSkill?.display_name || detailName || "技能详情"}
      >
        <div className="catalog-drawer-body">
          {selectedSkill && (
            <>
              <div className="catalog-badges">
                <span className="catalog-pill">
                  {skillGroups.find(({ test }) => test(selectedSkill))?.label}
                </span>
                <span
                  className="catalog-pill"
                  data-active={status(selectedSkill) === "已启用"}
                >
                  {status(selectedSkill)}
                </span>
              </div>
              <p className="catalog-skill-intro">{selectedSkill.description}</p>
              <div className="catalog-switch-row">
                <span>使用技能</span>
                <button
                  className="catalog-switch"
                  type="button"
                  role="switch"
                  aria-label="使用技能"
                  aria-checked={selectedSkill.enabled !== false}
                  disabled={!ready || action.busy}
                  onClick={() =>
                    void run("skill.update", {
                      name: selectedSkill.name,
                      enabled: selectedSkill.enabled === false,
                    })
                  }
                />
              </div>
            </>
          )}
          {detail.isLoading && <Loading />}
          {detail.error && <ErrorState error={detail.error} />}
          {detail.data && (
            <>
              <details className="catalog-instructions" key={detailName}>
                <summary>
                  <span>技能说明</span>
                  <code>SKILL.md</code>
                </summary>
                <Markdown text={detail.data.raw_markdown || ""} />
              </details>
              {detail.data.deletable === true && (
                <Button
                  variant="danger"
                  disabled={!ready || action.busy}
                  onClick={() =>
                    setDeleting({
                      title:
                        "删除技能 " +
                        (selectedSkill?.display_name || detail.data!.name),
                      action: "skill.delete",
                      name: detail.data!.name,
                    })
                  }
                >
                  删除技能
                </Button>
              )}
            </>
          )}
        </div>
      </CatalogDialog>

      {selectedMcp && (
        <McpDetails
          key={selectedMcp.name}
          item={selectedMcp}
          tab={mcpTab}
          onTabChange={setMcpTab}
          onClose={() => setMcpName(null)}
          onRemove={() =>
            setDeleting({
              title: "移除 " + (selectedMcp.display_name || selectedMcp.name),
              action: "settings.mcp.remove",
              name: selectedMcp.name,
            })
          }
          icon={
            <CatalogIcon
              name={selectedMcp.name}
              kind="mcp"
              logoUrl={selectedMcp.logo_url}
            />
          }
          run={run}
          busy={action.busy}
          ready={ready}
        />
      )}
      <Modal
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={deleting?.title || "移除能力"}
        description="请确认移除所选能力。相关连接或依赖可能需要重新配置。"
      >
        <div className="modal-footer">
          <Button onClick={() => setDeleting(null)}>取消</Button>
          <Button
            variant="danger"
            busy={action.busy}
            disabled={!ready}
            onClick={async () => {
              if (
                !deleting ||
                !(await run(deleting.action, { name: deleting.name }))
              )
                return;
              setDeleting(null);
              setDetailName(null);
              setMcpName(null);
            }}
          >
            确认移除
          </Button>
        </div>
      </Modal>
    </section>
  );
}
