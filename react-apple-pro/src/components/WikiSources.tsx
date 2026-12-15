import {
  useDeferredValue,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Download,
  FilePlus2,
  FileText,
  GitBranch,
  MessageSquare,
  Network,
  NotebookText,
  Search,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { gateway } from "../core/gateway";
import { useApi } from "../core/hooks";
import { useApp } from "../core/state";
import {
  refreshWikiWorkspace,
  wikiApi,
  wikiGraphHref,
  wikiMutation,
  wikiPageHref,
  wikiSourceHref,
  WIKI_SOURCE_KINDS,
  type WikiNote,
  type WikiPublished,
  type WikiRelation,
  type WikiSourceDetail,
  type WikiSourceKind,
  type WikiSourceStatus,
  type WikiSources as SourceDirectory,
  type WikiUsage,
} from "../core/wiki";
import { Button, Empty, FormField, Loading, Modal } from "./ui";
import { Markdown } from "./Markdown";
import {
  sourceExcerpt,
  WikiError,
  WikiOrigin,
  WikiSourceRow,
} from "./WikiEvidence";
import { SpotlightSurface, StudioBanner } from "./AppleMotion";

const statusLabel: Record<WikiSourceStatus, string> = {
  active: "有效",
  archived: "已归档",
  superseded: "已替代",
};

const scopeLabel: Record<WikiUsage, string> = {
  uncited: "未引用",
  title: "题名",
  abstract: "摘要",
  full_text: "正文",
  chat: "对话",
  note: "笔记",
};

const kindMeta: Record<
  WikiSourceKind,
  { icon: typeof FileText; tone: string; hint: string }
> = {
  paper: { icon: FileText, tone: "blue", hint: "PDF 全文 · 题名与摘要" },
  chat: { icon: MessageSquare, tone: "indigo", hint: "对话回答 · 历史溯源" },
  note: { icon: NotebookText, tone: "teal", hint: "Markdown · 纯文本笔记" },
};

const relationLabel: Record<string, string> = {
  supports: "支持",
  contradicts: "冲突",
  extends: "延伸",
  cites: "引用",
  related: "关联",
};

export function WikiSources({
  sourceId,
  revision,
  block,
  notes,
  maxChars,
  graph,
  relations = false,
  bibliography = false,
}: {
  sourceId?: string;
  revision?: number;
  block?: string;
  notes: boolean;
  maxChars: number;
  graph: boolean;
  relations?: boolean;
  bibliography?: boolean;
}) {
  const showNotice = useApp((state) => state.showNotice);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<WikiSourceKind | "">("");
  const [status, setStatus] = useState<WikiSourceStatus | "">("");
  const [offset, setOffset] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [exportingBib, setExportingBib] = useState(false);
  const q = useDeferredValue(search.trim());
  const limit = 30;

  const list = useApi<SourceDirectory>(
    !sourceId
      ? wikiApi("sources", {
          q: q || undefined,
          kind: kind || undefined,
          status: status || undefined,
          offset,
          limit,
          revision,
        })
      : null,
  );

  const source = useApi<WikiSourceDetail>(
    sourceId ? wikiApi("source", { id: sourceId, revision }) : null,
  );

  const availableKinds = (
    Object.keys(WIKI_SOURCE_KINDS) as WikiSourceKind[]
  ).filter((value) => value !== "note" || notes);

  const exportBib = async () => {
    setExportingBib(true);
    try {
      const res = await gateway.read<{ bibtex?: string }>(
        wikiApi("bibliography", { revision }),
      );
      const bibtex = res?.bibtex?.trim();
      if (!bibtex) {
        showNotice("当前版本暂无可导出的参考文献。");
        return;
      }
      const blob = new Blob([bibtex], { type: "application/x-bibtex;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = revision ? `scholarpilot-wiki-v${revision}.bib` : "scholarpilot-wiki.bib";
      a.click();
      URL.revokeObjectURL(url);
      showNotice("已导出 BibTeX 参考文献。");
    } catch {
      showNotice("导出 BibTeX 失败，请稍后重试。");
    } finally {
      setExportingBib(false);
    }
  };

  if (sourceId) {
    return (
      <SourceDossier
        sourceId={sourceId}
        source={source.data}
        loading={source.isLoading}
        error={source.error}
        retry={() => void source.refetch()}
        revision={revision}
        block={block}
        graph={graph}
        relationsEnabled={relations}
      />
    );
  }

  const items = list.data?.sources ?? [];
  const total = list.data?.total ?? 0;

  return (
    <section className="wk-sources" aria-label="来源目录">
      <StudioBanner
        eyebrow="SOURCE ARCHIVE · VERIFIED EVIDENCE"
        title="研究来源与溯源"
        image="/apple-pro/sources-banner.jpg"
        icon={FileText}
        imagePosition="right center"
        stats={[
          { label: "已收录来源", value: total },
          ...(revision ? [{ label: "快照版本", value: `v${revision}` }] : []),
        ]}
        actions={
          <div className="ap-banner-action-row">
            {bibliography && (
              <Button
                variant="secondary"
                icon={Download}
                busy={exportingBib}
                onClick={() => void exportBib()}
              >
                导出 BibTeX
              </Button>
            )}
            {notes && (
              <Button
                variant="primary"
                icon={FilePlus2}
                onClick={() => setImportOpen(true)}
              >
                收录笔记
              </Button>
            )}
          </div>
        }
      />

      {/* Apple Bento Source Type Strip */}
      <section className="wk-bento-strip wk-bento-strip-compact" aria-label="来源类型筛选">
        {availableKinds.map((value, idx) => {
          const meta = kindMeta[value];
          const Icon = meta.icon;
          const active = kind === value;
          return (
            <SpotlightSurface key={value} delay={idx * 0.04} className="wk-bento-wrap">
              <button
                type="button"
                className={`wk-bento-tile ${active ? "is-selected" : ""}`}
                aria-pressed={active}
                onClick={() => {
                  setKind(active ? "" : value);
                  setOffset(0);
                }}
              >
                <div className="wk-bento-tile-head">
                  <span className="wk-icon-badge" data-tone={meta.tone}>
                    <Icon size={21} strokeWidth={1.75} />
                  </span>
                  <ArrowUpRight size={18} className="wk-tile-arrow" />
                </div>
                <div className="wk-bento-tile-body">
                  <strong>{WIKI_SOURCE_KINDS[value]}来源</strong>
                  <small>{meta.hint}</small>
                </div>
              </button>
            </SpotlightSurface>
          );
        })}
      </section>

      {/* Controls Bar */}
      <header className="wk-toolbar">
        <div className="wk-toolbar-left">
          <div className="wk-segment" role="group" aria-label="来源类型">
            <button
              type="button"
              aria-pressed={!kind}
              onClick={() => {
                setKind("");
                setOffset(0);
              }}
            >
              全部
            </button>
            {availableKinds.map((value) => (
              <button
                type="button"
                key={value}
                aria-pressed={kind === value}
                onClick={() => {
                  setKind(value);
                  setOffset(0);
                }}
              >
                {WIKI_SOURCE_KINDS[value]}
              </button>
            ))}
          </div>

          <select
            aria-label="来源状态"
            className="wk-pill-select"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as WikiSourceStatus | "");
              setOffset(0);
            }}
          >
            <option value="">全部状态</option>
            {Object.entries(statusLabel).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </div>

        <div className="wk-toolbar-right">
          <label className="wk-search wk-search-inline">
            <Search size={16} strokeWidth={1.8} />
            <input
              aria-label="搜索来源"
              maxLength={220}
              value={search}
              placeholder="搜索题名、作者、DOI、arXiv…"
              onChange={(event) => {
                setSearch(event.target.value);
                setOffset(0);
              }}
            />
            {search && (
              <button
                type="button"
                className="wk-search-clear"
                aria-label="清除来源搜索"
                onClick={() => {
                  setSearch("");
                  setOffset(0);
                }}
              >
                <X size={15} />
              </button>
            )}
          </label>
        </div>
      </header>

      {list.isLoading && <Loading label="正在加载来源" />}
      <WikiError error={list.error} retry={() => void list.refetch()} />

      {!list.isLoading && items.length === 0 && (
        <Empty
          icon={FileText}
          title={q || kind || status ? "没有匹配的来源" : "暂无已收录来源"}
          action={
            notes && !q && !kind && !status ? (
              <Button
                variant="primary"
                icon={FilePlus2}
                onClick={() => setImportOpen(true)}
              >
                收录笔记
              </Button>
            ) : undefined
          }
        />
      )}

      {items.length > 0 && (
        <div className="wk-card-grid wk-source-grid">
          {items.map((entry) => {
            const meta = kindMeta[entry.kind] ?? kindMeta.paper;
            const Icon = meta.icon;
            return (
              <a
                key={entry.id}
                className="wk-card wk-source-card"
                href={wikiSourceHref(entry.id, revision)}
                data-source-kind={entry.kind}
              >
                <div className="wk-card-top">
                  <span className="wk-kind-pill" data-tone={meta.tone}>
                    <Icon size={14} strokeWidth={1.85} />
                    {WIKI_SOURCE_KINDS[entry.kind]}
                  </span>
                  <span className="wk-card-ver">
                    {scopeLabel[entry.usage_scope]}
                    {entry.status && entry.status !== "active"
                      ? ` · ${statusLabel[entry.status]}`
                      : ""}
                  </span>
                </div>
                <h4 className="wk-card-title">{entry.title}</h4>
                {(entry.authors?.length || entry.added_date) && (
                  <p className="wk-card-excerpt">
                    {entry.authors?.length
                      ? entry.authors.join(" · ")
                      : `${entry.id}${entry.added_date ? ` · ${entry.added_date}` : ""}`}
                  </p>
                )}
                <div className="wk-card-footer">
                  <span>
                    {entry.active_page_count} 页 · {entry.citation_count} 引用
                  </span>
                  <ArrowUpRight
                    size={17}
                    className="wk-tile-arrow"
                    aria-hidden="true"
                  />
                </div>
              </a>
            );
          })}
        </div>
      )}

      {(offset > 0 || total > limit) && (
        <div className="wk-pagination">
          <Button
            variant="secondary"
            icon={ArrowLeft}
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
            disabled={offset + limit >= total}
            onClick={() => setOffset(offset + limit)}
          >
            下一页
          </Button>
        </div>
      )}

      <NoteImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        maxChars={maxChars}
        onCreated={(id, rev) => {
          setImportOpen(false);
          location.hash = wikiSourceHref(id, rev);
        }}
      />
    </section>
  );
}

function SourceDossier({
  sourceId,
  source,
  loading,
  error,
  retry,
  revision,
  block,
  graph,
  relationsEnabled,
}: {
  sourceId: string;
  source?: WikiSourceDetail;
  loading: boolean;
  error: unknown;
  retry: () => void;
  revision?: number;
  block?: string;
  graph: boolean;
  relationsEnabled: boolean;
}) {
  const showNotice = useApp((state) => state.showNotice);
  const snapshot = revision ?? source?.wiki_revision;

  const note = useApi<WikiNote>(
    source?.kind === "note"
      ? wikiApi("source-text", { id: sourceId, revision: snapshot })
      : null,
  );
  const relations = useApi<{ relations?: WikiRelation[] }>(
    relationsEnabled && source
      ? wikiApi("relations", { id: sourceId, revision: snapshot })
      : null,
  );

  const [focus, setFocus] = useState("");
  const [organizing, setOrganizing] = useState(false);
  const [organizeError, setOrganizeError] = useState<unknown>(null);

  const targetBlockRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (block && note.data && targetBlockRef.current) {
      targetBlockRef.current.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }
  }, [block, note.data]);

  const organizeNote = async (event: FormEvent) => {
    event.preventDefault();
    if (organizing) return;
    setOrganizing(true);
    setOrganizeError(null);
    try {
      const result = await wikiMutation<WikiPublished>(
        "organize_notes",
        {
          sources: [{ kind: "note", source_id: sourceId }],
          focus: focus.trim() || undefined,
        },
        true,
      );
      await refreshWikiWorkspace();
      showNotice("笔记已整理并发布到知识页。");
      if (result.pages?.[0]?.id) {
        location.hash = wikiPageHref(result.pages[0].id, result.revision);
      }
    } catch (err) {
      setOrganizeError(err);
    } finally {
      setOrganizing(false);
    }
  };

  if (loading) return <Loading label="正在读取来源详情" />;
  if (error) return <WikiError error={error} retry={retry} />;
  if (!source) return <Empty icon={FileText} title="未找到该来源" />;

  const meta = kindMeta[source.kind] ?? kindMeta.paper;
  const Icon = meta.icon;

  // Group used_in by unique page_id (FAQ §3)
  const usedPages = new Map<
    string,
    {
      page_id: string;
      page_title: string;
      page_status?: "active" | "archived";
      count: number;
    }
  >();
  for (const row of source.used_in ?? []) {
    const existing = usedPages.get(row.page_id);
    if (existing) existing.count += 1;
    else
      usedPages.set(row.page_id, {
        page_id: row.page_id,
        page_title: row.page_title,
        page_status: row.page_status,
        count: 1,
      });
  }
  const uniquePages = Array.from(usedPages.values());
  const relList = relations.data?.relations ?? [];

  return (
    <article className="wk-doc">
      <header className="wk-doc-header">
        <div className="wk-doc-bar">
          <a className="wk-back-pill" href={wikiSourceHref(undefined, revision)}>
            <ArrowLeft size={16} />
            来源目录
          </a>

          <div className="wk-glass-dock">
            <div className="wk-dock-origin">
              <WikiOrigin source={source} revision={snapshot} />
            </div>
            {graph && (
              <a
                className="wk-dock-action"
                href={wikiGraphHref(
                  source.id,
                  snapshot,
                  source.status !== "active",
                )}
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
            {WIKI_SOURCE_KINDS[source.kind]}
          </span>
          <span className="wk-rev-tag">{source.id}</span>
          {source.usage_scope && (
            <span className="wk-rev-tag">
              范围：{scopeLabel[source.usage_scope]}
            </span>
          )}
          {source.status && source.status !== "active" && (
            <span className="wk-archive-tag">{statusLabel[source.status]}</span>
          )}
          {source.added_date && (
            <span className="wk-rev-tag">{source.added_date}</span>
          )}
        </div>

        <h2 className="wk-doc-title">{source.title}</h2>
      </header>

      <div className="wk-doc-grid">
        <div className="wk-dossier-main">
          {source.kind === "note" && (
            <section className="wk-panel-card" aria-label="笔记原文">
              <div className="wk-panel-head">
                <h3>笔记原文</h3>
                {note.data && (
                  <span className="wk-rev-tag">
                    {note.data.format === "markdown" ? "Markdown" : "纯文本"}
                  </span>
                )}
              </div>
              {note.isLoading && <Loading label="正在读取原文" />}
              <WikiError error={note.error} retry={() => void note.refetch()} />

              {note.data && (
                <>
                  {block &&
                    (() => {
                      const hit = note.data.blocks.find(
                        (item) => item.anchor === block,
                      );
                      if (!hit) return null;
                      return (
                        <div className="wk-note-highlight" ref={targetBlockRef}>
                          <small>定位段落 · {hit.anchor}</small>
                          <p>{hit.text}</p>
                        </div>
                      );
                    })()}

                  {note.data.format === "markdown" ? (
                    <div className="wk-prose">
                      <Markdown text={note.data.text} />
                    </div>
                  ) : (
                    <pre className="wk-plain-text">{note.data.text}</pre>
                  )}

                  {note.data.blocks.length > 0 && (
                    <details className="wk-note-blocks">
                      <summary>
                        查看分段索引（{note.data.blocks.length} 段）
                      </summary>
                      <div className="wk-note-block-list">
                        {note.data.blocks.map((item) => (
                          <div
                            key={item.anchor}
                            className={`wk-note-block-item ${item.anchor === block ? "is-target" : ""}`}
                          >
                            <code>{item.anchor}</code>
                            <p>{item.text}</p>
                          </div>
                        ))}
                      </div>
                    </details>
                  )}

                  <form
                    className="wk-inline-organize"
                    onSubmit={(e) => void organizeNote(e)}
                  >
                    <input
                      type="text"
                      value={focus}
                      maxLength={300}
                      placeholder="可选：指定整理重点或主题方向…"
                      onChange={(e) => setFocus(e.target.value)}
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      icon={Sparkles}
                      busy={organizing}
                    >
                      整理到知识页
                    </Button>
                  </form>
                  <WikiError error={organizeError} />
                </>
              )}
            </section>
          )}

          <section className="wk-panel-card" aria-label="原文摘录">
            <div className="wk-panel-head">
              <h3>原文摘录</h3>
              <span className="wk-rev-tag">{source.excerpts.length} 条</span>
            </div>
            {source.excerpts.length === 0 ? (
              <p className="wiki-muted">该来源在此版本暂无摘录。</p>
            ) : (
              <div className="wk-excerpt-list">
                {source.excerpts.map((excerpt, index) => (
                  <WikiSourceRow
                    key={`${excerpt.anchor}-${index}`}
                    source={sourceExcerpt(source, excerpt)}
                    revision={snapshot}
                  />
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="wk-doc-rail">
          <div className="wk-rail-card">
            <div className="wk-rail-head">
              <BookOpen size={17} />
              <h3>引用此来源的知识页</h3>
              <span className="wk-rail-count">{uniquePages.length}</span>
            </div>
            {uniquePages.length === 0 ? (
              <p className="wiki-muted">暂未被知识页引用。</p>
            ) : (
              <div className="wk-link-group">
                {uniquePages.map((item) => (
                  <a
                    key={item.page_id}
                    className="wk-backlink-item"
                    href={wikiPageHref(item.page_id, snapshot)}
                  >
                    <span>
                      {item.page_title}
                      {item.page_status === "archived" ? "（已归档）" : ""}
                    </span>
                    <small>{item.count} 处</small>
                    <ArrowUpRight size={15} />
                  </a>
                ))}
              </div>
            )}
          </div>

          {relList.length > 0 && (
            <div className="wk-rail-card">
              <div className="wk-rail-head">
                <GitBranch size={17} />
                <h3>来源间关系</h3>
                <span className="wk-rail-count">{relList.length}</span>
              </div>
              <div className="wk-relation-list">
                {relList.map((rel, idx) => {
                  const otherId =
                    rel.from_source_id === source.id
                      ? rel.to_source_id || rel.to_source?.id
                      : rel.from_source_id || rel.from_source?.id;
                  const otherTitle =
                    rel.from_source_id === source.id
                      ? rel.to_title || rel.to_source?.title || otherId
                      : rel.from_title || rel.from_source?.title || otherId;
                  return (
                    <div key={rel.id || idx} className="wk-relation-item">
                      <div className="wk-relation-top">
                        <span className="wk-kind-pill" data-tone="teal">
                          {relationLabel[rel.relation_type] || rel.relation_type}
                        </span>
                        {otherId && (
                          <a
                            className="wk-link-btn"
                            href={wikiSourceHref(otherId, snapshot)}
                          >
                            {otherTitle}
                            <ArrowUpRight size={14} />
                          </a>
                        )}
                      </div>
                      {(rel.excerpt || rel.quote) && (
                        <p>{rel.excerpt || rel.quote}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </aside>
      </div>
    </article>
  );
}

function NoteImportModal({
  open,
  onClose,
  maxChars,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  maxChars: number;
  onCreated: (sourceId: string, revision?: number) => void;
}) {
  const showNotice = useApp((state) => state.showNotice);
  const fileRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState("");
  const [format, setFormat] = useState<"markdown" | "text">("markdown");
  const [text, setText] = useState("");
  const [autoOrganize, setAutoOrganize] = useState(true);
  const [focus, setFocus] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const loadFile = async (file: File) => {
    const content = await file.text();
    setText(content.slice(0, maxChars));
    if (!title.trim()) setTitle(file.name.replace(/\.(md|markdown|txt)$/i, ""));
    setFormat(/\.txt$/i.test(file.name) ? "text" : "markdown");
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await wikiMutation<{
        source_id: string;
        revision: number;
        created: boolean;
      }>("add_note_source", {
        title: title.trim(),
        format,
        text: text.trim(),
      });
      await refreshWikiWorkspace();

      if (autoOrganize) {
        try {
          const organized = await wikiMutation<WikiPublished>(
            "organize_notes",
            {
              sources: [{ kind: "note", source_id: saved.source_id }],
              focus: focus.trim() || undefined,
            },
            true,
          );
          await refreshWikiWorkspace();
          showNotice("笔记已收录并整理到知识页。");
          if (organized.pages?.[0]?.id) {
            onClose();
            location.hash = wikiPageHref(
              organized.pages[0].id,
              organized.revision,
            );
            return;
          }
        } catch {
          showNotice("原文已保存，模型整理失败，可在来源页重试。");
        }
      } else {
        showNotice(saved.created ? "笔记已收录。" : "已复用相同内容的笔记来源。");
      }

      onCreated(saved.source_id, saved.revision);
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
      title="收录笔记"
      wide
    >
      <form className="wk-note-form" onSubmit={(e) => void submit(e)}>
        <div className="wk-note-form-row">
          <FormField label="标题">
            <input
              type="text"
              required
              maxLength={200}
              value={title}
              placeholder="例如：对比实验记录"
              onChange={(e) => setTitle(e.target.value)}
            />
          </FormField>

          <div className="wk-note-form-tools">
            <div className="wk-segment" role="group" aria-label="文本格式">
              <button
                type="button"
                aria-pressed={format === "markdown"}
                onClick={() => setFormat("markdown")}
              >
                Markdown
              </button>
              <button
                type="button"
                aria-pressed={format === "text"}
                onClick={() => setFormat("text")}
              >
                纯文本
              </button>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".md,.markdown,.txt,text/markdown,text/plain"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void loadFile(f);
              }}
            />
            <Button
              type="button"
              variant="secondary"
              icon={Upload}
              onClick={() => fileRef.current?.click()}
            >
              导入文件
            </Button>
          </div>
        </div>

        <FormField
          label={`正文（${text.length} / ${maxChars}）`}
        >
          <textarea
            required
            rows={10}
            maxLength={maxChars}
            value={text}
            placeholder="粘贴 Markdown 或纯文本笔记内容…"
            onChange={(e) => setText(e.target.value)}
          />
        </FormField>

        <div className="wk-note-organize-opt">
          <label className="wk-check">
            <input
              type="checkbox"
              checked={autoOrganize}
              onChange={(e) => setAutoOrganize(e.target.checked)}
            />
            <span>收录后立即整理到知识页</span>
          </label>
          {autoOrganize && (
            <input
              type="text"
              value={focus}
              maxLength={300}
              placeholder="可选：整理重点…"
              onChange={(e) => setFocus(e.target.value)}
            />
          )}
        </div>

        <WikiError error={error} />

        <div className="wk-modal-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            disabled={!title.trim() || !text.trim()}
          >
            {autoOrganize ? "收录并整理" : "保存笔记"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
