import {
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Box,
  Clock,
  FilePenLine,
  History,
  Layers,
  LayoutGrid,
  Lightbulb,
  Link2,
  LoaderCircle,
  Network,
  NotebookText,
  Search,
  Send,
  Sparkles,
  X,
} from "lucide-react";
import { cacheKey, queryClient, useApi } from "../core/hooks";
import { useApp } from "../core/state";
import {
  DEFAULT_WIKI_LIMITS,
  hashParams,
  readRecentWikiPages,
  readRevision,
  recordRecentWikiPage,
  refreshWikiWorkspace,
  useHash,
  useWikiCapability,
  wikiApi,
  wikiExcerptText,
  wikiGraphHref,
  wikiHref,
  wikiMutation,
  wikiPageHref,
  wikiSourceHref,
  WIKI_KINDS,
  type RecentWikiItem,
  type WikiAskResult,
  type WikiBacklinks,
  type WikiDraft,
  type WikiKind,
  type WikiLibraryIndex,
  type WikiOverview,
  type WikiPageDetail,
  type WikiPageSummary,
  type WikiPages,
  type WikiVersion,
} from "../core/wiki";
import { Button, Empty, Loading, Modal } from "../components/ui";
import { Markdown } from "../components/Markdown";
import { WikiError, WikiEvidence, WikiOrigin } from "../components/WikiEvidence";
import { WikiDrafts, wikiDate } from "../components/WikiDraftEditor";
import { WikiMaintenance } from "../components/WikiMaintenance";
import { WikiOrganize } from "../components/WikiOrganize";
import { WikiSources } from "../components/WikiSources";
import { WikiGraph } from "../components/WikiGraph";
import { SpotlightSurface, StudioBanner } from "../components/AppleMotion";

const kindVisuals: Record<
  WikiKind,
  { icon: typeof Lightbulb; tone: string; hint: string }
> = {
  concept: { icon: Lightbulb, tone: "blue", hint: "核心概念 · 定义与原理" },
  entity: { icon: Box, tone: "indigo", hint: "模型 · 方法 · 数据集" },
  synthesis: { icon: Layers, tone: "teal", hint: "跨论文综合 · 专题综述" },
};

