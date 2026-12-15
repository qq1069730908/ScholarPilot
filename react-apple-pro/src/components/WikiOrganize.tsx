import { useDeferredValue, useState, type FormEvent } from "react";
import { FileText, MessageSquare, Plus, Sparkles, Trash2 } from "lucide-react";
import type { LibraryPaper, LibraryPaperDetail } from "../contracts/library";
import { cacheKey, queryClient, useApi, useSessions } from "../core/hooks";
import { useApp } from "../core/state";
import { parseSnapshot } from "../core/thread";
import { query, segment, type ThreadSnapshot } from "../core/types";
import {
  isWikiMessage,
  parseWikiPages,
  wikiApi,
  wikiHref,
  wikiMutation,
  wikiPageHref,
  type WikiCapabilities,
  type WikiDraft,
  type WikiPublished,
  type WikiSelection,
} from "../core/wiki";
import { Button, FormField, IconButton, Loading } from "./ui";
import { WikiError } from "./WikiEvidence";

type PaperChoice = {
  kind: "paper";
  paper: string;
  version: string;
  pages: string;
};
type ChatChoice = { kind: "chat"; session: string; messages: string[] };
type Choice = (PaperChoice | ChatChoice) & { key: string };
const paperPath = (paper: string) => `/api/library/papers/${segment(paper)}`;
const paperChoice = (paper = "", version = "", pages = ""): Choice => ({
  key: crypto.randomUUID(),
  kind: "paper",
  paper,
  version,
  pages,
});
const chatChoice = (session = "", messages: string[] = []): Choice => ({
  key: crypto.randomUUID(),
  kind: "chat",
  session,
  messages,
});

