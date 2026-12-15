import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { readLocalImageModel } from "./browser-store";
import { ApiError, gateway, gatewayFetch, responseError } from "./gateway";
import { figureId, figureListPath } from "./figures";
import { cacheKey } from "./hooks";
import type { FigureTask, ObjectValue } from "./types";

export const draftCapability = "webui.figures.drafts.v1";
export const figureTargets = [
  {
    id: "overview",
    label: "论文总览图",
    module_kinds: ["problem", "method", "contribution", "finding"],
  },
  {
    id: "architecture",
    label: "方法架构图",
    module_kinds: ["input", "module", "hierarchy", "connection", "output"],
  },
  {
    id: "pipeline",
    label: "流程图",
    module_kinds: ["input", "step", "branch", "feedback", "output"],
  },
  {
    id: "results",
    label: "实验结果图",
    module_kinds: ["setup", "baseline", "metric", "result", "ablation"],
  },
  { id: "custom", label: "自定义图", module_kinds: ["custom"] },
];
export const moduleLabels: Record<string, string> = {
  problem: "研究问题",
  method: "方法",
  contribution: "贡献",
  finding: "发现",
  input: "输入",
  module: "模块",
  hierarchy: "层次",
  connection: "连接",
  output: "输出",
  step: "步骤",
  branch: "分支",
  feedback: "反馈",
  setup: "实验设置",
  baseline: "对照",
  metric: "指标",
  result: "结果",
  ablation: "消融",
  custom: "自定义",
};
export interface FigureTarget {
  id: string;
  label: string;
  module_kinds: string[];
}
export interface FigureEvidence {
  page: number;
  quote: string;
  kind: "text" | "image";
}
export interface OutlineFields {
  id: string;
  kind: string;
  title: string;
  content: string;
}
export interface FigureModule extends OutlineFields {
  evidence: FigureEvidence[];
  origin: "user" | "extracted";
}
export interface FigureExtraction {
  title: string;
  abstract?: string;
  figure_prompt?: string;
  modules: FigureModule[];
  missing: string[];
  coverage?: {
    channel?: "document" | "text" | "images";
    pages: number[];
    visual_pages: number[];
    total_pages: number;
    scanned_pages: number;
  };
}
export interface FigurePanel {
  id: string;
  label: string;
  module_ids: string[];
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  stroke: string;
  stroke_width: number;
  font_size: number;
  parent_id?: string;
  kind?: "panel" | "group" | "module" | "chart" | "matrix" | "icon" | "formula" | "legend";
  shape?: "rect" | "rounded" | "ellipse";
  frame?: "solid" | "dashed" | "none";
}
export interface FigureConnection {
  id: string;
  source: string;
  target: string;
  color: string;
  width: number;
  label: string;
  route?: "straight" | "elbow" | "curve";
  line?: "solid" | "dashed";
  arrow?: boolean;
}
export interface FigureStyle {
  canvas: { width: number; height: number };
  palette: {
    background: string;
    primary: string;
    accent: string;
    text: string;
  };
  typography: { heading: number; label: number; note: number };
  panels: FigurePanel[];
  connections: FigureConnection[];
  description: string;
}
export interface FigureDraft {
  paper?: { name: string; pages: number; kind: string };
  target?: string;
  focus?: string;
  extraction?: FigureExtraction;
  outline?: FigureModule[];
  style?: FigureStyle;
  original_style?: FigureStyle;
  reference_ids?: string[];
  aspect_ratio?: string;
}
export type FigureAction =
  | "start_draft"
  | "select_paper"
  | "extract_outline"
  | "confirm_outline"
  | "analyze_style"
  | "save_style"
  | "generate_draft"
  | "cancel";

export const figureDetailPath = (scope: string, id: string) =>
  `${figureListPath(scope)}/${encodeURIComponent(id)}`;
export const figureBusy = (status?: string) =>
  [
    "extracting",
    "analyzing_style",
    "queued",
    "retrieving",
    "analyzing",
    "generating",
  ].includes(status ?? "");