export function LibraryKnowledge() {
  const hash = useHash();
  const params = hashParams(hash);
  const { available, ready, capabilities } = useWikiCapability(true);
  const tab = params.get("tab");
  const id = params.get("page") || undefined;
  const revision = readRevision(params.get("revision"));
  const caps = capabilities.data;
  const indexing = caps?.library_auto_index === true;
  const overviewEnabled = caps?.workspace_overview === true;
  const sourcesEnabled = caps?.source_directory === true;
  const graphEnabled = caps?.workspace_graph === true;
  const archiveEnabled = caps?.page_archive === true;
  const archived = archiveEnabled && params.get("status") === "archived";

  const overview = useApi<WikiOverview>(
    overviewEnabled && (!tab || tab === "knowledge")
      ? wikiApi("overview", { revision })
      : null,
  );
  const index = useApi<WikiLibraryIndex>(
    indexing ? wikiApi("library-index") : null,
    undefined,
    4000,
  );
  const queued = index.data?.papers.some(
    ({ status }) => status === "queued" || status === "processing",
  );
  const failed =
    index.data?.papers.filter(({ status }) => status === "failed").length ?? 0;
  const publishedRevision = index.data?.revision;
  useEffect(() => {
    if (publishedRevision !== undefined) void refreshWikiWorkspace();
  }, [publishedRevision]);

  if (!available) {
    return (
      <div className="wk-unavailable">
        {!ready ? (
          <Empty icon={NotebookText} title="连接本机服务后查看知识页" />
        ) : capabilities.isLoading ? (
          <Loading label="正在检查服务" />
        ) : (
          <Empty
            icon={NotebookText}
            title="当前网关未开启知识页"
            action={
              <Button onClick={() => void capabilities.refetch()}>
                重新检查
              </Button>
            }
          />
        )}
      </div>
    );
  }

  if (tab === "sources") {
    return sourcesEnabled ? (
      <WikiSources
        sourceId={params.get("source") || undefined}
        block={params.get("block") || undefined}
        revision={revision}
        notes={caps?.note_sources === true}
        maxChars={caps?.max_note_chars ?? 30000}
        graph={graphEnabled}
        relations={caps?.source_relations === true}
        bibliography={caps?.bibliography_export === true}
      />
    ) : !capabilities.isLoading ? (
      <Empty
        icon={NotebookText}
        title="来源目录不可用"
        action={
          <a className="button button-secondary" href={wikiHref()}>
            返回知识页
          </a>
        }
      />
    ) : null;
  }

  if (tab === "graph") {
    return graphEnabled ? (
      <WikiGraph
        revision={revision}
        focus={params.get("focus") || undefined}
        inactive={params.get("inactive") === "true"}
      />
    ) : !capabilities.isLoading ? (
      <Empty
        icon={Network}
        title="关系图不可用"
        action={
          <a className="button button-secondary" href={wikiHref()}>
            返回知识页
          </a>
        }
      />
    ) : null;
  }

  if (tab === "drafts") {
    return <WikiDrafts id={params.get("draft") || undefined} />;
  }

  if (tab === "organize") {
    return (
      <div className="wiki-single-flow">
        <WikiOrganize
          key={hash}
          params={params}
          target={id}
          limits={caps || DEFAULT_WIKI_LIMITS}
          autoPublish={indexing}
        />
      </div>
    );
  }

  return (
    <>
      {(queued || failed > 0) && (
        <div
          className={`wk-status-pill ${failed > 0 ? "is-warning" : "is-info"}`}
          role="status"
        >
          {queued ? (
            <LoaderCircle size={16} className="spin" />
          ) : (
            <AlertCircle size={16} />
          )}
          <span>
            {queued ? "正在后台整理论文" : ""}
            {failed > 0 && (
              <>
                {queued ? " · " : ""}
                {failed} 个版本整理失败，可在
                <a href="#/library">论文详情</a>重试
              </>
            )}
          </span>
        </div>
      )}
      <KnowledgeStudio
        key={archived ? "archived" : "active"}
        id={id}
        revision={revision}
        indexing={indexing}
        archiveEnabled={archiveEnabled}
        archived={archived}
        coverageEnabled={caps?.source_coverage === true}
        previewEnabled={caps?.maintenance_preview === true}
        backlinksEnabled={caps?.backlinks === true}
        overview={overview.data}
        overviewEnabled={overviewEnabled}
        overviewError={overview.error}
        graph={graphEnabled}
        sources={sourcesEnabled}
      />
    </>
  );
}

