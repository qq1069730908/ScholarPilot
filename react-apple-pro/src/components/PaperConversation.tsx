import { useEffect, useRef } from "react";
import { ArrowUp, MessageSquareText, Quote, X } from "lucide-react";
import type { PaperDiscussion, PaperSelection } from "../contracts/paper";
import { Badge, Button, ErrorState, IconButton, Loading } from "./ui";
import { Markdown } from "./Markdown";
import { ComposerAccess, ComposerModel, type ComposerOptions } from "./ComposerOptions";

export function PaperConversation({
  turns,
  pending,
  draft,
  excerpt,
  error,
  historyError,
  loading,
  disabled,
  sessionKey,
  onDraft,
  onClearExcerpt,
  onSend,
  onLocate,
  onRetry,
  composer,
  onSettings,
}: {
  turns: PaperDiscussion[];
  pending: { question: string; excerpt?: PaperSelection } | null;
  draft: string;
  excerpt?: PaperSelection;
  error: string;
  historyError: unknown;
  loading: boolean;
  disabled: boolean;
  sessionKey?: string;
  onDraft: (value: string) => void;
  onClearExcerpt: () => void;
  onSend: () => void;
  onLocate: (
    item: { page: number; rects: PaperSelection["rects"] },
    versionId?: string,
  ) => void;
  onRetry: () => void;
  composer: ComposerOptions;
  onSettings: () => void;
}) {
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const tail = turns.at(-1)?.id;
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [tail, pending]);
  useEffect(() => {
    if (excerpt) input.current?.focus();
  }, [excerpt]);
  return (
    <div className="paper-chat">
      <header className="paper-chat-heading">
        <MessageSquareText size={19} aria-hidden />
        <h2>论文对话</h2>
        <span>基于原文</span>
      </header>
      <div
        className="paper-chat-log"
        ref={log}
        role="log"
        aria-label="论文对话记录"
        aria-live="polite"
      >
        {loading && <Loading label="正在加载对话" />}
        {!!historyError && <ErrorState error={historyError} retry={onRetry} />}
        {!turns.length && !pending && !loading && !historyError && (
          <div className="paper-chat-empty">
            <MessageSquareText size={36} strokeWidth={1.4} aria-hidden />
            <h3>聊聊这篇论文</h3>
            <p>可以直接提问，也可以选中原文后再问这段。</p>
          </div>
        )}
        {turns.map((turn) => (
          <article className="paper-chat-turn" key={turn.id}>
            <div className="paper-chat-question">
              {turn.selection_attached !== false && turn.selection?.quote && (
                <button
                  type="button"
                  className="paper-chat-excerpt"
                  onClick={() => onLocate(turn.selection, turn.version_id)}
                >
                  <Quote size={14} aria-hidden />
                  <span>
                    第 {turn.selection.page} 页 · {turn.selection.quote}
                  </span>
                </button>
              )}
              <p>{turn.question}</p>
            </div>
            <div className="paper-chat-answer">
              <div className="paper-chat-byline">
                ScholarPilot {turn.insufficient && <Badge>依据不足</Badge>}
              </div>
              <Markdown text={turn.answer} sessionKey={sessionKey} />
              {!!turn.evidence.length && (
                <div className="paper-chat-citations" aria-label="原文依据">
                  {turn.evidence.map((source, index) => (
                    <button
                      key={index}
                      type="button"
                      className="text-link"
                      title={source.quote}
                      onClick={() => onLocate(source, turn.version_id)}
                    >
                      原文第 {source.page} 页
                    </button>
                  ))}
                </div>
              )}
            </div>
          </article>
        ))}
        {pending && (
          <article className="paper-chat-turn">
            <div className="paper-chat-question">
              {pending.excerpt && (
                <span className="paper-chat-excerpt">
                  <Quote size={14} aria-hidden />
                  <span>
                    第 {pending.excerpt.page} 页 · {pending.excerpt.quote}
                  </span>
                </span>
              )}
              <p>{pending.question}</p>
            </div>
            <div className="paper-chat-answer">
              <Loading label="正在查阅原文并回答" />
            </div>
          </article>
        )}
      </div>
      <form
        className="paper-chat-composer"
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled && !pending && draft.trim()) onSend();
        }}
      >
        {error && (
          <p className="paper-chat-error" role="alert">
            {error}
          </p>
        )}
        {excerpt && (
          <div className="paper-chat-attachment">
            <Quote size={15} aria-hidden />
            <span title={excerpt.quote}>
              第 {excerpt.page} 页 · {excerpt.quote}
            </span>
            <IconButton
              type="button"
              icon={X}
              label="移除选段"
              onClick={onClearExcerpt}
            />
          </div>
        )}
        <div className="paper-chat-input">
          <textarea
            ref={input}
            aria-label="向论文提问"
            placeholder="向这篇论文提问…"
            value={draft}
            maxLength={4000}
            rows={1}
            onChange={(event) => onDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                if (!disabled && !pending && draft.trim()) onSend();
              }
            }}
          />
          <div className="paper-chat-controls">
            <ComposerAccess options={composer} />
            <div className="paper-chat-controls-right">
              <ComposerModel options={composer} onSettings={onSettings} />
              <Button
                type="submit"
                className="paper-chat-send"
                variant="primary"
                aria-label="发送论文问题"
                disabled={disabled || !draft.trim()}
                busy={!!pending}
              >
                <ArrowUp size={22} aria-hidden />
              </Button>
            </div>
          </div>
        </div>
        <p className="paper-chat-composer-footer">Enter 发送 · Shift + Enter 换行</p>
      </form>
    </div>
  );
}
