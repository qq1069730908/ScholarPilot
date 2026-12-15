import { useCallback, useEffect, useRef, useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  Archive,
  BookOpen,
  BookOpenText,
  Check,
  ChevronDown,
  Clock3,
  FilePlus2,
  FolderOpen,
  LibraryBig,
  MoreHorizontal,
  NotebookText,
  Plus,
  Search,
  Sparkles,
  Star,
  Tags,
  Upload,
  X,
} from "lucide-react";
import type {
  LibraryHome,
  LibraryPaper,
  LibraryPaperDetail,
} from "../contracts/library";
import { gateway } from "../core/gateway";
import { useAction, useApi, useConnection } from "../core/hooks";
import { useApp, type Panel } from "../core/state";
import { object, query, rows, segment, type ObjectValue } from "../core/types";
import {
  Badge,
  Button,
  Dropdown,
  Empty,
  ErrorState,
  FormField,
  IconButton,
  Loading,
  Modal,
} from "../components/ui";
import { PrivateImage, thumbnailPath } from "../components/Markdown";
import { PaperWikiLinks } from "../components/WikiEvidence";
import { hashParams, useHash, useWikiCapability, wikiApi, wikiGraphHref, wikiHref, wikiSourceHref, type WikiLibraryIndex } from "../core/wiki";
import { FileText, Network } from "lucide-react";
import { LibraryKnowledge } from "./WikiPage";

const shelfFilters = [
  { value: "all", label: "全部论文", icon: LibraryBig, count: "total" },
  { value: "recent", label: "最近阅读", icon: Clock3, count: "recent_count" },
  { value: "starred", label: "我的收藏", icon: Star, count: "starred_count" },
  { value: "unread", label: "尚未阅读", icon: BookOpenText },
  { value: "withdrawn", label: "已移出的论文", icon: Archive },
] as const;

type PaperCitation = { versionId: string | null; page: string | null };

export function LibraryPage() {
  const hash = useHash();
  const params = hashParams(hash);
  const tab = params.get("tab") || "";
  const knowledge = hash.split("?")[0] === "#/wiki" ||
    ["knowledge", "drafts", "organize", "sources", "graph"].includes(tab);
  if (knowledge) {
    const activeTab =
      tab === "sources" || tab === "graph" ? tab : "knowledge";
    const isArchived = params.get("status") === "archived";
    const isSubFlow = tab === "organize" || tab === "drafts";
    return (
      <section className="content-page library-page wiki-page">
        <header className="wiki-topbar">
          <LibraryTabs active={activeTab} />
          <div className="wiki-topbar-actions">
            {isSubFlow ? (
              <a className="button button-secondary" href={wikiHref()}>
                返回总览
              </a>
            ) : activeTab === "knowledge" && !isArchived ? (
              <a
                className="button button-primary"
                href={wikiHref({ tab: "organize" })}
              >
                <Plus size={18} strokeWidth={2} />
                整理材料
              </a>
            ) : null}
          </div>
        </header>
        <LibraryKnowledge />
      </section>
    );
  }
  const paper = params.get("paper");
  const citation: PaperCitation | null = params.has("pdf") || params.has("page")
    ? { versionId: params.get("pdf"), page: params.get("page") }
    : null;
  return (
    <PaperCollection
      key={JSON.stringify([paper, citation])}
      initialPaper={paper}
      citation={citation}
    />
  );
}

function LibraryTabs({ active = "papers" }: { active?: "papers" | "knowledge" | "sources" | "graph" }) {
  const { capabilities } = useWikiCapability(true);
  return (
    <nav className="wiki-tabs" aria-label="论文库导航">
      <a href="#/library" aria-current={active === "papers" ? "page" : undefined}>
        <LibraryBig size={18} strokeWidth={1.75} /> 论文
      </a>
      <a href={wikiHref()} aria-current={active === "knowledge" ? "page" : undefined}>
        <NotebookText size={18} strokeWidth={1.75} /> 知识页
      </a>
      {capabilities.data?.source_directory && <a href={wikiSourceHref()} aria-current={active === "sources" ? "page" : undefined}><FileText size={18} strokeWidth={1.75} /> 来源</a>}
      {capabilities.data?.workspace_graph && <a href={wikiGraphHref()} aria-current={active === "graph" ? "page" : undefined}><Network size={18} strokeWidth={1.75} /> 关系图</a>}
    </nav>
  );
}