function KnowledgeStudio({
  id,
  revision,
  indexing,
  archiveEnabled,
  archived,
  coverageEnabled,
  previewEnabled,
  backlinksEnabled,
  overview,
  overviewEnabled,
  overviewError,
  graph,
  sources,
}: {
  id?: string;
  revision?: number;
  indexing: boolean;
  archiveEnabled: boolean;
  archived: boolean;
  coverageEnabled: boolean;
  previewEnabled: boolean;
  backlinksEnabled: boolean;
  overview?: WikiOverview;
  overviewEnabled: boolean;
  overviewError?: unknown;
  graph: boolean;
  sources: boolean;
}) {
  const [filter, setFilter] = useState<WikiKind | "">("");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [askOpen, setAskOpen] = useState(false);
  const [recent, setRecent] = useState<RecentWikiItem[]>(() =>
    readRecentWikiPages(),
  );
  const term = useDeferredValue(search.trim());
  const limited = !!(term || filter);
  const limit = 24;

  const listPath = (kind?: WikiKind, from = 0, q?: string) =>
    wikiApi("pages", {
      q,
      kind,
      status: archived ? "archived" : undefined,
      offset: from,
      limit,
      revision,
      include_excerpt: overviewEnabled ? "true" : undefined,
    });

  const concepts = useApi<WikiPages>(!term ? listPath("concept") : null);
  const entities = useApi<WikiPages>(!term ? listPath("entity") : null);
  const syntheses = useApi<WikiPages>(!term ? listPath("synthesis") : null);
  const results = useApi<WikiPages>(
    limited ? listPath(filter || undefined, offset, term || undefined) : null,
  );
  const catalog = { concept: concepts, entity: entities, synthesis: syntheses };
  const detail = useApi<WikiPageDetail>(
    id ? wikiApi("page", { id, revision }) : null,
  );

  const view = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroll = view.current?.closest(".content-page");
    if (scroll) scroll.scrollTop = 0;
  }, [id]);

  useEffect(() => {
    if (detail.data && !archived) {
      setRecent(
        recordRecentWikiPage({
          id: detail.data.id,
          title: detail.data.title,
          kind: detail.data.kind,
          revision: revision ?? detail.data.wiki_revision,
        }),
      );
    }
  }, [detail.data, revision, archived]);

  const groups = (Object.entries(WIKI_KINDS) as [WikiKind, string][]).map(
    ([kind, label]) => {
      const data = catalog[kind].data;
      const matches =
        results.data?.pages.filter((entry) => entry.kind === kind) ?? [];
      return {
        kind,
        label,
        count:
          data?.total ??
          (!archived ? overview?.pages.by_kind[kind] : undefined),
        directory: term || kind === filter ? matches : (data?.pages ?? []),
        entries: limited ? matches : (data?.pages ?? []),
      };
    },
  );

  const homeHref = wikiHref({
    revision,
    status: archived ? "archived" : undefined,
  });
  const entryHref = (entry: WikiPageSummary) =>
    wikiHref({
      page: entry.id,
      revision,
      status: archived ? "archived" : undefined,
    });

  const snapshot =
    revision ??
    results.data?.revision ??
    concepts.data?.revision ??
    entities.data?.revision ??
    syntheses.data?.revision ??
    overview?.revision;

  const total = limited
    ? results.data?.total
    : ((archived ? overview?.pages.archived : overview?.pages.active) ??
      (groups.every((group) => group.count !== undefined)
        ? groups.reduce((sum, group) => sum + (group.count ?? 0), 0)
        : undefined));

  const loading = limited
    ? results.isLoading
    : Object.values(catalog).some((item) => item.isLoading);
  const error = limited
    ? results.error
    : Object.values(catalog).find((item) => item.error)?.error;

  const selectKind = (kind: WikiKind | "") => {
    setFilter(kind);
    setOffset(0);
    if (id) location.hash = homeHref;
  };

  return (
    <div className="wk-shell">
      {/* Left Category Directory (Preserved by requirement) */}
      <aside className="wk-sidebar" aria-label="知识页目录">
        <label className="wk-search">
          <Search size={17} strokeWidth={1.8} />
          <input
            aria-label="搜索知识页"
            maxLength={4000}
            placeholder="搜索知识页…"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setOffset(0);
            }}
          />
          {search && (
            <button
              type="button"
              className="wk-search-clear"
              aria-label="清除搜索"
              onClick={() => {
                setSearch("");
                setOffset(0);
              }}
            >
              <X size={15} />
            </button>
          )}
        </label>

        <a
          className="wk-nav-home"
          href={homeHref}
          aria-current={!id && !search && !filter ? "page" : undefined}
          onClick={() => {
            setSearch("");
            setFilter("");
            setOffset(0);
          }}
        >
          <LayoutGrid size={18} strokeWidth={1.75} />
          <span>{archived ? "归档目录" : "知识总览"}</span>
          {!limited && total !== undefined && <small>{total}</small>}
        </a>

        <nav className="wk-nav-groups" aria-label="知识分类">
          {groups
            .filter(
              (group) =>
                !term || group.directory.length || group.kind === filter,
            )
            .map(({ kind, label, count, directory }) => (
              <section key={kind} className="wk-nav-group" data-kind={kind}>
                <button
                  type="button"
                  className="wk-nav-group-btn"
                  aria-pressed={filter === kind}
                  onClick={() => selectKind(filter === kind ? "" : kind)}
                >
                  <span className="wk-nav-group-label">
                    <i className="wk-dot" data-kind={kind} aria-hidden="true" />
                    {label}
                  </span>
                  <small>{term ? directory.length : (count ?? 0)}</small>
                </button>
                {directory.length > 0 && (
                  <div className="wk-nav-links">
                    {directory.map((entry) => (
                      <a
                        key={entry.id}
                        href={entryHref(entry)}
                        title={entry.title}
                        aria-current={entry.id === id ? "page" : undefined}
                      >
                        {entry.title}
                      </a>
                    ))}
                  </div>
                )}
              </section>
            ))}
        </nav>

        {!archived && recent.length > 0 && (
          <section className="wk-recent" aria-label="最近查看">
            <div className="wk-recent-head">
              <Clock size={14} />
              <span>最近查看</span>
            </div>
            {recent.slice(0, 4).map((item) => (
              <a
                key={item.id}
                href={wikiPageHref(item.id, item.revision)}
                title={item.title}
                aria-current={item.id === id ? "page" : undefined}
              >
                <i className="wk-dot" data-kind={item.kind} aria-hidden="true" />
                <span>{item.title}</span>
              </a>
            ))}
          </section>
        )}

        <div className="wk-sidebar-footer">
          <a className="wk-sidebar-link" href={wikiHref({ tab: "drafts" })}>
            <FilePenLine size={16} strokeWidth={1.75} />
            待审草稿
          </a>
          {archiveEnabled && (
            <a
              className="wk-sidebar-link"
              href={wikiHref({
                revision,
                status: archived ? undefined : "archived",
              })}
            >
              <Archive size={16} strokeWidth={1.75} />
              {archived ? "返回知识总览" : "查看归档"}
            </a>
          )}
        </div>
      </aside>

      {/* Right Main Canvas */}
      <div className="wk-main" ref={view}>
        {!id ? (
          <section className="wk-home" aria-label="知识页首页">
            {/* Architectural Studio Banner + Apple Bento Overview Strip */}
            {!limited && !archived && (
              <>
                <StudioBanner
                  eyebrow="KNOWLEDGE STUDIO · RESEARCH WIKI"
                  title="科研知识索引"
                  image="/apple-pro/knowledge-banner.jpg"
                  icon={BookOpen}
                  imagePosition="right center"
                  stats={[
                    { label: "知识页", value: total ?? 0 },
                    ...(sources && overview
                      ? [{ label: "关联来源", value: overview.sources.total }]
                      : []),
                    ...(snapshot ? [{ label: "当前版本", value: `v${snapshot}` }] : []),
                  ]}
                  actions={
                    graph ? (
                      <div className="ap-banner-action-row">
                        <a
                          className="button button-secondary"
                          href={wikiGraphHref(undefined, revision)}
                        >
                          <Network size={17} />
                          关系图
                        </a>
                      </div>
                    ) : undefined
                  }
                />
                <section className="wk-bento-strip" aria-label="知识分类概览">
                  {(Object.entries(WIKI_KINDS) as [WikiKind, string][]).map(
                    ([kind, label], idx) => {
                      const meta = kindVisuals[kind];
                      const Icon = meta.icon;
                      const count =
                        groups.find((g) => g.kind === kind)?.count ?? 0;
                      return (
                        <SpotlightSurface key={kind} delay={idx * 0.04} className="wk-bento-wrap">
                          <button
                            type="button"
                            className="wk-bento-tile"
                            onClick={() => selectKind(kind)}
                          >
                            <div className="wk-bento-tile-head">
                              <span className="wk-icon-badge" data-tone={meta.tone}>
                                <Icon size={21} strokeWidth={1.75} />
                              </span>
                              <ArrowUpRight size={18} className="wk-tile-arrow" />
                            </div>
                            <div className="wk-bento-tile-body">
                              <div className="wk-bento-tile-row">
                                <strong>{label}</strong>
                                <span className="wk-bento-count">{count}</span>
                              </div>
                              <small>{meta.hint}</small>
                            </div>
                          </button>
                        </SpotlightSurface>
                      );
                    },
                  )}
                  <SpotlightSurface delay={0.12} className="wk-bento-wrap">
                    <button
                      type="button"
                      className="wk-bento-tile"
                      onClick={() => setAskOpen(true)}
                    >
                      <div className="wk-bento-tile-head">
                        <span className="wk-icon-badge" data-tone="amber">
                          <Sparkles size={21} strokeWidth={1.75} />
                        </span>
                        <ArrowUpRight size={18} className="wk-tile-arrow" />
                      </div>
                      <div className="wk-bento-tile-body">
                        <strong>知识问答</strong>
                        <small>检索已发布知识与原文</small>
                      </div>
                    </button>
                  </SpotlightSurface>
                </section>
              </>
            )}

            {/* Section Header */}
            <header className="wk-section-bar">
              <div className="wk-section-heading">
                <h2>
                  {term
                    ? `“${term}”`
                    : archived
                      ? "已归档"
                      : filter
                        ? WIKI_KINDS[filter]
                        : "全部知识"}
                </h2>
                <div className="wk-meta-strip">
                  {total !== undefined && <span>{total} 页</span>}
                  {!limited && !archived && sources && overview && (
                    <a href={wikiSourceHref(undefined, revision)}>
                      {overview.sources.total} 来源
                    </a>
                  )}
                  {snapshot ? <span>v{snapshot}</span> : null}
                </div>
              </div>
              <div className="wk-section-actions">
                {limited && (
                  <button
                    type="button"
                    className="wk-pill-btn"
                    onClick={() => {
                      setSearch("");
                      setFilter("");
                      setOffset(0);
                    }}
                  >
                    <X size={15} />
                    清除筛选
                  </button>
                )}
                {!archived && (
                  <button
                    type="button"
                    className="wk-pill-btn"
                    onClick={() => setAskOpen(true)}
                  >
                    <Sparkles size={15} />
                    提问
                  </button>
                )}
                {!archived && graph && (
                  <a
                    className="wk-pill-btn"
                    href={wikiGraphHref(undefined, revision)}
                  >
                    <Network size={15} strokeWidth={1.75} />
                    关系图
                  </a>
                )}
              </div>
            </header>

            {loading && <Loading label="正在加载" />}
            <WikiError
              error={error}
              retry={() => {
                if (limited) void results.refetch();
                else
                  Object.values(catalog)
                    .filter((item) => item.error)
                    .forEach((item) => void item.refetch());
              }}
            />
            <WikiError error={overviewError} />

            {total === 0 && !loading && (
              <Empty
                icon={BookOpen}
                title={
                  limited
                    ? "没有匹配的知识页"
                    : archived
                      ? "暂无归档"
                      : "暂无知识页"
                }
                action={
                  !limited && !archived && indexing ? (
                    <a className="button button-secondary" href="#/library">
                      浏览论文
                      <ArrowRight size={16} />
                    </a>
                  ) : undefined
                }
              />
            )}

            {/* Category Grids */}
            {groups
              .filter((group) => group.entries.length)
              .map(({ kind, label, entries, count }) => (
                <section
                  key={kind}
                  className="wk-group"
                  aria-label={`${label}知识页`}
                  data-kind={kind}
                >
                  <div className="wk-group-header">
                    <h3>{label}</h3>
                    <span className="wk-group-count">
                      {term ? entries.length : (count ?? entries.length)}
                    </span>
                    {!limited &&
                      count !== undefined &&
                      count > entries.length && (
                        <button
                          className="wk-link-btn"
                          type="button"
                          onClick={() => selectKind(kind)}
                        >
                          查看全部
                          <ArrowRight size={15} />
                        </button>
                      )}
                  </div>
                  <div className="wk-card-grid">
                    {entries.map((entry) => (
                      <KnowledgeCard
                        key={entry.id}
                        entry={entry}
                        href={entryHref(entry)}
                      />
                    ))}
                  </div>
                </section>
              ))}

            {limited && (offset > 0 || (total ?? 0) > limit) && (
              <div className="wk-pagination">
                <Button
                  variant="secondary"
                  icon={ArrowLeft}
                  aria-label="上一页知识目录"
                  disabled={!offset}
                  onClick={() => setOffset(Math.max(0, offset - limit))}
                >
                  上一页
                </Button>
                <span>
                  {total
                    ? `${offset + 1}–${Math.min(offset + limit, total)} / ${total}`
                    : "—"}
                </span>
                <Button
                  variant="secondary"
                  icon={ArrowRight}
                  aria-label="下一页知识目录"
                  disabled={!total || offset + limit >= total}
                  onClick={() => setOffset(offset + limit)}
                >
                  下一页
                </Button>
              </div>
            )}

            {!limited && (
              <WikiMaintenance
                coverageEnabled={coverageEnabled}
                previewEnabled={previewEnabled}
                revision={revision}
                publishedRevision={snapshot}
              />
            )}
          </section>
        ) : detail.isLoading ? (
          <Loading label="正在读取" />
        ) : detail.error ? (
          <WikiError error={detail.error} retry={() => void detail.refetch()} />
        ) : (
          detail.data && (
            <KnowledgeDocument
              key={`${id}:${revision ?? "latest"}`}
              page={detail.data}
              revision={revision}
              graph={graph}
              sources={sources}
              backlinksEnabled={backlinksEnabled}
              homeHref={homeHref}
            />
          )
        )}
      </div>

      <WikiAskModal
        open={askOpen}
        onClose={() => setAskOpen(false)}
        pages={[
          ...(concepts.data?.pages ?? []),
          ...(entities.data?.pages ?? []),
          ...(syntheses.data?.pages ?? []),
        ]}
      />
    </div>
  );
}

