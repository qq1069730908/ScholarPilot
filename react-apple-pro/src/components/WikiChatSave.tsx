import { useDeferredValue, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  NotebookText,
  Plus,
  Search,
} from "lucide-react";
import { cacheKey, queryClient, useApi, useConnection } from "../core/hooks";
import { useApp } from "../core/state";
import { segment } from "../core/types";
import {
  DEFAULT_WIKI_LIMITS,
  refreshWikiWorkspace,
  wikiApi,
  wikiErrorCode,
  wikiExcerptText,
  wikiMutation,
  wikiPageHref,
  WIKI_KINDS,
  type WikiCapabilities,
  type WikiChatSavePreview,
  type WikiPageSummary,
  type WikiPages,
  type WikiPublished,
} from "../core/wiki";
import { Button, Loading } from "./ui";
import { WikiError } from "./WikiEvidence";
import { WikiOrganize } from "./WikiOrganize";

export function WikiChatDrawer({
  sessionKey,
  messageId,
  conversation,
}: {
  sessionKey: string;
  messageId?: string;
  conversation?: boolean;
}) {
  const [selectMessages, setSelectMessages] = useState(false);
  const [published, setPublished] = useState<WikiPublished>();
  const showOrganizer = !messageId || selectMessages;
  const canSwitchMode = Boolean(conversation && messageId);
  const limits = useApi<WikiCapabilities>(
    showOrganizer ? wikiApi("capabilities") : null,
  );

  if (published)
    return (
      <PublishedPages
        published={published}
        onReset={() => setPublished(undefined)}
      />
    );
  return (
    <div className="wiki-chat-drawer-shell">
      {canSwitchMode && (
        <div
          className="wiki-drawer-mode-bar"
          role="tablist"
          aria-label="整理模式"
        >
          <button
            type="button"
            role="tab"
            aria-selected={!selectMessages}
            onClick={() => setSelectMessages(false)}
          >
            整理当前回答
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={selectMessages}
            onClick={() => setSelectMessages(true)}
          >
            选择多条消息
          </button>
        </div>
      )}
      {showOrganizer ? (
        <WikiOrganize
          params={(() => {
            const params = new URLSearchParams({ chat: sessionKey });
            if (messageId) params.set("message", messageId);
            return params;
          })()}
          limits={limits.data ?? DEFAULT_WIKI_LIMITS}
          onPublished={setPublished}
        />
      ) : (
        <WikiChatSave
          sessionKey={sessionKey}
          messageId={messageId!}
          onPublished={setPublished}
        />
      )}
    </div>
  );
}