export function useDraftActions(scope: string, select: (id: string) => void) {
  const client = useQueryClient();
  const lock = useRef(false);
  const receipt = useRef<{ fingerprint: string; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const apply = (next: FigureTask) => {
    const id = figureId(next);
    if (!id) throw new Error("服务未返回图稿编号。");
    const key = cacheKey(figureDetailPath(scope, id));
    client.setQueryData<FigureTask>(key, (old) =>
      (old?.revision ?? 0) > (next.revision ?? 0) ? old : next,
    );
    void client.invalidateQueries({
      queryKey: cacheKey(figureListPath(scope)),
      exact: true,
    });
    return next;
  };
  const execute = async (
    state: FigureTask | undefined,
    work: () => Promise<FigureTask>,
  ) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      return await work();
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "VERSION_CONFLICT" || error.status === 409) &&
        state
      ) {
        await client.invalidateQueries({
          queryKey: cacheKey(figureDetailPath(scope, figureId(state))),
          exact: true,
        });
      }
      setError(error instanceof Error ? error.message : "操作失败，请重试。");
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const mutate = async (
    action: FigureAction,
    state?: FigureTask,
    data: ObjectValue = {},
  ) => {
    const localImage =
      action === "generate_draft" ? readLocalImageModel() : null;
    const payload = {
      action,
      session_key: scope,
      ...data,
      ...(localImage ? { byok_image_model: localImage } : {}),
      ...(state
        ? { figure_id: figureId(state), base_revision: state.revision }
        : {}),
    };
    if (state)
      await client.cancelQueries({
        queryKey: cacheKey(figureDetailPath(scope, figureId(state))),
        exact: true,
      });
    const fingerprint = JSON.stringify(payload);
    if (receipt.current?.fingerprint !== fingerprint) {
      receipt.current = { fingerprint, id: `figure-${crypto.randomUUID()}` };
    }
    const result = await gateway.mutate<FigureTask>(
      "figures.mutate",
      { ...payload, request_id: receipt.current.id },
      90000,
    );
    receipt.current = null;
    return apply(result);
  };
  return {
    busy,
    error,
    clearError: () => setError(""),
    start: () =>
      execute(undefined, async () => {
        const next = await mutate("start_draft");
        select(figureId(next));
        return next;
      }),
    importBitmap: (file: File) =>
      execute(undefined, async () => {
        if (!/\.(png|jpe?g|webp)$/i.test(file.name) || !file.size || file.size > 16 * 1024 ** 2)
          throw new Error("请选择不超过 16 MiB 的 PNG、JPG 或 WebP 图片。");
        const ticket = await gateway.mutate<{ ticket: string; upload_path: string }>("figures.mutate", {
          action: "begin_bitmap_import", session_key: scope,
          name: file.name, size: file.size, request_id: `figure-${crypto.randomUUID()}`,
        });
        if (!ticket.ticket || ticket.upload_path !== "/api/figures/reconstruct")
          throw new Error("图片上传凭据无效。");
        const response = await gatewayFetch(ticket.upload_path, {
          method: "POST", body: file, credentials: "same-origin",
          headers: { Authorization: `Bearer ${ticket.ticket}`, "Content-Type": file.type || "application/octet-stream" },
          signal: AbortSignal.timeout(120000),
        });
        if (!response.ok) throw await responseError(response);
        const next = apply((await response.json()) as FigureTask);
        select(figureId(next));
        return next;
      }),
    update: (action: FigureAction, state: FigureTask, data?: ObjectValue) =>
      execute(state, () => mutate(action, state, data)),
    upload: (state: FigureTask, file: File) =>
      execute(state, async () => {
        if (
          !/\.pdf$/i.test(file.name) ||
          !file.size ||
          file.size > 64 * 1024 ** 2
        ) {
          throw new Error("请选择不超过 64 MiB 的 PDF。");
        }
        await client.cancelQueries({
          queryKey: cacheKey(figureDetailPath(scope, figureId(state))),
          exact: true,
        });
        const ticket = await gateway.mutate<{
          ticket: string;
          upload_path: string;
        }>("figures.mutate", {
          action: "begin_paper_upload",
          session_key: scope,
          figure_id: figureId(state),
          base_revision: state.revision,
          name: file.name,
          size: file.size,
        });
        if (!ticket.ticket || ticket.upload_path !== "/api/figures/upload")
          throw new Error("上传凭据无效。");
        const response = await gatewayFetch(ticket.upload_path, {
          method: "POST",
          body: file,
          credentials: "same-origin",
          headers: {
            Authorization: `Bearer ${ticket.ticket}`,
            "Content-Type": "application/pdf",
          },
          signal: AbortSignal.timeout(120000),
        });
        if (!response.ok) throw await responseError(response);
        return apply((await response.json()) as FigureTask);
      }),
    generate: (
      state: FigureTask,
      data: ObjectValue,
      style?: FigureStyle,
      onSaved?: () => void,
    ) =>
      execute(state, async () => {
        const saved = style
          ? await mutate("save_style", state, { style })
          : state;
        if (style) onSaved?.();
        return mutate("generate_draft", saved, data);
      }),
  };
}
