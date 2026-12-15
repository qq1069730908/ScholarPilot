import { AlertCircle, Download, RefreshCw } from "lucide-react";
import { gateway } from "../core/gateway";
import { figureVersionId, type useFigureAsset } from "../core/figures";
import { useAction, useConnection } from "../core/hooks";
import type { FigureVersion } from "../core/types";
import { Button, Loading } from "./ui";

const formats: Record<string, string> = {
  svg: "SVG",
  drawio: "draw.io",
  pptx: "PPTX",
  vsdx: "VSDX",
};
const dimensions: Record<string, string> = {
  layout: "布局",
  nesting: "嵌套",
  connectors: "连线",
  palette: "配色",
  content: "内容",
};
const ratings: Record<string, string> = {
  strong: "接近",
  partial: "部分匹配",
  weak: "差距较大",
};

export function FigureEditableExports({
  scope,
  id,
  version,
  asset,
  available,
}: {
  scope: string;
  id: string;
  version: FigureVersion;
  asset: ReturnType<typeof useFigureAsset>;
  available?: boolean;
}) {
  const { ready } = useConnection();
  const action = useAction();
  const editable = version.assets.filter((item) => item.role === "editable");
  const status = version.editable?.status;
  const pending = status === "queued" || status === "running";
  const checks = version.editable?.quality?.reference_style?.checks;
  const rebuild = () =>
    void action.run(() =>
      gateway.mutate("figures.mutate", {
        action: "rebuild_editable",
        session_key: scope,
        figure_id: id,
        version_id: figureVersionId(version),
        request_id: `figure-${crypto.randomUUID()}`,
      }),
    );
  if (!available && !status && !editable.length) return null;
  return (
    <section
      className="fig-inspector-card figure-editable-exports"
      aria-label="可编辑导出"
    >
      <div className="fig-inspector-head">
        <h3>可编辑导出</h3>
        <span
          className={`fig-inspector-tag ${status === "failed" ? "is-warn" : status === "completed" ? "is-ok" : ""}`}
        >
          {pending
            ? "重建中"
            : status === "failed"
              ? "重建失败"
              : status === "completed" || editable.length > 0
                ? "可下载"
                : "矢量格式"}
        </span>
      </div>
      {pending && (
        <Loading
          label={status === "queued" ? "等待可编辑重建" : "正在重建可编辑图形"}
        />
      )}
      {status === "failed" && (
        <div className="fig-quiet-alert" role="status">
          <AlertCircle size={16} />
          <span>{version.editable?.error?.message || "可编辑重建失败。"}</span>
        </div>
      )}
      <div className="fig-card-action-row">
        {editable.map((item) => (
          <Button
            key={item.id || item.asset_id}
            variant="secondary"
            disabled={!ready || asset.downloading}
            onClick={() => asset.downloadAsset(item)}
          >
            <Download size={16} />
            {formats[item.format ?? ""] ?? item.format}
          </Button>
        ))}
        {!pending && status !== "completed" && available && (
          <Button
            variant="secondary"
            disabled={!ready}
            busy={action.busy}
            onClick={rebuild}
          >
            <RefreshCw size={16} />
            {status === "failed" ? "重试重建" : "生成可编辑文件"}
          </Button>
        )}
      </div>
      {checks && (
        <details className="figure-draft-fold">
          <summary>参考样式校验</summary>
          <ul>
            {Object.entries(checks).map(([key, result]) => (
              <li key={key}>
                {dimensions[key] ?? key} ·{" "}
                {ratings[result.rating ?? ""] ?? result.rating} {result.note}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
