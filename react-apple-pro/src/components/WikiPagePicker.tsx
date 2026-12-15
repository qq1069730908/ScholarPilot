import { useDeferredValue, useState } from "react";
import { BookOpen, Search, X } from "lucide-react";
import { useApi } from "../core/hooks";
import {
  wikiApi,
  WIKI_KINDS,
  type WikiEntry,
  type WikiPages,
} from "../core/wiki";
import { Button, Loading } from "./ui";
import { WikiError } from "./WikiEvidence";

export function WikiPagePicker({
  selected,
  onChange,
}: {
  selected: WikiEntry[];
  onChange: (entries: WikiEntry[]) => void;
}) {
  const [text, setText] = useState("");
  const [offset, setOffset] = useState(0);
  const term = useDeferredValue(text.trim());
  const pages = useApi<WikiPages>(
    wikiApi("pages", {
      q: term || undefined,
      offset: offset || undefined,
      limit: 10,
    }),
  );
  const toggle = (entry: WikiEntry) =>
    onChange(
      selected.some((row) => row.id === entry.id)
        ? selected.filter((row) => row.id !== entry.id)
        : [...selected, entry].slice(0, 4),
    );
  return (
    <div className="wiki-page-picker">
      <label className="wiki-search">
        <Search size={17} />
        <input
          value={text}
          aria-label="搜索可选知识页"
          maxLength={4000}
          placeholder="搜索已发布的知识页"
          onChange={(event) => {
            setText(event.target.value);
            setOffset(0);
          }}
        />
      </label>
      <div className="wiki-selected-pages" aria-label="所选知识页">
        <span className="wiki-muted">已选 {selected.length} / 4</span>
        {selected.map((entry) => (
          <button
            type="button"
            key={entry.id}
            onClick={() => toggle(entry)}
            aria-label={`移除 ${entry.title}`}
          >
            {entry.title}
            <X size={14} />
          </button>
        ))}
      </div>
      {pages.isLoading && <Loading label="正在加载知识页" />}
      <WikiError error={pages.error} retry={() => void pages.refetch()} />
      {pages.data?.total === 0 && (
        <p className="wiki-muted">
          {term ? "未找到匹配的知识页。" : "还没有已发布的知识页。"}
        </p>
      )}
      <div className="wiki-picker-list">
        {pages.data?.pages.map((entry) => {
          const checked = selected.some((row) => row.id === entry.id);
          return (
            <label className="wiki-picker-row" key={entry.id}>
              <input
                type="checkbox"
                checked={checked}
                disabled={!checked && selected.length >= 4}
                onChange={() => toggle(entry)}
              />
              <BookOpen size={16} />
              <span>{entry.title}</span>
              <small>{WIKI_KINDS[entry.kind]}</small>
            </label>
          );
        })}
      </div>
      {(offset > 0 || (pages.data?.total ?? 0) > offset + 10) && (
        <div className="wiki-inline-actions">
          <Button
            type="button"
            disabled={offset === 0}
            onClick={() => setOffset(offset - 10)}
          >
            上一页
          </Button>
          <Button
            type="button"
            disabled={!pages.data || offset + 10 >= pages.data.total}
            onClick={() => setOffset(offset + 10)}
          >
            下一页
          </Button>
        </div>
      )}
    </div>
  );
}
