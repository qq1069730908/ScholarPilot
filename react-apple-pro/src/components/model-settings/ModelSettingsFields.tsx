import type { ReactNode } from "react";
import { FormField } from "../ui";
import {
  apiLabels,
  modelAPIs,
  preferredAPI,
  requestFields,
  singleAPI,
  type RequestDraft,
} from "../../core/model-settings";
import type {
  ModelAPI,
  ModelRequestAPI,
  ProviderField,
  ProviderRequestAPI,
} from "../../core/types";

export function Toggle({
  checked,
  label,
  onChange,
  disabled,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      title={label}
      className="model-toggle"
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

export function Advanced({ children }: { children: ReactNode }) {
  return (
    <details className="model-advanced">
      <summary>高级选项</summary>
      <div className="model-advanced-fields">{children}</div>
    </details>
  );
}

export function RequestFields({
  supported,
  draft,
  onChange,
  inherit = false,
}: {
  supported: ProviderField[];
  draft: RequestDraft;
  onChange: (field: keyof RequestDraft, value: string) => void;
  inherit?: boolean;
}) {
  const visible = requestFields.filter(([key]) => supported.includes(key));
  if (!visible.length) return null;
  return (
    <section className="model-request-fields" aria-label="请求参数">
      <h3>请求参数</h3>
      {inherit && (
        <p className="muted">
          预设中的同名参数优先，未填写的字段沿用服务商配置。
        </p>
      )}
      {visible.map(([key, name]) => (
        <details key={key} className="model-request-field">
          <summary>
            {name}
            <span>
              {draft[key].trim() ? "已填写" : inherit ? "沿用服务商" : "未配置"}
            </span>
          </summary>
          <FormField label={name}>
            <textarea
              value={draft[key]}
              onChange={(event) => onChange(key, event.target.value)}
              placeholder="{}"
              rows={4}
              spellCheck={false}
            />
          </FormField>
        </details>
      ))}
    </section>
  );
}

export function ModelAPIField({
  supported,
  value,
  resolved,
  onChange,
  label = "请求 API",
}: {
  supported?: ProviderRequestAPI[];
  value: ModelAPI | null;
  resolved?: ProviderRequestAPI;
  onChange: (api: ModelAPI | null) => void;
  label?: string;
}) {
  if (!supported?.length) return null;
  const preferred = preferredAPI(value);
  const options = modelAPIs.filter((api) => supported.includes(api));
  return (
    <>
      <FormField label={label}>
        {options.length > 1 ? (
          <select
            value={preferred ?? ""}
            onChange={(event) => {
              const selected = options.find(
                (api) => api === event.target.value,
              );
              onChange(selected ? singleAPI(selected) : null);
            }}
          >
            <option value="">
              {resolved ? "自动（" + apiLabels[resolved] + "）" : "自动"}
            </option>
            {options.map((api) => (
              <option key={api} value={api}>
                {apiLabels[api]}
              </option>
            ))}
          </select>
        ) : (
          <output className="model-fixed-api">{apiLabels[supported[0]]}</output>
        )}
      </FormField>
      {options.length > 1 &&
        preferred === "responses" &&
        options.includes("chat_completions") && (
          <label className="model-check">
            <input
              type="checkbox"
              checked={
                value?.supported_apis.includes("chat_completions") ?? false
              }
              onChange={(event) =>
                onChange({
                  preferred_api: "responses",
                  supported_apis: event.target.checked
                    ? ["responses", "chat_completions"]
                    : ["responses"],
                })
              }
            />
            允许回退到 Chat Completions
          </label>
        )}
    </>
  );
}

export function ProviderAPIFields({
  value,
  onChange,
}: {
  value: ModelAPI | null;
  onChange: (api: ModelAPI) => void;
}) {
  const supported = value?.supported_apis ?? modelAPIs;
  const preferred = preferredAPI(value) ?? supported[0];
  return (
    <div className="model-provider-apis">
      <fieldset>
        <legend>支持的请求 API</legend>
        {modelAPIs.map((api) => {
          const enabled = supported.includes(api);
          return (
            <label className="model-check" key={api}>
              <input
                type="checkbox"
                checked={enabled}
                disabled={enabled && supported.length === 1}
                onChange={() => {
                  const next = enabled
                    ? supported.filter((item) => item !== api)
                    : [...supported, api];
                  onChange({
                    supported_apis: next,
                    preferred_api: next.includes(preferred)
                      ? preferred
                      : next[0],
                  });
                }}
              />
              {apiLabels[api]}
            </label>
          );
        })}
      </fieldset>
      <FormField label="默认请求 API">
        <select
          value={preferred}
          onChange={(event) =>
            onChange({
              supported_apis: supported,
              preferred_api:
                supported.find((api) => api === event.target.value) ??
                supported[0],
            })
          }
        >
          {supported.map((api) => (
            <option key={api} value={api}>
              {apiLabels[api]}
            </option>
          ))}
        </select>
      </FormField>
    </div>
  );
}
