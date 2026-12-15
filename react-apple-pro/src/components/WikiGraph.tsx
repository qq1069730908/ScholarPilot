import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ArrowUpRight,
  Box,
  Crosshair,
  Eye,
  EyeOff,
  FileText,
  Layers,
  Lightbulb,
  MessageSquare,
  Minus,
  Network,
  NotebookText,
  Plus,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { useApi } from "../core/hooks";
import {
  wikiApi,
  wikiErrorCode,
  wikiGraphHref,
  wikiPageHref,
  wikiSourceHref,
  WIKI_KINDS,
  WIKI_SOURCE_KINDS,
  type WikiGraphData,
  type WikiGraphNode,
} from "../core/wiki";
import { Empty, Loading } from "./ui";
import { WikiError } from "./WikiEvidence";

const edgeLabels = {
  link: "知识链接",
  citation: "来源引用",
  relation: "来源关系",
} as const;

const relationLabels: Record<string, string> = {
  supports: "支持",
  contradicts: "冲突",
  extends: "延伸",
  cites: "引用",
  related: "关联",
};

function nodeIcon(node: WikiGraphNode) {
  if (node.node_type === "page") {
    if (node.kind === "entity") return Box;
    if (node.kind === "synthesis") return Layers;
    return Lightbulb;
  }
  if (node.kind === "chat") return MessageSquare;
  if (node.kind === "note") return NotebookText;
  return FileText;
}

function nodeTone(node: WikiGraphNode) {
  if (node.node_type === "page") {
    if (node.kind === "entity") return "indigo";
    if (node.kind === "synthesis") return "teal";
    return "blue";
  }
  if (node.kind === "chat") return "indigo";
  if (node.kind === "note") return "teal";
  return "slate";
}

function nodeTypeLabel(node: WikiGraphNode) {
  return node.node_type === "page"
    ? WIKI_KINDS[node.kind]
    : WIKI_SOURCE_KINDS[node.kind];
}

function layoutGraph(nodes: WikiGraphNode[], focus?: string) {
  const positions = new Map<string, { x: number; y: number }>();
  if (nodes.length === 0) return { positions, size: 680 };
  if (nodes.length === 1) {
    positions.set(nodes[0].id, { x: 0, y: 0 });
    return { positions, size: 680 };
  }

  const rest = nodes.filter((node) => node.id !== focus);
  if (focus) positions.set(focus, { x: 0, y: 0 });

  const pages = rest.filter((node) => node.node_type === "page");
  const sources = rest.filter((node) => node.node_type === "source");
  const rings: WikiGraphNode[][] = [];
  if (pages.length) rings.push(pages);
  if (sources.length) rings.push(sources);

  let radius = focus ? 196 : 152;
  for (const group of rings) {
    for (let offset = 0; offset < group.length; ) {
      const capacity = Math.max(5, Math.floor((2 * Math.PI * radius) / 168));
      const count = Math.min(group.length - offset, capacity);
      const phase = radius * 0.013;
      for (let i = 0; i < count; i++) {
        const angle = (i * 2 * Math.PI) / count - Math.PI / 2 + phase;
        positions.set(group[offset + i].id, {
          x: Math.round(radius * Math.cos(angle)),
          y: Math.round(radius * Math.sin(angle)),
        });
      }
      offset += count;
      radius += 168;
    }
  }

  return { positions, size: Math.max(720, 2 * (radius + 96)) };
}

function curvedEdgePath(
  from: { x: number; y: number },
  to: { x: number; y: number },
  index: number,
) {
  const mx = (from.x + to.x) / 2;
  const my = (from.y + to.y) / 2;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const bend = Math.min(30, dist * 0.12) * (index % 2 === 0 ? 1 : -1);
  const cx = mx - (dy / dist) * bend;
  const cy = my + (dx / dist) * bend;
  return `M ${from.x} ${from.y} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${to.x} ${to.y}`;
}