export function WikiOrganize({
  params,
  limits,
  target,
  autoPublish = false,
  onPublished,
}: {
  params: URLSearchParams;
  limits: WikiCapabilities;
  target?: string;
  autoPublish?: boolean;
  onPublished?: (result: WikiPublished) => void;
}) {
  const publishOnSubmit = autoPublish || !!onPublished;
  const [choices, setChoices] = useState<Choice[]>(() =>
    params.has("chat")
      ? [
          chatChoice(
            params.get("chat")!,
            params.has("message") ? [params.get("message")!] : [],
          ),
        ]
      : [
          paperChoice(
            params.get("paper") || "",
            params.get("pdf") || "",
            params.get("pages") || "",
          ),
        ],
  );
  const [focus, setFocus] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const notice = useApp((state) => state.showNotice);
  const change = (key: string, next: PaperChoice | ChatChoice) =>
    setChoices((rows) =>
      rows.map((row) => (row.key === key ? { ...next, key } : row)),
    );
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(undefined);
    let sources: WikiSelection[];
    try {
      sources = choices.map((row, index) => {
        if (row.kind === "chat") {
          if (!row.session || !row.messages.length)
            throw new Error(
              `请为材料 ${index + 1} 选择一段对话和要整理的消息。`,
            );
          return {
            kind: "chat",
            session_key: row.session,
            message_ids: row.messages,
          };
        }
        const paper = queryClient.getQueryData<LibraryPaperDetail>(
          cacheKey(paperPath(row.paper)),
        );
        const version = row.version || paper?.primary_version_id;
        const selected = paper?.versions.find((item) => item.id === version);
        if (!row.paper || !version || !selected?.available)
          throw new Error(`请为材料 ${index + 1} 选择可用的论文 PDF 版本。`);
        return {
          kind: "paper",
          paper_id: row.paper,
          version_id: version,
          pages: parseWikiPages(
            row.pages,
            limits.max_pdf_pages,
            selected.pages,
          ),
        };
      });
      const keys = sources.map((row) =>
        row.kind === "paper"
          ? `paper:${row.paper_id}:${row.version_id}`
          : `chat:${row.session_key}`,
      );
      if (new Set(keys).size !== keys.length)
        throw new Error(
          "请将同一 PDF 版本的页码或同一对话的消息合并到同一项材料。",
        );
    } catch (error) {
      setError(error);
      return;
    }
    const startingHash = location.hash;
    setBusy(true);
    try {
      const payload = { sources, focus: focus.trim() || undefined, page_id: target };
      if (publishOnSubmit) {
        const published = await wikiMutation<WikiPublished>("organize_notes", payload, true);
        if (onPublished) {
          onPublished(published);
          notice("选中的材料已整理到论文库知识页。");
        } else if (location.hash === startingHash)
          location.hash = published.pages[0] ? wikiPageHref(published.pages[0].id) : wikiHref();
        else notice("选中的材料已整理到论文库知识页。");
      } else {
        const draft = await wikiMutation<WikiDraft>("generate_draft", payload, true);
        if (location.hash === startingHash)
          location.hash = wikiHref({ tab: "drafts", draft: draft.id });
        else notice("知识页草稿已生成。");
      }
    } catch (error) {
      setError(error);
    } finally {
      await queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey[0] === cacheKey()[0] &&
          typeof queryKey[1] === "string" && queryKey[1].startsWith("/api/wiki/"),
      });
      setBusy(false);
    }
  };
  return (
    <form className={onPublished ? "wiki-form wiki-save-drawer" : "wiki-form"} onSubmit={(event) => void submit(event)}>
      {!onPublished && <div className="wiki-section-heading">
        <div>
          <h2>{target ? "用新材料更新知识页" : "从材料整理知识"}</h2>
        </div>
      </div>}
      <fieldset disabled={busy}>
        {choices.map((choice, index) => (
          <section className="wiki-choice" key={choice.key}>
            <div className="wiki-choice-heading">
              {choice.kind === "paper" ? (
                <FileText size={19} />
              ) : (
                <MessageSquare size={19} />
              )}
              <strong>
                材料 {index + 1} ·{" "}
                {choice.kind === "paper" ? "论文 PDF" : "历史对话"}
              </strong>
              <IconButton
                type="button"
                icon={Trash2}
                label={`移除材料 ${index + 1}`}
                disabled={choices.length === 1}
                onClick={() =>
                  setChoices((current) =>
                    current.filter((row) => row.key !== choice.key),
                  )
                }
              />
            </div>
            {choice.kind === "paper" ? (
              <PaperChoiceEditor
                value={choice}
                onChange={(next) => change(choice.key, next)}
                max={limits.max_pdf_pages}
              />
            ) : (
              <ChatChoiceEditor
                key={choice.session}
                value={choice}
                onChange={(next) => change(choice.key, next)}
                max={limits.max_chat_messages}
              />
            )}
          </section>
        ))}
        <div className="wiki-inline-actions wiki-add-materials">
          {limits.source_kinds.includes("paper") && (
            <Button
              type="button"
              icon={Plus}
              disabled={choices.length >= limits.max_selections}
              onClick={() => setChoices((rows) => [...rows, paperChoice()])}
            >
              添加论文
            </Button>
          )}
          {limits.source_kinds.includes("chat") && (
            <Button
              type="button"
              icon={Plus}
              disabled={choices.length >= limits.max_selections}
              onClick={() => setChoices((rows) => [...rows, chatChoice()])}
            >
              添加对话
            </Button>
          )}
          <span className="wiki-muted">
            {choices.length} / {limits.max_selections} 项材料
          </span>
        </div>
        <FormField label="整理重点（可选）">
          <textarea
            rows={3}
            maxLength={1200}
            value={focus}
            onChange={(event) => setFocus(event.target.value)}
            placeholder="例如：比较两种方法的实验条件和适用范围"
          />
        </FormField>
      </fieldset>
      <p className="wiki-muted">
        {publishOnSubmit
          ? "所选内容会发送给当前对话模型，整理后发布到 Wiki。"
          : "所选 PDF 页与消息正文会发送给当前配置的对话模型。草稿经确认发布后才会用于 Wiki 检索。"}
      </p>
      <WikiError error={error} />
      {!!error && !onPublished && (
        <a className="wiki-text-action" href={wikiHref({ tab: "drafts" })}>
          检查草稿列表，确认是否已生成
        </a>
      )}
      <div className={onPublished ? "wiki-save-footer glass-chrome" : "wiki-inline-actions"}>
        <Button type="submit" variant="primary" icon={Sparkles} busy={busy}>
          {busy ? "正在整理…" : onPublished ? "整理并发布" : autoPublish ? "整理并保存" : "生成草稿"}
        </Button>
        {busy && !onPublished && (
          <span className="wiki-muted" role="status">
            可能需要几分钟。刷新或断线后，请先查看草稿列表。
          </span>
        )}
      </div>
    </form>
  );
}

