import { useId, useRef, type PointerEvent } from "react";
import { FormField } from "./ui";
import type {
  FigureConnection,
  FigurePanel,
  FigureStyle,
} from "../core/figure-draft";

const bound = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, Math.round(value)));

function endpoints(a: FigurePanel, b: FigurePanel) {
  let x1 = a.x + a.width / 2;
  let y1 = a.y + a.height / 2;
  let x2 = b.x + b.width / 2;
  let y2 = b.y + b.height / 2;
  const horizontal = Math.abs(x2 - x1) >= Math.abs(y2 - y1);
  if (horizontal) {
    const right = x2 >= x1;
    x1 += right ? a.width / 2 : -a.width / 2;
    x2 = right ? b.x : b.x + b.width;
  } else {
    const below = y2 >= y1;
    y1 += below ? a.height / 2 : -a.height / 2;
    y2 = below ? b.y : b.y + b.height;
  }
  return { x1, y1, x2, y2, horizontal };
}

const isContainer = (panel: FigurePanel) =>
  panel.kind === "panel" || panel.kind === "group";

function patchSketchNode(
  style: FigureStyle,
  panel: FigurePanel,
  patch: Partial<FigurePanel>,
) {
  if (patch.x === undefined && patch.y === undefined) {
    return {
      ...style,
      panels: style.panels.map((item) =>
        item.id === panel.id ? { ...item, ...patch } : item,
      ),
    };
  }
  const { width, height } = style.canvas;
  const subtree = new Set([panel.id]);
  for (const item of style.panels) {
    if (item.parent_id && subtree.has(item.parent_id)) subtree.add(item.id);
  }
  const moving = style.panels.filter((item) => subtree.has(item.id));
  const dx = bound(
    (patch.x ?? panel.x) - panel.x,
    -Math.min(...moving.map((item) => item.x)),
    width - Math.max(...moving.map((item) => item.x + item.width)),
  );
  const dy = bound(
    (patch.y ?? panel.y) - panel.y,
    -Math.min(...moving.map((item) => item.y)),
    height - Math.max(...moving.map((item) => item.y + item.height)),
  );
  return {
    ...style,
    panels: style.panels.map((item) =>
      subtree.has(item.id) ? { ...item, x: item.x + dx, y: item.y + dy } : item,
    ),
  };
}

