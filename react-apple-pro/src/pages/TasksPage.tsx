import { useState } from "react";
import {
  ArrowUpRight,
  CalendarClock,
  Check,
  Clock3,
  Folder,
  Pause,
  Play,
  Plus,
  Radio,
  Server,
  Square,
  Trash2,
} from "lucide-react";
import { gateway } from "../core/gateway";
import { useAction, useApi } from "../core/hooks";
import { useApp } from "../core/state";
import {
  object,
  query,
  rows,
  segment,
  string,
  type ObjectValue,
} from "../core/types";
import { projectThread, parseSnapshot } from "../core/thread";
import {
  Badge,
  Button,
  Empty,
  ErrorState,
  FormField,
  Loading,
  Modal,
  PageHeading,
} from "../components/ui";
import { Markdown } from "../components/Markdown";
import { CatalogSegments } from "../components/CatalogControls";
import {
  TaskCalendar,
  automationRuns,
  taskDateKey,
  taskRunLabel,
  type AutomationJob,
  type AutomationRun,
} from "../components/TaskCalendar";

type Job = AutomationJob;
type ScheduleKind = "every" | "cron" | "at";
type ScheduleDraft = {
  kind: ScheduleKind;
  amount: string;
  unit: string;
  expr: string;
  zone: string;
  at: string;
};
const scheduleUnits = [
  { value: "86400000", label: "天" },
  { value: "3600000", label: "小时" },
  { value: "60000", label: "分钟" },
  { value: "1000", label: "秒" },
];
const automationViews = [
  { value: "calendar", label: "日历" },
  { value: "list", label: "任务列表" },
] as const;
const filters = [
  { value: "all", label: "全部" },
  { value: "active", label: "已启用" },
  { value: "paused", label: "已停用" },
  { value: "failed", label: "执行失败" },
  { value: "system", label: "系统任务" },
] as const;
type JobFilter = (typeof filters)[number]["value"];

const formatTime = (time?: number | null) =>
  time == null
    ? "—"
    : new Intl.DateTimeFormat("zh-CN", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }).format(time);

function scheduleLabel(job: Job) {
  if (job.schedule.kind === "at")
    return "一次性 · " + formatTime(job.schedule.at_ms);
  if (job.schedule.kind === "cron")
    return (
      (job.schedule.expr || "—") + " · " + (job.schedule.tz || "服务端时区")
    );
  if (job.schedule.kind === "every") {
    const { amount, unit } = scheduleDraft(job);
    return (
      "每 " +
      amount +
      " " +
      scheduleUnits.find((item) => item.value === unit)?.label
    );
  }
  return "本机触发";
}

function scheduleDraft(job: Job): ScheduleDraft {
  const milliseconds = job.schedule.every_ms || 3600000;
  const unit =
    scheduleUnits.find((item) => milliseconds % Number(item.value) === 0)
      ?.value || "1000";
  const at = new Date(job.schedule.at_ms ?? Date.now() + 3600000);
  const localTime = (value: number) => String(value).padStart(2, "0");
  return {
    kind:
      job.schedule.kind === "at" || job.schedule.kind === "cron"
        ? job.schedule.kind
        : "every",
    amount: String(milliseconds / Number(unit)),
    unit,
    expr: job.schedule.expr || "0 9 * * *",
    zone: job.schedule.tz || "",
    at:
      taskDateKey(at) +
      "T" +
      localTime(at.getHours()) +
      ":" +
      localTime(at.getMinutes()),
  };
}

function updatedSchedule(job: Job, draft: ScheduleDraft) {
  const original = scheduleDraft(job);
  if (draft.kind === "at") {
    if (original.kind === "at" && original.at === draft.at) return undefined;
    const at = new Date(draft.at).getTime();
    if (!Number.isFinite(at) || at <= Date.now())
      throw new Error("请选择将来的执行时间。");
    return { kind: "at", at_ms: at };
  }
  if (draft.kind === "cron") {
    const expr = draft.expr.trim();
    const tz = draft.zone.trim();
    if (
      original.kind === "cron" &&
      original.expr === expr &&
      original.zone === tz
    )
      return undefined;
    if (!expr) throw new Error("请输入 Cron 表达式。");
    return { kind: "cron", expr, tz };
  }
  if (
    original.kind === "every" &&
    draft.amount === original.amount &&
    draft.unit === original.unit
  )
    return undefined;
  const every = Math.round(Number(draft.amount) * Number(draft.unit));
  if (!Number.isSafeInteger(every) || every <= 0)
    throw new Error("请输入有效的执行间隔。");
  return { kind: "every", every_ms: every };
}