function WikiChatSave({
  sessionKey,
  messageId,
  onPublished,
}: {
  sessionKey: string;
  messageId: string;
  onPublished: (result: WikiPublished) => void;
}) {
  const { ready } = useConnection();
  const notice = useApp((state) => state.showNotice);
  const payload = { session_key: sessionKey, message_id: messageId };
  const preview = useQuery({
    queryKey: cacheKey("wiki-chat-save-preview", sessionKey, messageId),
    queryFn: () =>
      wikiMutation<WikiChatSavePreview>("preview_chat_save", payload),
    enabled: ready,
    retry: false,
    refetchOnMount: "always",
  });
  const [selection, setSelection] = useState<{
    previewId: string;
    page: WikiPageSummary | null;
  }>();
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const lock = useRef(false);
  const q = useDeferredValue(search.trim());
  const source = preview.data;
  const selected =
    selection && selection.previewId === source?.preview_id
      ? selection.page
      : (source?.targets.find(
          (entry) => entry.id === source.recommended_page_id,
        ) ?? null);
  const limit = 8;
  const searchPages = useApi<WikiPages>(
    source && q
      ? wikiApi("pages", {
          q,
          status: "active",
          offset,
          limit,
          revision: source.revision || undefined,
          include_excerpt: "true",
        })
      : null,
  );
  const targets = q ? (searchPages.data?.pages ?? []) : (source?.targets ?? []);
  const code = wikiErrorCode(error || preview.error);
  const needsPreview =
    code === "SAVE_PREVIEW_CHANGED" ||
    code === "WIKI_CHANGED" ||
    code === "PAGE_NOT_CURRENT" ||
    code === "SOURCE_NO_LONGER_CURRENT";
  const refresh = () => {
    setError(undefined);
    setSelection(undefined);
    setOffset(0);
    if (code === "MESSAGE_UNAVAILABLE")
      void queryClient.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === cacheKey()[0] &&
          typeof queryKey[1] === "string" &&
          queryKey[1].startsWith(
            `/api/sessions/${segment(sessionKey)}/webui-thread`,
          ),
      });
    void preview.refetch();
  };
  const save = async () => {
    if (!source || lock.current || needsPreview) return;
    lock.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const result = await wikiMutation<WikiPublished>(
        "save_chat_answer",
        {
          ...payload,
          preview_id: source.preview_id,
          page_id: selected?.id ?? null,
        },
        true,
      );
      onPublished(result);
      notice("回答已整理并发布。");
      void refreshWikiWorkspace();
    } catch (cause) {
      setError(cause);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };

  return (
    <div className="wiki-save-drawer">
      {preview.isFetching && <Loading label="正在读取保存预览" />}
      {!ready && <p className="wiki-muted">连接本机服务后可继续。</p>}
      <WikiError error={preview.error} retry={refresh} />
      {source && (
        <>
          <section className="wiki-save-section" aria-label="回答摘录">
            <h2>回答摘录</h2>
            <p className="wiki-save-excerpt">{wikiExcerptText(source.answer_excerpt)}</p>
          </section>
          <section className="wiki-save-section" aria-label="论文出处">
            <div className="wiki-evidence-heading">
              <h2>论文出处</h2>
              <span className="wiki-muted">{source.evidence.length}</span>
            </div>
            {!source.evidence.length && (
              <p className="wiki-muted">未找到可核对的论文出处。</p>
            )}
            {source.evidence.map((item, i) => (
              <div
                className="wiki-save-evidence"
                key={`${item.title}-${item.anchor}-${i}`}
              >
                <strong>{item.title}</strong>
                <small>
                  {item.locator.kind === "paper" && item.locator.page
                    ? `第 ${item.locator.page} 页`
                    : item.anchor}
                </small>
                <p>{item.excerpt}</p>
              </div>
            ))}
          </section>
          <section className="wiki-save-section" aria-label="保存目标">
            <h2>保存目标</h2>
            <label className="wiki-search">
              <Search size={17} />
              <input
                aria-label="搜索目标知识页"
                placeholder="搜索已有知识页"
                value={search}
                maxLength={4000}
                disabled={saving}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setOffset(0);
                }}
              />
            </label>
            {searchPages.isLoading && <Loading label="正在搜索知识页" />}
            <WikiError
              error={searchPages.error}
              retry={() => void searchPages.refetch()}
            />
            <fieldset disabled={saving || preview.isFetching}>
              <legend className="sr-only">选择保存目标</legend>
              <label className="wiki-picker-row">
                <input
                  type="radio"
                  name="wiki-save-target"
                  checked={!selected}
                  onChange={() =>
                    setSelection({ previewId: source.preview_id, page: null })
                  }
                />
                <Plus size={16} />
                <span>新建专题</span>
              </label>
              {selected &&
                !targets.some((entry) => entry.id === selected.id) && (
                  <SaveTarget
                    entry={selected}
                    checked
                    onChange={() => undefined}
                  />
                )}
              {targets.map((entry) => (
                <SaveTarget
                  key={entry.id}
                  entry={entry}
                  checked={selected?.id === entry.id}
                  onChange={() =>
                    setSelection({ previewId: source.preview_id, page: entry })
                  }
                />
              ))}
            </fieldset>
            {q && searchPages.data?.total === 0 && (
              <p className="wiki-muted">没有匹配的知识页。</p>
            )}
            {q && (offset > 0 || (searchPages.data?.total ?? 0) > limit) && (
              <div className="wiki-pagination">
                <Button
                  variant="ghost"
                  icon={ArrowLeft}
                  aria-label="上一页目标"
                  disabled={!offset || saving}
                  onClick={() => setOffset(Math.max(0, offset - limit))}
                />
                <Button
                  variant="ghost"
                  icon={ArrowRight}
                  aria-label="下一页目标"
                  disabled={
                    saving ||
                    !searchPages.data ||
                    offset + limit >= searchPages.data.total
                  }
                  onClick={() => setOffset(offset + limit)}
                />
              </div>
            )}
          </section>
          <WikiError
            error={error}
            retry={
              needsPreview || code === "MESSAGE_UNAVAILABLE"
                ? refresh
                : undefined
            }
          />
          <div className="wiki-save-footer glass-chrome">
            {needsPreview || code === "MESSAGE_UNAVAILABLE" ? (
              <Button onClick={refresh} disabled={preview.isFetching}>
                重新预览
              </Button>
            ) : (
              <Button
                variant="primary"
                icon={NotebookText}
                busy={saving}
                disabled={!ready || preview.isFetching || !!preview.error}
                onClick={() => void save()}
              >
                {saving ? "整理中…" : "整理并发布"}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function PublishedPages({
  published,
  onReset,
}: {
  published: WikiPublished;
  onReset: () => void;
}) {
  return (
    <div className="wiki-save-drawer">
      <div className="wiki-save-feedback">
        <span className="wiki-save-feedback-badge" aria-hidden="true">
          <Check size={18} />
        </span>
        <div>
          <h2>已发布到科研 Wiki</h2>
          <span className="wiki-muted">版本 {published.revision}</span>
        </div>
      </div>
      <div className="wiki-save-published-list">
        {published.pages.map((entry) => (
          <a
            key={entry.id}
            className="wiki-backlink"
            href={wikiPageHref(entry.id, published.revision)}
          >
            <BookOpen size={17} />
            <span>{entry.title}</span>
            <ArrowUpRight size={15} />
          </a>
        ))}
      </div>
      <div className="wiki-save-footer glass-chrome">
        <Button variant="secondary" onClick={onReset}>
          继续整理
        </Button>
      </div>
    </div>
  );
}

function SaveTarget({
  entry,
  checked,
  onChange,
}: {
  entry: WikiPageSummary;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="wiki-picker-row wiki-save-target">
      <input
        type="radio"
        name="wiki-save-target"
        checked={checked}
        onChange={onChange}
      />
      <BookOpen size={16} />
      <span>
        <strong>{entry.title}</strong>
        {entry.excerpt && (
          <span className="wiki-home-excerpt">{wikiExcerptText(entry.excerpt)}</span>
        )}
      </span>
      <small>{WIKI_KINDS[entry.kind]}</small>
    </label>
  );
}
