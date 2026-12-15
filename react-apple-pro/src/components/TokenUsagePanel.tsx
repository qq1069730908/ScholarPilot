import { useState } from "react";
import { Activity, ArrowUpRight, RefreshCw } from "lucide-react";
import { useApi, useConnection } from "../core/hooks";
import { Button, ErrorState, Loading, Modal } from "./ui";

interface UsageCounts {
  total_tokens: number;
  requests: number;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_read_observed_input_tokens: number;
}

interface UsageDay extends UsageCounts {
  date: string;
  sources?: Record<string, Pick<UsageCounts, "total_tokens">>;
}
interface ModelUsage extends UsageCounts {
  provider: string;
  model: string;
}
type ModelDay = Pick<ModelUsage, "provider" | "model" | "total_tokens"> & {
  date: string;
};
interface UsagePayload {
  days: UsageDay[];
  updated_at?: string | null;
  providers_30d?: ModelUsage[];
  model_days_30d?: ModelDay[];
}

const number = new Intl.NumberFormat("zh-CN");
const short = new Intl.NumberFormat("zh-CN", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const percent = new Intl.NumberFormat("zh-CN", {
  style: "percent",
  maximumFractionDigits: 1,
});
const parts = [
  { label: "缓存命中", color: "#a9d0fd" },
  { label: "缓存未命中", color: "#6ca8ef" },
  { label: "缓存状态未知", color: "#d5e5f5" },
  { label: "输出", color: "#1475d8" },
  { label: "其他", color: "#9babc0" },
];
const sources: Record<string, string> = {
  user: "对话",
  api: "API",
  cron: "定时任务",
  dream: "记忆",
  system: "系统调用",
};
const modelColors = [
  "#1475d8",
  "#69a6ee",
  "#4b7ba5",
  "#83bdcb",
  "#7b83bb",
  "#bac7d8",
];

function recentDates(timeZone?: string) {
  let today = new Date().toISOString().slice(0, 10);
  if (timeZone) {
    try {
      const fields = new Intl.DateTimeFormat("en", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      })
        .formatToParts()
        .reduce<Record<string, string>>(
          (result, field) => ({ ...result, [field.type]: field.value }),
          {},
        );
      today = fields.year + "-" + fields.month + "-" + fields.day;
    } catch {
      /* Retain UTC when the gateway does not report a recognized timezone. */
    }
  }
  return Array.from({ length: 30 }, (_, i) => {
    const day = new Date(today + "T00:00:00Z");
    day.setUTCDate(day.getUTCDate() + i - 29);
    return day.toISOString().slice(0, 10);
  });
}

function splitDay(day?: UsageDay) {
  if (!day) return [0, 0, 0, 0, 0];
  const input = Math.max(0, day.input_tokens || 0);
  const observed = Math.min(
    input,
    Math.max(0, day.cache_read_observed_input_tokens || 0),
  );
  const cached = Math.min(observed, Math.max(0, day.cache_read_tokens || 0));
  return [
    cached,
    observed - cached,
    input - observed,
    Math.max(0, day.output_tokens),
    Math.max(0, day.total_tokens - input - day.output_tokens),
  ];
}

type Column = { date: string; values: number[]; requests: number };
type Legend = { label: string; color: string };