function KnowledgeCard({
  entry,
  href,
}: {
  entry: WikiPageSummary;
  href: string;
}) {
  const meta = kindVisuals[entry.kind] ?? kindVisuals.concept;
  const Icon = meta.icon;
  let excerpt = wikiExcerptText(entry.excerpt ?? "");
  if (excerpt.startsWith(`# ${entry.title}`))
    excerpt = excerpt.slice(entry.title.length + 2).trimStart();
  excerpt = excerpt
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .trim();

  const stats: string[] = [];
  if (entry.source_count !== undefined) stats.push(`${entry.source_count} 来源`);
  if (entry.citation_count !== undefined)
    stats.push(`${entry.citation_count} 引用`);

  return (
    <a className="wk-card" href={href} data-kind={entry.kind}>
      <div className="wk-card-top">
        <span className="wk-kind-pill" data-tone={meta.tone}>
          <Icon size={14} strokeWidth={1.85} />
          {WIKI_KINDS[entry.kind]}
        </span>
        <span className="wk-card-ver">v{entry.updated_revision}</span>
      </div>
      <h4 className="wk-card-title">{entry.title}</h4>
      {excerpt && <p className="wk-card-excerpt">{excerpt}</p>}
      <div className="wk-card-footer">
        <span>{stats.length ? stats.join(" · ") : "已发布"}</span>
        <ArrowUpRight size={17} className="wk-tile-arrow" aria-hidden="true" />
      </div>
    </a>
  );
}

