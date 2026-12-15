import { useId, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronDown, RotateCcw, Zap } from "lucide-react";
import { useLocalPresets } from "../core/browser-store";
import type { Scope, Settings } from "../core/types";
import { Dropdown } from "./ui";
import "../styles/composer-options.css";

type AccessMode = Scope["access_mode"];
type Preference = { accessMode?: AccessMode; presetName?: string; effort?: string };

const accessLabels = { full: "完全访问", restricted: "仅工作区" };
const effortLabels: Record<string, string> = {
  "": "默认", none: "关闭", minimal: "最低", low: "低", medium: "中",
  high: "高", xhigh: "超高", "extra-high": "超高", max: "最高", auto: "自动",
};
const effortLabel = (effort: string) => effortLabels[effort] ?? effort;

function readPreference(key: string): Preference {
  try {
    return JSON.parse(sessionStorage.getItem(key) || "{}") || {};
  } catch {
    return {};
  }
}

export function useComposerOptions(
  id: string,
  settings: Settings | undefined,
  defaultAccess: AccessMode,
  currentPreset?: string | null,
) {
  const key = "scholarpilot.composer." + id;
  const [local, setLocal] = useState(() => ({ key, value: readPreference(key) }));
  const stored = local.key === key ? local.value : readPreference(key);
  const update = (change: Partial<Preference>) => {
    const value = { ...stored, ...change };
    sessionStorage.setItem(key, JSON.stringify(value));
    setLocal({ key, value });
  };
  const presets = settings?.model_presets ?? [];
  const localPresets = useLocalPresets();
  const chosenLocal = stored.presetName?.startsWith("local:")
    ? localPresets.find(({ id }) => `local:${id}` === stored.presetName)
    : undefined;
  const chosenPreset = chosenLocal
    ? undefined
    : presets.find(({ name }) => name === stored.presetName);
  const preset = chosenLocal
    ? undefined
    : chosenPreset ?? presets.find(
        ({ name }) => name === (currentPreset || settings?.agent.model_preset || "default"),
      );
  const accessMode = stored.accessMode ?? defaultAccess;
  const levels = chosenLocal
    ? []
    : [...new Set(preset?.reasoning_effort_values ?? [])].filter(Boolean);
  const effort = stored.effort !== undefined && levels.includes(stored.effort) ? stored.effort : undefined;
  const defaultEffort = preset?.reasoning_effort ?? "";
  const steps = defaultEffort && levels.includes(defaultEffort) ? levels : ["", ...levels];

  return {
    accessMode,
    setAccessMode: (mode: AccessMode) => update({ accessMode: mode }),
    preset,
    presets,
    localPresets,
    chosenLocal,
    setPreset: (name: string) => update({ presetName: name, effort: undefined }),
    modelLabel: chosenLocal
      ? `${chosenLocal.name}（本机）`
      : preset && !preset.is_default
        ? preset.name
        : (preset?.model || settings?.agent.model)?.split("/").at(-1) || "选择模型",
    effort,
    defaultEffort,
    steps,
    setEffort: (value?: string) => update({ effort: value }),
    modelOptions: chosenLocal
      ? {
          byok_model: {
            api_base: chosenLocal.api_base,
            model: chosenLocal.model,
            api_key: chosenLocal.api_key,
            ...(chosenLocal.reasoning_effort ? { reasoning_effort: chosenLocal.reasoning_effort } : {}),
          },
        }
      : {
          ...(preset && (chosenPreset || effort !== undefined) ? { model_preset: preset.name } : {}),
          ...(effort !== undefined ? { reasoning_effort: effort } : {}),
        },
    moveTo: (next: string) => {
      if (Object.keys(stored).length) {
        sessionStorage.setItem("scholarpilot.composer." + next, JSON.stringify(stored));
        sessionStorage.removeItem(key);
        setLocal({ key, value: {} });
      }
    },
  };
}

export type ComposerOptions = ReturnType<typeof useComposerOptions>;

export function ComposerAccess({
  options, disabled,
}: { options: ComposerOptions; disabled?: boolean }) {
  return (
    <Dropdown
      label="访问模式"
      trigger={
        <button
          type="button"
          className="composer-access"
          data-access={options.accessMode}
          aria-label={"访问模式：" + accessLabels[options.accessMode]}
          disabled={disabled}
        >
          {accessLabels[options.accessMode]} <ChevronDown size={12} aria-hidden />
        </button>
      }
      items={(Object.keys(accessLabels) as AccessMode[]).map((mode) => ({
        label: accessLabels[mode],
        icon: options.accessMode === mode ? Check : undefined,
        onSelect: () => options.setAccessMode(mode),
      }))}
    />
  );
}

export function ComposerModel({
  options, onSettings, disabled,
}: { options: ComposerOptions; onSettings: () => void; disabled?: boolean }) {
  const label = effortLabel(options.effort ?? options.defaultEffort);
  const index = Math.max(0, options.steps.indexOf(options.effort ?? options.defaultEffort));
  const sliderId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const hasSlider = options.steps.length > 1;
  return (
    <div className="composer-model">
      <Dropdown
        label="选择模型"
        trigger={
          <button type="button" className="model-selector" aria-label={"模型：" + options.modelLabel} disabled={disabled}>
            <span>{options.modelLabel}</span><ChevronDown size={12} aria-hidden />
          </button>
        }
        items={
          options.presets.length || options.localPresets.length
            ? [
                ...options.localPresets.map((item) => ({
                  label: `${item.name}（我的浏览器）`,
                  icon: options.chosenLocal?.id === item.id ? Check : undefined,
                  onSelect: () => options.setPreset(`local:${item.id}`),
                })),
                ...options.presets.map((model) => ({
                  label: model.is_default ? model.model.split("/").at(-1) || model.name : model.name,
                  icon: !options.chosenLocal && options.preset?.name === model.name ? Check : undefined,
                  onSelect: () => options.setPreset(model.name),
                })),
              ]
            : [{ label: "模型设置", onSelect: onSettings }]
        }
      />
      {hasSlider && (
        <>
          <button
            type="button"
            className="composer-effort"
            aria-label={"思考强度：" + label}
            popoverTarget={sliderId}
            disabled={disabled}
            onClick={(event) => {
              if (!panel.current) return;
              const anchor = event.currentTarget.getBoundingClientRect();
              panel.current.style.setProperty("--effort-right", Math.max(8, innerWidth - anchor.right) + "px");
              panel.current.style.setProperty("--effort-bottom", innerHeight - anchor.top + 8 + "px");
            }}
          >
            {label}
          </button>
          <div
            className="composer-effort-popover"
            ref={panel}
            id={sliderId}
            popover="auto"
            role="dialog"
            aria-label="思考强度设置"
          >
            <div className="composer-effort-heading">
              <Zap size={17} aria-hidden />
              <div><strong>{label}</strong><span>{options.modelLabel}</span></div>
              <button type="button" aria-label="恢复默认思考强度" title="恢复默认"
                onClick={() => options.setEffort()}
              >
                <RotateCcw size={17} aria-hidden />
              </button>
            </div>
            <div className="composer-effort-track" style={{
              "--effort-progress": 100 * index / (options.steps.length - 1) + "%",
            } as CSSProperties}>
              <div className="composer-effort-dots" aria-hidden>
                {options.steps.map((step) => <span key={step} />)}
              </div>
              <input
                aria-label="思考强度"
                aria-valuetext={label}
                type="range"
                min={0}
                max={options.steps.length - 1}
                step={1}
                value={index}
                onChange={(event) => {
                  const value = options.steps[event.currentTarget.valueAsNumber];
                  options.setEffort(value || undefined);
                }}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
