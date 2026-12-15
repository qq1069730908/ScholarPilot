import { useRef, useState } from "react";
import { gateway } from "./gateway";
import { useAction, useApi, useBlob } from "./hooks";
import {
  query,
  segment,
  string,
  type FigureTask,
  type FigureAsset,
  type FigureVersion,
  type ObjectValue,
} from "./types";

export const libraryFigureScope = "library:figures";
export const libraryFiguresCapability = "webui.figures.library.v1";
export const figureRatios = ["16:9", "4:3", "3:2", "1:1", "9:16"];
export type FigureMode = "svg" | "bitmap";
interface FigureModeCapability {
  id: string;
  available: boolean;
  model?: string;
  reason?: string;
  unavailable_reason?: string;
  reference_input?: string;
}
export interface FigureCapabilities {
  modes: FigureModeCapability[];
  gallery?: { ready: boolean; reason?: string; count?: number };
  targets?: import("./figure-draft").FigureTarget[];
  paper_extraction?: { available: boolean; reason?: string };
  style_analysis?: { available: boolean; reason?: string };
  figureforge?: {
    editable_available?: boolean;
    editable_formats?: string[];
    bitmap_import?: boolean;
    bitmap_revision?: boolean;
  };
}
export const figureStatus: Record<string, string> = {
  queued: "等待执行",
  retrieving: "查找参考",
  analyzing: "分析设计",
  extracting: "提取论文内容",
  analyzing_style: "分析参考图样式",
  draft: "草稿",
  generating: "生成图稿",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
  needs_attention: "需要核对结果",
};
export const figureId = (item: FigureTask) => item.figure_id || item.id || "";
export const figureVersionId = (version?: FigureVersion) =>
  version?.id || version?.version_id || "";
export const figureListPath = (scope: string) =>
  `/api/sessions/${segment(scope)}/figures`;

export function useFigureWorkflow(
  scope: string,
  initialFigureId = "",
  enabled = true,
) {
  const action = useAction();
  const base = figureListPath(scope);
  const list = useApi<{ items: FigureTask[] }>(
    enabled ? base : null,
    undefined,
    5000,
  );
  const capabilities = useApi<FigureCapabilities>(
    enabled ? `/api/figures/capabilities?${query({ session: scope })}` : null,
  );
  const [selected, setSelected] = useState(initialFigureId);
  const [version, setVersion] = useState("");
  const [mode, setMode] = useState<FigureMode>("bitmap");
  const [instruction, setInstruction] = useState("");
  const [ratio, setRatio] = useState("16:9");
  const [sources, setSources] = useState<ObjectValue[]>([]);
  const [references, setReferences] = useState<string[]>([]);
  const [revise, setRevise] = useState(false);
  const receipt = useRef<{ fingerprint: string; id: string } | null>(null);
  const task = useApi<FigureTask>(
    enabled && selected ? `${base}/${segment(selected)}` : null,
    undefined,
    3000,
  );
  const current =
    task.data?.versions?.find(
      (item) =>
        figureVersionId(item) === (version || task.data?.current_version_id),
    ) || task.data?.versions?.at(-1);
  const active =
    !!task.data &&
    !["completed", "failed", "cancelled", "needs_attention"].includes(
      task.data.status,
    );
  const canRevise =
    !!current &&
    !active &&
    figureVersionId(current) === task.data?.current_version_id;
  const modeCapability = capabilities.data?.modes.find(
    (item) => item.id === mode,
  );
  const resourcesMissing = capabilities.data?.gallery?.ready === false;

  const selectFigure = (id: string) => {
    setSelected(id);
    setVersion("");
    setRevise(false);
  };
  const newFigure = () => {
    selectFigure("");
    setInstruction("");
    setSources([]);
    setReferences([]);
    receipt.current = null;
  };
  const beginRevision = () => {
    if (!current || !canRevise) return;
    setRevise(true);
    setVersion(figureVersionId(current));
    setMode("bitmap");
    if (
      typeof current.aspect_ratio === "string" &&
      figureRatios.includes(current.aspect_ratio)
    )
      setRatio(current.aspect_ratio);
    setInstruction("");
    setSources([]);
    setReferences([]);
  };
  const submit = () =>
    void action.run(async () => {
      if (revise && !canRevise)
        throw new Error("图稿已有更新，请重新打开最新版本。");
      const payload = {
        session_key: scope,
        action: revise ? "revise" : "create",
        mode,
        instruction: instruction.trim(),
        aspect_ratio: ratio,
        source_refs: sources,
        reference_ids: references,
        ...(revise
          ? { figure_id: selected, base_version_id: figureVersionId(current) }
          : {}),
      };
      const fingerprint = JSON.stringify(payload);
      if (receipt.current?.fingerprint !== fingerprint)
        receipt.current = { fingerprint, id: `figure-${crypto.randomUUID()}` };
      const result = await gateway.mutate<ObjectValue>(
        "figures.mutate",
        { ...payload, request_id: receipt.current.id },
        150000,
      );
      const id = string(result.figure_id || result.id);
      if (!id) throw new Error("服务未返回图稿身份，请刷新任务列表核对。");
      selectFigure(id);
      setInstruction("");
      receipt.current = null;
    });
  const cancel = () =>
    void action.run(() =>
      gateway.mutate("figures.mutate", {
        session_key: scope,
        action: "cancel",
        figure_id: selected,
      }),
    );

  return {
    list,
    capabilities,
    task,
    current,
    active,
    canRevise,
    modeCapability,
    resourcesMissing,
    busy: action.busy,
    selected,
    selectFigure,
    newFigure,
    version,
    setVersion,
    mode,
    setMode,
    instruction,
    setInstruction,
    ratio,
    setRatio,
    sources,
    setSources,
    references,
    setReferences,
    revise,
    beginRevision,
    submit,
    cancel,
  };
}

export function useFigureAsset(
  scope: string,
  id: string,
  version?: FigureVersion,
) {
  const asset =
    version?.assets.find((item) => item.role === "preview") ||
    version?.assets.find((item) => item.role === "source");
  const source = version?.assets.find((item) => item.role === "source");
  const base = `${figureListPath(scope)}/${segment(id)}/assets/`;
  const preview = useBlob(
    asset ? `${base}${segment(asset.id || asset.asset_id || "")}` : null,
  );
  const action = useAction();
  const format = source?.format || (version?.mode === "bitmap" ? "png" : "svg");
  const downloadAsset = (target: FigureAsset) =>
    void action.run(async () => {
      if (!version) return;
      const blob = await gateway.read<Blob>(
        `${base}${segment(target.id || target.asset_id || "")}?download=1`,
        undefined,
        true,
      );
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `ScholarPilot-${figureVersionId(version)}.${target.format || format}`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  return {
    preview,
    format,
    download: () => { if (source) downloadAsset(source); },
    downloadAsset,
    canDownload: !!source,
    downloading: action.busy,
  };
}