function PaperCollection({
  initialPaper,
  citation,
}: {
  initialPaper: string | null;
  citation: PaperCitation | null;
}) {
  const home = useApi<LibraryHome>("/api/library/state");
  const [search, setSearch] = useState("");
  const [direction, setDirection] = useState("");
  const [filter, setFilter] =
    useState<(typeof shelfFilters)[number]["value"]>("all");
  const wiki = useWikiCapability(true);
  const supportsWithdrawal = wiki.capabilities.data?.paper_withdrawal === true;
  const showingWithdrawn = supportsWithdrawal && filter === "withdrawn";
  const papers = useApi<LibraryPaper[]>(
    `/api/library/papers?${query({ q: search || undefined, direction_id: direction || undefined, withdrawn: showingWithdrawn ? "true" : undefined })}`,
    (value) =>
      rows(object(value).papers).filter(
        (row) => typeof row.id === "string",
      ) as unknown as LibraryPaper[],
  );
  const { ready } = useConnection();
  const autoIndex = wiki.capabilities.data?.library_auto_index === true;
  const wikiIndex = useApi<WikiLibraryIndex>(autoIndex ? wikiApi("library-index") : null, undefined, 4000);
  const knowledgeStatus = new Map<string, string>();
  const labels = { ready: "知识已整理", failed: "整理待重试", queued: "等待整理", processing: "正在整理" };
  for (const status of ["ready", "failed", "queued", "processing"] as const)
    for (const row of wikiIndex.data?.papers ?? [])
      if (row.status === status) knowledgeStatus.set(row.paper_id, labels[status]);
  const action = useAction();
  const changeWithdrawal = (paper: LibraryPaper) => action.run(
    () => gateway.mutate("library.mutate", {
      action: paper.withdrawn ? "restore_paper" : "withdraw_paper",
      paper_id: paper.id,
    }),
    paper.withdrawn ? "论文已恢复，知识页将在后台重新核对。" : "论文已移出，可在「已移出的论文」中恢复。",
  );
  const state = useApp();
  const fileRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [importing, setImporting] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(citation ? null : initialPaper);
  const [citationError, setCitationError] = useState("");
  const [metadata, setMetadata] = useState<LibraryPaperDetail | null>(null);
  const detail = useApi<LibraryPaperDetail>(
    detailId ? `/api/library/papers/${segment(detailId)}` : null,
  );
  const hasCitation = citation !== null;
  const requestedVersion = citation?.versionId;
  const requestedPage = citation?.page && /^\d+$/.test(citation.page)
    ? Number(citation.page)
    : NaN;
  const validPage = Number.isSafeInteger(requestedPage) && requestedPage > 0;
  const citationDetail = useApi<LibraryPaperDetail>(
    initialPaper && requestedVersion && validPage
      ? `/api/library/papers/${segment(initialPaper)}`
      : null,
  );
  const citedPaper = citationDetail.data;
  const citedTitle = citedPaper?.title;
  const versionId = citedPaper?.id === initialPaper
    ? citedPaper?.versions?.find((version) => version.id === requestedVersion && version.available)?.id
    : undefined;
  const showCitationError = useCallback((message: string) => {
    setCitationError(message);
    setDetailId(initialPaper);
  }, [initialPaper]);
  useEffect(() => {
    if (hasCitation) useApp.getState().setPanel(null);
  }, [hasCitation]);
  useEffect(() => {
    if (!hasCitation) return;
    if (!initialPaper) {
      showCitationError("原文链接缺少论文标识。");
      return;
    }
    if (!requestedVersion || citationDetail.isError) {
      showCitationError("引用的原文版本不可用。");
      return;
    }
    if (!validPage) {
      showCitationError("引用的 PDF 页码无效。");
      return;
    }
    if (!ready || !citationDetail.isSuccess) return;
    if (!versionId) {
      showCitationError("引用的原文版本不可用。");
      return;
    }
    const panel: Panel = {
      kind: "paper",
      title: citedTitle || "论文原文",
      paperId: initialPaper,
      versionId,
      page: requestedPage,
      onCitationError: (reason) => {
        if (useApp.getState().panel !== panel) return;
        useApp.getState().setPanel(null);
        showCitationError(reason === "invalid-page"
          ? "引用的 PDF 页码超出该版本的范围。"
          : "引用的原文版本不可用。");
      },
    };
    setDetailId(null);
    useApp.getState().setPanel(panel);
    return () => {
      if (useApp.getState().panel === panel) useApp.getState().setPanel(null);
    };
  }, [
    hasCitation, initialPaper, requestedVersion, requestedPage, validPage, ready,
    citationDetail.isError, citationDetail.isSuccess, versionId, citedTitle, showCitationError,
  ]);
  const [arxiv, setArxiv] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [classification, setClassification] = useState(false);
  const filtered = (papers.data || []).filter((paper) =>
    filter === "starred"
      ? paper.starred
      : filter === "recent"
        ? !!paper.last_read_at
        : filter === "unread"
          ? paper.reading_status === "unread"
          : true,
  );
  const upload = async (files: File[]) => {
    if (!ready) {
      state.showNotice("请先连接本机服务。");
      return;
    }
    if (importing) {
      state.showNotice("正在导入论文，请稍后再添加。");
      return;
    }
    setImporting(true);
    let added = 0,
      duplicate = 0;
    const errors: string[] = [];
    for (const file of files) {
      try {
        const result = await gateway.uploadPaper(file);
        if (result.duplicate === true || result.status === "duplicate")
          duplicate++;
        else added++;
      } catch (error) {
        errors.push(
          `${file.name}：${error instanceof Error ? error.message : "导入失败"}`,
        );
      }
    }
    state.showNotice(
      [
        added ? `已处理 ${added} 篇论文` : "",
        duplicate ? `${duplicate} 篇内容重复` : "",
        ...errors,
      ]
        .filter(Boolean)
        .join("；") || "没有可导入的文件",
    );
    await Promise.all([home.refetch(), papers.refetch()]);
    setImporting(false);
  };
  const openPaper = async (paper: LibraryPaper) => {
    if (!paper.has_pdf || !paper.primary_version_id) {
      setDetailId(paper.id);
      return;
    }
    state.setPanel({
      kind: "paper",
      title: paper.title,
      paperId: paper.id,
      versionId: paper.primary_version_id,
      page: paper.progress?.page || 1,
    });
  };
  const shelves = home.data?.shelves ?? [];
  const selectedDirection = shelves.find((shelf) => shelf.id === direction);
  return (
    <section
      className={`content-page library-page wiki-page ${dragging ? "drop-active" : ""}`}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDragging(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        void upload(Array.from(event.dataTransfer.files));
      }}
    >
      <header className="wiki-topbar">
        {wiki.available ? <LibraryTabs /> : <span />}
        <div className="wiki-topbar-actions">
          <Dropdown
            trigger={
              <Button variant="secondary">
                <Plus size={18} />
                添加论文
                <ChevronDown size={15} />
              </Button>
            }
            items={[
              {
                label: "上传 PDF",
                icon: Upload,
                disabled: !ready || importing,
                onSelect: () => fileRef.current?.click(),
              },
              {
                label: "从 arXiv 收藏",
                icon: FilePlus2,
                disabled: !ready,
                onSelect: () => setArxiv(""),
              },
              {
                label: "导入本机文件夹",
                icon: FolderOpen,
                disabled: !ready,
                onSelect: () => setFolder(""),
              },
            ]}
          />
          <Button
            variant="primary"
            busy={importing}
            disabled={!ready}
            onClick={() => fileRef.current?.click()}
          >
            <Upload size={17} />
            上传 PDF
          </Button>
        </div>
      </header>
      {citationDetail.isLoading && <Loading label="正在核对引用的原文版本" />}
      {!initialPaper && citationError && <p role="alert">{citationError}</p>}
      <div className="list-toolbar">
        <div className="search-input">
          <Search size={18} />
          <input
            aria-label="搜索论文"
            placeholder="搜索题名、作者、关键词…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {search && (
            <IconButton
              icon={X}
              label="清空搜索"
              onClick={() => setSearch("")}
            />
          )}
        </div>
        <div className="library-toolbar-actions">
          <span className="result-count">{filtered.length} 篇</span>
          <div className="segmented-control" role="group" aria-label="我的书架">
            {shelfFilters.map((item) => {
              if (item.value === "withdrawn" && !supportsWithdrawal) return null;
              const count =
                "count" in item ? home.data?.[item.count] : undefined;
              const Icon = item.icon;
              return (
                <button
                  type="button"
                  className="icon-button"
                  key={item.value}
                  aria-label={item.label}
                  aria-pressed={filter === item.value && !direction}
                  title={
                    count === undefined
                      ? item.label
                      : item.label + " · " + count + " 篇"
                  }
                  onClick={() => {
                    setFilter(item.value);
                    setDirection("");
                  }}
                >
                  <Icon size={17} strokeWidth={1.7} aria-hidden />
                </button>
              );
            })}
          </div>
          <Menu.Root modal={false}>
            <Menu.Trigger asChild>
              <button
                type="button"
                className="icon-button library-direction-trigger"
                aria-label="研究方向"
                aria-description={selectedDirection?.name}
                data-active={!!direction}
                title={
                  selectedDirection
                    ? "研究方向 · " + selectedDirection.name
                    : "研究方向"
                }
              >
                <Tags size={17} strokeWidth={1.7} aria-hidden />
                <ChevronDown size={11} strokeWidth={1.8} aria-hidden />
              </button>
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content
                className="dropdown glass library-direction-menu"
                aria-label="研究方向"
                side="bottom"
                align="end"
                sideOffset={8}
                collisionPadding={12}
              >
                <Menu.RadioGroup
                  value={direction}
                  onValueChange={(id) => {
                    setDirection(id);
                    if (id) setFilter("all");
                  }}
                >
                  <Menu.RadioItem value="" className="menu-item">
                    <span className="library-direction-check">
                      <Menu.ItemIndicator>
                        <Check size={15} aria-hidden />
                      </Menu.ItemIndicator>
                    </span>
                    <span className="library-direction-name">全部研究方向</span>
                  </Menu.RadioItem>
                  {shelves.map((shelf) => (
                    <Menu.RadioItem
                      className="menu-item"
                      key={shelf.id}
                      value={shelf.id}
                      title={shelf.name}
                    >
                      <span className="library-direction-check">
                        <Menu.ItemIndicator>
                          <Check size={15} aria-hidden />
                        </Menu.ItemIndicator>
                      </span>
                      <span className="library-direction-name">
                        {shelf.name}
                      </span>
                      <small>{shelf.count}</small>
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
                {!shelves.length && (
                  <p className="library-direction-empty">
                    论文入库后可整理研究方向
                  </p>
                )}
                <Menu.Separator className="library-direction-separator" />
                <Menu.Item
                  className="menu-item"
                  disabled={!ready}
                  onSelect={() => setClassification(true)}
                >
                  <Sparkles size={16} aria-hidden />
                  <span>整理研究方向</span>
                </Menu.Item>
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </div>
      </div>
      {papers.isLoading && <Loading label="正在打开书架" />}
      {papers.error && (
        <ErrorState error={papers.error} retry={() => void papers.refetch()} />
      )}
      {!papers.isLoading && !filtered.length && (
        <Empty
          icon={BookOpen}
          title={
            showingWithdrawn && !search ? "没有已移出的论文" : search || direction || filter !== "all"
              ? "没有找到相关论文"
              : "让第一篇论文，成为新的起点"
          }
          action={!showingWithdrawn && (
            <Button
              variant="primary"
              disabled={!ready}
              onClick={() => fileRef.current?.click()}
            >
              <Plus size={16} />
              添加论文
            </Button>
          )}
        >
          {showingWithdrawn ? "移出的论文会保存在这里，可随时恢复。" : "把 PDF 拖到这里，或从本机文件夹、arXiv 导入。"}
        </Empty>
      )}
      <div className="paper-collection paper-list">
        {filtered.map((paper) => (
          <article className="paper-item" key={paper.id}>
            <button
              className="paper-open"
              onClick={() => void openPaper(paper)}
            >
              <div className="paper-cover">
                {paper.has_pdf && paper.primary_version_id ? (
                  <PrivateImage
                    path={thumbnailPath(paper.id, paper.primary_version_id)}
                    alt={`${paper.title} PDF 首页`}
                  />
                ) : (
                  <div className="no-pdf">
                    <FilePlus2 size={27} />
                    <span>暂无原文</span>
                  </div>
                )}
              </div>
              <div className="paper-meta">
                <div className="paper-venue">
                  {[paper.year, paper.venue].filter(Boolean).join(" · ") ||
                    "待完善元数据"}
                </div>
                <h3>{paper.title}</h3>
                <p>
                  {paper.authors?.slice(0, 3).join(", ") || "作者信息待补充"}
                </p>
                <div className="paper-tags">
                  {knowledgeStatus.has(paper.id) && <span>{knowledgeStatus.get(paper.id)}</span>}
                  {paper.directions?.slice(0, 2).map((direction) => (
                    <span key={direction.id}>{direction.name}</span>
                  ))}
                  {paper.reading_status === "reading" && (
                    <span className="reading-label">
                      读到第 {paper.progress?.page || 1} 页
                    </span>
                  )}
                </div>
              </div>
            </button>
            <div className="paper-item-actions">
              <IconButton
                icon={Star}
                className={paper.starred ? "starred" : ""}
                label={paper.starred ? "取消收藏" : "收藏论文"}
                disabled={action.busy}
                onClick={() =>
                  void action.run(() =>
                    gateway.mutate("library.mutate", {
                      action: "set_star",
                      paper_id: paper.id,
                      starred: !paper.starred,
                    }),
                  )
                }
              />
              <Dropdown
                trigger={
                  <button
                    className="icon-button"
                    aria-label={`管理${paper.title}`}
                  >
                    <MoreHorizontal size={18} />
                  </button>
                }
                items={[
                  {
                    label: "论文详情与版本",
                    icon: BookOpen,
                    onSelect: () => setDetailId(paper.id),
                  },
                  {
                    label: "标记为已读",
                    onSelect: () =>
                      void action.run(() =>
                        gateway.mutate("library.mutate", {
                          action: "set_reading_state",
                          paper_id: paper.id,
                          status: "read",
                        }),
                      ),
                  },
                  {
                    label: "标记为未读",
                    onSelect: () =>
                      void action.run(() =>
                        gateway.mutate("library.mutate", {
                          action: "set_reading_state",
                          paper_id: paper.id,
                          status: "unread",
                        }),
                      ),
                  },
                  ...(supportsWithdrawal ? [{
                    label: paper.withdrawn ? "恢复到论文库" : "移出论文库",
                    disabled: action.busy,
                    onSelect: () => void changeWithdrawal(paper),
                  }] : []),
                ]}
              />
            </div>
          </article>
        ))}
      </div>
      {dragging && (
        <div className="drop-overlay">
          <Upload size={40} />
          <h2>松开，添加到论文库</h2>
          <p>支持 PDF，内容相同的文件会自动去重</p>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="application/pdf,.pdf"
        disabled={importing || !ready}
        multiple
        className="sr-only"
        aria-label="上传论文 PDF"
        onChange={(event) => {
          void upload(Array.from(event.target.files || []));
          event.target.value = "";
        }}
      />
      <Modal
        open={!!detailId}
        onOpenChange={(open) => {
          if (!open) setDetailId(null);
        }}
        title={detail.data?.title || "论文详情"}
        wide
      >
        {detailId === initialPaper && citationError && <p role="alert">{citationError}</p>}
        {detail.isLoading && <Loading />}
        {detail.error && <ErrorState error={detail.error} />}{" "}
        {detail.data && (
          <>
            <div className="detail-meta">
              <Badge>{detail.data.venue_type}</Badge>
              <span>{detail.data.authors.join(", ")}</span>
              <span>
                {detail.data.year} · {detail.data.venue}
              </span>
            </div>
            <p className="abstract-text">
              {detail.data.abstract || "尚未记录摘要。"}
            </p>
            {wiki.available && <PaperWikiLinks paperId={detail.data.id} autoIndex={autoIndex}
              versionId={detail.data.versions?.find((item) => item.available && item.id === detail.data?.primary_version_id)?.id || detail.data.versions?.find((item) => item.available)?.id}
              onNavigate={() => setDetailId(null)} />}
            <h3 className="section-title">原文版本</h3>
            <div className="data-list">
              {detail.data.versions?.map((version) => (
                <div className="data-row" key={version.id}>
                  <FilePlus2 size={18} />
                  <span>
                    <strong>
                      {version.label || version.original_name || "PDF"}
                    </strong>
                    <small>
                      {version.pages || "—"} 页 ·{" "}
                      {version.available ? "原文可用" : "原件不可用"}
                    </small>
                  </span>
                  <Button
                    disabled={!version.available}
                    onClick={() => {
                      state.setPanel({
                        kind: "paper",
                        title: detail.data!.title,
                        paperId: detailId!,
                        versionId: version.id,
                        page: version.reading_progress?.page || 1,
                      });
                      setDetailId(null);
                    }}
                  >
                    阅读原文
                  </Button>
                </div>
              ))}
            </div>
            <div className="modal-footer">
              {supportsWithdrawal && (
                <Button busy={action.busy} onClick={() => void changeWithdrawal(detail.data!)}>
                  {detail.data.withdrawn ? "恢复到论文库" : "移出论文库"}
                </Button>
              )}
              <Button onClick={() => setMetadata(detail.data!)}>
                编辑元数据
              </Button>
              <Button onClick={() => setDetailId(null)}>关闭</Button>
            </div>
          </>
        )}
      </Modal>
      <MetadataModal paper={metadata} onClose={() => setMetadata(null)} />
      <Modal
        open={arxiv !== null}
        onOpenChange={(open) => {
          if (!open) setArxiv(null);
        }}
        title="从 arXiv 收藏"
        description="使用 arXiv 摘要页或 PDF 地址添加论文。"
      >
        <FormField label="arXiv 地址">
          <input
            value={arxiv || ""}
            onChange={(event) => setArxiv(event.target.value)}
            placeholder="https://arxiv.org/abs/…"
          />
        </FormField>
        <div className="modal-footer">
          <Button
            variant="primary"
            busy={action.busy}
            disabled={!arxiv?.trim()}
            onClick={() =>
              void action.run(async () => {
                await gateway.mutate(
                  "library.mutate",
                  { action: "collect_arxiv", url: arxiv!.trim() },
                  150000,
                );
                setArxiv(null);
              }, "论文已收藏")
            }
          >
            添加到论文库
          </Button>
        </div>
      </Modal>
      <Modal
        open={folder !== null}
        onOpenChange={(open) => {
          if (!open) setFolder(null);
        }}
        title="导入本机文件夹"
        description="扫描服务器本机文件夹中的 PDF，源文件会继续保留。"
      >
        <FormField label="文件夹路径">
          <input
            value={folder || ""}
            onChange={(event) => setFolder(event.target.value)}
            placeholder="输入完整文件夹路径"
          />
        </FormField>
        <div className="modal-footer">
          <Button
            variant="primary"
            busy={action.busy}
            disabled={!folder?.trim()}
            onClick={() =>
              void action.run(async () => {
                const result = await gateway.mutate<{
                  imported: number;
                  duplicates: number;
                  failed: number;
                }>(
                  "library.mutate",
                  { action: "scan_folder", path: folder!.trim() },
                  150000,
                );
                setFolder(null);
                state.showNotice(
                  `已导入 ${result.imported} 篇，重复 ${result.duplicates} 篇，失败 ${result.failed} 篇`,
                );
              })
            }
          >
            扫描并导入
          </Button>
        </div>
      </Modal>
      <Modal
        open={classification}
        onOpenChange={setClassification}
        title="整理研究方向"
        description="用论文题名、摘要和关键词整理研究方向。"
      >
        <div className="modal-footer">
          <Button
            variant="primary"
            busy={action.busy}
            onClick={() =>
              void action.run(async () => {
                await gateway.mutate("library.mutate", { action: "classify_model" }, 150000);
                setClassification(false);
              }, "研究方向已更新")
            }
          >
            开始整理
          </Button>
        </div>
      </Modal>
    </section>
  );
}
function MetadataModal({
  paper,
  onClose,
}: {
  paper: LibraryPaperDetail | null;
  onClose(): void;
}) {
  const [values, setValues] = useState<ObjectValue>({});
  const action = useAction();
  const get = (key: string, initial: string) =>
    typeof values[key] === "string" ? String(values[key]) : initial;
  return (
    <Modal
      open={!!paper}
      onOpenChange={(open) => {
        if (!open) {
          setValues({});
          onClose();
        }
      }}
      title="编辑论文元数据"
      wide
    >
      {paper && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(async () => {
              await gateway.mutate("library.mutate", {
                action: "update_paper",
                paper_id: paper.id,
                title: get("title", paper.title),
                authors: get("authors", paper.authors.join("; "))
                  .split(/[;；]/)
                  .map((x) => x.trim())
                  .filter(Boolean),
                year: get("year", String(paper.year || ""))
                  ? Number(get("year", String(paper.year || "")))
                  : null,
                venue: get("venue", paper.venue),
                abstract: get("abstract", paper.abstract),
                direction_names: get(
                  "directions",
                  paper.directions.map((x) => x.name).join("; "),
                )
                  .split(/[;；]/)
                  .map((x) => x.trim())
                  .filter(Boolean),
              });
              setValues({});
              onClose();
            }, "论文信息已保存");
          }}
        >
          {[
            ["title", "题名", paper.title],
            ["authors", "作者（分号分隔）", paper.authors.join("; ")],
            ["year", "年份", String(paper.year || "")],
            ["venue", "发表去向", paper.venue],
            [
              "directions",
              "研究方向（分号分隔）",
              paper.directions.map((x) => x.name).join("; "),
            ],
          ].map(([key, label, initial]) => (
            <FormField label={label} key={key}>
              <input
                value={get(key, initial)}
                type={key === "year" ? "number" : "text"}
                onChange={(event) =>
                  setValues((current) => ({
                    ...current,
                    [key]: event.target.value,
                  }))
                }
              />
            </FormField>
          ))}
          <FormField label="摘要">
            <textarea
              rows={5}
              value={get("abstract", paper.abstract)}
              onChange={(event) =>
                setValues((current) => ({
                  ...current,
                  abstract: event.target.value,
                }))
              }
            />
          </FormField>
          <div className="modal-footer">
            <Button type="button" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" variant="primary" busy={action.busy}>
              保存
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