export function WikiGraph({
  revision,
  focus,
  inactive,
}: {
  revision?: number;
  focus?: string;
  inactive: boolean;
}) {
  const graph = useApi<WikiGraphData>(
    wikiApi("graph", {
      revision,
      focus,
      limit: 80,
      include_inactive: inactive ? "true" : undefined,
    }),
  );

  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<"all" | "page" | "source">("all");
  const [hovered, setHovered] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const queryText = useDeferredValue(search.trim().toLowerCase());

  const data = graph.data;
  const selected = data?.nodes.find((node) => node.id === focus);
  const snapshot = data?.revision || revision;

  const visibleNodes = useMemo(() => {
    const all = data?.nodes ?? [];
    return all.filter((node) => {
      if (node.id === focus) return true;
      if (typeFilter !== "all" && node.node_type !== typeFilter) return false;
      return true;
    });
  }, [data, focus, typeFilter]);

  const visibleIds = useMemo(
    () => new Set(visibleNodes.map((node) => node.id)),
    [visibleNodes],
  );

  const visibleEdges = useMemo(
    () =>
      (data?.edges ?? []).filter(
        (edge) => visibleIds.has(edge.from) && visibleIds.has(edge.to),
      ),
    [data, visibleIds],
  );

  const matchedIds = useMemo(() => {
    if (!queryText) return null;
    return new Set(
      visibleNodes
        .filter((node) => node.title.toLowerCase().includes(queryText))
        .map((node) => node.id),
    );
  }, [visibleNodes, queryText]);

  const activeHighlight = hovered || focus || null;
  const connectedIds = useMemo(() => {
    if (!activeHighlight) return null;
    const set = new Set<string>([activeHighlight]);
    for (const edge of visibleEdges) {
      if (edge.from === activeHighlight) set.add(edge.to);
      if (edge.to === activeHighlight) set.add(edge.from);
    }
    return set;
  }, [activeHighlight, visibleEdges]);

  const degreeMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const edge of data?.edges ?? []) {
      map.set(edge.from, (map.get(edge.from) ?? 0) + 1);
      map.set(edge.to, (map.get(edge.to) ?? 0) + 1);
    }
    return map;
  }, [data]);

  const layout = useMemo(
    () => layoutGraph(visibleNodes, focus),
    [visibleNodes, focus],
  );

  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(
    null,
  );

  const centerCanvas = (smooth = true) => {
    const el = canvas.current;
    if (!el) return;
    el.scrollTo({
      left: (el.scrollWidth - el.clientWidth) / 2,
      top: (el.scrollHeight - el.clientHeight) / 2,
      behavior: smooth ? "smooth" : "auto",
    });
  };

  useEffect(() => {
    if (!visibleNodes.length) return;
    centerCanvas(false);
  }, [visibleNodes.length, focus, zoom]);

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("a, button, input")) return;
    const el = canvas.current;
    if (!el) return;
    drag.current = {
      x: event.clientX,
      y: event.clientY,
      left: el.scrollLeft,
      top: el.scrollTop,
    };
    el.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current || !canvas.current) return;
    canvas.current.scrollLeft =
      drag.current.left - (event.clientX - drag.current.x);
    canvas.current.scrollTop =
      drag.current.top - (event.clientY - drag.current.y);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current || !canvas.current) return;
    drag.current = null;
    if (canvas.current.hasPointerCapture(event.pointerId)) {
      canvas.current.releasePointerCapture(event.pointerId);
    }
  };

  const focusHref = (id?: string) => wikiGraphHref(id, snapshot, inactive);
  const detailHref = (node: WikiGraphNode) =>
    node.node_type === "page"
      ? wikiPageHref(node.id, snapshot)
      : wikiSourceHref(node.id, snapshot);

  const planeSize = Math.round(layout.size * zoom);
  const center = planeSize / 2;

  // Inspector items: either 1-hop connections of focused node, or top hubs in global view
  const inspectorNodes = useMemo(() => {
    const base = visibleNodes
      .filter((node) => node.id !== focus)
      .filter((node) => !matchedIds || matchedIds.has(node.id));
    return base.sort(
      (a, b) => (degreeMap.get(b.id) ?? 0) - (degreeMap.get(a.id) ?? 0),
    );
  }, [visibleNodes, focus, matchedIds, degreeMap]);

  const edgeBetweenFocus = (otherId: string) => {
    if (!focus) return undefined;
    return visibleEdges.find(
      (e) =>
        (e.from === focus && e.to === otherId) ||
        (e.to === focus && e.from === otherId),
    );
  };

  const notFound = wikiErrorCode(graph.error) === "GRAPH_NODE_NOT_FOUND";

  return (
    <section className="wk-graph" aria-label="知识关系图">
      {graph.isLoading && <Loading label="正在构建关系图" />}

      {notFound ? (
        <Empty
          icon={Network}
          title="当前版本中未找到该节点"
          action={
            <div className="wk-empty-actions">
              {!inactive && focus && (
                <a
                  className="button button-secondary"
                  href={wikiGraphHref(focus, snapshot, true)}
                >
                  包含归档重试
                </a>
              )}
              <a
                className="button button-primary"
                href={wikiGraphHref(undefined, snapshot, inactive)}
              >
                返回全局图谱
              </a>
            </div>
          }
        />
      ) : (
        <WikiError error={graph.error} retry={() => void graph.refetch()} />
      )}

      {data && data.nodes.length === 0 && (
        <Empty
          icon={Network}
          title="暂无关系节点"
          action={
            !inactive ? (
              <a
                className="button button-secondary"
                href={wikiGraphHref(focus, snapshot, true)}
              >
                包含归档查看
              </a>
            ) : undefined
          }
        />
      )}

      {data && data.nodes.length > 0 && (
        <div className="wk-graph-stage">
          {/* Top Floating Liquid-Glass HUD */}
          <div className="wk-graph-hud wk-graph-hud-top">
            <label className="wk-graph-search">
              <Search size={16} strokeWidth={1.8} />
              <input
                aria-label="搜索节点"
                value={search}
                placeholder="搜索节点…"
                onChange={(event) => setSearch(event.target.value)}
              />
              {search && (
                <button
                  type="button"
                  aria-label="清除节点搜索"
                  onClick={() => setSearch("")}
                >
                  <X size={14} />
                </button>
              )}
            </label>

            <span className="wk-hud-sep" aria-hidden="true" />

            <div className="wk-hud-segment" role="group" aria-label="节点筛选">
              {(
                [
                  ["all", "全部"],
                  ["page", "知识页"],
                  ["source", "来源"],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={typeFilter === value}
                  onClick={() => setTypeFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>

            <span className="wk-hud-sep" aria-hidden="true" />

            <a
              className={`wk-hud-pill ${inactive ? "is-active" : ""}`}
              href={wikiGraphHref(focus, snapshot, !inactive)}
            >
              {inactive ? <Eye size={16} /> : <EyeOff size={16} />}
              {inactive ? "已含归档" : "含归档"}
            </a>

            {focus && (
              <a
                className="wk-hud-pill is-active"
                href={wikiGraphHref(undefined, snapshot, inactive)}
              >
                <RotateCcw size={15} />
                全局视图
              </a>
            )}
          </div>

          {/* Interactive Spatial Canvas */}
          <div
            ref={canvas}
            className="wk-graph-scroll"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <div
              className="wk-graph-plane"
              style={{ width: planeSize, height: planeSize }}
            >
              <svg
                viewBox={`0 0 ${planeSize} ${planeSize}`}
                aria-hidden="true"
              >
                {visibleEdges.map((edge, idx) => {
                  const p1 = layout.positions.get(edge.from);
                  const p2 = layout.positions.get(edge.to);
                  if (!p1 || !p2) return null;
                  const fromPt = {
                    x: center + p1.x * zoom,
                    y: center + p1.y * zoom,
                  };
                  const toPt = {
                    x: center + p2.x * zoom,
                    y: center + p2.y * zoom,
                  };
                  const isActive =
                    activeHighlight &&
                    (edge.from === activeHighlight ||
                      edge.to === activeHighlight);
                  const isDim = !!activeHighlight && !isActive;
                  return (
                    <path
                      key={`${edge.from}-${edge.to}-${edge.kind}-${idx}`}
                      d={curvedEdgePath(fromPt, toPt, idx)}
                      data-kind={edge.kind}
                      data-active={isActive ? "true" : undefined}
                      data-dim={isDim ? "true" : undefined}
                    />
                  );
                })}
              </svg>

              {visibleNodes.map((node) => {
                const pos = layout.positions.get(node.id);
                if (!pos) return null;
                const Icon = nodeIcon(node);
                const tone = nodeTone(node);
                const isFocused = node.id === focus;
                const isMatch = matchedIds ? matchedIds.has(node.id) : false;
                const isDim =
                  (connectedIds && !connectedIds.has(node.id)) ||
                  (matchedIds && !isMatch && !isFocused);

                return (
                  <a
                    key={node.id}
                    className="wk-graph-node"
                    href={focusHref(node.id)}
                    data-node={node.node_type}
                    data-tone={tone}
                    data-match={isMatch ? "true" : undefined}
                    data-dim={isDim ? "true" : undefined}
                    aria-current={isFocused ? "page" : undefined}
                    style={{
                      left: center + pos.x * zoom,
                      top: center + pos.y * zoom,
                    }}
                    title={`${nodeTypeLabel(node)} · ${node.title}`}
                    onMouseEnter={() => setHovered(node.id)}
                    onMouseLeave={() => setHovered(null)}
                  >
                    <Icon size={isFocused ? 21 : 18} strokeWidth={1.85} />
                    <span>{node.title}</span>
                  </a>
                );
              })}
            </div>
          </div>

          {/* Floating Frosted Right Inspector */}
          <aside className="wk-graph-inspector" aria-label="节点详情">
            {selected ? (
              <div className="wk-inspector-focus">
                <div className="wk-inspector-meta">
                  <span
                    className="wk-kind-pill"
                    data-tone={nodeTone(selected)}
                  >
                    {nodeTypeLabel(selected)}
                  </span>
                  {selected.status !== "active" && (
                    <span className="wk-archive-tag">归档</span>
                  )}
                </div>
                <h3>{selected.title}</h3>
                <div className="wk-inspector-actions">
                  <a
                    className="button button-primary"
                    href={detailHref(selected)}
                  >
                    打开详情
                    <ArrowUpRight size={16} />
                  </a>
                  <a
                    className="button button-secondary"
                    href={wikiGraphHref(undefined, snapshot, inactive)}
                  >
                    全局
                  </a>
                </div>
              </div>
            ) : (
              <div className="wk-inspector-focus">
                <div className="wk-inspector-meta">
                  <span className="wk-kind-pill" data-tone="blue">
                    <Network size={14} />
                    全局图谱
                  </span>
                  {snapshot ? (
                    <span className="wk-rev-tag">v{snapshot}</span>
                  ) : null}
                </div>
                <h3>核心关联节点</h3>
              </div>
            )}

            <div className="wk-inspector-subhead">
              <span>{selected ? "一跳关联" : "按连接度排序"}</span>
              <small>{inspectorNodes.length}</small>
            </div>

            <div className="wk-inspector-list">
              {inspectorNodes.length === 0 ? (
                <p className="wiki-muted">暂无匹配的关联节点。</p>
              ) : (
                inspectorNodes.map((node) => {
                  const Icon = nodeIcon(node);
                  const relEdge = edgeBetweenFocus(node.id);
                  const relTag = relEdge?.relation_type
                    ? relationLabels[relEdge.relation_type] ||
                      relEdge.relation_type
                    : relEdge
                      ? edgeLabels[relEdge.kind]
                      : `${degreeMap.get(node.id) ?? 0} 连接`;
                  return (
                    <div
                      key={node.id}
                      className="wk-inspector-row"
                      onMouseEnter={() => setHovered(node.id)}
                      onMouseLeave={() => setHovered(null)}
                    >
                      <a className="wk-inspector-row-main" href={focusHref(node.id)}>
                        <span
                          className="wk-mini-icon"
                          data-tone={nodeTone(node)}
                        >
                          <Icon size={15} />
                        </span>
                        <span className="wk-inspector-row-text">
                          <strong>{node.title}</strong>
                          <small>
                            {nodeTypeLabel(node)} · {relTag}
                          </small>
                        </span>
                      </a>
                      <a
                        className="wk-inspector-open"
                        href={detailHref(node)}
                        aria-label={`打开 ${node.title}`}
                        title="打开详情"
                      >
                        <ArrowUpRight size={16} />
                      </a>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Bottom Floating Liquid-Glass HUD */}
          <div className="wk-graph-hud wk-graph-hud-bottom">
            <div className="wk-graph-legend">
              <span data-kind="link">{edgeLabels.link}</span>
              <span data-kind="citation">{edgeLabels.citation}</span>
              <span data-kind="relation">{edgeLabels.relation}</span>
              <span className="wk-graph-stat">
                {visibleNodes.length} 节点 · {visibleEdges.length} 连线
                {data.truncated ? " · 已截断" : ""}
              </span>
            </div>

            <span className="wk-hud-sep" aria-hidden="true" />

            <div className="wk-graph-zoom">
              <button
                type="button"
                aria-label="缩小图谱"
                disabled={zoom <= 0.6}
                onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.15).toFixed(2)))}
              >
                <Minus size={16} />
              </button>
              <span className="wk-zoom-val">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                aria-label="放大图谱"
                disabled={zoom >= 1.6}
                onClick={() => setZoom((z) => Math.min(1.6, +(z + 0.15).toFixed(2)))}
              >
                <Plus size={16} />
              </button>
              <button
                type="button"
                aria-label="居中图谱"
                title="居中视图"
                onClick={() => centerCanvas(true)}
              >
                <Crosshair size={16} />
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