function UsageBars({
  columns,
  legend,
  label,
}: {
  columns: Column[];
  legend: Legend[];
  label: string;
}) {
  const [picked, setPicked] = useState("");
  const peak = Math.max(
    1,
    ...columns.map(({ values }) =>
      values.reduce((sum, value) => sum + value, 0),
    ),
  );
  const selected =
    columns.find((column) => column.date === picked) ||
    columns.findLast((column) => column.values.some(Boolean));
  return (
    <div className="usage-trend">
      <div className="usage-axis">
        <span>{short.format(peak)}</span>
        <span>0</span>
      </div>
      <div className="usage-plot" role="group" aria-label={label}>
        {columns.map(({ date, values, requests }) => {
          const total = values.reduce((sum, value) => sum + value, 0);
          const summary =
            date +
            "，" +
            number.format(total) +
            " Token，" +
            number.format(requests) +
            " 次请求";
          return total ? (
            <button
              type="button"
              key={date}
              className="usage-column"
              aria-label={summary}
              title={summary}
              aria-pressed={selected?.date === date}
              onClick={() => setPicked(date)}
              onFocus={() => setPicked(date)}
              onPointerEnter={() => setPicked(date)}
            >
              <span
                className="usage-stack"
                style={{ height: (total / peak) * 100 + "%" }}
              >
                {values.map(
                  (value, index) =>
                    value > 0 && (
                      <span
                        key={index}
                        style={{
                          backgroundColor: legend[index]?.color,
                          height: (value / total) * 100 + "%",
                        }}
                      />
                    ),
                )}
              </span>
            </button>
          ) : (
            <span key={date} title={summary} />
          );
        })}
      </div>
      <div className="usage-dates">
        <span>{columns[0]?.date.slice(5)}</span>
        <span>{columns[14]?.date.slice(5)}</span>
        <span>{columns.at(-1)?.date.slice(5)}</span>
      </div>
      <div className="usage-legend">
        {legend.map(
          (item, index) =>
            columns.some(({ values }) => values[index] > 0) && (
              <span key={index}>
                <i style={{ backgroundColor: item.color }} aria-hidden />
                {item.label}
              </span>
            ),
        )}
      </div>
      {selected && (
        <div className="usage-day-detail">
          <strong>{selected.date}</strong>
          {selected.values.map(
            (value, index) =>
              value > 0 && (
                <span key={index}>
                  {legend[index].label} {number.format(value)}
                </span>
              ),
          )}
          <span>{number.format(selected.requests)} 次请求</span>
        </div>
      )}
    </div>
  );
}

