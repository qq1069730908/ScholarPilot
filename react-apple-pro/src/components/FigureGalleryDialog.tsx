import { useState } from "react";
import { Check, Expand, Image, Search } from "lucide-react";
import { useApi } from "../core/hooks";
import { query, segment } from "../core/types";
import { PrivateImage } from "./Markdown";
import { Button, Empty, ErrorState, ExternalLink, Loading, Modal } from "./ui";

export interface FigureReference {
  id: string;
  title: string;
  venue?: string;
  year?: number;
  paper?: string;
  tier?: string;
  award?: string;
  score?: number | null;
}

const pageSize = 12;

export function FigureGalleryDialog({
  pattern,
  selected,
  onSelect,
  onClose,
  selectable = true,
}: {
  pattern: string;
  selected: string[];
  onSelect: (items: string[]) => void;
  onClose: () => void;
  selectable?: boolean;
}) {
  const [term, setTerm] = useState("");
  const [search, setSearch] = useState("");
  const [cursor, setCursor] = useState(0);
  const [figurePattern, setFigurePattern] = useState(pattern);
  const [venue, setVenue] = useState("");
  const [year, setYear] = useState("");
  const [tier, setTier] = useState("");
  const [picks, setPicks] = useState(selected);
  const [preview, setPreview] = useState<FigureReference>();
  const filters = {
    pattern: figurePattern || undefined,
    venue: venue || undefined,
    year: year || undefined,
    tier: tier || undefined,
  };
  const gallery = useApi<{
    items: FigureReference[];
    next_cursor?: number | null;
  }>(
    `/api/figures/gallery?${query({ q: search || undefined, ...filters, limit: pageSize, cursor })}`,
  );
  const similar = useApi<{ items: FigureReference[]; available: boolean }>(
    preview
      ? `/api/figures/gallery/${segment(preview.id)}/similar?${query(filters)}`
      : null,
  );
  const position =
    gallery.data?.items.findIndex((item) => item.id === preview?.id) ?? -1;
  const choose = (item: FigureReference) =>
    setPicks((items) =>
      items.includes(item.id)
        ? items.filter((id) => id !== item.id)
        : [...items, item.id],
    );
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={preview?.title ?? (selectable ? "选择参考图" : "浏览图库")}
      description="从论文图库选择版式与风格参考。"
      wide
    >
      {preview ? (
        <div className="figure-gallery-inspect">
          <div className="figure-draft-actions">
            <Button onClick={() => setPreview(undefined)}>返回图库</Button>
            <Button
              disabled={position <= 0}
              onClick={() => setPreview(gallery.data?.items[position - 1])}
            >
              上一张
            </Button>
            <Button
              disabled={
                position < 0 ||
                position >= (gallery.data?.items.length ?? 0) - 1
              }
              onClick={() => setPreview(gallery.data?.items[position + 1])}
            >
              下一张
            </Button>
            {selectable && (
              <Button
                disabled={!picks.includes(preview.id) && picks.length >= 10}
                onClick={() => choose(preview)}
              >
                {picks.includes(preview.id) ? "取消选择" : "选作参考图"}
              </Button>
            )}
            {preview.paper && (
              <ExternalLink href={preview.paper}>查看原论文</ExternalLink>
            )}
          </div>
          <PrivateImage
            path={`/api/figures/gallery/${segment(preview.id)}/image`}
            alt={preview.title}
          />
          {similar.isLoading && <Loading label="正在查找相似图" />}
          {similar.error && (
            <ErrorState
              error={similar.error}
              retry={() => void similar.refetch()}
            />
          )}
          {!!similar.data?.items.length && (
            <section aria-label="相似图">
              <h3>相似图</h3>
              <div className="reference-grid figure-gallery-results">
                {similar.data.items.map((item) => (
                  <button
                    className="figure-gallery-similar"
                    type="button"
                    key={item.id}
                    onClick={() => setPreview(item)}
                  >
                    <PrivateImage
                      path={`/api/figures/gallery/${segment(item.id)}/image`}
                      alt={item.title}
                    />
                    <small>{item.title}</small>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>
      ) : (
        <>
          <form
            className="inline-input"
            onSubmit={(event) => {
              event.preventDefault();
              setCursor(0);
              setSearch(term.trim());
            }}
          >
            <input
              aria-label="搜索参考图"
              placeholder="输入布局或图形关键词"
              value={term}
              onChange={(event) => setTerm(event.target.value)}
            />
            <Button type="submit">
              <Search size={16} />
              搜索
            </Button>
          </form>
          <div className="figure-draft-actions figure-gallery-filters">
            <label>
              图型
              <select
                value={figurePattern}
                onChange={(event) => {
                  setFigurePattern(event.target.value);
                  setCursor(0);
                }}
              >
                {[
                  ["", "全部"],
                  ["teaser", "论文主图"],
                  ["conceptual", "概念图"],
                  ["architecture", "架构图"],
                  ["framework", "框架图"],
                  ["pipeline", "流程图"],
                  ["results", "结果图"],
                  ["comparison", "对比图"],
                  ["taxonomy", "分类图"],
                ].map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              会议
              <select
                value={venue}
                onChange={(event) => {
                  setVenue(event.target.value);
                  setCursor(0);
                }}
              >
                <option value="">全部</option>
                {["AAAI", "ACL", "CVPR", "ICLR", "ICML", "NeurIPS"].map(
                  (item) => (
                    <option key={item} value={item.toLowerCase()}>
                      {item}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label>
              年份
              <select
                value={year}
                onChange={(event) => {
                  setYear(event.target.value);
                  setCursor(0);
                }}
              >
                <option value="">全部</option>
                {Array.from(
                  { length: 12 },
                  (_, i) => new Date().getFullYear() - i,
                ).map((item) => (
                  <option key={item}>{item}</option>
                ))}
              </select>
            </label>
            <label>
              录取等级
              <select
                value={tier}
                onChange={(event) => {
                  setTier(event.target.value);
                  setCursor(0);
                }}
              >
                <option value="">全部</option>
                <option value="best">Best Paper</option>
                <option value="oral">Oral 及以上</option>
                <option value="spotlight">Spotlight 及以上</option>
              </select>
            </label>
          </div>
          {gallery.isLoading && <Loading label="正在打开图库" />}
          {gallery.error && (
            <ErrorState
              error={gallery.error}
              retry={() => void gallery.refetch()}
            />
          )}
          {gallery.data && !gallery.data.items.length && (
            <Empty icon={Image} title="没有匹配的参考图" />
          )}
          <div className="reference-grid figure-gallery-results">
            {gallery.data?.items.map((item) => {
              const checked = picks.includes(item.id);
              return (
                <div className="figure-gallery-result" key={item.id}>
                  <button
                    type="button"
                    className={checked ? "selected" : ""}
                    aria-label={item.title}
                    aria-pressed={checked}
                    disabled={selectable && !checked && picks.length >= 10}
                    onClick={() =>
                      selectable ? choose(item) : setPreview(item)
                    }
                  >
                    <PrivateImage
                      path={`/api/figures/gallery/${segment(item.id)}/image`}
                      alt={item.title}
                    />
                    <small>{item.title}</small>
                    {checked && <Check size={16} />}
                  </button>
                  <div className="figure-gallery-meta">
                    <button
                      className="text-link"
                      type="button"
                      onClick={() => setPreview(item)}
                      aria-label={`放大 ${item.title}`}
                    >
                      <Expand size={14} />
                    </button>
                    {item.score != null && (
                      <span title="检索相关度">{item.score.toFixed(2)}</span>
                    )}
                    {(item.award || item.tier) && (
                      <span>
                        {item.award === "best"
                          ? "Best Paper"
                          : item.award === "honorable"
                            ? "Honorable Mention"
                            : item.tier}
                      </span>
                    )}
                    {item.paper && (
                      <ExternalLink href={item.paper}>
                        {[item.venue?.toUpperCase(), item.year]
                          .filter(Boolean)
                          .join(" · ") || "论文来源"}
                      </ExternalLink>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="figure-gallery-pagination">
            <Button
              disabled={!cursor || gallery.isFetching}
              onClick={() => setCursor(Math.max(0, cursor - pageSize))}
            >
              上一页
            </Button>
            <Button
              disabled={gallery.data?.next_cursor == null || gallery.isFetching}
              onClick={() => setCursor(gallery.data?.next_cursor ?? cursor)}
            >
              下一页
            </Button>
          </div>
        </>
      )}
      <div className="modal-footer">
        <Button onClick={onClose}>取消</Button>
        <Button
          variant="primary"
          onClick={() => {
            if (selectable) onSelect(picks);
            onClose();
          }}
        >
          {selectable ? `使用所选参考 · ${picks.length}` : "完成"}
        </Button>
      </div>
    </Modal>
  );
}
