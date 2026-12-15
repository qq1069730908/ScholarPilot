import { useEffect, useState } from "react";
import { Check, FilePenLine, History, Send, Trash2 } from "lucide-react";
import { cacheKey, queryClient, useApi } from "../core/hooks";
import { useApp } from "../core/state";
import {
  draftOrigin,
  wikiApi,
  wikiErrorCode,
  wikiHref,
  wikiMutation,
  wikiPageHref,
  type WikiDraft,
  type WikiDraftSummary,
  type WikiPublished,
} from "../core/wiki";
import { Markdown } from "./Markdown";
import { Button, Empty, FormField, Loading, Modal } from "./ui";
import { WikiError, WikiSourceRow } from "./WikiEvidence";

export const wikiDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" });
};
const draftsPath = wikiApi("drafts");
const refreshDrafts = () =>
  queryClient.invalidateQueries({ queryKey: cacheKey(draftsPath) });
const refreshPublished = () =>
  queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === cacheKey()[0] &&
      typeof queryKey[1] === "string" &&
      queryKey[1].startsWith("/api/wiki/"),
  });

export function WikiDrafts({ id }: { id?: string }) {
  const list = useApi<{ drafts: WikiDraftSummary[] }>(draftsPath);
  const detail = useApi<WikiDraft>(id ? wikiApi("draft", { id }) : null);
  return (
    <div className="wiki-split wiki-drafts">
      <aside className="wiki-index" aria-label="草稿列表">
        <div className="wiki-index-label">
          <h2>待审草稿</h2>
          <button
            type="button"
            className="wiki-text-action"
            onClick={() => void list.refetch()}
          >
            刷新
          </button>
        </div>
        {list.isLoading && <Loading label="正在加载草稿" />}
        <WikiError error={list.error} retry={() => void list.refetch()} />
        {list.data?.drafts.length === 0 && (
          <p className="wiki-muted">暂无待审草稿。</p>
        )}
        {list.data?.drafts.map((draft) => (
          <a
            className="wiki-index-row"
            aria-current={id === draft.id ? "page" : undefined}
            key={draft.id}
            href={wikiHref({ tab: "drafts", draft: draft.id })}
          >
            <FilePenLine size={18} />
            <span>
              <strong>{draft.titles[0] || "未命名草稿"}</strong>
              <small>
                {draft.status === "stale"
                  ? "待更新"
                  : `${draft.titles.length} 个知识页`}{" "}
                · {wikiDate(draft.updated_at)}
              </small>
            </span>
          </a>
        ))}
      </aside>
      <div className="wiki-workspace">
        {!id ? (
          <Empty
            title="审阅待发布的知识"
            icon={FilePenLine}
            action={
              <a
                className="wiki-text-action"
                href={wikiHref({ tab: "organize" })}
              >
                从材料生成草稿
              </a>
            }
          >
            选择一份草稿，修改正文、核对出处后再发布。
          </Empty>
        ) : detail.isLoading ? (
          <Loading label="正在加载草稿详情" />
        ) : detail.error ? (
          <WikiError error={detail.error} retry={() => void detail.refetch()} />
        ) : (
          detail.data && (
            <WikiDraftEditor
              key={`${detail.data.id}:${detail.data.edit_version}:${detail.data.status}`}
              draft={detail.data}
              reload={() => void detail.refetch()}
            />
          )
        )}
      </div>
    </div>
  );
}