function KnowledgeDocument({
  page,
  revision,
  graph,
  sources,
  backlinksEnabled,
  homeHref,
}: {
  page: WikiPageDetail;
  revision?: number;
  graph: boolean;
  sources: boolean;
  backlinksEnabled: boolean;
  homeHref: string;
}) {
  const showNotice = useApp((state) => state.showNotice);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [activeSource, setActiveSource] = useState<string | null>(null);
  const [revising, setRevising] = useState(false);
  const [reviseError, setReviseError] = useState<unknown>(null);

  const snapshot = revision ?? page.wiki_revision;
  const archived = page.status === "archived";
  const versions = useApi<{ versions: WikiVersion[] }>(
    versionsOpen ? wikiApi("versions", { id: page.id }) : null,
  );
  const backlinks = useApi<WikiBacklinks>(
    backlinksEnabled
      ? wikiApi("backlinks", { id: page.id, revision: snapshot })
      : null,
  );

  const evidence = useRef<HTMLDivElement>(null);
  const meta = kindVisuals[page.kind] ?? kindVisuals.concept;
  const Icon = meta.icon;

  const startRevise = async () => {
    setRevising(true);
    setReviseError(null);
    try {
      const draft = await wikiMutation<WikiDraft>("revise_page", {
        page_id: page.id,
      });
      queryClient.setQueryData(cacheKey(wikiApi("draft", { id: draft.id })), draft);
      location.hash = wikiHref({ tab: "drafts", draft: draft.id });
    } catch (error) {
      setReviseError(error);
      showNotice("暂时无法创建修订草稿。");
    } finally {
      setRevising(false);
    }
  };

  const focusSource = (sourceId: string) => {
    setActiveSource(sourceId);
    evidence.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  };

  const sourceMap = new Map(page.sources.map((s) => [s.id, s]));

  return (
    <article className="wk-doc">
      <header className="wk-doc-header">
        <div className="wk-doc-bar">
          <a className="wk-back-pill" href={homeHref}>
            <ArrowLeft size={16} />
            {archived ? "归档目录" : "知识总览"}
          </a>

          <div className="wk-glass-dock">
            {archived && page.archive?.last_active_revision ? (
              <a
                className="wk-dock-action is-accent"
                href={wikiPageHref(page.id, page.archive.last_active_revision)}
              >
                <History size={16} />
                查看归档前版本
              </a>
            ) : null}
            {!archived && (
              <Button
                variant="secondary"
                icon={FilePenLine}
                busy={revising}
                onClick={() => void startRevise()}
              >
                修订正文
              </Button>
            )}
            <button
              type="button"
              className="wk-dock-action"
              onClick={() => setVersionsOpen(true)}
            >
              <History size={16} />
              历史版本
            </button>
            {graph && (
              <a
                className="wk-dock-action"
                href={wikiGraphHref(page.id, snapshot, archived)}
              >
                <Network size={16} />
                关系图
              </a>
            )}
          </div>
        </div>

        <div className="wk-doc-meta">
          <span className="wk-kind-pill" data-tone={meta.tone}>
            <Icon size={14} strokeWidth={1.85} />
            {WIKI_KINDS[page.kind]}
          </span>
          <span className="wk-rev-tag">版本 v{snapshot}</span>
          {archived && <span className="wk-archive-tag">已归档</span>}
          {revision !== undefined && (
            <a className="wk-link-btn" href={wikiPageHref(page.id)}>
              查看最新版本
            </a>
          )}
        </div>
        <h2 className="wk-doc-title">{page.title}</h2>
      </header>

      <WikiError error={reviseError} />

      <div className="wk-doc-grid">
        <div className="wk-prose">
          <Markdown
            text={page.markdown}
            wiki={{ revision: snapshot, onSource: focusSource }}
          />

          {page.synthesis?.references &&
            page.synthesis.references.length > 0 && (
              <section className="wk-synthesis-refs" aria-label="结构化依据">
                <h3>要点与依据</h3>
                <div className="wk-synthesis-list">
                  {page.synthesis.references.map((item, idx) => (
                    <div key={idx} className="wk-synthesis-row">
                      <span className="wk-synthesis-field">{item.field}</span>
                      <p>{item.text}</p>
                      <div className="wk-synthesis-cites">
                        {item.citation_indexes.map((ci) => {
                          const cite = page.citations[ci];
                          if (!cite) return null;
                          return (
                            <button
                              key={ci}
                              type="button"
                              className="wk-cite-chip"
                              onClick={() => focusSource(cite.source_id)}
                            >
                              {sourceMap.get(cite.source_id)?.title ||
                                cite.source_id}
                              {cite.anchor ? ` · ${cite.anchor}` : ""}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
        </div>

        <aside className="wk-doc-rail" ref={evidence}>
          <WikiEvidence
            sources={page.sources}
            revision={snapshot}
            sourceId={activeSource ?? undefined}
            onSource={(nextId) => setActiveSource(nextId || null)}
            browsable={sources}
          />

          {backlinks.data &&
            (backlinks.data.incoming.length > 0 ||
              backlinks.data.outgoing.length > 0) && (
              <div className="wk-rail-card wk-backlinks-card">
                <div className="wk-rail-head">
                  <Link2 size={17} />
                  <h3>关联知识页</h3>
                </div>
                {backlinks.data.incoming.length > 0 && (
                  <div className="wk-link-group">
                    <span className="wk-link-group-label">引用此页</span>
                    {backlinks.data.incoming.map((item) => (
                      <a
                        key={item.id}
                        className="wk-backlink-item"
                        href={wikiPageHref(item.id, snapshot)}
                      >
                        <i
                          className="wk-dot"
                          data-kind={item.kind}
                          aria-hidden="true"
                        />
                        <span>{item.title}</span>
                        <ArrowUpRight size={15} />
                      </a>
                    ))}
                  </div>
                )}
                {backlinks.data.outgoing.length > 0 && (
                  <div className="wk-link-group">
                    <span className="wk-link-group-label">此页链接</span>
                    {backlinks.data.outgoing.map((item) => (
                      <a
                        key={item.id}
                        className="wk-backlink-item"
                        href={wikiPageHref(item.id, snapshot)}
                      >
                        <i
                          className="wk-dot"
                          data-kind={item.kind}
                          aria-hidden="true"
                        />
                        <span>{item.title}</span>
                        <ArrowUpRight size={15} />
                      </a>
                    ))}
                  </div>
                )}
              </div>
            )}
        </aside>
      </div>

      <Modal
        open={versionsOpen}
        onOpenChange={(next) => setVersionsOpen(next)}
        title="历史版本"
      >
        {versions.isLoading && <Loading label="正在加载版本历史" />}
        <WikiError
          error={versions.error}
          retry={() => void versions.refetch()}
        />
        {versions.data?.versions.length === 0 && (
          <Empty icon={History} title="暂无历史版本" />
        )}
        <div className="wk-version-list">
          {versions.data?.versions.map((ver) => (
            <a
              key={ver.revision}
              className="wk-version-row"
              aria-current={ver.revision === snapshot ? "page" : undefined}
              href={wikiPageHref(page.id, ver.revision)}
              onClick={() => setVersionsOpen(false)}
            >
              <div>
                <strong>v{ver.revision} · {ver.title}</strong>
                <small>{wikiDate(ver.published_at)}</small>
              </div>
              <ArrowUpRight size={17} />
            </a>
          ))}
        </div>
      </Modal>
    </article>
  );
}

function WikiAskModal({
  open,
  onClose,
  pages,
}: {
  open: boolean;
  onClose: () => void;
  pages: WikiPageSummary[];
}) {
  const [question, setQuestion] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<WikiAskResult | null>(null);

  const togglePage = (pageId: string) => {
    setSelectedIds((prev) =>
      prev.includes(pageId)
        ? prev.filter((id) => id !== pageId)
        : prev.length < 4
          ? [...prev, pageId]
          : prev,
    );
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!question.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = { question: question.trim() };
      if (selectedIds.length) payload.page_ids = selectedIds;
      const answer = await wikiMutation<WikiAskResult>("ask", payload, true);
      setResult(answer);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="知识库问答"
      wide
    >
      <form className="wk-ask-form" onSubmit={(e) => void submit(e)}>
        <div className="wk-ask-input-row">
          <input
            type="text"
            value={question}
            maxLength={2000}
            placeholder="基于已发布的知识页与论文原文提问…"
            onChange={(e) => setQuestion(e.target.value)}
            autoFocus
          />
          <Button
            type="submit"
            variant="primary"
            icon={Send}
            busy={busy}
            disabled={!question.trim()}
          >
            提问
          </Button>
        </div>

        {pages.length > 0 && (
          <div className="wk-ask-scope">
            <span className="wk-ask-scope-label">
              限定范围（可选，最多 4 页）
            </span>
            <div className="wk-ask-chips">
              {pages.slice(0, 12).map((p) => {
                const active = selectedIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => togglePage(p.id)}
                  >
                    {p.title}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </form>

      <WikiError error={error} />

      {result && (
        <div className="wk-ask-result">
          {result.insufficient && (
            <div className="wk-status-pill is-warning">
              <AlertCircle size={16} />
              <span>当前知识库证据尚不足以完整回答该问题。</span>
            </div>
          )}
          <div className="wk-ask-answer">
            <Markdown text={result.answer} />
          </div>
          {result.citations && result.citations.length > 0 && (
            <div className="wk-ask-refs">
              <h4>引用知识页</h4>
              <div className="wk-ask-ref-list">
                {result.citations.map((cite) => (
                  <a
                    key={cite.page_id}
                    className="wk-cite-chip"
                    href={wikiPageHref(cite.page_id, result.wiki_revision)}
                    onClick={onClose}
                  >
                    <BookOpen size={14} />
                    {cite.title}
                  </a>
                ))}
              </div>
            </div>
          )}
          {result.paper_evidence && result.paper_evidence.length > 0 && (
            <div className="wk-ask-refs">
              <h4>论文原文依据</h4>
              <div className="wk-ask-evidence-list">
                {result.paper_evidence.map((ev, idx) => (
                  <div key={idx} className="wk-ask-evidence-card">
                    <div className="wk-ask-evidence-head">
                      <strong>{ev.title || "论文片段"}</strong>
                      {ev.anchor && <small>{ev.anchor}</small>}
                    </div>
                    {(ev.excerpt || ev.quote) && (
                      <p>{ev.excerpt || ev.quote}</p>
                    )}
                    {ev.locator && (
                      <WikiOrigin
                        source={{
                          id: `ev-${idx}`,
                          title: ev.title || "论文原文",
                          kind: ev.locator.kind,
                          locator: ev.locator,
                        }}
                        revision={result.wiki_revision}
                      />
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
