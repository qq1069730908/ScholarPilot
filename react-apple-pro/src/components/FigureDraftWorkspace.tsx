import {
  lazy,
  Suspense,
  useDeferredValue,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  ChartNoAxesCombined,
  Check,
  Cpu,
  Download,
  FileImage,
  FileText,
  GitBranch,
  Image,
  Layers,
  LayoutTemplate,
  Maximize2,
  Minimize2,
  Network,
  Plus,
  Search,
  Sparkles,
  Square,
  Upload,
  WandSparkles,
  Workflow,
  X,
} from "lucide-react";
import type { LibraryPaper } from "../contracts/library";
import { gateway } from "../core/gateway";
import { useLocalImageModel } from "../core/browser-store";
import {
  figureBusy,
  figureDetailPath,
  figureTargets,
  useDraftActions,
  type FigureStyle,
  type OutlineFields,
} from "../core/figure-draft";
import {
  figureId,
  figureListPath,
  figureRatios,
  figureStatus,
  figureVersionId,
  useFigureAsset,
  type FigureCapabilities,
  type FigureMode,
} from "../core/figures";
import { useApi, useBlob, useConnection } from "../core/hooks";
import { query, segment, type FigureTask } from "../core/types";
import {
  FigureGalleryDialog,
  type FigureReference,
} from "./FigureGalleryDialog";
import {
  FigureOutline,
  OutlineSnapshot,
  toOutlineFields,
} from "./FigureOutline";
import {
  FigureMicroPreview,
  SpotlightSurface,
  StudioBanner,
} from "./AppleMotion";
import { FigureSketch, SketchInspector } from "./FigureSketch";
import { FigureEditableExports } from "./FigureEditableExports";
import { FigureBitmapRevision } from "./FigureBitmapRevision";
import { PrivateImage } from "./Markdown";
import {
  Badge,
  Button,
  Empty,
  ErrorState,
  FormField,
  IconButton,
  Loading,
  Modal,
} from "./ui";

const FigurePaperSource = lazy(() => import("./FigurePaperSource"));

const steps = ["论文", "提纲", "样式", "成品"] as const;

const targetVisuals: Record<
  string,
  { icon: typeof LayoutTemplate; tags: string; tone: string }
> = {
  overview: { icon: LayoutTemplate, tags: "问题 · 方法 · 贡献", tone: "blue" },
  architecture: { icon: Network, tags: "组件 · 层次 · 连接", tone: "indigo" },
  pipeline: { icon: Workflow, tags: "输入 · 步骤 · 分支", tone: "teal" },
  results: {
    icon: ChartNoAxesCombined,
    tags: "对照 · 指标 · 消融",
    tone: "amber",
  },
  custom: { icon: Sparkles, tags: "章节 · 页码 · 关键词", tone: "slate" },
};

const galleryPatterns = [
  { id: "", label: "全部" },
  { id: "overview", label: "总览" },
  { id: "architecture", label: "架构" },
  { id: "pipeline", label: "流程" },
  { id: "results", label: "实验" },
] as const;

const galleryTiers = [
  { id: "", label: "全部级别" },
  { id: "best", label: "Best" },
  { id: "oral", label: "Oral" },
  { id: "spotlight", label: "Spotlight" },
] as const;

type StudioSpace = "hub" | "gallery";