function WikiDraftEditor({
  draft,
  reload,
}: {
  draft: WikiDraft;
  reload: () => void;
}) {
  const [pages, setPages] = useState(draft.pages);
  const [baseline, setBaseline] = useState(draft.pages);
  const [editVersion, setEditVersion] = useState(draft.edit_version);
  const [pageId, setPageId] = useState(draft.pages[0]?.id || "");
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [confirm, setConfirm] = useState<"publish" | "discard">();
  const notice = useApp((state) => state.showNotice);
  const page = pages.find((item) => item.id === pageId);
  const active = draft.status === "draft";
  const dirty = pages !== baseline || !!excluded.length;
  const keep = pages.filter((item) => !excluded.includes(item.id));
  const conflict = wikiErrorCode(error);
  const stale = draft.status === "stale" || conflict === "WIKI_CHANGED";
  const editable = active && !busy && !stale && conflict !== "DRAFT_CHANGED";
  const update = (changes: Partial<WikiDraft["pages"][number]>) =>
    setPages((rows) =>
      rows.map((item) => (item.id === pageId ? { ...item, ...changes } : item)),
    );
  useEffect(() => {
    if (!dirty) return;
    const warning = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", warning);
    return () => window.removeEventListener("beforeunload", warning);
  }, [dirty]);
  const run = async (action: "save" | "publish" | "discard") => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    const startingHash = location.hash;
    let saved: WikiDraft | undefined;
    const path = wikiApi("draft", { id: draft.id });
    try {
      if (action === "discard") {
        await wikiMutation("discard_draft", {
          id: draft.id,
          edit_version: editVersion,
        });
        if (location.hash === startingHash)
          location.hash = wikiHref({ tab: "drafts" });
        await refreshDrafts();
        queryClient.removeQueries({ queryKey: cacheKey(path), exact: true });
        notice("已丢弃草稿。");
        return;
      }
      if (dirty || action === "save")
        saved = await wikiMutation<WikiDraft>("edit_draft", {
          id: draft.id,
          edit_version: editVersion,
          pages: keep.map(({ id, title, markdown, citations }) => ({
            id,
            title,
            markdown,
            citations,
          })),
        });
      if (action === "save") {
        queryClient.setQueryData(cacheKey(path), saved);
        await refreshDrafts();
        notice("已保存 Wiki 草稿。");
      } else {
        const result = await wikiMutation<WikiPublished>("publish_draft", {
          id: draft.id,
          edit_version: saved?.edit_version ?? editVersion,
        });
        if (location.hash === startingHash)
          location.hash = result.pages[0]?.id
            ? wikiPageHref(result.pages[0].id)
            : wikiHref();
        await refreshPublished();
        notice(`已发布 Wiki 版本 ${result.revision}。`);
      }
    } catch (error) {
      setError(error);
      if (saved) {
        // A successful edit advanced the version even if publication failed.
        setEditVersion(saved.edit_version);
        setBaseline(saved.pages);
        setPages(saved.pages);
        setExcluded([]);
        if (!saved.pages.some((row) => row.id === pageId))
          setPageId(saved.pages[0]?.id || "");
        void refreshDrafts();
      }
    } finally {
      setBusy(false);
    }
  };
  const canEdit = editable;
  return (
    <div className="wiki-draft-editor">
      <div className="wiki-section-heading">
        <div>
          <h2>审阅草稿</h2>
          <p>
            基于 Wiki 版本 {draft.base_revision} · {wikiDate(draft.updated_at)}
          </p>
        </div>
        {draft.status !== "published" && (
          <Button
            icon={Trash2}
            disabled={busy || conflict === "DRAFT_CHANGED"}
            onClick={() => setConfirm("discard")}
          >
            丢弃
          </Button>
        )}
      </div>
      {stale && (
        <div className="wiki-notice">
          Wiki 已有更新。这份草稿仍可查看，请以最新资料重新整理或修订。{" "}
          <a href={wikiHref()}>查看已发布知识</a>
        </div>
      )}
      {draft.status === "published" && (
        <div className="wiki-notice">
          此草稿已发布为版本 {draft.published_revision}。
          {page && (
            <a
              href={wikiPageHref(
                page.id,
                draft.published_revision ?? undefined,
              )}
            >
              {" "}
              查看发布页
            </a>
          )}
        </div>
      )}
      <div className="wiki-edit-tabs" aria-label="草稿中的知识页">
        {pages.map((item) => (
          <button
            type="button"
            key={item.id}
            aria-pressed={item.id === pageId}
            onClick={() => setPageId(item.id)}
          >
            <span>{item.title || "未命名"}</span>
            <small>
              {excluded.includes(item.id)
                ? "不保留"
                : item.change === "add"
                  ? "新增"
                  : "更新"}
            </small>
          </button>
        ))}
      </div>
      {page && (
        <>
          {active && (
            <label className="wiki-check">
              <input
                type="checkbox"
                checked={!excluded.includes(page.id)}
                disabled={!canEdit}
                onChange={(event) =>
                  setExcluded((rows) =>
                    event.target.checked
                      ? rows.filter((id) => id !== page.id)
                      : [...rows, page.id],
                  )
                }
              />
              保留这页
            </label>
          )}
          <FormField label="标题">
            <input
              value={page.title}
              readOnly={!canEdit}
              maxLength={220}
              onChange={(event) => update({ title: event.target.value })}
            />
          </FormField>
          <FormField label="正文（Markdown）">
            <textarea
              className="wiki-markdown-editor"
              value={page.markdown}
              readOnly={!canEdit}
              rows={12}
              maxLength={18000}
              onChange={(event) => update({ markdown: event.target.value })}
            />
          </FormField>
          {active && (
            <p className="wiki-muted">
              保留正文中的 <code>[^SRC-0001]</code>{" "}
              这类引用标记。若移除某个来源的全部引用，也请删除正文对应标记。
            </p>
          )}
          {page.previous && (
            <details className="wiki-previous">
              <summary>
                <History size={17} />
                查看修订前正文
              </summary>
              <h3>{page.previous.title}</h3>
              <Markdown text={page.previous.markdown} />
            </details>
          )}
          <section className="wiki-draft-citations" aria-label="草稿引用">
            <h3>核对引用</h3>
            {(baseline.find((item) => item.id === pageId)?.citations || []).map(
              (citation, index) => {
                const match = (other: typeof citation) =>
                  other.source_id === citation.source_id &&
                  other.anchor === citation.anchor &&
                  other.quote === citation.quote;
                const source = draftOrigin(
                  draft.sources[citation.source_id],
                  citation,
                );
                return (
                  <div
                    className="wiki-draft-source"
                    key={`${citation.source_id}-${index}`}
                  >
                    <label className="wiki-check">
                      <input
                        type="checkbox"
                        checked={page.citations.some(match)}
                        disabled={!canEdit}
                        onChange={(event) =>
                          update({
                            citations: event.target.checked
                              ? [...page.citations, citation]
                              : page.citations.filter((other) => !match(other)),
                          })
                        }
                      />
                      {citation.source_id}
                    </label>
                    {source ? (
                      <WikiSourceRow source={source} />
                    ) : (
                      <blockquote>{citation.quote}</blockquote>
                    )}
                  </div>
                );
              },
            )}
          </section>
        </>
      )}
      <WikiError
        error={error}
        retry={conflict === "DRAFT_CHANGED" ? reload : undefined}
      />
      {active && !stale && (
        <div className="wiki-inline-actions wiki-editor-actions">
          <Button
            icon={Check}
            disabled={!dirty || !keep.length || !canEdit}
            onClick={() => void run("save")}
          >
            保存草稿
          </Button>
          <Button
            icon={Send}
            variant="primary"
            disabled={!keep.length || !canEdit}
            busy={busy}
            onClick={() => setConfirm("publish")}
          >
            发布 {keep.length} 页
          </Button>
        </div>
      )}
      <Modal
        open={!!confirm}
        onOpenChange={(open) => {
          if (!open) setConfirm(undefined);
        }}
        title={
          confirm === "discard"
            ? "丢弃这份草稿？"
            : `发布 ${keep.length} 个知识页？`
        }
        description={
          confirm === "discard"
            ? "草稿及未保存的改动将被删除。"
            : "发布后的内容会用于 Wiki 问答。使用 Wiki 的对话也可以引用它。"
        }
      >
        <div className="modal-footer">
          <Button onClick={() => setConfirm(undefined)}>取消</Button>
          <Button
            variant={confirm === "discard" ? "danger" : "primary"}
            onClick={() => {
              const next = confirm;
              setConfirm(undefined);
              if (next) void run(next);
            }}
          >
            {confirm === "discard" ? "丢弃草稿" : "确认发布"}
          </Button>
        </div>
      </Modal>
    </div>
  );
}
