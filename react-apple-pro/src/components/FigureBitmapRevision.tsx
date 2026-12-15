import { useRef, useState, type PointerEvent } from "react";
import { Columns2, Crop } from "lucide-react";
import {
  readLocalImageModel,
  useLocalImageModel,
} from "../core/browser-store";
import { gateway } from "../core/gateway";
import {
  figureListPath,
  figureVersionId,
  type FigureCapabilities,
} from "../core/figures";
import { useAction, useBlob, useConnection } from "../core/hooks";
import { segment, type FigureVersion } from "../core/types";
import { Button, ErrorState, FormField, Loading, Modal } from "./ui";

type Region = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

export function FigureBitmapRevision({
  scope,
  id,
  version,
  parent,
  preview,
  current,
  busy,
  caps,
  onSubmitted,
}: {
  scope: string;
  id: string;
  version: FigureVersion;
  parent?: FigureVersion;
  preview: string;
  current: boolean;
  busy: boolean;
  caps?: FigureCapabilities;
  onSubmitted?: () => void;
}) {
  const { ready } = useConnection();
  const [editing, setEditing] = useState(false);
  const [comparison, setComparison] = useState(false);
  const action = useAction();
  const localImageModel = useLocalImageModel();
  const bitmap = caps?.modes.find((item) => item.id === "bitmap");
  const supported =
    caps?.figureforge?.bitmap_revision &&
    (bitmap?.available === true || Boolean(localImageModel));
  const local =
    supported === true &&
    (bitmap?.reference_input === "pixels" || Boolean(localImageModel));
  const redraw = supported === true && caps?.style_analysis?.available === true;
  const baseAsset = parent?.assets.find((item) => item.role === "source");
  const baseId = baseAsset?.id || baseAsset?.asset_id;
  const basePreview = useBlob(
    comparison && baseId
      ? `${figureListPath(scope)}/${segment(id)}/assets/${segment(baseId)}`
      : null,
  );
  if (version.mode !== "bitmap") return null;
  const canEdit = current && (local || redraw);
  const canCompare = Boolean(version.bitmap_edit && baseId);
  if (!canEdit && !canCompare) return null;
  return (
    <section className="fig-inspector-card fig-revision-card" aria-label="位图精修">
      <div className="fig-inspector-head">
        <h3>位图精修</h3>
        <span className="fig-inspector-tag">框选局部重绘</span>
      </div>
      <div className="fig-card-action-row">
        {canEdit && (
          <Button
            variant="secondary"
            icon={Crop}
            disabled={!ready || busy || !preview}
            onClick={() => setEditing(true)}
          >
            修改位图
          </Button>
        )}
        {canCompare && (
          <Button
            variant="secondary"
            icon={Columns2}
            disabled={!preview}
            onClick={() => setComparison(true)}
          >
            前后对照
          </Button>
        )}
      </div>
      {editing && (
        <RegionEditor
          preview={preview}
          local={local}
          redraw={redraw}
          busy={action.busy}
          close={() => setEditing(false)}
          submit={async (mode, regions, instruction) => {
            const localImage = readLocalImageModel();
            const next = await action.run(() =>
              gateway.mutate("figures.mutate", {
                action: "edit_bitmap",
                session_key: scope,
                figure_id: id,
                base_version_id: figureVersionId(version),
                request_id: `figure-${crypto.randomUUID()}`,
                edit_mode: mode,
                regions,
                instruction,
                ...(localImage ? { byok_image_model: localImage } : {}),
              }),
            );
            if (next) {
              setEditing(false);
              onSubmitted?.();
            }
          }}
        />
      )}
      {comparison && (
        <Modal open onOpenChange={setComparison} title="位图修改前后对照" wide>
          {basePreview.error ? (
            <ErrorState error={basePreview.error} />
          ) : !basePreview.url ? (
            <Loading />
          ) : (
            <div className="figure-bitmap-comparison">
              <figure>
                <figcaption>修改前</figcaption>
                <img src={basePreview.url} alt="修改前的位图" />
              </figure>
              <figure>
                <figcaption>修改后</figcaption>
                <img src={preview} alt="修改后的位图" />
              </figure>
            </div>
          )}
        </Modal>
      )}
    </section>
  );
}