export function TokenUsagePanel({ timeZone }: { timeZone?: string }) {
  const { ready } = useConnection();
  const usage = useApi<UsagePayload>("/api/settings/usage");
  const [details, setDetails] = useState(false);
  const dates = recentDates(timeZone);
  const daily = new Map(usage.data?.days?.map((day) => [day.date, day]));
  const days = dates.map((date) => daily.get(date));
  const sum = (key: keyof UsageCounts) =>
    days.reduce((total, day) => total + (day?.[key] || 0), 0);
  const total = sum("total_tokens");
  const observed = sum("cache_read_observed_input_tokens");
  const breakdown = new Map<string, number>();
  for (const day of days) {
    let classified = 0;
    for (const [key, value] of Object.entries(day?.sources || {})) {
      const label = Object.hasOwn(sources, key) ? sources[key] : "其他";
      breakdown.set(label, (breakdown.get(label) || 0) + value.total_tokens);
      classified += value.total_tokens;
    }
    const other = Math.max(0, (day?.total_tokens || 0) - classified);
    if (other) breakdown.set("其他", (breakdown.get("其他") || 0) + other);
  }
  const models = [...(usage.data?.providers_30d || [])].sort(
    (a, b) => b.total_tokens - a.total_tokens,
  );
  const modelKey = (item: Pick<ModelUsage, "provider" | "model">) =>
    JSON.stringify([item.provider, item.model]);
  const modelDays = usage.data?.model_days_30d || [];
  const modelSeries = models.slice(0, 5);
  const columns = dates.map((date, i) => ({
    date,
    values: splitDay(days[i]),
    requests: days[i]?.requests || 0,
  }));
  const modelColumns = dates.map((date, i) => {
    const values = modelSeries.map((model) =>
      modelDays.reduce(
        (count, day) =>
          day.date === date && modelKey(day) === modelKey(model)
            ? count + day.total_tokens
            : count,
        0,
      ),
    );
    return {
      date,
      values: [
        ...values,
        Math.max(
          0,
          (days[i]?.total_tokens || 0) - values.reduce((a, b) => a + b, 0),
        ),
      ],
      requests: days[i]?.requests || 0,
    };
  });
  return (
    <section className="token-usage" aria-label="Token 用量">
      <header className="usage-heading">
        <div>
          <h2>Token 用量</h2>
          <p className="muted">近 30 天 · {timeZone || "UTC"}</p>
        </div>
        <div className="usage-actions">
          <Button
            variant="ghost"
            disabled={!ready || usage.isFetching}
            onClick={() => void usage.refetch()}
          >
            <RefreshCw size={16} /> 刷新
          </Button>
          <Button disabled={!usage.data} onClick={() => setDetails(true)}>
            用量明细 <ArrowUpRight size={15} />
          </Button>
        </div>
      </header>
      {usage.isLoading && <Loading label="正在读取 Token 用量" />}
      {usage.error && (
        <ErrorState error={usage.error} retry={() => void usage.refetch()} />
      )}
      {!ready && <p className="muted">连接本机服务后可查看用量。</p>}
      {usage.data && (
        <>
          <dl className="usage-metrics">
            <div>
              <dt>总 Token</dt>
              <dd>{number.format(total)}</dd>
            </div>
            <div>
              <dt>请求次数</dt>
              <dd>{number.format(sum("requests"))}</dd>
            </div>
            <div>
              <dt>缓存命中率</dt>
              <dd title="仅统计服务商报告了缓存状态的输入">
                {observed
                  ? percent.format(sum("cache_read_tokens") / observed)
                  : "—"}
              </dd>
            </div>
          </dl>
          {total > 0 ? (
            <>
              <h3>每日用量</h3>
              <UsageBars
                columns={columns}
                legend={parts}
                label="每日 Token 用量"
              />
              <h3>用量来源</h3>
              <dl className="usage-sources">
                {[...breakdown]
                  .sort((a, b) => b[1] - a[1])
                  .map(([label, value]) => (
                    <div key={label}>
                      <dt>{label}</dt>
                      <dd title={number.format(value) + " Token"}>
                        {percent.format(value / total)}
                      </dd>
                    </div>
                  ))}
              </dl>
            </>
          ) : (
            <div className="usage-empty">
              <Activity size={28} strokeWidth={1.5} />
              <p>近 30 天没有 Token 用量记录。</p>
            </div>
          )}
        </>
      )}
      <Modal
        open={details}
        onOpenChange={setDetails}
        title="Token 用量明细"
        description="按模型查看近 30 天的使用情况。"
        wide
      >
        {modelSeries.length > 0 ? (
          <>
            {modelDays.length > 0 && (
              <UsageBars
                columns={modelColumns}
                legend={[
                  ...modelSeries.map((model, index) => ({
                    label: model.model,
                    color: modelColors[index],
                  })),
                  { label: "其他模型", color: modelColors[5] },
                ]}
                label="模型 Token 用量趋势"
              />
            )}
            <div className="usage-model-table">
              <table>
                <thead>
                  <tr>
                    <th scope="col">模型</th>
                    <th scope="col">Token</th>
                    <th scope="col">请求</th>
                    <th scope="col">缓存命中率</th>
                  </tr>
                </thead>
                <tbody>
                  {models.map((model) => (
                    <tr key={modelKey(model)}>
                      <th scope="row">
                        {model.model}
                        <small>{model.provider}</small>
                      </th>
                      <td>{number.format(model.total_tokens)}</td>
                      <td>{number.format(model.requests)}</td>
                      <td>
                        {model.cache_read_observed_input_tokens
                          ? percent.format(
                              model.cache_read_tokens /
                                model.cache_read_observed_input_tokens,
                            )
                          : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="muted">暂无可按模型查看的用量记录。</p>
        )}
      </Modal>
    </section>
  );
}