function jobMatches(job: Job, filter: JobFilter) {
  if (filter === "system") return !!job.protected;
  if (job.protected) return false;
  if (filter === "active") return job.enabled;
  if (filter === "paused") return !job.enabled;
  if (filter === "failed")
    return job.state.last_status === "error" || !!job.state.last_error;
  return true;
}
export function TasksPage() {
  const [tab, setTab] = useState("automations");
  const [view, setView] = useState<"calendar" | "list">("calendar");
  const [filter, setFilter] = useState<JobFilter>("all");
  const [month, setMonth] = useState(() => new Date());
  const app = useApp();
  const action = useAction();
  const jobs = useApi<{ jobs: Job[] }>(
    "/api/webui/automations",
    undefined,
    15000,
  );
  const subagents = useApi<{ tasks: ObjectValue[] }>(
    tab === "subagents" && app.activeKey
      ? `/api/sessions/${segment(app.activeKey)}/subagents`
      : null,
    undefined,
    5000,
  );
  const remotes = useApi<{
    available: boolean;
    profiles: (ObjectValue & {
      id: string;
      name: string;
      host: string;
      connected: boolean;
    })[];
  }>(tab === "remote" ? "/api/remote-instances" : null);
  const [removing, setRemoving] = useState<Job | null>(null);
  const [editing, setEditing] = useState<Job | null>(null);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [schedule, setSchedule] = useState<ScheduleDraft | null>(null);
  const [result, setResult] = useState<{ job: Job; run: AutomationRun } | null>(
    null,
  );
  const output = useApi<{ response?: string | null }>(
    result && !result.run.legacy && !result.job.protected
      ? `/api/webui/automations/result?${query({ id: result.job.id, run_at_ms: result.run.run_at_ms, kind: result.job.kind === "local_trigger" ? "local_trigger" : "cron" })}`
      : null,
  );
  const [subagent, setSubagent] = useState<ObjectValue | null>(null);
  const subagentThread = useApi(
    tab === "subagents" && subagent && app.activeKey
      ? `/api/sessions/${segment(app.activeKey)}/subagents/${segment(string(subagent.task_id))}/webui-thread`
      : null,
    parseSnapshot,
  );
  const [remoteCreate, setRemoteCreate] = useState(false);
  const [remoteName, setRemoteName] = useState("");
  const [host, setHost] = useState("");
  const [fingerprint, setFingerprint] = useState<{
    id: string;
    fingerprint: string;
    challenge: unknown;
  } | null>(null);
  const filtered =
    jobs.data?.jobs.filter((job) => jobMatches(job, filter)) || [];
  const inspected = jobs.data?.jobs.find((job) => job.id === inspectedId);
  const resultSession =
    result?.run.webui_session_key === undefined
      ? result?.job.origin?.session_key
      : result.run.webui_session_key;
  const createTask = (day?: Date) => {
    app.setView("chat");
    useApp.setState({
      activeKey: null,
      draftProject: undefined,
      panel: null,
      composeIntent: "create_automation",
      composerDraft: day
        ? "我想在 " +
          taskDateKey(day) +
          " 安排一个自动科研任务，请先和我确认具体时间、任务内容和结果交付位置。"
        : "我想创建一个自动科研任务，请先和我确认任务内容、执行时间以及结果交付位置。",
    });
  };
  const editTask = (job: Job) => {
    setInspectedId(null);
    setEditing(job);
    setName(job.name);
    setMessage(job.payload.message);
    setSchedule(scheduleDraft(job));
  };
  const inspectTask = (job: Job, run?: AutomationRun) => {
    if (run) {
      setInspectedId(null);
      setResult({ job, run });
    } else setInspectedId(job.id);
  };
  const taskActions = (job: Job) =>
    !job.protected && (
      <>
        <Button variant="ghost" onClick={() => editTask(job)}>
          编辑
        </Button>
        <Button
          disabled={action.busy}
          onClick={() =>
            void action.run(() =>
              gateway.mutate(
                `automation.${job.enabled ? "disable" : "enable"}`,
                { id: job.id },
              ),
            )
          }
        >
          {job.enabled ? "停用" : "启用"}
        </Button>
        {job.kind !== "local_trigger" && (
          <Button
            disabled={!job.enabled || job.state.pending || action.busy}
            onClick={() =>
              void action.run(
                () => gateway.mutate("automation.run", { id: job.id }),
                "任务已受理，执行结果请稍后查看",
              )
            }
          >
            运行一次
          </Button>
        )}
        <Button
          variant="ghost"
          onClick={() => {
            setInspectedId(null);
            setRemoving(job);
          }}
        >
          删除
        </Button>
      </>
    );
  return (
    <section className="content-page tasks-page">
      <PageHeading
        title="日历"
        actions={
          <Button variant="primary" onClick={() => createTask()}>
            <Plus size={16} />
            新建自动任务
          </Button>
        }
      />
      <div className="tab-list">
        {[
          ["automations", "自动任务"],
          ["subagents", "当前对话子任务"],
          ["remote", "远程连接"],
        ].map(([key, label]) => (
          <button
            key={key}
            className={tab === key ? "active" : ""}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "automations" && (
        <>
          <div className="automation-toolbar">
            <CatalogSegments
              label="自动任务视图"
              options={automationViews}
              value={view}
              onChange={setView}
            />
            <label className="automation-filter">
              <span>状态</span>
              <select
                aria-label="筛选自动任务"
                value={filter}
                onChange={(event) => setFilter(event.target.value as JobFilter)}
              >
                {filters.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {jobs.isLoading && <Loading label="正在读取自动任务" />}
          {jobs.error && (
            <ErrorState error={jobs.error} retry={() => void jobs.refetch()} />
          )}
          {view === "calendar" ? (
            <TaskCalendar
              jobs={filtered}
              month={month}
              onMonth={setMonth}
              onInspect={inspectTask}
              onCreate={createTask}
            />
          ) : (
            <>
              <div className="task-list">
                {filtered.map((job) => {
                  const latest = automationRuns(job).at(-1);
                  return (
                    <article className="task-item" key={job.id}>
                      <span className="task-icon">
                        <CalendarClock size={23} />
                      </span>
                      <div className="task-description">
                        <h3>
                          <button
                            className="task-name"
                            onClick={() => inspectTask(job)}
                          >
                            {job.name}
                          </button>
                          <Badge tone={job.enabled ? "blue" : ""}>
                            {job.state.pending
                              ? "执行中"
                              : job.protected
                                ? "系统任务"
                                : job.enabled
                                  ? "已启用"
                                  : "已停用"}
                          </Badge>
                        </h3>
                        <p>{job.payload.message || job.payload.command}</p>
                        <div className="task-metadata">
                          <span>{scheduleLabel(job)}</span>
                          <span>
                            下次 {formatTime(job.state.next_run_at_ms)}
                          </span>
                          {job.state.last_status && (
                            <span>
                              上次 {taskRunLabel(job.state.last_status)}
                            </span>
                          )}
                        </div>
                        {job.state.last_error && (
                          <p className="error-text">{job.state.last_error}</p>
                        )}
                      </div>
                      <div className="task-actions">
                        {latest && (
                          <Button
                            variant="ghost"
                            onClick={() => inspectTask(job, latest)}
                          >
                            查看结果
                          </Button>
                        )}
                        {taskActions(job)}
                      </div>
                    </article>
                  );
                })}
              </div>
              {!jobs.isLoading && !jobs.error && !filtered.length && (
                <Empty
                  icon={Clock3}
                  title={
                    filter === "all" ? "尚未安排自动任务" : "没有符合条件的任务"
                  }
                >
                  {filter === "all"
                    ? "可从日历选择日期，也可在对话中安排定时任务。"
                    : "切换状态筛选可查看其他任务。"}
                </Empty>
              )}
            </>
          )}
        </>
      )}
      {tab === "subagents" && (
        <>
          {!app.activeKey ? (
            <Empty icon={Radio} title="先打开一段对话">
              子任务属于创建它的对话。
            </Empty>
          ) : (
            <>
              {subagents.isLoading && <Loading />}
              {subagents.error && <ErrorState error={subagents.error} />}{" "}
              {subagents.data?.tasks.map((task) => (
                <div className="document-row" key={string(task.task_id)}>
                  <Radio size={20} />
                  <span>
                    <strong>
                      {string(task.title || task.label || task.task_id)}
                    </strong>
                    <small>{string(task.state || task.status)}</small>
                  </span>
                  <Button onClick={() => setSubagent(task)}>查看执行</Button>
                  {["queued", "running"].includes(
                    string(task.state || task.status),
                  ) && (
                    <Button
                      disabled={action.busy}
                      onClick={() =>
                        void action.run(
                          () =>
                            gateway.mutate("subagent.cancel", {
                              session_key: app.activeKey,
                              task_id: task.task_id,
                            }),
                          "已申请取消子任务",
                        )
                      }
                    >
                      取消
                    </Button>
                  )}
                </div>
              ))}
              {!subagents.isLoading && !subagents.data?.tasks.length && (
                <Empty icon={Radio} title="当前没有子任务">
                  Agent 创建的子任务将在这里按实际状态更新。
                </Empty>
              )}
            </>
          )}
        </>
      )}
      {tab === "remote" && (
        <>
          <div className="section-heading">
            <p className="muted">管理本机已配置的远程科研服务连接。</p>
            <Button
              onClick={() => setRemoteCreate(true)}
              disabled={!remotes.data?.available}
            >
              <Plus size={16} />
              添加连接
            </Button>
          </div>
          {remotes.isLoading && <Loading />}
          {remotes.error && <ErrorState error={remotes.error} />}{" "}
          {remotes.data?.profiles.map((remote) => (
            <div className="settings-row" key={remote.id}>
              <Server size={22} />
              <div>
                <h3>
                  {remote.name}
                  <Badge tone={remote.connected ? "blue" : ""}>
                    {remote.connected ? "已连接" : "未连接"}
                  </Badge>
                </h3>
                <p>{remote.host}</p>
                {!!remote.connection_error && (
                  <p className="error-text">
                    {string(remote.connection_error)}
                  </p>
                )}
              </div>
              <Button
                onClick={() =>
                  void action.run(async () => {
                    const result = await gateway.mutate<{ url: string }>(
                      "remote.connect",
                      { id: remote.id },
                      150000,
                    );
                    const url = new URL(result.url);
                    if (
                      url.protocol !== "http:" ||
                      url.hostname !== "127.0.0.1" ||
                      !url.port ||
                      url.username ||
                      url.password ||
                      url.pathname !== "/" ||
                      url.search ||
                      url.hash
                    )
                      throw new Error("服务返回了不受支持的连接地址。");
                    window.open(url.href, "_blank", "noopener,noreferrer");
                  })
                }
              >
                连接并打开
                <ArrowUpRight size={14} />
              </Button>
              <Button
                variant="ghost"
                onClick={() =>
                  void action.run(async () =>
                    setFingerprint({
                      id: remote.id,
                      ...(await gateway.mutate<{
                        fingerprint: string;
                        challenge: unknown;
                      }>("remote.fingerprint", { id: remote.id })),
                    }),
                  )
                }
              >
                核对主机身份
              </Button>
              {remote.connected && (
                <Button
                  onClick={() =>
                    void action.run(() =>
                      gateway.mutate("remote.disconnect", { id: remote.id }),
                    )
                  }
                >
                  断开
                </Button>
              )}
            </div>
          ))}
          {remotes.data && !remotes.data.profiles.length && (
            <Empty
              icon={Server}
              title={
                remotes.data.available
                  ? "还没有配置远程连接"
                  : "当前宿主不提供远程管理"
              }
            />
          )}
        </>
      )}
      <Modal
        open={!!inspected}
        onOpenChange={(open) => {
          if (!open) setInspectedId(null);
        }}
        title={inspected?.name || "自动任务详情"}
        description="任务计划与最近执行记录。"
      >
        {inspected && (
          <>
            <dl className="automation-inspect-meta">
              <div>
                <dt>计划</dt>
                <dd>{scheduleLabel(inspected)}</dd>
              </div>
              <div>
                <dt>下次执行</dt>
                <dd>{formatTime(inspected.state.next_run_at_ms)}</dd>
              </div>
              <div>
                <dt>状态</dt>
                <dd>
                  {inspected.state.pending
                    ? "执行中"
                    : inspected.enabled
                      ? "已启用"
                      : "已停用"}
                </dd>
              </div>
            </dl>
            <p className="automation-inspect-message">
              {inspected.payload.message || inspected.payload.command}
            </p>
            {!!automationRuns(inspected).length && (
              <div className="automation-inspect-runs" aria-label="最近执行">
                {automationRuns(inspected)
                  .slice()
                  .reverse()
                  .map((run, index) => (
                    <button
                      type="button"
                      className="document-row"
                      key={run.run_at_ms + "-" + index}
                      onClick={() => inspectTask(inspected, run)}
                    >
                      <Clock3 size={17} />
                      <span>{formatTime(run.run_at_ms)}</span>
                      <Badge>{taskRunLabel(run.status)}</Badge>
                    </button>
                  ))}
              </div>
            )}
            {!inspected.protected && (
              <div className="modal-footer automation-detail-actions">
                {taskActions(inspected)}
              </div>
            )}
          </>
        )}
      </Modal>
      <Modal
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        title="编辑自动任务"
      >
        <FormField label="任务名称">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </FormField>
        {editing?.kind !== "local_trigger" && (
          <FormField label="任务内容">
            <textarea
              rows={5}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
            />
          </FormField>
        )}
        {editing?.kind !== "local_trigger" && schedule && (
          <>
            <FormField label="执行方式">
              <select
                value={schedule.kind}
                onChange={(event) =>
                  setSchedule({
                    ...schedule,
                    kind: event.target.value as ScheduleKind,
                  })
                }
              >
                <option value="every">固定间隔</option>
                <option value="cron">Cron 表达式</option>
                <option value="at">一次性</option>
              </select>
            </FormField>
            {schedule.kind === "every" && (
              <div className="form-grid">
                <FormField label="执行间隔">
                  <input
                    type="number"
                    min="0.001"
                    step="any"
                    value={schedule.amount}
                    onChange={(event) =>
                      setSchedule({ ...schedule, amount: event.target.value })
                    }
                  />
                </FormField>
                <FormField label="间隔单位">
                  <select
                    value={schedule.unit}
                    onChange={(event) =>
                      setSchedule({ ...schedule, unit: event.target.value })
                    }
                  >
                    {scheduleUnits.map((unit) => (
                      <option key={unit.value} value={unit.value}>
                        {unit.label}
                      </option>
                    ))}
                  </select>
                </FormField>
              </div>
            )}
            {schedule.kind === "cron" && (
              <div className="form-grid">
                <FormField label="Cron 表达式">
                  <input
                    placeholder="0 9 * * *"
                    value={schedule.expr}
                    onChange={(event) =>
                      setSchedule({ ...schedule, expr: event.target.value })
                    }
                  />
                </FormField>
                <FormField label="执行时区">
                  <input
                    placeholder="留空使用服务端时区"
                    value={schedule.zone}
                    onChange={(event) =>
                      setSchedule({ ...schedule, zone: event.target.value })
                    }
                  />
                </FormField>
              </div>
            )}
            {schedule.kind === "at" && (
              <FormField label="执行时间" hint="以当前设备的本地时间输入。">
                <input
                  type="datetime-local"
                  value={schedule.at}
                  onChange={(event) =>
                    setSchedule({ ...schedule, at: event.target.value })
                  }
                />
              </FormField>
            )}
          </>
        )}
        <div className="modal-footer">
          <Button onClick={() => setEditing(null)}>取消</Button>
          <Button
            variant="primary"
            busy={action.busy}
            disabled={!name.trim()}
            onClick={() =>
              void action.run(async () => {
                if (!editing) return;
                const nextSchedule =
                  editing.kind !== "local_trigger" && schedule
                    ? updatedSchedule(editing, schedule)
                    : undefined;
                await gateway.mutate("automation.update", {
                  id: editing.id,
                  values: {
                    name: name.trim(),
                    ...(editing.kind !== "local_trigger" &&
                    message !== editing.payload.message
                      ? { message }
                      : {}),
                    ...(nextSchedule ? { schedule: nextSchedule } : {}),
                  },
                });
                setEditing(null);
              }, "任务已更新")
            }
          >
            保存
          </Button>
        </div>
      </Modal>
      <Modal
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title="删除自动任务"
        description={`确认删除任务“${removing?.name}”？`}
      >
        <div className="modal-footer">
          <Button onClick={() => setRemoving(null)}>取消</Button>
          <Button
            variant="danger"
            busy={action.busy}
            onClick={() =>
              void action.run(async () => {
                await gateway.mutate("automation.delete", { id: removing!.id });
                setRemoving(null);
              })
            }
          >
            删除任务
          </Button>
        </div>
      </Modal>
      <Modal
        open={!!result}
        onOpenChange={(open) => {
          if (!open) setResult(null);
        }}
        title={result?.job.name || "任务结果"}
        description={result ? formatTime(result.run.run_at_ms) : undefined}
        wide
      >
        {output.isLoading && <Loading />}
        {output.error && <ErrorState error={output.error} />}{" "}
        {result && (
          <>
            <div className="automation-run-status">
              <Badge>{taskRunLabel(result.run.status)}</Badge>
              {result.run.duration_ms !== undefined && (
                <span>
                  耗时 {(result.run.duration_ms / 1000).toFixed(1)} 秒
                </span>
              )}
            </div>
            {result.run.error && (
              <p className="error-text">{result.run.error}</p>
            )}
            {output.data?.response ? (
              <Markdown text={output.data.response} />
            ) : (
              !output.isLoading &&
              !output.error && (
                <p className="muted">此执行记录暂无可显示正文。</p>
              )
            )}
            {resultSession && (
              <Button
                onClick={() => {
                  void app.selectChat({
                    key: resultSession,
                    created_at: "",
                    updated_at: "",
                    title: result.job.origin?.title,
                  });
                  setResult(null);
                }}
              >
                打开关联对话
              </Button>
            )}
          </>
        )}
      </Modal>
      <Modal
        open={!!subagent}
        onOpenChange={(open) => {
          if (!open) setSubagent(null);
        }}
        title={string(subagent?.title || subagent?.label, "子任务记录")}
        wide
      >
        {subagentThread.isLoading && <Loading />}
        {subagentThread.error && (
          <ErrorState error={subagentThread.error} />
        )}{" "}
        {subagentThread.data &&
          projectThread(subagentThread.data.events).items.map((item) => (
            <div key={item.id} className={`subagent-message ${item.role}`}>
              <Badge>
                {item.role === "user"
                  ? "委托"
                  : item.role === "assistant"
                    ? "回复"
                    : "执行活动"}
              </Badge>
              <Markdown text={item.text} />
            </div>
          ))}
      </Modal>
      <Modal
        open={remoteCreate}
        onOpenChange={setRemoteCreate}
        title="添加远程连接"
        description="使用服务器已有的 SSH 配置，私钥由本机网关管理。"
      >
        <FormField label="名称">
          <input
            value={remoteName}
            onChange={(event) => setRemoteName(event.target.value)}
          />
        </FormField>
        <FormField label="SSH 主机别名">
          <input
            value={host}
            onChange={(event) => setHost(event.target.value)}
          />
        </FormField>
        <div className="modal-footer">
          <Button
            variant="primary"
            disabled={!remoteName.trim() || !host.trim()}
            busy={action.busy}
            onClick={() =>
              void action.run(async () => {
                await gateway.mutate("remote.save", {
                  profile: { name: remoteName.trim(), host: host.trim() },
                });
                setRemoteCreate(false);
                setHost("");
                setRemoteName("");
              }, "远程连接已保存")
            }
          >
            保存连接
          </Button>
        </div>
      </Modal>
      <Modal
        open={!!fingerprint}
        onOpenChange={(open) => {
          if (!open) setFingerprint(null);
        }}
        title="核对远程主机身份"
        description="请通过可信渠道核对下列指纹后，再确认信任。"
      >
        <code className="fingerprint">{fingerprint?.fingerprint}</code>
        <div className="modal-footer">
          <Button onClick={() => setFingerprint(null)}>取消</Button>
          <Button
            variant="primary"
            busy={action.busy}
            onClick={() =>
              void action.run(async () => {
                await gateway.mutate("remote.trust", {
                  id: fingerprint!.id,
                  fingerprint: fingerprint!.fingerprint,
                  challenge: fingerprint!.challenge,
                });
                setFingerprint(null);
              }, "已保存主机信任")
            }
          >
            确认指纹并信任
          </Button>
        </div>
      </Modal>
    </section>
  );
}