function PaperChoiceEditor({
  value,
  onChange,
  max,
}: {
  value: PaperChoice;
  onChange: (value: PaperChoice) => void;
  max: number;
}) {
  const [search, setSearch] = useState("");
  const term = useDeferredValue(search.trim());
  const papers = useApi<{ papers: LibraryPaper[] }>(
    `/api/library/papers?${query({ q: term || undefined })}`,
  );
  const paper = useApi<LibraryPaperDetail>(
    value.paper ? paperPath(value.paper) : null,
  );
  const version = value.version || paper.data?.primary_version_id || "";
  const versions = paper.data?.versions.filter((item) => item.available) || [];
  const selectedVersion = versions.find((item) => item.id === version);
  const matches = (papers.data?.papers || []).filter((item) => item.has_pdf);
  return (
    <>
      <div className="wiki-fields">
        <FormField label="搜索论文">
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="输入标题或关键词"
          />
        </FormField>
        <FormField label="论文">
          <select
            value={value.paper}
            onChange={(event) =>
              onChange({
                kind: "paper",
                paper: event.target.value,
                version: "",
                pages: "",
              })
            }
          >
            <option value="">选择已入库的论文</option>
            {value.paper &&
              !matches.some((item) => item.id === value.paper) && (
                <option value={value.paper}>
                  {paper.data?.title || "所选论文"}
                </option>
              )}
            {matches.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="PDF 版本">
          <select
            value={version}
            disabled={!versions.length}
            onChange={(event) =>
              onChange({ ...value, version: event.target.value, pages: "" })
            }
          >
            <option value="">
              {value.paper ? "选择 PDF 版本" : "请先选论文"}
            </option>
            {version && !selectedVersion && (
              <option value={version} disabled>
                {paper.isLoading ? "正在读取版本…" : "所选 PDF 不可用"}
              </option>
            )}
            {versions.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label || item.original_name || "PDF"} · {item.pages} 页
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="PDF 页码（可选）">
          <input
            value={value.pages}
            maxLength={180}
            placeholder="例如 2, 4–6"
            onChange={(event) =>
              onChange({ ...value, pages: event.target.value })
            }
          />
        </FormField>
      </div>
      <p className="wiki-muted">
        留空时读取前 {Math.min(selectedVersion?.pages || max, max)}{" "}
        页的有限文本。一次最多选 {max} 页。
      </p>
      <WikiError error={paper.error || papers.error} />
    </>
  );
}

function ChatChoiceEditor({
  value,
  onChange,
  max,
}: {
  value: ChatChoice;
  onChange: (value: ChatChoice) => void;
  max: number;
}) {
  const sessions = useSessions();
  const [cursor, setCursor] = useState<string>();
  const history = useApi<ThreadSnapshot>(
    value.session
      ? `/api/sessions/${segment(value.session)}/webui-thread?${query({ ...(cursor ? { before: cursor } : { direction: "latest" }), limit: 100 })}`
      : null,
    parseSnapshot,
  );
  const messages = history.data?.events.filter(isWikiMessage) || [];
  const toggle = (id: string) =>
    onChange({
      ...value,
      messages: value.messages.includes(id)
        ? value.messages.filter((current) => current !== id)
        : [...value.messages, id].slice(0, max),
    });
  return (
    <>
      <FormField label="对话">
        <select
          value={value.session}
          onChange={(event) =>
            onChange({
              kind: "chat",
              session: event.target.value,
              messages: [],
            })
          }
        >
          <option value="">选择一段历史对话</option>
          {value.session &&
            !sessions.data?.some(
              (session) => session.key === value.session,
            ) && <option value={value.session}>所选对话</option>}
          {sessions.data?.map((session) => (
            <option value={session.key} key={session.key}>
              {session.title || "未命名对话"}
            </option>
          ))}
        </select>
      </FormField>
      {value.session && (
        <div className="wiki-message-picker">
          <div className="wiki-inline-actions">
            <strong>选择消息</strong>
            <span className="wiki-muted">
              已选 {value.messages.length} / {max} 条
            </span>
            {!!value.messages.length && (
              <button
                type="button"
                className="wiki-text-action wiki-quiet-action"
                onClick={() => onChange({ ...value, messages: [] })}
              >
                清除所选
              </button>
            )}
          </div>
          {history.isLoading && <Loading label="正在读取对话" />}
          <WikiError
            error={history.error}
            retry={() => void history.refetch()}
          />
          {history.data && !messages.length && (
            <p className="wiki-muted">这段记录没有可引用的消息。</p>
          )}
          <div className="wiki-message-choices">
            {messages.map((message) => (
              <label key={message.projection_id}>
                <input
                  type="checkbox"
                  checked={value.messages.includes(message.projection_id!)}
                  disabled={
                    value.messages.length >= max &&
                    !value.messages.includes(message.projection_id!)
                  }
                  onChange={() => toggle(message.projection_id!)}
                />
                <span>
                  <strong>
                    {message.event === "user_message" ? "你" : "ScholarPilot"}
                  </strong>
                  {message.text}
                </span>
              </label>
            ))}
          </div>
          <div className="wiki-inline-actions">
            {cursor && (
              <Button type="button" onClick={() => setCursor(undefined)}>
                返回最新消息
              </Button>
            )}
            {history.data?.page?.has_more_before &&
              history.data.page.before_cursor && (
                <Button
                  type="button"
                  onClick={() => setCursor(history.data?.page?.before_cursor)}
                >
                  查看更早消息
                </Button>
              )}
          </div>
        </div>
      )}
    </>
  );
}