export function FigureDraftWorkspace({
  scope,
  initialFigureId = "",
  embedded = false,
  legacy,
}: {
  scope: string;
  initialFigureId?: string;
  embedded?: boolean;
  legacy: (id: string) => ReactNode;
}) {
  const { ready, status } = useConnection();
  const [space, setSpace] = useState<StudioSpace>("hub");
  const [selected, setSelected] = useState(initialFigureId);
  const [presetTarget, setPresetTarget] = useState("");
  const [filter, setFilter] = useState<"all" | "completed" | "draft">("all");
  const [search, setSearch] = useState("");
  const [dragging, setDragging] = useState(false);
  const [galleryModal, setGalleryModal] = useState(false);
  const bitmapInput = useRef<HTMLInputElement>(null);
  const quickPdfInput = useRef<HTMLInputElement>(null);
  const deferredSearch = useDeferredValue(search.trim().toLowerCase());

  const base = figureListPath(scope);
  const list = useApi<{ items: FigureTask[] }>(base, undefined, 5000);
  const caps = useApi<FigureCapabilities>(
    `/api/figures/capabilities?session=${segment(scope)}`,
  );
  const task = useApi<FigureTask>(
    selected ? figureDetailPath(scope, selected) : null,
    undefined,
    1250,
  );
  const actions = useDraftActions(scope, (id) => {
    setSelected(id);
    setSpace("hub");
  });

  const showError = ready && (task.error || caps.error || actions.error);
  const entries = ready ? (list.data?.items ?? []) : [];
  const selectedTask = ready ? task.data : undefined;
  const targets = caps.data?.targets ?? figureTargets;
  const canBitmapImport = Boolean(
    caps.data?.figureforge?.editable_available &&
      caps.data.figureforge.bitmap_import,
  );
  const galleryReady = caps.data?.gallery?.ready !== false;

  const filteredEntries = entries.filter((item) => {
    if (filter === "completed" && item.status !== "completed" && !item.version_count)
      return false;
    if (filter === "draft" && (item.status === "completed" || !!item.version_count))
      return false;
    if (deferredSearch) {
      const text = `${item.draft_title ?? ""} ${item.instruction ?? ""}`.toLowerCase();
      if (!text.includes(deferredSearch)) return false;
    }
    return true;
  });

  const startWithTarget = async (targetId = "") => {
    setPresetTarget(targetId);
    await actions.start();
  };

  const startWithPdf = async (file: File) => {
    if (!ready || actions.busy) return;
    const created = await actions.start();
    if (created) await actions.upload(created, file);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setDragging(false);
    if (!ready || actions.busy) return;
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
      void startWithPdf(file);
    } else if (canBitmapImport && /\.(png|jpe?g|webp)$/i.test(file.name)) {
      void actions.importBitmap(file);
    }
  };

  const backToHub = () => {
    setSelected("");
    setPresetTarget("");
    setSpace("hub");
    actions.clearError();
  };

  const hiddenInputs = (
    <>
      {canBitmapImport && (
        <input
          ref={bitmapInput}
          type="file"
          accept=".png,.jpg,.jpeg,.webp"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void actions.importBitmap(file);
          }}
        />
      )}
      {!gateway.bootstrap?.host_compatibility && (
        <input
          ref={quickPdfInput}
          type="file"
          accept=".pdf,application/pdf"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void startWithPdf(file);
          }}
        />
      )}
    </>
  );

  /* Active Draft or Legacy Figure Editor View */
  if (selected && selectedTask) {
    return (
      <section
        className={
          embedded
            ? "figure-draft-embedded"
            : "content-page figure-workspace-page"
        }
      >
        {hiddenInputs}
        {!selectedTask.draft ? (
          <>
            <header className="fig-topbar">
              <button type="button" className="fig-back-pill" onClick={backToHub}>
                <ArrowLeft size={17} />
                工作台
              </button>
              <div className="fig-topbar-actions">
                <Button
                  variant="primary"
                  disabled={!ready}
                  busy={actions.busy}
                  onClick={() => void startWithTarget("")}
                >
                  <Plus size={18} strokeWidth={2} />
                  新建论文图稿
                </Button>
              </div>
            </header>
            {legacy(selected)}
          </>
        ) : caps.data ? (
          <DraftEditor
            key={selected}
            scope={scope}
            task={selectedTask}
            caps={caps.data}
            actions={actions}
            initialTarget={presetTarget}
            onBack={backToHub}
            onNewDraft={() => void startWithTarget("")}
          />
        ) : (
          <Loading label="正在读取工作区" />
        )}
      </section>
    );
  }

  return (
    <section
      className={`${embedded ? "figure-draft-embedded" : "content-page figure-workspace-page"} ${dragging ? "fig-drop-active" : ""}`}
      onDragOver={(event) => {
        if (!embedded && space === "hub" && event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDragging(false);
      }}
      onDrop={handleDrop}
    >
      {hiddenInputs}

      {dragging && (
        <div className="fig-drop-overlay" aria-hidden="true">
          <div className="fig-drop-card">
            <Upload size={28} />
            <strong>松开立即开始</strong>
            <span>支持论文 PDF{canBitmapImport ? " 或 PNG / JPG / WebP 复刻" : ""}</span>
          </div>
        </div>
      )}

      {/* Unified Flush Edge-to-Edge Studio Topbar (Matches 论文库 exactly) */}
      <header className="fig-topbar">
        <nav className="fig-tabs" aria-label="科研绘图导航">
          <button
            type="button"
            aria-current={space === "hub" ? "page" : undefined}
            onClick={() => {
              setSpace("hub");
              actions.clearError();
            }}
          >
            <Layers size={18} strokeWidth={1.75} />
            工作台
          </button>
          <button
            type="button"
            disabled={!ready || !galleryReady}
            aria-current={space === "gallery" ? "page" : undefined}
            onClick={() => {
              if (embedded) setGalleryModal(true);
              else setSpace("gallery");
            }}
          >
            <Image size={18} strokeWidth={1.75} />
            参考图库
            {caps.data?.gallery?.count ? (
              <small>{caps.data.gallery.count}</small>
            ) : null}
          </button>
        </nav>

        <div className="fig-topbar-actions">
          {canBitmapImport && (
            <Button
              variant="secondary"
              disabled={!ready}
              busy={actions.busy}
              onClick={() => bitmapInput.current?.click()}
            >
              <Upload size={17} strokeWidth={1.8} />
              图片复刻
            </Button>
          )}
          <Button
            variant="primary"
            disabled={!ready}
            busy={actions.busy}
            onClick={() => void startWithTarget("")}
          >
            <Plus size={18} strokeWidth={2} />
            新建论文图稿
          </Button>
        </div>
      </header>

      {showError && (
        <ErrorState
          error={showError}
          retry={
            task.error
              ? () => void task.refetch()
              : caps.error
                ? () => void caps.refetch()
                : undefined
          }
        />
      )}
      {ready && (task.isLoading || caps.isLoading) && <Loading label="正在读取" />}

      {/* Space 1: Full-Page Live Top-Conference Reference Gallery */}
      {space === "gallery" && ready && !embedded && (
        <InlineReferenceGallery
          onCreateDraft={() => void startWithTarget("")}
        />
      )}

      {/* Space 2: Apple Studio Hub (Studio Banner + Target Launcher + User's Real Figure Gallery) */}
      {space === "hub" && (
        <div className="fig-hub">
          {!embedded && (
            <StudioBanner
              eyebrow="FIGURE STUDIO · SCIENTIFIC DESIGN"
              title="科研绘图工作台"
              image="/apple-pro/figures-banner.jpg"
              icon={WandSparkles}
              imagePosition="right center"
              stats={[
                { label: "全部图稿", value: entries.length },
                {
                  label: "已完成",
                  value: entries.filter(
                    (item) => item.status === "completed" || !!item.version_count,
                  ).length,
                },
                ...(caps.data?.gallery?.count
                  ? [{ label: "参考样式", value: caps.data.gallery.count }]
                  : []),
              ]}
              actions={
                !gateway.bootstrap?.host_compatibility && ready ? (
                  <Button
                    variant="secondary"
                    icon={Upload}
                    disabled={actions.busy}
                    onClick={() => quickPdfInput.current?.click()}
                  >
                    上传论文 PDF
                  </Button>
                ) : undefined
              }
            />
          )}

          {/* 5-Target Quick Creation Row (Driven directly by API targets) */}
          <section className="fig-targets-section" aria-label="按图型创建">
            <div className="fig-section-bar">
              <h2>从论文创建</h2>
              {!gateway.bootstrap?.host_compatibility && ready && (
                <button
                  type="button"
                  className="fig-upload-pill"
                  disabled={actions.busy}
                  onClick={() => quickPdfInput.current?.click()}
                >
                  <Upload size={16} />
                  上传 PDF 或拖入窗口
                </button>
              )}
            </div>
            <div className="fig-target-grid">
              {targets.map((item, idx) => {
                const meta = targetVisuals[item.id] ?? targetVisuals.custom;
                const Icon = meta.icon;
                return (
                  <SpotlightSurface
                    key={item.id}
                    delay={idx * 0.04}
                    className="fig-target-wrap"
                  >
                    <button
                      type="button"
                      className="fig-target-card"
                      disabled={!ready || actions.busy}
                      onClick={() => void startWithTarget(item.id)}
                    >
                      <div className="fig-target-head">
                        <span className="fig-target-icon" data-tone={meta.tone}>
                          <Icon size={20} strokeWidth={1.75} />
                        </span>
                        <ArrowUpRight size={18} className="fig-card-arrow" />
                      </div>
                      <div className="ap-micro-frame">
                        <FigureMicroPreview targetId={item.id} />
                      </div>
                      <div className="fig-target-text">
                        <strong>{item.label}</strong>
                        <small>{meta.tags}</small>
                      </div>
                    </button>
                  </SpotlightSurface>
                );
              })}
            </div>
          </section>

          {/* User's Real Figures & Drafts Gallery */}
          <section className="fig-library-section" aria-label="我的图稿">
            <div className="fig-section-bar">
              <div className="fig-section-heading-left">
                <h2>我的图稿</h2>
                {entries.length > 0 && (
                  <span className="fig-count">{entries.length}</span>
                )}
              </div>
              {entries.length > 0 && (
                <div className="fig-library-controls">
                  <div className="fig-filter-pills" role="group" aria-label="筛选图稿">
                    {(
                      [
                        ["all", "全部"],
                        ["completed", "已完成"],
                        ["draft", "草稿"],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={filter === key}
                        onClick={() => setFilter(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {entries.length > 3 && (
                    <label className="fig-search-box">
                      <Search size={16} />
                      <input
                        aria-label="搜索图稿"
                        placeholder="搜索图稿"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                      />
                      {search && (
                        <button
                          type="button"
                          aria-label="清除搜索"
                          onClick={() => setSearch("")}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </label>
                  )}
                </div>
              )}
            </div>

            {!ready && (
              <Empty
                icon={FileImage}
                title={
                  status === "auth"
                    ? "连接本机服务后查看图稿"
                    : status === "offline"
                      ? "本地服务未连接，正在重试"
                      : "正在连接本机服务…"
                }
              />
            )}
            {ready && list.isLoading && <Loading label="正在读取图稿" />}
            {ready && list.error && (
              <ErrorState error={list.error} retry={() => void list.refetch()} />
            )}
            {ready && !list.isLoading && !list.error && entries.length === 0 && (
              <Empty
                icon={Sparkles}
                title="还没有科研图稿"
                action={
                  <div className="fig-empty-actions">
                    <Button
                      variant="primary"
                      icon={Plus}
                      onClick={() => void startWithTarget("")}
                    >
                      新建论文图稿
                    </Button>
                    {galleryReady && (
                      <Button
                        variant="secondary"
                        icon={Image}
                        onClick={() => setSpace("gallery")}
                      >
                        浏览参考图库
                      </Button>
                    )}
                  </div>
                }
              />
            )}
            {ready &&
              entries.length > 0 &&
              filteredEntries.length === 0 && (
                <Empty icon={Search} title="没有匹配的图稿" />
              )}

            {filteredEntries.length > 0 && (
              <div className="fig-card-grid">
                {filteredEntries.map((item) => {
                  const id = figureId(item);
                  const title =
                    item.draft_title ||
                    item.instruction?.trim().split("\n")[0] ||
                    "未命名图稿草稿";
                  const isBusy = figureBusy(item.status);
                  const formatTag = item.mode === "bitmap" ? "位图" : "SVG";
                  const statusText = item.version_count
                    ? `第 ${item.version_count} 版`
                    : (figureStatus[item.status] ?? item.status);
                  return (
                    <button
                      key={id}
                      type="button"
                      className="fig-card"
                      disabled={actions.busy}
                      onClick={() => {
                        setPresetTarget("");
                        setSelected(id);
                        actions.clearError();
                      }}
                    >
                      <div
                        className={`fig-card-stage ${item.preview_asset_id ? "has-image" : "is-draft"}`}
                      >
                        {item.preview_asset_id ? (
                          <PrivateImage
                            path={`${figureDetailPath(scope, id)}/assets/${segment(item.preview_asset_id)}`}
                            alt=""
                          />
                        ) : (
                          <div className="fig-card-draft-state">
                            <span className="fig-draft-icon">
                              <GitBranch size={22} strokeWidth={1.6} />
                            </span>
                            <span>{statusText}</span>
                          </div>
                        )}
                        <span className={`fig-card-pill ${isBusy ? "is-busy" : ""}`}>
                          {item.version_count ? formatTag : statusText}
                        </span>
                      </div>
                      <div className="fig-card-body">
                        <strong title={title}>{title}</strong>
                        <div className="fig-card-meta">
                          <span>
                            {formatTag} · {statusText}
                          </span>
                          <ArrowUpRight size={17} className="fig-card-arrow" />
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {ready && galleryModal && (
        <FigureGalleryDialog
          pattern=""
          selected={[]}
          onSelect={() => {}}
          selectable={false}
          onClose={() => setGalleryModal(false)}
        />
      )}
    </section>
  );
}

/* ===== Space 2: Full-Page Live Top-Conference Reference Gallery ===== */
function InlineReferenceGallery({
  onCreateDraft,
}: {
  onCreateDraft: () => void;
}) {
  const [pattern, setPattern] = useState("");
  const [tier, setTier] = useState("");
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState("");
  const [inspect, setInspect] = useState<FigureReference | null>(null);
  const q = useDeferredValue(search.trim());

  const gallery = useApi<{
    items: FigureReference[];
    next_cursor?: string;
    total?: number;
  }>(
    `/api/figures/gallery?${query({
      q: q || undefined,
      pattern: pattern || undefined,
      tier: tier || undefined,
      cursor: cursor || undefined,
      limit: 24,
    })}`,
  );

  const similar = useApi<{ available?: boolean; items?: FigureReference[] }>(
    inspect ? `/api/figures/gallery/${segment(inspect.id)}/similar` : null,
  );

  const items = gallery.data?.items ?? [];

  return (
    <section className="fig-gallery-page" aria-label="顶会参考图库">
      <div className="fig-gallery-toolbar">
        <div className="fig-filter-pills" role="group" aria-label="图型筛选">
          {galleryPatterns.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={pattern === item.id}
              onClick={() => {
                setPattern(item.id);
                setCursor("");
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="fig-library-controls">
          <select
            className="fig-pill-select"
            aria-label="收录级别"
            value={tier}
            onChange={(event) => {
              setTier(event.target.value);
              setCursor("");
            }}
          >
            {galleryTiers.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
          <label className="fig-search-box">
            <Search size={16} />
            <input
              aria-label="搜索参考图库"
              placeholder="搜索论文标题、会议、关键词"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setCursor("");
              }}
            />
            {search && (
              <button
                type="button"
                aria-label="清除图库搜索"
                onClick={() => {
                  setSearch("");
                  setCursor("");
                }}
              >
                <X size={14} />
              </button>
            )}
          </label>
        </div>
      </div>

      {gallery.isLoading && <Loading label="正在加载参考图库" />}
      {gallery.error && (
        <ErrorState error={gallery.error} retry={() => void gallery.refetch()} />
      )}
      {!gallery.isLoading && !gallery.error && items.length === 0 && (
        <Empty icon={Image} title="没有匹配的参考图" />
      )}

      {items.length > 0 && (
        <div className="fig-ref-grid">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="fig-ref-card"
              onClick={() => setInspect(item)}
            >
              <div className="fig-ref-thumb">
                <PrivateImage
                  path={`/api/figures/gallery/${segment(item.id)}/image`}
                  alt={item.title}
                />
              </div>
              <div className="fig-ref-info">
                <strong title={item.title}>{item.title}</strong>
                <span>
                  {[item.venue?.toUpperCase(), item.year, item.tier]
                    .filter(Boolean)
                    .join(" · ") || "参考图"}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      {(cursor || gallery.data?.next_cursor) && (
        <div className="fig-gallery-pager">
          {cursor && (
            <Button variant="secondary" onClick={() => setCursor("")}>
              返回首页
            </Button>
          )}
          {gallery.data?.next_cursor && (
            <Button
              variant="secondary"
              onClick={() => setCursor(gallery.data!.next_cursor!)}
            >
              加载更多
            </Button>
          )}
        </div>
      )}

      {inspect && (
        <Modal
          open
          onOpenChange={(open) => !open && setInspect(null)}
          title={inspect.title}
          wide
        >
          <div className="figure-gallery-inspect">
            <div className="fig-inspect-meta">
              {[inspect.venue?.toUpperCase(), inspect.year, inspect.tier]
                .filter(Boolean)
                .join(" · ")}
              <Button
                variant="primary"
                onClick={() => {
                  setInspect(null);
                  onCreateDraft();
                }}
              >
                <Plus size={16} />
                新建论文图稿
              </Button>
            </div>
            <PrivateImage
              path={`/api/figures/gallery/${segment(inspect.id)}/image`}
              alt={inspect.title}
            />
            {similar.data?.items && similar.data.items.length > 0 && (
              <div className="fig-similar-block">
                <h3>相似样式</h3>
                <div className="fig-similar-grid">
                  {similar.data.items.map((sim) => (
                    <button
                      key={sim.id}
                      type="button"
                      className="figure-gallery-similar"
                      onClick={() => setInspect(sim)}
                    >
                      <PrivateImage
                        path={`/api/figures/gallery/${segment(sim.id)}/image`}
                        alt={sim.title}
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}
    </section>
  );
}

/* ===== Space 4: Focused 4-Step Draft Studio ===== */
function DraftEditor({
  scope,
  task,
  caps,
  actions,
  initialTarget,
  onBack,
  onNewDraft,
}: {
  scope: string;
  task: FigureTask;
  caps: FigureCapabilities;
  actions: ReturnType<typeof useDraftActions>;
  initialTarget: string;
  onBack: () => void;
  onNewDraft: () => void;
}) {
  const draft = task.draft!;
  const base = figureDetailPath(scope, figureId(task));
  const availableStep = draft.style
    ? 3
    : draft.outline
      ? 2
      : draft.extraction
        ? 1
        : 0;
  const [tab, setTab] = useState<number>();
  const step =
    tab === 3 && task.versions?.length
      ? 3
      : Math.min(
          tab ??
            (draft.style && task.versions?.length
              ? 3
              : draft.style
                ? 2
                : availableStep),
          availableStep,
        );
  const busy = figureBusy(task.status);
  const locked = busy || actions.busy;
  const targets = caps.targets ?? figureTargets;
  const [targetEdit, setTarget] = useState(initialTarget);
  const target = targetEdit || draft.target || targets[0]?.id || "overview";
  const [focus, setFocus] = useState(draft.focus ?? "");
  const [outlineEdit, setOutlineEdit] = useState<{
    revision: number;
    modules: OutlineFields[];
  }>();
  const [styleEdit, setStyleEdit] = useState<{
    revision: number;
    style: FigureStyle;
  }>();
  const [preview, setPreview] = useState<"edit" | "saved" | "original">("edit");
  const [selectedPanel, setSelectedPanel] = useState("");
  const [refEdit, setRefEdit] = useState<string[]>();
  const references = refEdit ?? draft.reference_ids ?? [];
  const [ratioEdit, setRatio] = useState("");
  const ratio = ratioEdit || draft.aspect_ratio || "16:9";
  const [gallery, setGallery] = useState(false);
  const [picker, setPicker] = useState(false);
  const [paperPage, setPaperPage] = useState<number>();
  const mode: FigureMode = "bitmap";
  const modeCaps = caps.modes.find((item) => item.id === mode);
  const localImageModel = useLocalImageModel();
  const bitmapAvailable = Boolean(localImageModel || modeCaps?.available);
  const [instruction, setInstruction] = useState("");
  const [version, setVersion] = useState("");
  const [history, setHistory] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [pdfDrag, setPdfDrag] = useState(false);
  const upload = useRef<HTMLInputElement>(null);
  const board = useRef<HTMLDivElement>(null);

  const currentVersion =
    task.versions?.find(
      (item) => figureVersionId(item) === (version || task.current_version_id),
    ) ?? task.versions?.at(-1);
  const asset = useFigureAsset(
    scope,
    figureId(task),
    step === 3 ? currentVersion : undefined,
  );
  const saved = useBlob(
    step === 2 && preview === "saved" && draft.style
      ? `${base}/style-preview.svg?revision=${task.revision}`
      : null,
  );
  const versionIsCurrent =
    figureVersionId(currentVersion) === task.current_version_id;
  const hasVersions = !!task.versions?.length;
  const suggestions = useApi<{ items: FigureReference[] }>(
    step === 2 && draft.outline && !draft.style && caps.gallery?.ready !== false
      ? `${base}/recommendations?limit=16&revision=${task.revision}`
      : null,
  );
  const staleOutline = !!outlineEdit && outlineEdit.revision !== task.revision;
  const staleStyle = !!styleEdit && styleEdit.revision !== task.revision;
  const modules =
    outlineEdit?.modules ??
    (draft.outline ?? draft.extraction?.modules ?? []).map(toOutlineFields);
  const style = styleEdit?.style ?? draft.style;
  const validOutline =
    !!modules.length &&
    modules.every(({ title, content }) => title.trim() && content.trim());
  const validStyle = !!style && style.panels.every(({ label }) => label.trim());

  const updateOutline = (next: OutlineFields[]) =>
    setOutlineEdit((current) => ({
      revision: current?.revision ?? task.revision ?? 0,
      modules: next,
    }));
  const updateStyle = (next: FigureStyle) =>
    setStyleEdit((current) => ({
      revision: current?.revision ?? task.revision ?? 0,
      style: next,
    }));
  const refreshEditors = () => {
    setOutlineEdit(undefined);
    setStyleEdit(undefined);
    setRefEdit(undefined);
    setRatio("");
    setPreview("edit");
  };
  const pickReference = (id: string) => {
    if (references.includes(id))
      setRefEdit(references.filter((value) => value !== id));
    else if (references.length < 10) setRefEdit([...references, id]);
  };
  const generate = async () => {
    const result = await actions.generate(
      task,
      { mode, instruction: instruction.trim() },
      styleEdit?.style,
      () => setStyleEdit(undefined),
    );
    if (result) {
      setStyleEdit(undefined);
      setVersion("");
      setTab(3);
    }
  };
  const shownStyle = preview === "original" ? draft.original_style : style;
  const fullscreen = async () => {
    if (!board.current || !document.fullscreenEnabled) return;
    try {
      if (document.fullscreenElement === board.current)
        await document.exitFullscreen();
      else await board.current.requestFullscreen();
    } catch {
      /* Zoom controls remain available. */
    }
  };

  return (
    <div className="fig-editor-shell">
      {/* Unified Symmetric 3-Zone Liquid-Glass Editor Header */}
      <header className="fig-editor-topbar">
        <div className="fig-editor-topbar-left">
          <button type="button" className="fig-back-pill" onClick={onBack}>
            <ArrowLeft size={17} />
            工作台
          </button>
        </div>

        <nav className="figure-draft-steps" aria-label="论文绘图步骤">
          {steps.map((label, index) => (
            <button
              key={label}
              type="button"
              aria-current={step === index ? "step" : undefined}
              disabled={index > availableStep && !(index === 3 && hasVersions)}
              onClick={() => {
                setTab(index);
                setZoom(100);
              }}
            >
              <span>
                {index < availableStep ? <Check size={13} /> : index + 1}
              </span>
              {label}
            </button>
          ))}
        </nav>

        <div className="fig-topbar-actions">
          {busy ? (
            <Button
              variant="secondary"
              busy={actions.busy}
              onClick={() => void actions.update("cancel", task)}
            >
              <Square size={15} />
              取消任务
            </Button>
          ) : (
            <Button variant="secondary" disabled={locked} onClick={onNewDraft}>
              <Plus size={17} />
              新建
            </Button>
          )}
        </div>
      </header>

      {task.error && <ErrorState error={task.error.message} />}
      {busy && (
        <div className="figure-draft-progress" role="status" aria-live="polite">
          <div className="fig-progress-head">
            <span className="fig-progress-dot" aria-hidden="true" />
            <span className="fig-progress-label">
              {figureStatus[task.status] ?? "正在处理"}
            </span>
            <span className="fig-progress-hint">处理中…</span>
          </div>
          <div
            className="fig-progress-track"
            role="progressbar"
            aria-label={figureStatus[task.status] ?? "正在处理"}
          >
            <span className="fig-progress-bar" />
          </div>
        </div>
      )}

      <div
        className={`figure-workspace-grid figure-draft-grid${step === 2 && style ? " figure-draft-editing-style" : ""}`}
      >
        <div className="figure-workspace-main">
          <div className="figure-workspace-toolbar">
            <h2>{["来源论文", "内容提纲", "样式草图", "成品预览"][step]}</h2>
            {step === 0 && draft.paper && <Badge>{draft.paper.pages} 页</Badge>}
            {step === 1 && draft.outline && !outlineEdit && (
              <Badge tone="blue">已确认</Badge>
            )}
            {step === 2 && style && (
              <div className="figure-workspace-preview-actions">
                <div className="fig-filter-pills" role="group" aria-label="草图视图">
                  {(
                    [
                      ["edit", "编辑"],
                      ["saved", "已保存 SVG"],
                      ...(draft.original_style ? [["original", "原始草图"]] : []),
                    ] as ["edit" | "saved" | "original", string][]
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={preview === val}
                      onClick={() => setPreview(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <IconButton
                  icon={Maximize2}
                  label="全屏预览图稿"
                  onClick={() => void fullscreen()}
                />
              </div>
            )}
            {step === 3 && currentVersion && (
              <div className="figure-workspace-preview-actions">
                <div className="fig-preview-dock">
                  <select
                    aria-label="图稿版本"
                    value={figureVersionId(currentVersion)}
                    onChange={(event) => setVersion(event.target.value)}
                  >
                    {task.versions?.map((item, index) => (
                      <option
                        key={figureVersionId(item)}
                        value={figureVersionId(item)}
                      >
                        第 {index + 1} 版
                      </option>
                    ))}
                  </select>
                  <span className="fig-dock-sep" aria-hidden="true" />
                  <select
                    value={zoom}
                    aria-label="预览缩放"
                    onChange={(event) => setZoom(Number(event.target.value))}
                  >
                    {[75, 100, 125, 150].map((item) => (
                      <option key={item} value={item}>
                        {item}%
                      </option>
                    ))}
                  </select>
                  <span className="fig-dock-sep" aria-hidden="true" />
                  <IconButton
                    icon={Maximize2}
                    label="全屏预览图稿"
                    onClick={() => void fullscreen()}
                  />
                </div>
                <Button
                  variant="primary"
                  busy={asset.downloading}
                  disabled={!asset.canDownload}
                  onClick={asset.download}
                >
                  <Download size={17} />
                  导出 {asset.format.toUpperCase()}
                </Button>
              </div>
            )}
          </div>

          {step === 0 && (
            <div
              className={`figure-source-stage ${pdfDrag ? "is-dragging" : ""}`}
              onDragOver={(event) => {
                if (
                  !draft.paper &&
                  !gateway.bootstrap?.host_compatibility &&
                  event.dataTransfer.types.includes("Files")
                ) {
                  event.preventDefault();
                  setPdfDrag(true);
                }
              }}
              onDragLeave={() => setPdfDrag(false)}
              onDrop={(event) => {
                event.preventDefault();
                setPdfDrag(false);
                if (draft.paper || locked) return;
                const file = event.dataTransfer.files?.[0];
                if (file) void actions.upload(task, file);
              }}
            >
              <span className="figure-source-icon-ring">
                <FileText size={30} strokeWidth={1.6} />
              </span>
              <h3>{draft.paper?.name ?? "拖入论文 PDF 或从论文库选取"}</h3>
              {draft.paper ? (
                <Button variant="secondary" onClick={() => setPaperPage(1)}>
                  <BookOpen size={17} />
                  查看 PDF 原文
                </Button>
              ) : (
                <div className="fig-empty-actions">
                  {!gateway.bootstrap?.host_compatibility && (
                    <Button
                      variant="primary"
                      disabled={locked}
                      onClick={() => upload.current?.click()}
                    >
                      <Upload size={17} />
                      上传 PDF
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    disabled={locked}
                    onClick={() => setPicker(true)}
                  >
                    <BookOpen size={17} />
                    从论文库选取
                  </Button>
                </div>
              )}
            </div>
          )}

          {step === 1 && draft.extraction && (
            <FigureOutline
              key={draft.extraction.modules[0]?.id ?? draft.target}
              extraction={draft.extraction}
              modules={modules}
              kinds={
                targets.find((item) => item.id === draft.target)
                  ?.module_kinds ?? ["custom"]
              }
              disabled={locked}
              onChange={updateOutline}
              onPage={setPaperPage}
            />
          )}

          {step === 2 &&
            (style ? (
              <div
                className="figure-workspace-board figure-draft-board"
                ref={board}
              >
                <IconButton
                  className="figure-exit-fullscreen"
                  icon={Minimize2}
                  label="退出全屏预览"
                  onClick={() => void fullscreen()}
                />
                <div className="figure-workspace-sheet">
                  {preview === "saved" ? (
                    saved.error ? (
                      <ErrorState
                        error={saved.error}
                        retry={() => void saved.refetch()}
                      />
                    ) : saved.url ? (
                      <img src={saved.url} alt="已保存的服务端 SVG 草图" />
                    ) : (
                      <Loading label="正在读取 SVG" />
                    )
                  ) : (
                    shownStyle && (
                      <FigureSketch
                        style={shownStyle}
                        selected={selectedPanel}
                        onSelect={setSelectedPanel}
                        disabled={locked}
                        onChange={preview === "edit" ? updateStyle : undefined}
                      />
                    )
                  )}
                </div>
              </div>
            ) : (
              <section className="figure-draft-recommendations">
                <div className="figure-draft-actions">
                  <h3>推荐参考样式</h3>
                  <Button
                    variant="secondary"
                    onClick={() => setGallery(true)}
                    disabled={locked || caps.gallery?.ready === false}
                  >
                    <Image size={17} />
                    搜索图库
                  </Button>
                </div>
                {suggestions.isLoading && <Loading label="正在检索参考图" />}
                {suggestions.error && (
                  <ErrorState
                    error={suggestions.error}
                    retry={() => void suggestions.refetch()}
                  />
                )}
                <div className="figure-draft-reference-grid">
                  {suggestions.data?.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={references.includes(item.id)}
                      disabled={
                        locked ||
                        (references.length >= 10 &&
                          !references.includes(item.id))
                      }
                      onClick={() => pickReference(item.id)}
                    >
                      <PrivateImage
                        path={`/api/figures/gallery/${segment(item.id)}/image`}
                        alt=""
                      />
                      <span>{item.title}</span>
                      <small>
                        {[
                          item.venue?.toUpperCase(),
                          item.year,
                          item.score?.toFixed(2),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </button>
                  ))}
                </div>
              </section>
            ))}

          {step === 3 && (
            <div
              className="figure-workspace-board figure-draft-board"
              ref={board}
            >
              <IconButton
                className="figure-exit-fullscreen"
                icon={Minimize2}
                label="退出全屏预览"
                onClick={() => void fullscreen()}
              />
              <div
                className="figure-workspace-sheet"
                style={{ width: zoom > 100 ? `${zoom}%` : undefined }}
              >
                {asset.preview.error ? (
                  <ErrorState error={asset.preview.error} />
                ) : asset.preview.url ? (
                  <img
                    src={asset.preview.url}
                    alt="生成的科研图稿"
                    style={{ width: zoom < 100 ? `${zoom}%` : undefined }}
                  />
                ) : busy || asset.preview.isLoading ? (
                  <div className="figure-sheet-progress" role="status" aria-live="polite">
                    <div className="fig-progress-head">
                      <span className="fig-progress-dot" aria-hidden="true" />
                      <span className="fig-progress-label">正在生成图稿</span>
                    </div>
                    <div className="fig-progress-track" role="progressbar" aria-label="正在生成图稿">
                      <span className="fig-progress-bar" />
                    </div>
                  </div>
                ) : (
                  <Empty icon={FileImage} title="暂无成品" />
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right Inspector Stack */}
        <aside className="fig-inspector-stack" aria-label="绘图设置">
          <div className="figure-workspace-settings figure-draft-settings fig-inspector-card">
          {step === 0 && (
            <>
              <h2>目标图型</h2>
              <input
                type="file"
                ref={upload}
                accept=".pdf,application/pdf"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void actions.upload(task, file);
                }}
              />
              <div className="fig-inspector-targets" role="radiogroup" aria-label="目标图型">
                {targets.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={target === item.id}
                    disabled={locked}
                    onClick={() => setTarget(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
              <FormField
                label={target === "custom" ? "提取重点" : "提取重点（可选）"}
              >
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={focus}
                  disabled={locked}
                  placeholder="章节、页码或关键词"
                  onChange={(event) => setFocus(event.target.value)}
                />
              </FormField>
              <p className="muted">所选论文内容将由当前全局模型提取。</p>
              {caps.paper_extraction?.available === false && (
                <p className="inline-warning">
                  {caps.paper_extraction.reason ?? "论文提取模型暂不可用。"}
                </p>
              )}
              <div className="figure-draft-actions figure-inspector-footer">
                <Button
                  variant="primary"
                  disabled={
                    locked ||
                    !draft.paper ||
                    !caps.paper_extraction?.available ||
                    (target === "custom" && !focus.trim())
                  }
                  onClick={async () => {
                    if (
                      await actions.update("extract_outline", task, {
                        target,
                        focus: focus.trim(),
                      })
                    ) {
                      refreshEditors();
                      setTab(undefined);
                    }
                  }}
                >
                  <WandSparkles size={17} />
                  {draft.extraction ? "重新提取提纲" : "提取论文提纲"}
                </Button>
              </div>
            </>
          )}

          {step === 1 && (
            <>
              <h2>提纲信息</h2>
              {draft.extraction?.title && (
                <p className="figure-draft-paper-title">
                  {draft.extraction.title}
                </p>
              )}
              {draft.extraction?.coverage && (
                <p className="muted">
                  {draft.extraction.coverage.channel === "document"
                    ? `模型读取完整 PDF · 共 ${draft.extraction.coverage.total_pages} 页`
                    : `已读 ${draft.extraction.coverage.pages.length} 页文字 · ${draft.extraction.coverage.visual_pages.length} 页图像 / 共 ${draft.extraction.coverage.total_pages} 页`}
                </p>
              )}
              {draft.extraction?.abstract && (
                <details className="figure-draft-fold">
                  <summary>摘要要点</summary>
                  <p>{draft.extraction.abstract}</p>
                </details>
              )}
              {draft.extraction?.figure_prompt && (
                <details className="figure-draft-fold">
                  <summary>出图提示词</summary>
                  <p>{draft.extraction.figure_prompt}</p>
                </details>
              )}
              {staleOutline && (
                <p className="inline-warning">
                  草稿已更新。{" "}
                  <button
                    className="text-link"
                    onClick={() => setOutlineEdit(undefined)}
                  >
                    载入最新
                  </button>
                </p>
              )}
              <div className="figure-draft-actions figure-inspector-footer">
                {draft.outline && !outlineEdit ? (
                  <Button variant="primary" onClick={() => setTab(2)}>
                    下一步 · 样式
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    disabled={locked || !validOutline || staleOutline}
                    onClick={async () => {
                      if (
                        await actions.update("confirm_outline", task, {
                          modules,
                        })
                      ) {
                        refreshEditors();
                        setTab(2);
                      }
                    }}
                  >
                    <Check size={17} />
                    确认提纲
                  </Button>
                )}
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <h2>{style ? "草图调整" : "样式参考"}</h2>
              <div className="figure-draft-actions">
                <Button
                  variant="secondary"
                  disabled={locked || caps.gallery?.ready === false}
                  onClick={() => setGallery(true)}
                >
                  <Image size={17} />
                  参考图 · {references.length}
                </Button>
              </div>
              {!!references.length && (
                <div className="figure-draft-selected-refs">
                  {references.map((id) => (
                    <button
                      key={id}
                      type="button"
                      aria-label={`移除参考图 ${id}`}
                      disabled={locked}
                      onClick={() => pickReference(id)}
                    >
                      <PrivateImage
                        path={`/api/figures/gallery/${segment(id)}/image`}
                        alt=""
                      />
                      <span aria-hidden>×</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="fig-ratio-field">
                <span>画幅比例</span>
                <div className="fig-ratio-pills" role="radiogroup" aria-label="画幅比例">
                  {figureRatios.map((item) => (
                    <button
                      key={item}
                      type="button"
                      role="radio"
                      aria-checked={ratio === item}
                      disabled={locked}
                      onClick={() => setRatio(item)}
                    >
                      {item}
                    </button>
                  ))}
                </div>
              </div>
              {caps.style_analysis?.available === false && (
                <p className="inline-warning">
                  {caps.style_analysis.reason ?? "参考图分析暂不可用。"}
                </p>
              )}
              <div className="figure-draft-actions">
                <Button
                  variant={style ? "secondary" : "primary"}
                  disabled={
                    locked ||
                    !!outlineEdit ||
                    !references.length ||
                    !caps.style_analysis?.available ||
                    caps.gallery?.ready === false
                  }
                  onClick={async () => {
                    if (
                      await actions.update("analyze_style", task, {
                        reference_ids: references,
                        aspect_ratio: ratio,
                      })
                    ) {
                      setStyleEdit(undefined);
                      setRefEdit(undefined);
                      setRatio("");
                      setPreview("edit");
                    }
                  }}
                >
                  {style ? "重新分析样式" : "分析样式"}
                </Button>
              </div>
              {style && (
                <>
                  {style.description && (
                    <details className="figure-draft-fold">
                      <summary>样式说明</summary>
                      <p>{style.description}</p>
                    </details>
                  )}
                  <SketchInspector
                    style={style}
                    selected={selectedPanel}
                    onSelect={setSelectedPanel}
                    disabled={locked || preview !== "edit"}
                    onChange={updateStyle}
                  />
                  {staleStyle && (
                    <p className="inline-warning">
                      草稿已更新。{" "}
                      <button
                        className="text-link"
                        onClick={() => setStyleEdit(undefined)}
                      >
                        载入最新
                      </button>
                    </p>
                  )}
                  <div className="figure-draft-actions figure-inspector-footer">
                    <Button
                      variant="secondary"
                      disabled={
                        !styleEdit || locked || staleStyle || !validStyle
                      }
                      onClick={async () => {
                        if (
                          await actions.update("save_style", task, { style })
                        ) {
                          setStyleEdit(undefined);
                          setPreview("saved");
                        }
                      }}
                    >
                      保存草图
                    </Button>
                    <Button
                      variant="primary"
                      disabled={!!outlineEdit}
                      onClick={() => setTab(3)}
                    >
                      下一步 · 生成
                    </Button>
                  </div>
                </>
              )}
            </>
          )}

          {step === 3 && (
            <>
              <div className="fig-inspector-head">
                <h2>输出设置</h2>
                <button
                  type="button"
                  className="fig-model-pill fig-model-pill-btn"
                  title="点击前往位图生成模型配置（支持自定义浏览器本地生图模型）"
                  onClick={() => {
                    location.hash = "#/settings?section=research";
                  }}
                >
                  <Cpu size={14} aria-hidden="true" />
                  <span>
                    {localImageModel
                      ? `${localImageModel.model}（本机）`
                      : modeCaps?.model || "配置生图模型"}
                  </span>
                </button>
              </div>
              <div className="fig-mode-switch" role="radiogroup" aria-label="输出格式">
                <button
                  type="button"
                  role="radio"
                  aria-checked
                  disabled={locked}
                >
                  高清位图
                </button>
              </div>
              <FormField label="补充要求（可选）">
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={instruction}
                  disabled={locked}
                  placeholder="补充版式、标注或配色调整说明…"
                  onChange={(event) => setInstruction(event.target.value)}
                />
              </FormField>
              {!bitmapAvailable && (
                <p className="inline-warning">
                  {modeCaps?.reason ??
                    modeCaps?.unavailable_reason ??
                    "所选模式暂不可用。"}
                </p>
              )}
              <div className="figure-draft-actions figure-inspector-footer fig-footer-split">
                <Button
                  variant="primary"
                  disabled={
                    locked ||
                    !bitmapAvailable ||
                    !validStyle ||
                    !!outlineEdit ||
                    staleStyle ||
                    !!refEdit ||
                    !!ratioEdit
                  }
                  onClick={() => void generate()}
                >
                  <WandSparkles size={17} />
                  {hasVersions ? "生成新版本" : "生成图稿"}
                </Button>
                {currentVersion?.outline && (
                  <Button variant="secondary" onClick={() => setHistory(true)}>
                    本版依据
                  </Button>
                )}
              </div>
              {currentVersion && !versionIsCurrent && (
                <p className="muted">当前正在查看历史版本</p>
              )}
            </>
          )}
          </div>

          {step === 3 && currentVersion && (
            <>
              <FigureBitmapRevision
                key={figureVersionId(currentVersion)}
                scope={scope}
                id={figureId(task)}
                version={currentVersion}
                parent={task.versions?.find(
                  (item) =>
                    figureVersionId(item) === currentVersion.parent_version_id,
                )}
                current={versionIsCurrent}
                busy={locked}
                caps={caps}
                preview={asset.preview.url}
                onSubmitted={() => setVersion("")}
              />
              <FigureEditableExports
                scope={scope}
                id={figureId(task)}
                version={currentVersion}
                asset={asset}
                available={caps.figureforge?.editable_available}
              />
            </>
          )}
        </aside>
      </div>

      {gallery && (
        <FigureGalleryDialog
          pattern=""
          selected={references}
          onSelect={(ids) => setRefEdit(ids)}
          onClose={() => setGallery(false)}
        />
      )}
      {picker && (
        <DraftPaperPicker
          busy={actions.busy}
          onClose={() => setPicker(false)}
          onSelect={async (paper) => {
            if (
              await actions.update("select_paper", task, {
                paper_id: paper.id,
                version_id: paper.primary_version_id,
              })
            )
              setPicker(false);
          }}
        />
      )}
      {history && currentVersion?.outline && (
        <Modal
          open
          onOpenChange={(open) => !open && setHistory(false)}
          title="本版提纲与草图"
          wide
        >
          <OutlineSnapshot
            modules={currentVersion.outline}
            onPage={(page) => {
              setHistory(false);
              setPaperPage(page);
            }}
          />
          {currentVersion.extraction && (
            <details className="figure-draft-fold">
              <summary>原始提取</summary>
              <OutlineSnapshot
                modules={currentVersion.extraction.modules}
                onPage={(page) => {
                  setHistory(false);
                  setPaperPage(page);
                }}
              />
            </details>
          )}
          {currentVersion.style && (
            <div className="figure-history-sketch">
              <FigureSketch
                style={currentVersion.style}
                selected=""
                onSelect={() => {}}
              />
            </div>
          )}
        </Modal>
      )}
      {paperPage && draft.paper && (
        <Suspense fallback={<Loading label="正在打开原文" />}>
          <FigurePaperSource
            path={`${base}/paper.pdf`}
            name={draft.paper.name}
            page={paperPage}
            close={() => setPaperPage(undefined)}
          />
        </Suspense>
      )}
    </div>
  );
}

function DraftPaperPicker({
  busy,
  onSelect,
  onClose,
}: {
  busy: boolean;
  onSelect: (paper: LibraryPaper) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const papers = useApi<{ papers: LibraryPaper[] }>("/api/library/papers");
  const term = search.trim().toLowerCase();
  const items = papers.data?.papers.filter(
    (paper) =>
      paper.has_pdf &&
      paper.primary_version_id &&
      [paper.title, ...(paper.authors ?? [])]
        .join(" ")
        .toLowerCase()
        .includes(term),
  );
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title="从论文库选取"
      wide
    >
      <FormField label="搜索论文">
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </FormField>
      {papers.isLoading && <Loading label="正在读取" />}
      {papers.error && (
        <ErrorState error={papers.error} retry={() => void papers.refetch()} />
      )}
      {items?.length === 0 && (
        <Empty icon={BookOpen} title="没有匹配的 PDF 论文" />
      )}
      <div className="figure-draft-paper-list">
        {items?.map((paper) => (
          <button
            key={paper.id}
            disabled={busy}
            onClick={() => onSelect(paper)}
          >
            <FileText size={18} />
            <span>{paper.title}</span>
            <small>{paper.year}</small>
          </button>
        ))}
      </div>
    </Modal>
  );
}
