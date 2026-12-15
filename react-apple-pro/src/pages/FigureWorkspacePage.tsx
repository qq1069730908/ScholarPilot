import { useRef, useState } from "react";
import {
  BookOpen,
  ChartNoAxesCombined,
  ChevronRight,
  Download,
  FileImage,
  Image,
  Maximize2,
  Minimize2,
  Network,
  Plus,
  RefreshCw,
  Search,
  Square,
  WandSparkles,
  Workflow,
} from "lucide-react";
import type { LibraryPaper } from "../contracts/library";
import { gateway } from "../core/gateway";
import { draftCapability } from "../core/figure-draft";
import { FigureDraftWorkspace } from "../components/FigureDraftWorkspace";
import { FigureEditableExports } from "../components/FigureEditableExports";
import { FigureBitmapRevision } from "../components/FigureBitmapRevision";
import { useApi, useConnection } from "../core/hooks";
import {
  figureId,
  figureListPath,
  figureRatios,
  figureStatus,
  figureVersionId,
  libraryFiguresCapability,
  libraryFigureScope,
  useFigureAsset,
  useFigureWorkflow,
} from "../core/figures";
import { segment, type ObjectValue } from "../core/types";
import { useApp } from "../core/state";
import { CatalogSegments } from "../components/CatalogControls";
import { FigureGalleryDialog } from "../components/FigureGalleryDialog";
import { PrivateImage } from "../components/Markdown";
import {
  Badge,
  Button,
  Empty,
  ErrorState,
  FormField,
  IconButton,
  Loading,
  Modal,
  PageHeading,
} from "../components/ui";

const modes = [
  { value: "bitmap", label: "位图" },
] as const;
const references = [
  { label: "流程图", pattern: "pipeline", icon: Workflow },
  { label: "架构图", pattern: "architecture", icon: Network },
  { label: "图表", pattern: "results", icon: ChartNoAxesCombined },
];
const scale = [75, 100, 125, 150];

export function FigureWorkspacePage() {
  const { ready } = useConnection();
  const supported =
    gateway.bootstrap?.terminal?.webui?.capabilities?.includes(draftCapability);
  if (ready && !supported) return <LegacyFigurePage />;
  return (
    <FigureDraftWorkspace
      scope={libraryFigureScope}
      legacy={(id) => (
        <LegacyFigurePage key={id} initialFigureId={id} embedded />
      )}
    />
  );
}

