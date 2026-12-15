import { useState } from "react";
import {
  Check,
  Download,
  Image,
  Layers,
  Plus,
  RefreshCw,
  Square,
  WandSparkles,
} from "lucide-react";
import {
  figureListPath,
  figureRatios,
  figureStatus as statusNames,
  figureVersionId,
  useFigureAsset,
  useFigureWorkflow,
  type FigureCapabilities,
} from "../core/figures";
import { useApi, useConnection } from "../core/hooks";
import { gateway } from "../core/gateway";
import { draftCapability } from "../core/figure-draft";
import { FigureDraftWorkspace } from "./FigureDraftWorkspace";
import { FigureBitmapRevision } from "./FigureBitmapRevision";
import { FigureEditableExports } from "./FigureEditableExports";
import {
  segment,
  string,
  type FigureVersion,
  type ObjectValue,
} from "../core/types";
import type { EvidenceState } from "../contracts/evidence";
import type { LibraryPaper } from "../contracts/library";
import { Badge, Button, Empty, ErrorState, FormField, Loading } from "./ui";
import { Markdown, PrivateImage } from "./Markdown";
import { FigureGalleryDialog } from "./FigureGalleryDialog";

export function FiguresPanel({
  sessionKey,
  initialFigureId,
}: {
  sessionKey: string;
  initialFigureId?: string;
}) {
  const { ready } = useConnection();
  const supported =
    gateway.bootstrap?.terminal?.webui?.capabilities?.includes(draftCapability);
  if (ready && !supported) {
    return (
      <LegacyFiguresPanel
        sessionKey={sessionKey}
        initialFigureId={initialFigureId}
      />
    );
  }
  return (
    <FigureDraftWorkspace
      scope={sessionKey}
      initialFigureId={initialFigureId}
      embedded
      legacy={(id) => (
        <LegacyFiguresPanel
          key={id}
          sessionKey={sessionKey}
          initialFigureId={id}
        />
      )}
    />
  );
}