export function FigureSketch({
  style,
  selected,
  onSelect,
  onChange,
  disabled,
}: {
  style: FigureStyle;
  selected: string;
  onSelect: (id: string) => void;
  onChange?: (style: FigureStyle) => void;
  disabled?: boolean;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{
    pointer: number;
    id: string;
    x: number;
    y: number;
  } | null>(null);
  const prefix = useId();
  const { width, height } = style.canvas;
  const point = (event: PointerEvent<SVGGElement>) => {
    const matrix = svg.current?.getScreenCTM();
    return (
      matrix &&
      new DOMPoint(event.clientX, event.clientY).matrixTransform(
        matrix.inverse(),
      )
    );
  };
  const move = (panel: FigurePanel, x: number, y: number) =>
    onChange?.(patchSketchNode(style, panel, { x, y }));
  const panels = new Map(style.panels.map((panel) => [panel.id, panel]));
  const drawPanel = (panel: FigurePanel) => {
    const label = Array.from(panel.label);
    const container = isContainer(panel);
    const headerRoom = style.panels.reduce(
      (room, child) =>
        child.parent_id === panel.id ? Math.min(room, child.y - panel.y) : room,
      panel.height,
    );
    const labelWidth = label.reduce(
      (total, char) => total + (/^[\u0000-\u007f]$/.test(char) ? 0.58 : 1),
      0,
    );
    const font = Math.max(
      12,
      Math.min(
        panel.font_size,
        panel.height - 10,
        (panel.width - 12) / labelWidth,
        container ? headerRoom - 5 : panel.height,
      ),
    );
    const chars = Math.max(
      1,
      Math.floor(
        (panel.width - 12) / (font * (labelWidth / label.length || 1)),
      ),
    );
    const interactive = !!onChange && !disabled;
    const appearance = {
      fill:
        panel.frame === "none"
          ? interactive
            ? "transparent"
            : "none"
          : panel.fill,
      stroke: panel.frame === "none" ? "none" : panel.stroke,
      strokeWidth: panel.stroke_width,
      strokeDasharray: panel.frame === "dashed" ? "8 5" : undefined,
    };
    return (
      <g
        key={panel.id}
        data-panel={panel.id}
        data-selected={selected === panel.id && interactive}
        role={interactive ? "button" : undefined}
        tabIndex={interactive ? 0 : undefined}
        aria-label={panel.label}
        aria-pressed={interactive ? selected === panel.id : undefined}
        className={interactive ? "figure-sketch-panel" : undefined}
        onPointerDown={(event) => {
          if (!interactive || event.button !== 0) return;
          const at = point(event);
          if (!at) return;
          onSelect(panel.id);
          drag.current = {
            pointer: event.pointerId,
            id: panel.id,
            x: at.x - panel.x,
            y: at.y - panel.y,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const active = drag.current;
          if (
            !interactive ||
            active?.pointer !== event.pointerId ||
            active.id !== panel.id
          )
            return;
          const at = point(event);
          if (at) move(panel, at.x - active.x, at.y - active.y);
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onKeyDown={(event) => {
          if (!interactive) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSelect(panel.id);
          }
          const delta: Record<string, [number, number]> = {
            ArrowLeft: [-1, 0],
            ArrowRight: [1, 0],
            ArrowUp: [0, -1],
            ArrowDown: [0, 1],
          };
          const step = delta[event.key];
          if (step) {
            event.preventDefault();
            onSelect(panel.id);
            const distance = event.shiftKey ? 10 : 1;
            move(
              panel,
              panel.x + step[0] * distance,
              panel.y + step[1] * distance,
            );
          }
        }}
      >
        <title>{panel.label}</title>
        {panel.shape === "ellipse" ? (
          <ellipse
            cx={panel.x + panel.width / 2}
            cy={panel.y + panel.height / 2}
            rx={panel.width / 2}
            ry={panel.height / 2}
            {...appearance}
          />
        ) : (
          <rect
            x={panel.x}
            y={panel.y}
            width={panel.width}
            height={panel.height}
            rx={panel.shape === "rect" ? 0 : 10}
            {...appearance}
          />
        )}
        {(!container || headerRoom >= 17) && (
          <text
            x={panel.x + panel.width / 2}
            y={
              panel.y +
              (container
                ? Math.min(panel.height / 2 + font / 3, font + 3)
                : panel.height / 2 + font / 3)
            }
            fill={style.palette.text}
            fontSize={font}
            textAnchor="middle"
            fontFamily="sans-serif"
            pointerEvents="none"
          >
            {label.length > chars
              ? label.slice(0, chars - 1).join("") + "…"
              : panel.label}
          </text>
        )}
      </g>
    );
  };
  return (
    <svg
      ref={svg}
      className="figure-sketch"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      aria-label="样式草图"
    >
      <defs>
        {style.connections.map((link, index) => (
          <marker
            key={link.id}
            id={`${prefix}-${index}`}
            viewBox="0 0 10 10"
            refX={10}
            refY={5}
            markerWidth={6}
            markerHeight={6}
            orient="auto"
          >
            <path d="M0 0 L10 5 L0 10 Z" fill={link.color} />
          </marker>
        ))}
      </defs>
      <rect width={width} height={height} fill={style.palette.background} />
      {style.panels.filter(isContainer).map(drawPanel)}
      {style.connections.map((link, index) => {
        const from = panels.get(link.source);
        const to = panels.get(link.target);
        if (!from || !to) return null;
        const { x1, y1, x2, y2, horizontal } = endpoints(from, to);
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const bend = horizontal
          ? `${mx} ${y1} ${mx} ${y2}`
          : `${x1} ${my} ${x2} ${my}`;
        const path =
          link.route === "elbow" || link.route === "curve"
            ? `M ${x1} ${y1} ${link.route === "curve" ? "C" : "L"} ${bend} ${x2} ${y2}`
            : `M ${x1} ${y1} L ${x2} ${y2}`;
        return (
          <g key={link.id} pointerEvents="none">
            <path
              data-connection={link.id}
              d={path}
              stroke={link.color}
              strokeWidth={link.width}
              fill="none"
              strokeDasharray={link.line === "dashed" ? "8 5" : undefined}
              markerEnd={
                link.arrow === false ? undefined : `url(#${prefix}-${index})`
              }
            />
            {link.label && (
              <text
                x={mx}
                y={my - 6}
                fill={style.palette.text}
                fontSize={style.typography.note}
                textAnchor="middle"
              >
                {link.label}
              </text>
            )}
          </g>
        );
      })}
      {style.panels.filter((panel) => !isContainer(panel)).map(drawPanel)}
    </svg>
  );
}

export function NumberField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <FormField label={label}>
      <input
        type="number"
        key={value}
        defaultValue={value}
        min={min}
        max={max}
        onBlur={(event) => {
          const next = Number(event.currentTarget.value);
          const safe =
            event.currentTarget.value === "" || !Number.isFinite(next)
              ? value
              : bound(next, min, max);
          event.currentTarget.value = String(safe);
          if (safe !== value) onChange(safe);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </FormField>
  );
}

export function SketchInspector({
  style,
  selected,
  onSelect,
  onChange,
  disabled,
}: {
  style: FigureStyle;
  selected: string;
  onSelect: (id: string) => void;
  onChange: (style: FigureStyle) => void;
  disabled: boolean;
}) {
  const panel =
    style.panels.find((item) => item.id === selected) ?? style.panels[0];
  const patchPanel = (patch: Partial<FigurePanel>) =>
    onChange(patchSketchNode(style, panel, patch));
  const patchLink = (
    link: FigureConnection,
    patch: Partial<FigureConnection>,
  ) =>
    onChange({
      ...style,
      connections: style.connections.map((item) =>
        item.id === link.id ? { ...item, ...patch } : item,
      ),
    });
  const colors = {
    background: "背景",
    primary: "主色",
    accent: "强调色",
    text: "文字",
  } as const;
  const sizes = {
    heading: "标题字号",
    label: "标签字号",
    note: "注释字号",
  } as const;
  return (
    <fieldset disabled={disabled} className="figure-sketch-inspector">
      <FormField label="草图元素">
        <select
          value={panel.id}
          onChange={(event) => onSelect(event.target.value)}
        >
          {style.panels.map((item) => (
            <option key={item.id} value={item.id}>
              {item.parent_id ? "↳ " : ""}
              {item.label}
            </option>
          ))}
        </select>
      </FormField>
      {panel.kind && (
        <div className="figure-draft-fields">
          <FormField label="形状">
            <select
              value={panel.shape ?? "rounded"}
              onChange={(event) =>
                patchPanel({
                  shape: event.target.value as FigurePanel["shape"],
                })
              }
            >
              <option value="rect">直角矩形</option>
              <option value="rounded">圆角矩形</option>
              <option value="ellipse">椭圆</option>
            </select>
          </FormField>
          <FormField label="边框">
            <select
              value={panel.frame ?? "solid"}
              onChange={(event) =>
                patchPanel({
                  frame: event.target.value as FigurePanel["frame"],
                })
              }
            >
              <option value="solid">实线</option>
              <option value="dashed">虚线</option>
              <option value="none">无</option>
            </select>
          </FormField>
        </div>
      )}
      <FormField label="元素标签">
        <input
          value={panel.label}
          maxLength={100}
          onChange={(event) => patchPanel({ label: event.target.value })}
        />
      </FormField>
      <div className="figure-draft-fields">
        <NumberField
          label="X"
          value={panel.x}
          min={0}
          max={style.canvas.width - panel.width}
          onChange={(x) => patchPanel({ x })}
        />
        <NumberField
          label="Y"
          value={panel.y}
          min={0}
          max={style.canvas.height - panel.height}
          onChange={(y) => patchPanel({ y })}
        />
        <NumberField
          label="宽度"
          value={panel.width}
          min={24}
          max={style.canvas.width - panel.x}
          onChange={(width) => patchPanel({ width })}
        />
        <NumberField
          label="高度"
          value={panel.height}
          min={24}
          max={style.canvas.height - panel.y}
          onChange={(height) => patchPanel({ height })}
        />
        <FormField label="面板填色">
          <input
            type="color"
            value={panel.fill}
            onChange={(event) => patchPanel({ fill: event.target.value })}
          />
        </FormField>
        <FormField label="边框颜色">
          <input
            type="color"
            value={panel.stroke}
            onChange={(event) => patchPanel({ stroke: event.target.value })}
          />
        </FormField>
        <NumberField
          label="边框线宽"
          value={panel.stroke_width}
          min={1}
          max={12}
          onChange={(stroke_width) => patchPanel({ stroke_width })}
        />
        <NumberField
          label="面板字号"
          value={panel.font_size}
          min={12}
          max={96}
          onChange={(font_size) => patchPanel({ font_size })}
        />
      </div>
      <details className="figure-draft-fold">
        <summary>全局配色与字号</summary>
        <div className="figure-draft-fields">
          {Object.entries(style.palette).map(([name, value]) => {
            const key = name as keyof FigureStyle["palette"];
            return (
              <FormField key={key} label={colors[key]}>
                <input
                  type="color"
                  value={value}
                  onChange={(event) =>
                    onChange({
                      ...style,
                      palette: { ...style.palette, [key]: event.target.value },
                    })
                  }
                />
              </FormField>
            );
          })}
          {Object.entries(style.typography).map(([name, value]) => {
            const key = name as keyof FigureStyle["typography"];
            return (
              <NumberField
                key={key}
                label={sizes[key]}
                value={value}
                min={12}
                max={96}
                onChange={(size) =>
                  onChange({
                    ...style,
                    typography: { ...style.typography, [key]: size },
                  })
                }
              />
            );
          })}
        </div>
      </details>
      <details className="figure-draft-fold">
        <summary>箭头与连线 · {style.connections.length}</summary>
        {style.connections.map((link, index) => (
          <details key={link.id} className="figure-draft-fold">
            <summary>连线 {index + 1}</summary>
            <div className="figure-draft-fields">
              <FormField label="起点">
                <select
                  value={link.source}
                  onChange={(event) =>
                    patchLink(link, { source: event.target.value })
                  }
                >
                  {style.panels
                    .filter(({ id }) => id !== link.target)
                    .map((item) => (
                      <option value={item.id} key={item.id}>
                        {item.label}
                      </option>
                    ))}
                </select>
              </FormField>
              <FormField label="终点">
                <select
                  value={link.target}
                  onChange={(event) =>
                    patchLink(link, { target: event.target.value })
                  }
                >
                  {style.panels
                    .filter(({ id }) => id !== link.source)
                    .map((item) => (
                      <option value={item.id} key={item.id}>
                        {item.label}
                      </option>
                    ))}
                </select>
              </FormField>
              <FormField label="箭头颜色">
                <input
                  type="color"
                  value={link.color}
                  onChange={(event) =>
                    patchLink(link, { color: event.target.value })
                  }
                />
              </FormField>
              <NumberField
                label="线宽"
                value={link.width}
                min={1}
                max={12}
                onChange={(width) => patchLink(link, { width })}
              />
            </div>
            <FormField label="连线标签">
              <input
                value={link.label}
                maxLength={100}
                onChange={(event) =>
                  patchLink(link, { label: event.target.value })
                }
              />
            </FormField>
            <div className="figure-draft-fields">
              <FormField label="路径">
                <select
                  value={link.route ?? "straight"}
                  onChange={(event) =>
                    patchLink(link, {
                      route: event.target.value as FigureConnection["route"],
                    })
                  }
                >
                  <option value="straight">直线</option>
                  <option value="elbow">折线</option>
                  <option value="curve">曲线</option>
                </select>
              </FormField>
              <FormField label="线型">
                <select
                  value={link.line ?? "solid"}
                  onChange={(event) =>
                    patchLink(link, {
                      line: event.target.value as FigureConnection["line"],
                    })
                  }
                >
                  <option value="solid">实线</option>
                  <option value="dashed">虚线</option>
                </select>
              </FormField>
            </div>
            <button
              className="text-link"
              type="button"
              onClick={() =>
                patchLink(link, { source: link.target, target: link.source })
              }
            >
              反转箭头
            </button>
          </details>
        ))}
      </details>
    </fieldset>
  );
}