function LegacyFigurePage({
  initialFigureId = "",
  embedded = false,
}: {
  initialFigureId?: string;
  embedded?: boolean;
}) {
  const { ready } = useConnection();
  const supported =
    gateway.bootstrap?.terminal?.webui?.capabilities?.includes(
      libraryFiguresCapability,
    ) === true;
  const figure = useFigureWorkflow(
    libraryFigureScope,
    initialFigureId,
    ready && supported,
  );
  const {
    selected,
    task,
    current,
    list,
    active,
    capabilities,
    modeCapability,
    resourcesMissing,
  } = figure;
  const asset = useFigureAsset(libraryFigureScope, selected, current);
  const [galleryPattern, setGalleryPattern] = useState<string | null>(null);
  const [paperPicker, setPaperPicker] = useState(false);
  const [zoom, setZoom] = useState(100);
  const board = useRef<HTMLDivElement>(null);
  const description = useRef<HTMLTextAreaElement>(null);
  const editing = !selected || figure.revise;
  const items = list.data?.items || [];
  const canBrowse = ready && !resourcesMissing;
  const canSubmit =
    editing &&
    !!figure.instruction.trim() &&
    !!modeCapability?.available &&
    !resourcesMissing &&
    !active &&
    !figure.busy &&
    (!figure.revise || figure.canRevise);
  const fullScreen = async () => {
    try {
      if (document.fullscreenElement === board.current)
        await document.exitFullscreen();
      else await board.current?.requestFullscreen();
    } catch {
      useApp.getState().showNotice("暂时无法全屏预览。");
    }
  };
  const startNew = () => {
    figure.newFigure();
    setZoom(100);
    requestAnimationFrame(() => description.current?.focus());
  };
  const selectDraft = (id: string) => {
    figure.selectFigure(id);
    setZoom(100);
  };
  const settingsIssue = resourcesMissing
    ? "参考图库暂不可用，请检查本机绘图资源。"
    : modeCapability && !modeCapability.available
      ? modeCapability.reason || "此绘图模式暂不可用。"
      : "";

  return (
    <section
      className={
        embedded
          ? "figure-legacy-embedded"
          : "content-page figure-workspace-page"
      }
    >
      {!embedded && (
        <PageHeading
          title="科研绘图"
          actions={
            <>
              <Button
                disabled={!canBrowse}
                onClick={() => setGalleryPattern("")}
              >
                <Image size={17} />
                浏览图库
              </Button>
              <Button
                variant="primary"
                disabled={figure.busy}
                onClick={startNew}
              >
                <Plus size={17} />
                新建图稿
              </Button>
            </>
          }
        />
      )}
      {ready && !supported && (
        <p className="inline-warning">当前网关版本暂不支持论文库图稿。</p>
      )}
      <div className="figure-workspace-grid">
        <div className="figure-workspace-main">
          <div className="figure-workspace-toolbar">
            <h2>图稿预览</h2>
            {selected && task.data ? (
              <Badge tone={task.data.status === "completed" ? "blue" : ""}>
                {figureStatus[task.data.status] || task.data.status}
              </Badge>
            ) : (
              !selected && <Badge>示例</Badge>
            )}
            <div className="figure-workspace-preview-actions">
              {current && (
                <select
                  aria-label="图稿版本"
                  value={figureVersionId(current)}
                  disabled={figure.revise}
                  onChange={(event) => figure.setVersion(event.target.value)}
                >
                  {task.data?.versions?.map((version, index) => (
                    <option
                      key={figureVersionId(version)}
                      value={figureVersionId(version)}
                    >
                      第 {index + 1} 版
                    </option>
                  ))}
                </select>
              )}
              <select
                aria-label="预览缩放"
                value={zoom}
                onChange={(event) => setZoom(Number(event.target.value))}
              >
                {scale.map((value) => (
                  <option value={value} key={value}>
                    {value}%
                  </option>
                ))}
              </select>
              <IconButton
                icon={Maximize2}
                label="全屏预览图稿"
                disabled={!!selected && !asset.preview.url}
                onClick={() => void fullScreen()}
              />
              <Button
                disabled={!asset.canDownload}
                busy={asset.downloading}
                onClick={asset.download}
              >
                <Download size={16} />
                导出 {asset.format.toUpperCase()}
              </Button>
            </div>
          </div>
          <div className="figure-workspace-board" ref={board}>
            <IconButton
              className="figure-exit-fullscreen"
              icon={Minimize2}
              label="退出全屏预览"
              onClick={() => void fullScreen()}
            />
            <div
              className="figure-workspace-sheet"
              style={{ width: `${Math.max(100, zoom)}%` }}
            >
              {task.isLoading || asset.preview.isLoading ? (
                <Loading label="正在打开图稿" />
              ) : task.error ? (
                <ErrorState
                  error={task.error}
                  retry={() => void task.refetch()}
                />
              ) : asset.preview.error ? (
                <ErrorState error={asset.preview.error} />
              ) : asset.preview.url || !selected ? (
                <img
                  src={
                    asset.preview.url ||
                    "/figure-examples/literature-evidence.svg"
                  }
                  alt={
                    selected ? "生成的科研图稿" : "示例图稿 · 文献证据整合流程"
                  }
                  style={{ width: `${Math.min(100, zoom)}%` }}
                />
              ) : active ? (
                <Loading label={figureStatus[task.data?.status || "queued"]} />
              ) : (
                <Empty icon={FileImage} title="此图稿暂无可预览版本" />
              )}
            </div>
          </div>
          {task.data?.error && <ErrorState error={task.data.error.message} />}
          {current && <FigureBitmapRevision key={figureVersionId(current)} scope={libraryFigureScope} id={selected} version={current}
            parent={task.data?.versions?.find((item) => figureVersionId(item) === current.parent_version_id)}
            current={figureVersionId(current) === task.data?.current_version_id} busy={figure.busy || active}
            caps={capabilities.data} preview={asset.preview.url} onSubmitted={() => figure.setVersion("")} />}
          {current && <FigureEditableExports scope={libraryFigureScope} id={selected} version={current}
            asset={asset} available={capabilities.data?.figureforge?.editable_available} />}
          <section className="figure-workspace-recent" aria-label="最近图稿">
            <h2>最近图稿</h2>
            {list.isLoading && <Loading label="正在读取图稿" />}
            {list.error && (
              <ErrorState
                error={list.error}
                retry={() => void list.refetch()}
              />
            )}
            {!list.error && !list.isLoading && !items.length && (
              <p className="muted">生成后的图稿和版本会保存在这里。</p>
            )}
            {!!items.length && (
              <>
                <div className="figure-workspace-list-head">
                  <span>图稿名称</span>
                  <span>格式 / 版本</span>
                </div>
                {items.map((item) => {
                  const id = figureId(item);
                  const title =
                    item.instruction?.trim().split("\n")[0] || "科研图稿";
                  return (
                    <button
                      key={id}
                      type="button"
                      disabled={figure.busy}
                      className="figure-workspace-row"
                      aria-current={id === selected ? "true" : undefined}
                      onClick={() => selectDraft(id)}
                    >
                      <span className="figure-workspace-thumb">
                        {item.preview_asset_id ? (
                          <PrivateImage
                            path={`${figureListPath(libraryFigureScope)}/${segment(id)}/assets/${segment(item.preview_asset_id)}`}
                            alt=""
                          />
                        ) : (
                          <FileImage size={19} />
                        )}
                      </span>
                      <span
                        className="figure-workspace-row-title"
                        title={title}
                      >
                        {title}
                      </span>
                      <span className="figure-workspace-row-meta">
                        {item.mode === "bitmap" ? "位图" : "SVG"} ·{" "}
                        {item.version_count
                          ? `第 ${item.version_count} 版`
                          : figureStatus[item.status]}
                      </span>
                      <ChevronRight size={15} />
                    </button>
                  );
                })}
              </>
            )}
          </section>
        </div>
        <aside className="figure-workspace-settings" aria-label="绘图设置">
          <h2>{figure.revise ? "修改图稿" : "绘图设置"}</h2>
          <FormField label={figure.revise ? "修改说明" : "图稿说明"}>
            <textarea
              ref={description}
              rows={4}
              maxLength={20000}
              value={
                editing ? figure.instruction : task.data?.instruction || ""
              }
              readOnly={!editing}
              onChange={(event) => figure.setInstruction(event.target.value)}
              placeholder="描述图中需要呈现的流程、关系和用途…"
            />
          </FormField>
          <div className="figure-workspace-parameters">
            <div className="form-field">
              <span>图稿类型</span>
              <CatalogSegments
                label="图稿类型"
                options={modes}
                value={editing ? figure.mode : "bitmap"}
                disabled={!editing}
                onChange={figure.setMode}
              />
            </div>
            <FormField label="画幅">
              <select
                value={
                  editing
                    ? figure.ratio
                    : String(current?.aspect_ratio || "16:9")
                }
                disabled={!editing}
                onChange={(event) => figure.setRatio(event.target.value)}
              >
                {figureRatios.map((ratio) => (
                  <option key={ratio}>{ratio}</option>
                ))}
              </select>
            </FormField>
          </div>
          {editing && figure.mode === "bitmap" && modeCapability?.model && (
            <p className="muted figure-workspace-model">
              图像生成模型 · {modeCapability.model}
            </p>
          )}
          <section className="figure-workspace-sources">
            <h3>研究材料</h3>
            <div className="figure-workspace-source-actions">
              <Button
                disabled={!ready || !supported || !editing}
                onClick={() => setPaperPicker(true)}
              >
                <BookOpen size={16} />
                {editing && figure.sources.length
                  ? `已选 ${figure.sources.length} 篇论文`
                  : "从论文库选取"}
              </Button>
              <Button
                disabled={!canBrowse || !editing}
                onClick={() => setGalleryPattern("")}
              >
                <Image size={16} />
                {editing && figure.references.length
                  ? `已选 ${figure.references.length} 张参考图`
                  : "添加参考图"}
              </Button>
            </div>
            <div className="figure-workspace-references">
              {references.map(({ label, pattern, icon: Icon }, index) => (
                <button
                  key={pattern}
                  type="button"
                  disabled={!canBrowse}
                  onClick={() => setGalleryPattern(pattern)}
                >
                  <span data-tone={index}>
                    <Icon size={35} strokeWidth={1.4} />
                  </span>
                  {label}
                </button>
              ))}
            </div>
          </section>
          {capabilities.error && (
            <ErrorState
              error={capabilities.error}
              retry={() => void capabilities.refetch()}
            />
          )}
          {editing && settingsIssue && (
            <p className="muted figure-workspace-note" role="status">
              {settingsIssue}
            </p>
          )}
          <div className="figure-workspace-submit">
            {active ? (
              <Button busy={figure.busy} onClick={figure.cancel}>
                <Square size={15} />
                取消任务
              </Button>
            ) : editing ? (
              <Button
                variant="primary"
                disabled={!canSubmit}
                busy={figure.busy}
                onClick={figure.submit}
              >
                <WandSparkles size={16} />
                {figure.revise ? "生成新版本" : "开始绘图"}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={!figure.canRevise}
                title={
                  !figure.canRevise && current
                    ? "切换到最新版本后可修改"
                    : undefined
                }
                onClick={() => {
                  figure.beginRevision();
                  requestAnimationFrame(() => description.current?.focus());
                }}
              >
                <RefreshCw size={16} />
                基于此版本修改
              </Button>
            )}
          </div>
        </aside>
      </div>
      {galleryPattern !== null && (
        <FigureGalleryDialog
          pattern={galleryPattern}
          selected={figure.references}
          selectable={editing}
          onSelect={figure.setReferences}
          onClose={() => setGalleryPattern(null)}
        />
      )}
      {paperPicker && (
        <PaperPicker
          selected={figure.sources}
          onSelect={figure.setSources}
          onClose={() => setPaperPicker(false)}
        />
      )}
    </section>
  );
}