function LegacyFiguresPanel({
  sessionKey,
  initialFigureId,
}: {
  sessionKey: string;
  initialFigureId?: string;
}) {
  const {
    list,
    task,
    capabilities,
    current,
    active,
    canRevise,
    modeCapability,
    resourcesMissing,
    busy,
    selected,
    selectFigure,
    newFigure,
    version,
    setVersion,
    mode,
    setMode,
    instruction,
    setInstruction,
    ratio,
    setRatio,
    sources,
    setSources,
    references,
    setReferences,
    revise,
    beginRevision,
    submit,
    cancel,
  } = useFigureWorkflow(sessionKey, initialFigureId);
  const base = figureListPath(sessionKey);
  const evidence = useApi<EvidenceState>(
    `/api/sessions/${segment(sessionKey)}/evidence`,
  );
  const papers = useApi<{ papers: LibraryPaper[] }>("/api/library/papers");
  const [galleryOpen, setGalleryOpen] = useState(false);
  const toggleSource = (value: ObjectValue) =>
    setSources((current) =>
      current.some((item) => JSON.stringify(item) === JSON.stringify(value))
        ? current.filter(
            (item) => JSON.stringify(item) !== JSON.stringify(value),
          )
        : [...current, value],
    );
  return (
    <div className="figures-panel">
      <div className="figure-task-picker">
        <label>
          当前对话的图稿
          <select
            value={selected}
            onChange={(event) => selectFigure(event.target.value)}
          >
            <option value="">新建图稿</option>
            {list.data?.items.map((item) => (
              <option
                value={item.figure_id || item.id}
                key={item.figure_id || item.id}
              >
                {item.instruction?.slice(0, 35) || item.figure_id || item.id} ·{" "}
                {statusNames[item.status] || item.status}
              </option>
            ))}
          </select>
        </label>
        <Button variant="ghost" onClick={newFigure}>
          <Plus size={16} />
          新图
        </Button>
      </div>
      {task.isLoading && <Loading />}
      {task.error && (
        <ErrorState error={task.error} retry={() => void task.refetch()} />
      )}
      {task.data && (
        <section className="figure-output">
          <div className="section-heading">
            <h3>{task.data.instruction || "科研图稿"}</h3>
            <Badge tone={task.data.status === "completed" ? "blue" : ""}>
              {statusNames[task.data.status] || task.data.status}
            </Badge>
          </div>
          <div className="figure-phase-track">
            {[
              "queued",
              "retrieving",
              "analyzing",
              "generating",
              "completed",
            ].map((phase, index, all) => (
              <span
                className={
                  all.indexOf(task.data!.status) >= index ? "reached" : ""
                }
                key={phase}
              >
                <i />
                {statusNames[phase]}
              </span>
            ))}
          </div>
          {task.data.error && <ErrorState error={task.data.error.message} />}{" "}
          {task.data.status === "needs_attention" && (
            <p className="inline-warning">
              外部调用的结果尚不确定，请先核对已有版本与任务状态。不会自动重复生成。
            </p>
          )}
          {!!task.data.versions?.length && (
            <>
              <div className="figure-version">
                <Layers size={16} />
                <select
                  aria-label="图稿版本"
                  value={current?.id || current?.version_id || ""}
                  onChange={(event) => setVersion(event.target.value)}
                >
                  {task.data.versions.map((item, index) => (
                    <option
                      key={item.id || item.version_id}
                      value={item.id || item.version_id}
                    >
                      第 {index + 1} 版 ·{" "}
                      {item.mode === "bitmap" ? "位图" : "SVG"}
                    </option>
                  ))}
                </select>
              </div>
              {current && (
                <FigurePreview
                  caps={capabilities.data}
                  sessionKey={sessionKey}
                  figureId={selected}
                  version={current}
                  parent={task.data.versions.find((item) => figureVersionId(item) === current.parent_version_id)}
                  isCurrent={figureVersionId(current) === task.data.current_version_id}
                  busy={busy || !!active}
                  onSubmitted={() => setVersion("")}
                />
              )}
            </>
          )}
          {task.data.design_summary && (
            <div className="design-summary">
              <h4>设计说明</h4>
              {typeof task.data.design_summary === "string" ? (
                <Markdown text={task.data.design_summary} />
              ) : (
                <dl>
                  {Object.entries(task.data.design_summary).map(
                    ([key, value]) => (
                      <div key={key}>
                        <dt>{key}</dt>
                        <dd>
                          {typeof value === "string"
                            ? value
                            : JSON.stringify(value)}
                        </dd>
                      </div>
                    ),
                  )}
                </dl>
              )}
            </div>
          )}
          {!!task.data.references?.length && (
            <details className="references-details">
              <summary>设计参考 · {task.data.references.length} 张</summary>
              <div className="reference-grid">
                {task.data.references.map((reference, index) => (
                  <div key={index}>
                    <PrivateImage
                      path={
                        typeof reference.image_url === "string"
                          ? reference.image_url
                          : reference.asset_id
                            ? `${base}/${segment(selected)}/assets/${segment(string(reference.asset_id))}`
                            : null
                      }
                      alt={string(reference.title, "任务参考图")}
                    />
                    <small>
                      {string(
                        reference.title || reference.source_title,
                        "设计参考",
                      )}
                    </small>
                  </div>
                ))}
              </div>
            </details>
          )}
          <div className="figure-actions">
            {active ? (
              <Button busy={busy} onClick={cancel}>
                <Square size={14} />
                取消当前任务
              </Button>
            ) : (
              current && (
                <Button disabled={!canRevise} onClick={beginRevision}>
                  <RefreshCw size={16} />
                  基于此版本修改
                </Button>
              )
            )}
          </div>
        </section>
      )}
      {(!selected || revise) && (
        <section className="figure-create">
          <h3>{revise ? "修改当前图稿" : "把研究思路，变成图稿"}</h3>
          <p className="muted">描述图中需要呈现的关系、信息与用途。</p>
          <div className="mode-selector" role="group" aria-label="图稿类型">
            {(
              [["bitmap", "高质量位图", "IMAGE"]] as const
            ).map(([key, title, label]) => (
              <button
                key={key}
                className={mode === key ? "active" : ""}
                onClick={() => setMode(key)}
              >
                <span>{title}</span>
                <small>{label}</small>
                {mode === key && <Check size={16} />}
              </button>
            ))}
          </div>
          {capabilities.error && <ErrorState error={capabilities.error} />}{" "}
          {resourcesMissing && (
            <p className="inline-warning">
              绘图参考资源尚未就绪，请完成本机绘图资源安装后重试。
            </p>
          )}
          {modeCapability && !modeCapability.available && (
            <p className="inline-warning">
              {modeCapability.reason ||
                modeCapability.unavailable_reason ||
                "此模式的模型配置暂未就绪，请在设置中检查。"}
            </p>
          )}
          {modeCapability?.reference_input === "design_only" && (
            <p className="muted">
              此适配器使用参考图的设计分析，不直接接收参考图像素。
            </p>
          )}
          <FormField label="图稿说明">
            <textarea
              rows={5}
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              placeholder="例如：绘制方法总览，呈现输入、检索、证据筛选和回答之间的关系…"
            />
          </FormField>
          <FormField label="画幅比例">
            <select
              value={ratio}
              onChange={(event) => setRatio(event.target.value)}
            >
              {figureRatios.map((ratio) => (
                <option key={ratio}>{ratio}</option>
              ))}
            </select>
          </FormField>
          <details className="source-selector">
            <summary>
              关联研究材料{" "}
              <span>
                {sources.length ? `已选择 ${sources.length} 项` : "可选"}
              </span>
            </summary>
            {evidence.data?.tray.map((item) => {
              const source = { kind: "evidence_item", id: item.id };
              const checked = sources.some(
                (value) => value.kind === source.kind && value.id === item.id,
              );
              return (
                <label className="checkbox-row" key={item.id}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSource(source)}
                  />
                  {item.title ||
                    (item.kind === "note"
                      ? item.text.slice(0, 45)
                      : item.kind === "paper"
                        ? item.quote.slice(0, 45)
                        : item.path)}
                </label>
              );
            })}
            {evidence.data?.groups.map((group) => (
              <label className="checkbox-row" key={group.id}>
                <input
                  type="checkbox"
                  checked={sources.some(
                    (item) =>
                      item.kind === "evidence_group" && item.id === group.id,
                  )}
                  onChange={() =>
                    toggleSource({ kind: "evidence_group", id: group.id })
                  }
                />
                证据组 · {group.name}
              </label>
            ))}
            {papers.data?.papers
              .filter((paper) => paper.has_pdf && paper.primary_version_id)
              .map((paper) => (
                <label className="checkbox-row" key={paper.id}>
                  <input
                    type="checkbox"
                    checked={sources.some(
                      (item) =>
                        item.kind === "library_version" &&
                        item.paper_id === paper.id,
                    )}
                    onChange={() =>
                      toggleSource({
                        kind: "library_version",
                        paper_id: paper.id,
                        version_id: paper.primary_version_id,
                      })
                    }
                  />
                  {paper.title}
                </label>
              ))}
          </details>
          <div className="figure-actions">
            <Button
              disabled={resourcesMissing}
              onClick={() => setGalleryOpen(true)}
            >
              <Image size={16} />
              选择参考{references.length ? ` · ${references.length}` : ""}
            </Button>
            <Button
              variant="primary"
              busy={busy}
              disabled={
                !instruction.trim() ||
                !modeCapability?.available ||
                resourcesMissing ||
                !!active
              }
              onClick={submit}
            >
              <WandSparkles size={16} />
              {revise ? "生成新版本" : "开始绘图"}
            </Button>
          </div>
        </section>
      )}
      {galleryOpen && (
        <FigureGalleryDialog
          pattern=""
          selected={references}
          onSelect={setReferences}
          onClose={() => setGalleryOpen(false)}
        />
      )}
    </div>
  );
}
function FigurePreview({
  sessionKey,
  figureId,
  version,
  parent,
  isCurrent,
  busy,
  caps,
  onSubmitted,
}: {
  sessionKey: string;
  figureId: string;
  version: FigureVersion;
  parent?: FigureVersion;
  isCurrent: boolean;
  busy: boolean;
  caps?: FigureCapabilities;
  onSubmitted: () => void;
}) {
  const asset = useFigureAsset(
    sessionKey,
    figureId,
    version,
  );
  const { preview, canDownload, download, downloading } = asset;
  return (
    <>
      <div className="figure-preview">
        {preview.isLoading ? (
          <Loading label="正在打开图稿" />
        ) : preview.error ? (
          <ErrorState error={preview.error} />
        ) : preview.url ? (
          <img src={preview.url} alt="生成的科研图稿" />
        ) : (
          <Empty icon={Image} title="此版本暂无可预览资源" />
        )}
      </div>
      <Button disabled={!canDownload} onClick={download} busy={downloading}>
        <Download size={16} />
        下载原件
      </Button>
      <FigureBitmapRevision key={figureVersionId(version)} scope={sessionKey} id={figureId} version={version}
        parent={parent} current={isCurrent} busy={busy} caps={caps} preview={preview.url} onSubmitted={onSubmitted} />
      <FigureEditableExports scope={sessionKey} id={figureId} version={version}
        asset={asset} available={caps?.figureforge?.editable_available} />
    </>
  );
}
