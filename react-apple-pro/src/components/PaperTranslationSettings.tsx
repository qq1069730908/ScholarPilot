import { useState } from "react";
import { Settings2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { gateway } from "../core/gateway";
import { cacheKey, useApi } from "../core/hooks";
import type { ModelPreset } from "../core/types";
import { ProviderMark } from "./model-settings/ProviderMark";
import { Button, ErrorState, FormField, Loading, Modal } from "./ui";

const settingsPath = "/api/library/translation-settings";

type TranslationSettings = {
  mode: "main" | "preset" | "custom";
  preset_name: string | null;
  model: string;
  provider: string;
  custom_model: string;
  api_base: string;
  api_key_configured: boolean;
};

export function PaperTranslationSettings({
  presets, disabled,
}: { presets: ModelPreset[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const settings = useApi<TranslationSettings>(settingsPath);
  const client = useQueryClient();
  const current = settings.data;
  const label = [
    "翻译接口",
    current?.mode === "main" ? "沿用主接口" : "",
    current?.model,
  ].filter(Boolean).join(" · ");

  return (
    <>
      <button
        className="reader-translation-provider"
        type="button"
        aria-label={label}
        title={label}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {current?.provider ? <ProviderMark name={current.provider} /> : <Settings2 size={18} aria-hidden />}
      </button>
      <Modal open={open} onOpenChange={setOpen} title="翻译接口" description="此设置用于论文译文。">
        {open && (
          current ? (
            <TranslationSettingsForm
              current={current}
              presets={presets}
              onSave={(result) => {
                client.setQueryData(cacheKey(settingsPath), result);
                setOpen(false);
              }}
              onCancel={() => setOpen(false)}
            />
          ) : settings.error ? (
            <ErrorState error={settings.error} retry={() => void settings.refetch()} />
          ) : <Loading label="正在读取翻译接口" />
        )}
      </Modal>
    </>
  );
}

function TranslationSettingsForm({
  current, presets, onSave, onCancel,
}: {
  current: TranslationSettings;
  presets: ModelPreset[];
  onSave(settings: TranslationSettings): void;
  onCancel(): void;
}) {
  const [mode, setMode] = useState(current.mode);
  const [presetName, setPresetName] = useState(current.preset_name || "");
  const [model, setModel] = useState(current.custom_model);
  const [apiBase, setApiBase] = useState(current.api_base);
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selectedPreset = presets.find(({ name }) => name === presetName);
  const savedKey = current.api_key_configured && apiBase.trim().replace(/\/+$/, "") === current.api_base;

  async function save() {
    setError("");
    setSaving(true);
    try {
      const result = await gateway.mutate<TranslationSettings>("library.mutate", {
        action: "update_translation_settings",
        mode,
        ...(mode === "preset" ? { preset_name: presetName } : {}),
        ...(mode === "custom" ? {
          api_base: apiBase.trim(),
          model: model.trim(),
          ...(clearKey ? { api_key: null } : apiKey.trim() ? { api_key: apiKey.trim() } : {}),
        } : {}),
      });
      onSave(result);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "翻译接口保存失败");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="reader-translation-settings" onSubmit={(event) => {
      event.preventDefault();
      if (!saving) void save();
    }}>
      <FormField label="调用方式">
        <select value={mode} disabled={saving}
          onChange={(event) => setMode(event.target.value as TranslationSettings["mode"])}
        >
          <option value="main">沿用主接口</option>
          <option value="preset">使用已配置的模型</option>
          <option value="custom">填写独立 API</option>
        </select>
      </FormField>
      {mode === "preset" && (
        <FormField label="翻译模型">
          <select value={selectedPreset?.name || ""} required disabled={saving}
            onChange={(event) => setPresetName(event.target.value)}
          >
            <option value="">选择模型</option>
            {presets.map((preset) => (
              <option key={preset.name} value={preset.name}>
                {preset.is_default ? preset.model : preset.name}
              </option>
            ))}
          </select>
        </FormField>
      )}
      {mode === "custom" && (
        <>
          <FormField label="接口地址" hint="填写 OpenAI 兼容的 API 地址。">
            <input type="url" value={apiBase} placeholder="https://api.example.com/v1"
              required disabled={saving} onChange={(event) => setApiBase(event.target.value)}
            />
          </FormField>
          <FormField label="模型 ID">
            <input value={model} placeholder="deepseek-chat" required disabled={saving}
              onChange={(event) => setModel(event.target.value)}
            />
          </FormField>
          <FormField label="API Key" hint={savedKey && !clearKey ? "已保存，留空继续使用。" : undefined}>
            <input type="password" autoComplete="off" value={apiKey}
              disabled={saving || clearKey} onChange={(event) => setApiKey(event.target.value)}
            />
          </FormField>
          {savedKey && !apiKey.trim() && (
            <label className="checkbox-row">
              <input type="checkbox" checked={clearKey} disabled={saving}
                onChange={(event) => setClearKey(event.target.checked)}
              />
              清除已保存的 API Key
            </label>
          )}
        </>
      )}
      {error && <p className="paper-chat-error" role="alert">{error}</p>}
      <div className="modal-footer">
        <Button type="button" onClick={onCancel} disabled={saving}>取消</Button>
        <Button type="submit" variant="primary" busy={saving}>保存</Button>
      </div>
    </form>
  );
}