function PaperPicker({
  selected,
  onSelect,
  onClose,
}: {
  selected: ObjectValue[];
  onSelect: (items: ObjectValue[]) => void;
  onClose: () => void;
}) {
  const papers = useApi<{ papers: LibraryPaper[] }>("/api/library/papers");
  const [search, setSearch] = useState("");
  const [picks, setPicks] = useState(selected);
  const term = search.trim().toLowerCase();
  const available = papers.data?.papers.filter(
    (paper) =>
      paper.has_pdf &&
      paper.primary_version_id &&
      [paper.title, ...(paper.authors || [])]
        .join(" ")
        .toLowerCase()
        .includes(term),
  );
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="从论文库选取"
      description="最多选择 16 篇有 PDF 原文的论文。"
      wide
    >
      <div className="search-input">
        <Search size={17} />
        <input
          aria-label="搜索可引用论文"
          placeholder="搜索论文题名或作者"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {papers.isLoading && <Loading />}
      {papers.error && (
        <ErrorState error={papers.error} retry={() => void papers.refetch()} />
      )}
      {available && !available.length && (
        <Empty icon={BookOpen} title="没有匹配的 PDF 论文" />
      )}
      <div className="figure-paper-picker">
        {available?.map((paper) => {
          const checked = picks.some(
            (source) =>
              source.paper_id === paper.id &&
              source.version_id === paper.primary_version_id,
          );
          return (
            <label className="checkbox-row" key={paper.id}>
              <input
                type="checkbox"
                checked={checked}
                disabled={!checked && picks.length >= 16}
                onChange={() =>
                  setPicks((items) =>
                    checked
                      ? items.filter((source) => source.paper_id !== paper.id)
                      : [
                          ...items.filter(
                            (source) => source.paper_id !== paper.id,
                          ),
                          {
                            kind: "library_version",
                            paper_id: paper.id,
                            version_id: paper.primary_version_id,
                          },
                        ],
                  )
                }
              />
              <span>{paper.title}</span>
            </label>
          );
        })}
      </div>
      <div className="modal-footer">
        <Button onClick={onClose}>取消</Button>
        <Button
          variant="primary"
          onClick={() => {
            onSelect(picks);
            onClose();
          }}
        >
          使用所选论文 · {picks.length}
        </Button>
      </div>
    </Modal>
  );
}
