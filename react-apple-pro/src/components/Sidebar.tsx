import { useEffect, useState } from "react";
import {
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderPlus,
  Grid2X2,
  MessageSquare,
  MoreHorizontal,
  PanelLeftClose,
  Plus,
  Search,
  Settings,
  SquarePen,
  Trash2,
  WandSparkles,
} from "lucide-react";
import { gateway } from "../core/gateway";
import {
  useAction,
  useConnection,
  useSessions,
  useWorkspaces,
} from "../core/hooks";
import { useApp, type View } from "../core/state";
import {
  sameWorkspace,
  type Project,
  type Session,
} from "../core/types";
import {
  BrandMark,
  Dropdown,
  Glass,
  IconButton,
  Modal,
  Button,
  Empty,
} from "./ui";
import { WorkspacePicker } from "./WorkspacePicker";
import { ProjectRemoval } from "./ProjectRemoval";

export function Sidebar({
  onNavigationIntent,
}: {
  onNavigationIntent: (view: View) => void;
}) {
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
  const state = useApp();
  const { ready } = useConnection();
  const sessions = useSessions();
  const workspaces = useWorkspaces();
  const action = useAction();
  const [search, setSearch] = useState(false);
  const [filter, setFilter] = useState("");
  const [picker, setPicker] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [folderExpanded, setFolderExpanded] = useState<Record<string, boolean>>(
    {},
  );
  useEffect(() => {
    const show = () => setSearch(true);
    window.addEventListener("scholarpilot.search", show);
    return () => window.removeEventListener("scholarpilot.search", show);
  }, []);
  const [deleting, setDeleting] = useState<Session | null>(null);
  const [removingProject, setRemovingProject] = useState<Project | null>(null);
  const [blocked, setBlocked] = useState<unknown[] | null>(null);
  const projects = [
    ...(workspaces.data?.favorite_projects || []),
    ...(workspaces.data?.recent_projects || []),
  ].filter(
    (p, index, all) =>
      !sameWorkspace(p.path, workspaces.data?.default_scope.project_path) &&
      all.findIndex((other) => sameWorkspace(other.path, p.path)) === index,
  );
  const canAddProject = ready && workspaces.data?.controls.can_resolve_project;
  const allSessions = sessions.data ?? [];
  const activeSession = allSessions.find(
    (session) => session.key === state.activeKey,
  );
  const activePath =
    state.view === "chat"
      ? activeSession?.workspace_scope?.project_path ?? state.draftProject?.path
      : undefined;
  const recentSessions = allSessions.filter(
    (session) =>
      !projects.some((project) =>
        sameWorkspace(project.path, session.workspace_scope?.project_path),
      ),
  );
  const nav = (view: View, label: string, Icon: typeof Folder) => {
    const active = state.view === view;
    return (
      <button
        className={`nav-item ${active ? "selected" : ""}`}
        aria-label={label}
        aria-current={active ? "page" : undefined}
        onPointerEnter={() => onNavigationIntent(view)}
        onFocus={() => onNavigationIntent(view)}
        onClick={() => state.setView(view)}
      >
        <Icon size={19} />
        <span>{label}</span>
        {view === "library" && <ChevronRight className="nav-chevron" size={14} />}
      </button>
    );
  };
  const open = (session: Session) => {
    setSearch(false);
    void state.selectChat(session);
  };
  const renderSession = (session: Session) => (
    <div
      className={`history-item ${state.activeKey === session.key && state.view === "chat" ? "active" : ""}`}
      key={session.key}
    >
      <button onClick={() => open(session)}>
        <MessageSquare size={15} />
        <span>{session.title || session.preview?.slice(0, 24) || "新对话"}</span>
      </button>
      <Dropdown
        trigger={
          <button
            className="history-more"
            aria-label={`管理${session.title || "对话"}`}
          >
            <MoreHorizontal size={16} />
          </button>
        }
        items={[
          {
            label: "删除对话",
            icon: Trash2,
            danger: true,
            onSelect: () => {
              setDeleting(session);
              setBlocked(null);
            },
          },
        ]}
      />
    </div>
  );
  return (
    <>
      {state.mobileSidebar && (
        <button
          className="sidebar-scrim"
          aria-label="关闭导航"
          onClick={() => useApp.setState({ mobileSidebar: false })}
        />
      )}
      <Glass
        className={`sidebar ${!state.sidebar ? "sidebar-collapsed" : ""} ${state.mobileSidebar ? "mobile-open" : ""}`}
      >
        <div className="sidebar-brand">
          <button
            className="brand"
            onPointerEnter={() => onNavigationIntent("chat")}
            onFocus={() => onNavigationIntent("chat")}
            onClick={() => state.setView("chat")}
            aria-label="ScholarPilot 对话首页"
          >
            <BrandMark size={32} />
            <span>ScholarPilot</span>
          </button>
          <IconButton
            icon={PanelLeftClose}
            label="收起侧栏"
            onClick={() => {
              state.setSidebar(false);
              useApp.setState({ mobileSidebar: false });
            }}
          />
        </div>
        <div className="sidebar-primary">
          <button
            className="new-chat"
            onPointerEnter={() => onNavigationIntent("chat")}
            onFocus={() => onNavigationIntent("chat")}
            onClick={() => {
              useApp.setState({
                activeKey: null,
                draftProject: undefined,
                panel: null,
                composeIntent: undefined,
                composerDraft: undefined,
              });
              state.setView("chat");
            }}
          >
            <SquarePen size={19} />
            <span>新对话</span>
            <kbd>{modifier} ⇧ O</kbd>
          </button>
          <button className="nav-item" onClick={() => setSearch(true)}>
            <Search size={18} />
            <span>搜索对话</span>
            <kbd>{modifier} K</kbd>
          </button>
        </div>
        <nav className="sidebar-navigation" aria-label="科研导航">
          {nav("tasks", "日历", CalendarDays)}
          {nav("library", "论文库", BookOpen)}
          {nav("figures", "科研绘图", WandSparkles)}
          {nav("apps", "应用", Grid2X2)}
        </nav>
        <div className="sidebar-scroll">
          <div className="sidebar-section-label">
            <button
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? (
                <ChevronDown size={13} />
              ) : (
                <ChevronRight size={13} />
              )}
              <span>项目</span>
            </button>
            <IconButton
              icon={Plus}
              label="创建项目"
              onClick={() => setPicker(true)}
              disabled={!canAddProject}
            />
          </div>
          {expanded && (
            <div className="project-tree">
              {projects.map((project) => {
                const active = sameWorkspace(activePath, project.path);
                const isExpanded = folderExpanded[project.path] ?? active;
                return (
                  <div key={project.path}>
                    <div className={`project-tree-row ${active ? "active" : ""}`}>
                      <button
                        className="project-tree-item"
                        title={project.path}
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setFolderExpanded((current) => ({
                            ...current,
                            [project.path]: !isExpanded,
                          }))
                        }
                      >
                        {isExpanded ? (
                          <ChevronDown size={13} />
                        ) : (
                          <ChevronRight size={13} />
                        )}
                        <Folder size={16} />
                        <span>{project.name}</span>
                      </button>
                      <IconButton
                        icon={SquarePen}
                        className="project-tree-action"
                        label={`在「${project.name}」中新建对话`}
                        disabled={!canAddProject || action.busy || state.opening}
                        onClick={() => {
                          setFolderExpanded((current) => ({
                            ...current,
                            [project.path]: true,
                          }));
                          void action.run(() => state.newChat(project));
                        }}
                      />
                      {ready && workspaces.data?.controls.can_remove_project && (
                        <Dropdown
                          trigger={
                            <IconButton
                              icon={MoreHorizontal}
                              className="project-tree-action"
                              label={`管理项目 ${project.name}`}
                            />
                          }
                          items={[
                            {
                              label: "移除项目",
                              icon: Trash2,
                              onSelect: () => setRemovingProject(project),
                            },
                          ]}
                        />
                      )}
                    </div>
                    {isExpanded && (
                      <div className="project-tree-history">
                        {allSessions
                          .filter((session) =>
                            sameWorkspace(
                              project.path,
                              session.workspace_scope?.project_path,
                            ),
                          )
                          .map(renderSession)}
                      </div>
                    )}
                  </div>
                );
              })}
              {!projects.length && (
                <button
                  className="sidebar-empty-link"
                  onClick={() => setPicker(true)}
                  disabled={!canAddProject}
                >
                  <FolderPlus size={15} />
                  添加项目
                </button>
              )}
            </div>
          )}
          {(recentSessions.length > 0 || !allSessions.length) && (
            <>
              <div className="sidebar-section-label">
                <span>最近对话</span>
              </div>
              <div className="history-list">
                {recentSessions.slice(0, 40).map(renderSession)}
                {!allSessions.length && (
                  <p className="history-empty">
                    从一个问题开始，
                    <br />
                    研究会在这里接续。
                  </p>
                )}
              </div>
            </>
          )}
        </div>
        <div className="sidebar-bottom">
          <button
            className={`profile-button ${state.view === "settings" ? "selected" : ""}`}
            aria-label="设置"
            aria-current={state.view === "settings" ? "page" : undefined}
            onPointerEnter={() => onNavigationIntent("settings")}
            onFocus={() => onNavigationIntent("settings")}
            onClick={() => state.setView("settings")}
          >
            <span className="avatar" aria-hidden="true">
              <Settings size={17} strokeWidth={1.85} />
            </span>
            <span>
              <strong>设置</strong>
              <small>
                <span className={`status-dot ${ready ? "online" : ""}`} />
                {ready ? "本地服务已连接" : "本地服务未连接"}
              </small>
            </span>
            <ChevronRight size={16} />
          </button>
        </div>
      </Glass>
      <Modal
        open={search}
        onOpenChange={setSearch}
        title="搜索对话"
        description="查找标题与最近的对话内容"
      >
        <div className="search-input">
          <Search size={19} />
          <input
            autoFocus
            placeholder="搜索你的研究对话…"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
        <div className="search-results">
          {sessions.data
            ?.filter((session) =>
              `${session.title} ${session.preview}`
                .toLocaleLowerCase()
                .includes(filter.toLocaleLowerCase()),
            )
            .map((session) => (
              <button key={session.key} onClick={() => open(session)}>
                <MessageSquare size={18} />
                <span>
                  <strong>{session.title || "新对话"}</strong>
                  <small>{session.preview?.slice(0, 80)}</small>
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
        </div>
      </Modal>
      <WorkspacePicker
        createProject
        open={picker}
        onOpenChange={setPicker}
        onSelect={(project) => {
          setExpanded(true);
          setFolderExpanded((current) => ({ ...current, [project.path]: true }));
        }}
      />
      <ProjectRemoval
        project={removingProject}
        onClose={() => setRemovingProject(null)}
      />
      <Modal
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="删除对话"
        description={
          blocked
            ? `此对话关联 ${blocked.length} 个自动任务，继续将同时删除这些任务。`
            : `将删除“${deleting?.title || "新对话"}”及其消息记录。`
        }
      >
        <div className="modal-footer">
          <Button onClick={() => setDeleting(null)}>取消</Button>
          <Button
            variant="danger"
            busy={action.busy}
            onClick={() =>
              void action.run(async () => {
                const result = await gateway.mutate<{
                  deleted: boolean;
                  blocked_by_automations?: boolean;
                  automations?: unknown[];
                }>("session.delete", {
                  key: deleting!.key,
                  ...(blocked ? { delete_automations: true } : {}),
                });
                if (result.blocked_by_automations) {
                  setBlocked(result.automations || []);
                  return;
                }
                if (!result.deleted)
                  throw new Error("对话尚未删除，请刷新后核对。");
                if (state.activeKey === deleting!.key)
                  useApp.setState({ activeKey: null, panel: null });
                setDeleting(null);
              })
            }
          >
            {blocked ? "连同自动任务删除" : "删除对话"}
          </Button>
        </div>
      </Modal>
    </>
  );
}
