import { useState } from "react";
import { ArrowDown, ArrowUp, BookOpen, Plus, Trash2 } from "lucide-react";
import {
  moduleLabels,
  type FigureExtraction,
  type FigureModule,
  type OutlineFields,
} from "../core/figure-draft";
import { Button, FormField, IconButton } from "./ui";

export const toOutlineFields = ({
  id,
  kind,
  title,
  content,
}: OutlineFields) => ({ id, kind, title, content });

export function FigureOutline({
  modules,
  extraction,
  kinds,
  disabled,
  onChange,
  onPage,
}: {
  modules: OutlineFields[];
  extraction: FigureExtraction;
  kinds: string[];
  disabled: boolean;
  onChange: (items: OutlineFields[]) => void;
  onPage: (page: number) => void;
}) {
  const [original, setOriginal] = useState(false);
  const patch = (id: string, change: Partial<OutlineFields>) =>
    onChange(
      modules.map((item) => (item.id === id ? { ...item, ...change } : item)),
    );
  const move = (index: number, direction: number) => {
    const reordered = [...modules];
    const to = index + direction;
    [reordered[index], reordered[to]] = [reordered[to], reordered[index]];
    onChange(reordered);
  };
  return (
    <div className="figure-outline">
      <div className="figure-draft-actions figure-outline-tools">
        <Button aria-pressed={original} onClick={() => setOriginal(!original)}>
          <BookOpen size={16} />
          {original ? "返回编辑" : "原始提取"}
        </Button>
        {!original && (
          <Button
            disabled={disabled || modules.length >= 24}
            onClick={() =>
              onChange([
                ...modules,
                {
                  id: `module-${crypto.randomUUID()}`,
                  kind: kinds[0] ?? "custom",
                  title: "",
                  content: "",
                },
              ])
            }
          >
            <Plus size={16} />
            添加模块
          </Button>
        )}
      </div>
      {original ? (
        <OutlineSnapshot modules={extraction.modules} onPage={onPage} />
      ) : (
        <ol className="figure-outline-list">
          {modules.map((item, index) => {
            const extracted = extraction.modules.find(
              (module) => module.id === item.id,
            );
            const edited =
              !extracted ||
              extracted.title !== item.title.trim() ||
              extracted.content !== item.content.trim() ||
              extracted.kind !== item.kind;
            return (
              <li key={item.id} className="figure-outline-row">
                <div className="figure-outline-row-head">
                  <FormField label={`模块 ${index + 1} 类型`}>
                    <select
                      disabled={disabled}
                      value={item.kind}
                      onChange={(event) =>
                        patch(item.id, { kind: event.target.value })
                      }
                    >
                      {kinds.map((kind) => (
                        <option key={kind} value={kind}>
                          {moduleLabels[kind] ?? kind}
                        </option>
                      ))}
                    </select>
                  </FormField>
                  <div className="figure-draft-actions">
                    <IconButton
                      icon={ArrowUp}
                      label={`上移模块 ${index + 1}`}
                      disabled={disabled || !index}
                      onClick={() => move(index, -1)}
                    />
                    <IconButton
                      icon={ArrowDown}
                      label={`下移模块 ${index + 1}`}
                      disabled={disabled || index === modules.length - 1}
                      onClick={() => move(index, 1)}
                    />
                    <IconButton
                      icon={Trash2}
                      label={`删除模块 ${index + 1}`}
                      disabled={disabled}
                      onClick={() =>
                        onChange(
                          modules.filter((module) => module.id !== item.id),
                        )
                      }
                    />
                  </div>
                </div>
                <FormField label="标题">
                  <input
                    value={item.title}
                    maxLength={100}
                    disabled={disabled}
                    onChange={(event) =>
                      patch(item.id, { title: event.target.value })
                    }
                  />
                </FormField>
                <FormField label="内容">
                  <textarea
                    rows={2}
                    maxLength={1600}
                    value={item.content}
                    disabled={disabled}
                    onChange={(event) =>
                      patch(item.id, { content: event.target.value })
                    }
                  />
                </FormField>
                {edited && (
                  <small className="muted">
                    {extracted ? "已编辑 · 以下为原始提取的出处" : "用户添加"}
                  </small>
                )}
                <Evidence module={extracted} onPage={onPage} />
              </li>
            );
          })}
        </ol>
      )}
      {!!extraction.missing.length && (
        <section className="figure-outline-missing">
          <h3>待核对内容</h3>
          <ul>
            {extraction.missing.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export function OutlineSnapshot({
  modules,
  onPage,
}: {
  modules: FigureModule[];
  onPage: (page: number) => void;
}) {
  return (
    <ol className="figure-outline-list">
      {modules.map((module) => (
        <li key={module.id} className="figure-outline-row">
          <small className="muted">
            {moduleLabels[module.kind] ?? module.kind}{" "}
            {module.origin === "user" && "· 用户编辑"}
          </small>
          <h3>{module.title}</h3>
          <p>{module.content}</p>
          <Evidence module={module} onPage={onPage} />
        </li>
      ))}
    </ol>
  );
}

function Evidence({
  module,
  onPage,
}: {
  module?: FigureModule;
  onPage: (page: number) => void;
}) {
  if (!module?.evidence.length) return null;
  return (
    <details className="figure-draft-fold">
      <summary>原文出处 · {module.evidence.length}</summary>
      {module.evidence.map((item, index) => (
        <blockquote key={index}>
          <button
            type="button"
            className="text-link"
            onClick={() => onPage(item.page)}
          >
            第 {item.page} 页
          </button>
          {item.kind === "image" && (
            <small className="muted"> · 页图提取，须核对</small>
          )}
          <p>{item.quote}</p>
        </blockquote>
      ))}
    </details>
  );
}
