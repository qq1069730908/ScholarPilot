import { useEffect, useRef } from "react";
import { Highlighter, Pencil, Trash2 } from "lucide-react";
import type {
  PaperAnnotation,
  PaperAnnotationColor,
  PaperAnnotationStyle,
  PaperSelection,
} from "../contracts/paper";
import { Badge, Button, IconButton } from "./ui";

export type PaperNoteDraft = PaperSelection & {
  id?: string;
  note: string;
  color: PaperAnnotationColor;
  style: PaperAnnotationStyle;
};

const colors = [
  { value: "yellow", label: "黄色" },
  { value: "green", label: "绿色" },
  { value: "blue", label: "蓝色" },
  { value: "red", label: "红色" },
] as const;

export function PaperNotes({
  annotations,
  draft,
  scope,
  busy,
  onChange,
  onCancel,
  onSave,
  onLocate,
  onEdit,
  onDelete,
}: {
  annotations: PaperAnnotation[];
  draft: PaperNoteDraft | null;
  scope: string;
  busy: boolean;
  onChange: (draft: PaperNoteDraft) => void;
  onCancel: () => void;
  onSave: () => void;
  onLocate: (annotation: PaperAnnotation) => void;
  onEdit: (annotation: PaperAnnotation) => void;
  onDelete: (annotation: PaperAnnotation) => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const editing = !!draft;
  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing, draft?.id, draft?.page, draft?.quote]);

  return (
    <>
      <div className="reader-section-heading">
        <h2>阅读批注</h2>
        <span>
          {scope} · {annotations.length} 条
        </span>
      </div>
      {draft && (
        <form
          className="paper-note-editor"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) onSave();
          }}
        >
          <div className="paper-note-editor-heading">
            <strong>{draft.id ? "编辑批注" : "添加批注"}</strong>
            <Badge>第 {draft.page} 页</Badge>
          </div>
          <blockquote>{draft.quote}</blockquote>
          <textarea
            ref={input}
            aria-label="批注内容"
            placeholder="写下你的想法…"
            value={draft.note}
            maxLength={8000}
            rows={3}
            onChange={(event) =>
              onChange({ ...draft, note: event.target.value })
            }
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                (event.ctrlKey || event.metaKey) &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                if (!busy) onSave();
              }
            }}
          />
          <div className="paper-note-editor-actions">
            <div
              className="paper-note-colors"
              role="group"
              aria-label="批注颜色"
            >
              {colors.map(({ value, label }) => (
                <button
                  type="button"
                  key={value}
                  data-color={value}
                  title={label}
                  aria-label={label}
                  aria-pressed={draft.color === value}
                  onClick={() => onChange({ ...draft, color: value })}
                />
              ))}
            </div>
            <Button
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={onCancel}
            >
              取消
            </Button>
            <Button type="submit" variant="primary" busy={busy}>
              保存批注
            </Button>
          </div>
        </form>
      )}
      {annotations.map((annotation) => (
        <div
          className="saved-annotation"
          data-color={annotation.color}
          key={annotation.id}
        >
          <button
            className="annotation-jump"
            type="button"
            onClick={() => onLocate(annotation)}
          >
            <Badge>第 {annotation.page} 页</Badge>
            <blockquote>
              {annotation.display_quote || annotation.quote}
            </blockquote>
            {annotation.note && <p>{annotation.note}</p>}
          </button>
          <div className="paper-note-row-actions">
            <IconButton
              icon={Pencil}
              label="编辑批注"
              disabled={busy}
              onClick={() => onEdit(annotation)}
            />
            <IconButton
              icon={Trash2}
              label="删除批注"
              disabled={busy}
              onClick={() => onDelete(annotation)}
            />
          </div>
        </div>
      ))}
      {!annotations.length && !draft && (
        <div className="reader-empty">
          <Highlighter size={27} strokeWidth={1.4} aria-hidden />
          <h3>随手记下原文</h3>
          <p>选中文字即可高亮、划线或添加批注，点击批注可回到原文。</p>
        </div>
      )}
    </>
  );
}
