import { useId, useRef, useState } from "react";
import { RefreshCw, Search, Settings2 } from "lucide-react";
import {
  chatProviders,
  parseRequest,
  providerFor,
  requestDraft,
  requestFields,
  suggestPresetName,
  tokenBudget,
  type CatalogModel,
  type ModelCatalog,
  type SaveSettings,
} from "../../core/model-settings";
import type {
  ModelAPI,
  ModelPreset,
  ObjectValue,
  Provider,
  ProviderRequestAPI,
  Settings,
} from "../../core/types";
import { useApi } from "../../core/hooks";
import { query } from "../../core/types";
import { Button, ErrorState, FormField, Loading, Modal } from "../ui";
import { Advanced, ModelAPIField, RequestFields } from "./ModelSettingsFields";

function presetDraft(settings: Settings, preset?: ModelPreset) {
  const primary = settings.model_presets.find(
    ({ name }) => name === settings.model_call_order?.[0],
  );
  const defaults = preset ?? primary ?? settings.agent;
  const available = chatProviders(settings);
  const defaultProvider = providerFor(settings, defaults)?.name;
  return {
    name: preset?.name ?? "",
    provider:
      preset?.provider ??
      available.find(({ name }) => name === defaultProvider)?.name ??
      available[0]?.name ??
      "",
    model: preset?.model ?? "",
    reasoning_effort: defaults.reasoning_effort ?? "",
    context_window_tokens: String(defaults.context_window_tokens ?? 200000),
    max_tokens: String(defaults.max_tokens ?? 8192),
    temperature: String(defaults.temperature ?? 0.1),
    api: (preset?.api ?? null) as ModelAPI | null,
    ...requestDraft(preset),
  };
}

