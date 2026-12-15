import {
  ArrowUpRight,
  BookOpen,
  FileText,
  MessageSquare,
  NotebookText,
} from "lucide-react";
import { useState } from "react";
import { ApiError } from "../core/gateway";
import { useApi } from "../core/hooks";
import { useApp } from "../core/state";
import { query } from "../core/types";
import {
  chatMessageHref,
  wikiApi,
  wikiPageHref,
  wikiPaperHref,
  wikiMutation,
  wikiSourceHref,
  WIKI_KINDS,
  type WikiEntry,
  type WikiLibraryIndex,
  type WikiSource,
  type WikiSourceDetail,
} from "../core/wiki";
import { ErrorState, Loading } from "./ui";

export function WikiError({
  error,
  retry,
}: {
  error: unknown;
  retry?: () => void;
}) {
  if (!error) return null;
  return (
    <div className="wiki-error">
      <ErrorState error={error} retry={retry} />
      {error instanceof ApiError && !!error.issues.length && (
        <ul>
          {error.issues.map((issue, i) => (
            <li key={i}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function WikiOrigin({ source, revision }: { source: WikiSource; revision?: number }) {
  const setPanel = useApp((state) => state.setPanel);
  const locator = source.locator;
  if (source.original_available === false)
    return <span className="wiki-muted">原件无法打开</span>;
  if (locator.kind === "note")
    return <a className="wiki-text-action" href={wikiSourceHref(locator.source_id, revision, locator.block_id)}>
      {locator.block_id ? "定位原文段落" : "查看笔记原文"}<ArrowUpRight size={15} />
    </a>;
  if (locator.kind === "chat")
    return (
      <a
        className="wiki-text-action"
        href={chatMessageHref(locator.session_key, locator.message_id)}
      >
        {locator.message_id ? "定位对话消息" : "打开对话"}
        <ArrowUpRight size={15} />
      </a>
    );
  if (locator.field || !locator.version_id)
    return (
      <a className="wiki-text-action" href={"#/library?" + query({ paper: locator.paper_id })}>
        查看论文资料 <ArrowUpRight size={15} />
      </a>
    );
  return (
    <button
      type="button"
      className="wiki-text-action"
      onClick={() =>
        setPanel({
          kind: "paper",
          title: source.title,
          paperId: locator.paper_id,
          versionId: locator.version_id,
          documentUrl: locator.document_url?.startsWith("/api/library/papers/") ? locator.document_url : undefined,
          page: locator.page,
        })
      }
    >
      {locator.page ? `打开 PDF 第 ${locator.page} 页` : "打开 PDF"}
      <ArrowUpRight size={15} />
    </button>
  );
}

export function WikiSourceRow({
  source,
  onMore,
  revision,
}: {
  source: WikiSource;
  onMore?: (id: string) => void;
  revision?: number;
}) {
  const Icon = source.kind === "paper" ? FileText : source.kind === "note" ? NotebookText : MessageSquare;
  return (
    <article className="wiki-source-row">
      <div className="wiki-origin-title">
        <Icon size={17} />
        <strong>{source.title}</strong>
      </div>
      {source.quote && <blockquote>{source.quote}</blockquote>}
      <div className="wiki-inline-actions">
        <WikiOrigin source={source} revision={revision} />
        {onMore && (
          <button
            type="button"
            className="wiki-text-action wiki-quiet-action"
            onClick={() => onMore(source.id)}
          >
            {source.id} · 查看摘录
          </button>
        )}
      </div>
    </article>
  );
}

export function sourceExcerpt(source: WikiSourceDetail, excerpt: WikiSourceDetail["excerpts"][number]): WikiSource {
  const { anchor, quote, ...locator } = excerpt;
  return { ...source, anchor, quote, locator: { ...source.locator, ...locator } as WikiSource["locator"] };
}

export function WikiEvidence({
  sources,
  revision,
  sourceId,
  onSource,
  browsable = false,
}: {
  sources: WikiSource[];
  revision?: number;
  sourceId?: string;
  onSource?: (id: string) => void;
  browsable?: boolean;
}) {
  const all = useApi<WikiSourceDetail>(
    sourceId && revision ? wikiApi("source", { id: sourceId, revision }) : null,
  );
  const [expandedSource, setExpandedSource] = useState("");
  const showAll = !!sourceId && expandedSource === sourceId;
  const usages = showAll ? all.data?.used_in ?? [] : [];
  const citingPages = new Map(usages.map((use) => [use.page_id, use]));
  const selected = sourceId
    ? sources.filter((source) => source.id === sourceId)
    : sources;
  const rows =
    sourceId && showAll && all.data
      ? all.data.excerpts.map((excerpt) => sourceExcerpt(all.data!, excerpt))
      : selected;
  return (
    <aside className="wiki-evidence" aria-label="引用与出处">
      <div className="wiki-evidence-heading">
        <h2>{sourceId ? `${sourceId} · 引用出处` : "引用与出处"}</h2>
        {sourceId && (
          <button
            type="button"
            className="wiki-text-action"
            onClick={() => {
              setExpandedSource("");
              onSource?.("");
            }}
          >
            全部来源
          </button>
        )}
      </div>
      {!rows.length && (
        <p className="wiki-muted">
          {sourceId ? "当前页面没有该来源的摘录。" : "暂无引用。"}
        </p>
      )}
      {rows.map((source, index) => (
        <WikiSourceRow
          key={`${source.id}-${source.anchor}-${index}`}
          source={source}
          revision={revision}
          onMore={!sourceId ? onSource : undefined}
        />
      ))}
      {sourceId && revision && !showAll && (
        <button
          type="button"
          className="wiki-text-action"
          onClick={() => setExpandedSource(sourceId)}
        >
          查看此版本使用的全部摘录
        </button>
      )}
      {sourceId && browsable && <a className="wiki-text-action" href={wikiSourceHref(sourceId, revision)}>来源详情<ArrowUpRight size={15} /></a>}
      {sourceId && showAll && all.isLoading && <Loading label="正在加载摘录" />}
      {sourceId && showAll && (
        <WikiError error={all.error} retry={() => void all.refetch()} />
      )}
      {!!citingPages.size && (
        <section aria-label="引用此来源的知识页">
          <h3 className="section-title">引用此来源的知识页</h3>
          {all.data?.usage_scope === "title" && <p className="wiki-muted">此版本只引用了论文题名。</p>}
          {all.data?.usage_scope === "abstract" && <p className="wiki-muted">此版本的论文依据限于题名和摘要。</p>}
          {[...citingPages.values()].map((use) => (
            <a key={use.page_id} className="wiki-backlink" href={wikiPageHref(use.page_id, revision)}>
              <BookOpen size={16} />{use.page_title}{use.page_status === "archived" && <small>已归档</small>}
            </a>
          ))}
        </section>
      )}
    </aside>
  );
}

export function PaperWikiLinks({
  paperId,
  versionId,
  onNavigate,
  autoIndex = false,
}: {
  paperId: string;
  versionId?: string;
  onNavigate: () => void;
  autoIndex?: boolean;
}) {
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<unknown>();
  const index = useApi<WikiLibraryIndex>(
    autoIndex ? wikiApi("library-index", { paper_id: paperId }) : null, undefined, 4000,
  );
  const pending = index.data?.papers.some(({ status }) => status === "queued" || status === "processing");
  const failure = index.data?.papers.find(({ status }) => status === "failed");
  const coverage = versionId ? index.data?.papers.find((paper) => paper.version_id === versionId)?.coverage : undefined;
  const unreadable = coverage?.unreadable_pages ?? [];
  const visibleUnreadable = unreadable.slice(0, 8);
  const links = useApi<{
    revision: number;
    pages: (WikiEntry & { citations: WikiSource[] })[];
  }>(wikiApi("paper-links", { paper_id: paperId }), undefined, autoIndex ? 4500 : false);
  const retry = async () => {
    setRetrying(true);
    setRetryError(undefined);
    try {
      await wikiMutation("retry_paper", { paper_id: paperId });
      await index.refetch();
    } catch (error) {
      setRetryError(error);
    } finally {
      setRetrying(false);
    }
  };
  return (
    <section className="paper-wiki-links">
      <div className="wiki-evidence-heading">
        <h3 className="section-title">关联知识页</h3>
        {versionId && !autoIndex && (
          <a
            className="wiki-text-action"
            href={wikiPaperHref(paperId, versionId)}
            onClick={onNavigate}
          >
            <NotebookText size={17} />
            整理到 Wiki
          </a>
        )}
      </div>
      {typeof coverage?.pages === "number" && coverage.pages > 0 && typeof coverage.text_pages === "number" && (
        <p className="wiki-muted">
          PDF 可检索内容 {coverage.text_pages} / {coverage.pages} 页
          {visibleUnreadable.length > 0 && <>。未完整读出第 {visibleUnreadable.join("、")} 页</>}
          {unreadable.length > visibleUnreadable.length && <>，另有 {unreadable.length - visibleUnreadable.length} 页</>}
        </p>
      )}
      {pending && <p className="wiki-muted" role="status">模型正在后台整理这篇论文。</p>}
      {failure && (
        <div className="wiki-inline-actions">
          <p className="wiki-muted">{failure.error || "整理失败"}</p>
          <button type="button" className="wiki-text-action" disabled={retrying} onClick={() => void retry()}>
            {retrying ? "正在重试" : "重试整理"}
          </button>
        </div>
      )}
      <WikiError error={retryError} />
      {links.isLoading && <Loading label="正在查找关联知识页" />}
      <WikiError error={links.error} retry={() => void links.refetch()} />
      {links.data?.pages.length === 0 && !pending && !failure && (
        <p className="wiki-muted">还没有知识页引用这篇论文。</p>
      )}
      {links.data?.pages.map((entry) => (
        <a
          className="wiki-backlink"
          key={entry.id}
          href={wikiPageHref(entry.id, links.data?.revision)}
          onClick={onNavigate}
        >
          <BookOpen size={17} />
          <span>{entry.title}</span>
          <small>
            {WIKI_KINDS[entry.kind]} · {entry.citations.length} 处引用
          </small>
          <ArrowUpRight size={15} />
        </a>
      ))}
    </section>
  );
}