function RegionEditor({
  preview,
  local,
  redraw,
  busy,
  close,
  submit,
}: {
  preview: string;
  local: boolean;
  redraw: boolean;
  busy: boolean;
  close: () => void;
  submit: (
    mode: "local" | "redraw",
    regions: Region[],
    instruction: string,
  ) => Promise<void>;
}) {
  const [mode, setMode] = useState<"local" | "redraw">(
    local ? "local" : "redraw",
  );
  const [regions, setRegions] = useState<Region[]>([]);
  const [pending, setPending] = useState<Region>();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [instruction, setInstruction] = useState("");
  const [error, setError] = useState("");
  const start = useRef<Point | null>(null);
  const limit = mode === "redraw" ? 1 : 8;
  const point = (event: PointerEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.round(
        Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) *
          size.width,
      ),
      y: Math.round(
        Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) *
          size.height,
      ),
    };
  };
  const selection = (a: Point, b: Point) => ({
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  });
  const cancel = () => {
    start.current = null;
    setPending(undefined);
  };
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      title="修改位图"
      wide
    >
      <FormField label="修改方式">
        <select
          value={mode}
          disabled={busy}
          onChange={(event) => {
            setMode(event.target.value === "redraw" ? "redraw" : "local");
            setRegions([]);
            setError("");
          }}
        >
          {local && <option value="local">局部修改</option>}
          {redraw && <option value="redraw">结构重绘</option>}
        </select>
      </FormField>
      <p className="muted">
        {mode === "local"
          ? "拖动框选要修改的区域，最多 8 个。"
          : "用一个矩形框选需要重排的整块内容。"}{" "}
        移动元素时请同时框入起点和目标位置。
      </p>
      <div className="figure-bitmap-selector">
        <img
          src={preview}
          alt="待修改的位图"
          draggable={false}
          onLoad={(event) =>
            setSize({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })
          }
        />
        {size.width > 0 && (
          <svg
            viewBox={`0 0 ${size.width} ${size.height}`}
            aria-label="拖动框选修改区域"
            onPointerDown={(event) => {
              if (busy || event.button !== 0) return;
              if (regions.length >= limit) {
                setError("选区数量已达上限，请撤销后重新框选。");
                return;
              }
              setError("");
              start.current = point(event);
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (start.current)
                setPending(selection(start.current, point(event)));
            }}
            onPointerCancel={cancel}
            onLostPointerCapture={cancel}
            onPointerUp={(event) => {
              if (!start.current) return;
              const next = selection(start.current, point(event));
              cancel();
              if (next.width < 2 || next.height < 2) return;
              if (
                regions.some(
                  (region) =>
                    next.x < region.x + region.width &&
                    region.x < next.x + next.width &&
                    next.y < region.y + region.height &&
                    region.y < next.y + next.height,
                )
              ) {
                setError("修改区域不能重叠。");
                return;
              }
              setRegions([...regions, next]);
            }}
          >
            {[...regions, ...(pending ? [pending] : [])].map(
              (region, index) => (
                <rect
                  key={index}
                  {...region}
                  fill="#a127bf24"
                  stroke="#a127bf"
                  vectorEffect="non-scaling-stroke"
                  strokeWidth={2}
                />
              ),
            )}
          </svg>
        )}
      </div>
      <div className="figure-draft-actions">
        <span role="status">已选 {regions.length} 个区域</span>
        <Button
          disabled={busy || !regions.length}
          onClick={() => {
            setRegions(regions.slice(0, -1));
            setError("");
          }}
        >
          撤销上一个框
        </Button>
        <Button
          disabled={busy || !regions.length}
          onClick={() => {
            setRegions([]);
            setError("");
          }}
        >
          清空框选
        </Button>
      </div>
      {error && (
        <p className="inline-warning" role="alert">
          {error}
        </p>
      )}
      <FormField label="修改要求">
        <textarea
          rows={3}
          maxLength={2000}
          value={instruction}
          disabled={busy}
          onChange={(event) => setInstruction(event.target.value)}
        />
      </FormField>
      <div className="modal-footer">
        <Button disabled={busy} onClick={close}>
          取消
        </Button>
        <Button
          variant="primary"
          disabled={!regions.length || !instruction.trim()}
          busy={busy}
          onClick={() => void submit(mode, regions, instruction.trim())}
        >
          生成新版本
        </Button>
      </div>
    </Modal>
  );
}