export function ModelPresetEditor({
  settings,
  preset,
  save,
  close,
  openProviders,
  remove,
}: {
  settings: Settings;
  preset?: ModelPreset;
  save: SaveSettings;
  close: () => void;
  openProviders: (
    provider: string | undefined,
    onAdded: (name: string) => void,
  ) => void;
  remove: (preset: ModelPreset) => void;
}) {
  const order = settings.model_call_order ?? [];
  const [form, setForm] = useState(() => presetDraft(settings, preset));
  const [saved, setSaved] = useState(() => presetDraft(settings, preset));
  const [created, setCreated] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState("");
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [catalogRequested, requestCatalog] = useState(false);
  const [filter, setFilter] = useState("");
  const [refresh, setRefresh] = useState(0);
  const suggestedName = useRef("");
  const initializedContext = useRef(false);
  const effortsId = useId();
  const change = <K extends keyof typeof form>(
    key: K,
    value: (typeof form)[K],
  ) => setForm((current) => ({ ...current, [key]: value }));
  const provider = settings.providers.find(
    ({ name }) => name === form.provider,
  );
  const originalProvider = preset && providerFor(settings, preset);
  const automatic = useApi<{ provider: string; api: ProviderRequestAPI }>(
    settings.model_api_resolution_supported &&
      form.provider &&
      form.model.trim() &&
      !form.api
      ? "/api/settings/model-api?" +
          query({
            provider: form.provider,
            model: form.model.trim(),
            reasoning_effort: form.reasoning_effort,
          })
      : null,
  );
  const resolvedProvider =
    provider ??
    settings.providers.find(({ name }) => name === automatic.data?.provider) ??
    (form.provider === "auto" ? originalProvider : undefined);
  const options = chatProviders(settings);
  const catalog = useApi<ModelCatalog>(
    catalogRequested &&
      resolvedProvider?.configured &&
      resolvedProvider.model_catalog !== "unsupported"
      ? "/api/settings/provider-models?" +
          query({
            provider: resolvedProvider.name,
            refresh: refresh ? 1 : undefined,
            request: refresh || undefined,
          })
      : null,
  );
  const catalogModels = catalog.data?.models ?? [];
  const matches = catalogModels.filter(({ id, label }) =>
    (id + " " + (label ?? ""))
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  const efforts =
    catalogModels.find(({ id }) => id === form.model)?.reasoning_efforts ??
    (preset?.model === form.model && preset.provider === form.provider
      ? preset.reasoning_effort_values
      : []) ??
    [];
  const selectProvider = (name: string) => {
    if (name === form.provider) return;
    setFilter("");
    setRefresh(0);
    setForm((current) => ({
      ...current,
      provider: name,
      model: "",
      api: null,
      name:
        !preset && current.name === suggestedName.current ? "" : current.name,
    }));
  };
  const selectModel = (name: string, entry?: CatalogModel) => {
    const canSuggest =
      !preset &&
      !created &&
      (!form.name.trim() || form.name === suggestedName.current);
    const suggestion = canSuggest
      ? suggestPresetName(name, settings.model_presets)
      : form.name;
    if (canSuggest) suggestedName.current = suggestion;
    const context =
      !preset &&
      !created &&
      !initializedContext.current &&
      entry?.context_window;
    if (context && context > 0) initializedContext.current = true;
    setForm((current) => ({
      ...current,
      model: name,
      name: suggestion,
      api: current.model === name ? current.api : null,
      context_window_tokens:
        context && context > 0
          ? String(context)
          : current.context_window_tokens,
    }));
  };
  const dirty = JSON.stringify(form) !== JSON.stringify(saved);
  const referenced =
    preset &&
    (order.includes(preset.name) ||
      settings.agent.model_preset === preset.name);
  const blocked =
    !form.name.trim() || !form.model.trim() || !resolvedProvider?.configured;
  const persist = async () => {
    if (saving.current || (blocked && !created)) return;
    setError("");
    saving.current = true;
    setBusy(true);
    try {
      const name = form.name.trim();
      const identity = preset?.name ?? created;
      const next: ObjectValue = { name: identity || name };
      if (identity && identity !== name) next.new_name = name;
      if (
        settings.model_presets.some(
          (item) =>
            item.name !== identity &&
            item.name.toLowerCase() === name.toLowerCase(),
        )
      ) {
        throw new Error("配置名称已存在，请换一个名称。");
      }
      const maxTokens = tokenBudget(form.max_tokens);
      const context = tokenBudget(form.context_window_tokens);
      const temperature = form.temperature.trim()
        ? Number(form.temperature)
        : NaN;
      if (
        ![maxTokens, context].every(
          (value) => Number.isSafeInteger(value) && value > 0,
        )
      ) {
        throw new Error("上下文窗口和最大输出 Token 必须是正整数。");
      }
      if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
        throw new Error("温度须在 0 到 2 之间。");
      }
      const values = {
        model: form.model.trim(),
        provider: form.provider,
        reasoning_effort: form.reasoning_effort.trim(),
        max_tokens: maxTokens,
        context_window_tokens: context,
        temperature,
        api: form.api,
      };
      for (const [key, value] of Object.entries(values)) {
        if (
          !identity ||
          JSON.stringify(form[key as keyof typeof form]) !==
            JSON.stringify(saved[key as keyof typeof form])
        )
          next[key] = value;
      }
      if (!identity && !form.api) delete next.api;
      for (const [field] of requestFields) {
        if (
          settings.model_request_overrides_supported &&
          resolvedProvider?.advanced_fields?.includes(field) &&
          (!identity || form[field] !== saved[field])
        ) {
          next[field] = parseRequest(field, form[field]);
        }
      }
      let activatedName = created;
      let nextOrder = order;
      if (!identity || Object.keys(next).length > 1) {
        const result = await save(
          "settings.model_configuration." + (identity ? "update" : "create"),
          next,
        );
        setSaved(form);
        if (!preset) {
          activatedName = result.created_model_preset || name;
          setCreated(activatedName);
          nextOrder = result.model_call_order ?? order;
        }
      }
      if (activatedName && !nextOrder.includes(activatedName)) {
        await save("settings.model_call_order.update", {
          order: [...nextOrder, activatedName],
        });
      }
      close();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "保存模型配置失败。",
      );
    } finally {
      setBusy(false);
      saving.current = false;
    }
  };
  const dismiss = () => {
    if (busy) return;
    if (preset && dirty) {
      if (blocked) setError("请补全模型名称、服务商和模型 ID 后保存。");
      else void persist();
    } else close();
  };
  return (
    <Modal
      open
      className="model-settings-dialog"
      onOpenChange={(open) => !open && dismiss()}
      title={preset ? "配置模型 · " + preset.name : "新建模型预设"}
    >
      <form
        className="model-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void persist();
        }}
      >
        <FormField label="预设名称">
          <input
            maxLength={48}
            value={form.name}
            disabled={busy}
            onChange={(event) => {
              suggestedName.current = "";
              change("name", event.target.value);
            }}
          />
        </FormField>
        <div className="model-provider-select">
          <FormField label="模型服务商">
            <select
              value={form.provider}
              disabled={busy}
              onChange={(event) => selectProvider(event.target.value)}
            >
              <option value="" disabled>
                选择已配置的服务商
              </option>
              {form.provider === "auto" && <option value="auto">自动</option>}
              {provider && !options.includes(provider) && (
                <option value={provider.name}>{provider.label}</option>
              )}
              {options.map((option) => (
                <option key={option.name} value={option.name}>
                  {option.label}
                </option>
              ))}
            </select>
          </FormField>
          <div className="model-row-actions">
            {provider && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => openProviders(provider.name, selectProvider)}
              >
                <Settings2 size={15} />
                配置服务商
              </Button>
            )}
            <Button
              type="button"
              disabled={busy}
              onClick={() => openProviders(undefined, selectProvider)}
            >
              添加服务商
            </Button>
          </div>
        </div>
        {resolvedProvider && !resolvedProvider.configured && (
          <p className="inline-warning">请先完成此服务商的配置或登录。</p>
        )}
        <div className="model-provider-select">
          <FormField label="模型 ID">
            <input
              value={form.model}
              disabled={busy}
              placeholder="输入模型 ID 或从目录选择"
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => selectModel(event.target.value)}
            />
          </FormField>
          <Button
            type="button"
            disabled={
              busy ||
              !resolvedProvider?.configured ||
              resolvedProvider.model_catalog === "unsupported"
            }
            aria-expanded={catalogOpen}
            onClick={() => {
              requestCatalog(true);
              setCatalogOpen(!catalogOpen);
            }}
          >
            <Search size={15} />
            模型目录
          </Button>
        </div>
        {catalogOpen && (
          <div className="model-catalog">
            <div className="model-catalog-tools">
              <input
                type="search"
                aria-label="搜索模型目录"
                placeholder="搜索模型"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
              <Button
                type="button"
                disabled={catalog.isFetching}
                onClick={() => setRefresh((n) => n + 1)}
              >
                <RefreshCw size={15} />
                刷新
              </Button>
            </div>
            {catalog.isFetching && <Loading label="正在加载模型目录" />}
            {catalog.error && (
              <ErrorState
                error={catalog.error}
                retry={() => setRefresh((n) => n + 1)}
              />
            )}
            {!catalog.isFetching && !catalog.error && !matches.length && (
              <p className="muted">
                {catalog.data?.message || "没有匹配的模型，可手动填写模型 ID。"}
              </p>
            )}
            <ul aria-label="可选模型">
              {matches.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => {
                      selectModel(entry.id, entry);
                      setCatalogOpen(false);
                    }}
                  >
                    <strong>{entry.label || entry.id}</strong>
                    {entry.label && entry.label !== entry.id && (
                      <small>{entry.id}</small>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <FormField label="推理强度">
          <input
            list={effortsId}
            value={form.reasoning_effort}
            disabled={busy}
            placeholder="默认"
            onFocus={() => requestCatalog(true)}
            onChange={(event) => change("reasoning_effort", event.target.value)}
            autoComplete="off"
          />
          <datalist id={effortsId}>
            {efforts.map((effort) => (
              <option key={effort} value={effort} />
            ))}
          </datalist>
        </FormField>
        <Advanced>
          <ModelAPIField
            supported={resolvedProvider?.request_apis}
            value={form.api}
            resolved={automatic.data?.api}
            onChange={(value) => change("api", value)}
          />
          <div className="model-field-grid">
            <FormField label="上下文窗口" hint="可填写 200000 或 200K。">
              <input
                inputMode="decimal"
                value={form.context_window_tokens}
                disabled={busy}
                onChange={(event) => {
                  initializedContext.current = true;
                  change("context_window_tokens", event.target.value);
                }}
              />
            </FormField>
            <FormField label="最大输出 Token">
              <input
                inputMode="decimal"
                value={form.max_tokens}
                disabled={busy}
                onChange={(event) => change("max_tokens", event.target.value)}
              />
            </FormField>
            <FormField label="温度">
              <input
                type="number"
                min="0"
                max="2"
                step="any"
                value={form.temperature}
                disabled={busy}
                onChange={(event) => change("temperature", event.target.value)}
              />
            </FormField>
          </div>
          {settings.model_request_overrides_supported && (
            <RequestFields
              supported={resolvedProvider?.advanced_fields ?? []}
              draft={form}
              onChange={change}
              inherit
            />
          )}
        </Advanced>
        {error && (
          <p role="alert" className="inline-warning">
            {error}
          </p>
        )}
        <div className="modal-footer model-editor-footer">
          {preset && (
            <Button
              type="button"
              variant="ghost"
              className="model-delete"
              disabled={busy || !!referenced}
              title={referenced ? "先从调用顺序移除此预设" : undefined}
              onClick={() => remove(preset)}
            >
              删除预设
            </Button>
          )}
          <Button
            type="button"
            disabled={busy}
            onClick={() => {
              if (preset && dirty) dismiss();
              else close();
            }}
          >
            {preset ? "关闭" : "取消"}
          </Button>
          <Button
            type="submit"
            variant="primary"
            busy={busy}
            disabled={blocked || (!!preset && !dirty)}
          >
            保存预设
          </Button>
        </div>
      </form>
    </Modal>
  );
}
