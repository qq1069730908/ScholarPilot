import { useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock3,
  Plus,
} from "lucide-react";
import { Button, IconButton, Modal } from "./ui";

export interface AutomationRun {
  run_at_ms: number;
  status: string;
  duration_ms?: number;
  error?: string | null;
  webui_session_key?: string | null;
  legacy?: boolean;
}

export interface AutomationJob {
  id: string;
  name: string;
  enabled: boolean;
  protected?: boolean;
  kind?: string;
  schedule: {
    kind: string;
    expr?: string | null;
    tz?: string | null;
    every_ms?: number | null;
    at_ms?: number | null;
  };
  payload: { message: string; kind?: string; command?: string };
  state: {
    next_run_at_ms?: number | null;
    last_run_at_ms?: number | null;
    last_status?: string | null;
    last_error?: string | null;
    pending?: boolean;
    run_history?: AutomationRun[];
  };
  origin?: { session_key?: string; title?: string } | null;
}

const weekdayLabels = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const calendarClock = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const monthLabel = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
});
const dateLabel = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
});

export function taskDateKey(date: Date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

export function automationRuns(job: AutomationJob): AutomationRun[] {
  if (job.state.run_history?.length) return job.state.run_history;
  if (job.state.last_run_at_ms == null) return [];
  return [
    {
      run_at_ms: job.state.last_run_at_ms,
      status: job.state.last_status || "unknown",
      error: job.state.last_error,
      legacy: true,
    },
  ];
}

export function taskRunLabel(status: string) {
  return status === "ok"
    ? "已完成"
    : status === "error"
      ? "失败"
      : status === "skipped"
        ? "已跳过"
        : "执行记录";
}

type CalendarEntry = { job: AutomationJob; time: number; run?: AutomationRun };

export function TaskCalendar({
  jobs,
  month,
  onMonth,
  onInspect,
  onCreate,
}: {
  jobs: AutomationJob[];
  month: Date;
  onMonth: (month: Date) => void;
  onInspect: (job: AutomationJob, run?: AutomationRun) => void;
  onCreate: (day: Date) => void;
}) {
  const [agenda, setAgenda] = useState<Date | null>(null);
  const today = new Date();
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = (first.getDay() + 6) % 7;
  const size = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const count = Math.ceil((start + size) / 7) * 7;
  const dates = Array.from(
    { length: count },
    (_, i) => new Date(first.getFullYear(), first.getMonth(), 1 - start + i),
  );
  const entries = new Map<string, CalendarEntry[]>();
  for (const job of jobs) {
    const values: CalendarEntry[] = automationRuns(job).map((run) => ({
      job,
      time: run.run_at_ms,
      run,
    }));
    if (job.enabled && job.state.next_run_at_ms != null)
      values.push({ job, time: job.state.next_run_at_ms });
    for (const entry of values) {
      if (!Number.isFinite(entry.time)) continue;
      const key = taskDateKey(new Date(entry.time));
      const events = entries.get(key) || [];
      events.push(entry);
      entries.set(key, events);
    }
  }
  const entriesOn = (day: Date) =>
    [...(entries.get(taskDateKey(day)) || [])].sort((a, b) => a.time - b.time);
  const move = (offset: number) =>
    onMonth(new Date(first.getFullYear(), first.getMonth() + offset, 1));
  const renderEntry = ({ job, time, run }: CalendarEntry, index: number) => {
    const status = run
      ? taskRunLabel(run.status)
      : job.state.pending
        ? "执行中"
        : "待执行";
    const tone =
      run?.status === "error" ? "error" : run ? "recorded" : "planned";
    return (
      <button
        type="button"
        key={job.id + "-" + time + "-" + index}
        className="task-calendar-event"
        data-tone={tone}
        title={job.name + " · " + calendarClock.format(time) + " · " + status}
        onClick={() => {
          setAgenda(null);
          onInspect(job, run);
        }}
      >
        <strong>{job.name}</strong>
        <span>
          {run?.status === "error" ? (
            <CircleAlert size={12} aria-hidden />
          ) : (
            <Clock3 size={12} aria-hidden />
          )}
          {calendarClock.format(time)} · {status}
        </span>
      </button>
    );
  };
  return (
    <section className="task-calendar" aria-label="任务月历">
      <header className="task-calendar-header">
        <div>
          <h2>{monthLabel.format(first)}</h2>
          <p className="muted">本地时间 · 计划与执行记录</p>
        </div>
        <div className="task-calendar-controls">
          <Button
            onClick={() =>
              onMonth(new Date(today.getFullYear(), today.getMonth(), 1))
            }
          >
            今天
          </Button>
          <IconButton
            icon={ChevronLeft}
            label="上个月"
            onClick={() => move(-1)}
          />
          <IconButton
            icon={ChevronRight}
            label="下个月"
            onClick={() => move(1)}
          />
        </div>
      </header>
      <div className="task-calendar-week" aria-hidden>
        {weekdayLabels.map((label) => (
          <span key={label}>{label}</span>
        ))}
      </div>
      <div className="task-calendar-grid">
        {dates.map((day) => {
          const key = taskDateKey(day);
          const events = entriesOn(day);
          const isToday = key === taskDateKey(today);
          return (
            <div
              className="task-calendar-day"
              key={key}
              data-outside={day.getMonth() !== first.getMonth()}
              data-today={isToday}
            >
              <button
                className="task-calendar-date"
                type="button"
                aria-label={dateLabel.format(day)}
                aria-current={isToday ? "date" : undefined}
                onClick={() => setAgenda(day)}
              >
                {day.getDate()}
              </button>
              {events.slice(0, 2).map(renderEntry)}
              {events.length > 2 && (
                <button
                  className="text-link task-calendar-more"
                  type="button"
                  onClick={() => setAgenda(day)}
                >
                  还有 {events.length - 2} 条
                </button>
              )}
            </div>
          );
        })}
      </div>
      <Modal
        open={!!agenda}
        onOpenChange={(open) => {
          if (!open) setAgenda(null);
        }}
        title={agenda ? dateLabel.format(agenda) + " · 任务" : "当日任务"}
      >
        {agenda &&
          (entriesOn(agenda).length ? (
            <div className="task-calendar-agenda">
              {entriesOn(agenda).map(renderEntry)}
            </div>
          ) : (
            <p className="muted">当天没有任务计划或执行记录。</p>
          ))}
        {agenda &&
          agenda >=
            new Date(
              today.getFullYear(),
              today.getMonth(),
              today.getDate(),
            ) && (
            <div className="modal-footer">
              <Button
                variant="primary"
                onClick={() => {
                  setAgenda(null);
                  onCreate(agenda);
                }}
              >
                <Plus size={16} />
                为这一天新建任务
              </Button>
            </div>
          )}
      </Modal>
    </section>
  );
}
