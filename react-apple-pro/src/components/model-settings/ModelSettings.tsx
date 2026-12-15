import { useCallback, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  GripVertical,
  KeyRound,
  ListOrdered,
  Plus,
  Settings2,
  Trash2,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  clearAllBrowserLocalData,
  deleteLocalPreset,
  getVisitorId,
  upsertLocalPreset,
  useLocalPresets,
  type LocalModelPreset,
} from "../../core/browser-store";
import { gateway } from "../../core/gateway";
import { cacheKey } from "../../core/hooks";
import {
  providerFor,
  providerName,
  type SaveSettings,
} from "../../core/model-settings";
import { useApp } from "../../core/state";
import type { ModelPreset, Settings } from "../../core/types";
import { Badge, Button, FormField, IconButton, Modal } from "../ui";
import { ModelPresetEditor } from "./ModelPresetEditor";
import { ModelProviderManager } from "./ModelProviderManager";
import { Toggle } from "./ModelSettingsFields";
import { ProviderMark } from "./ProviderMark";

export function ModelSettings({ settings }: { settings: Settings }) {
  const [editor, setEditor] = useState<ModelPreset | "new">();
  const [manager, setManager] = useState<{
    provider?: string;
    selected?: (provider: string) => void;
  }>();
  const [deleting, setDeleting] = useState<ModelPreset>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragged, setDragged] = useState<number>();
  const [target, setTarget] = useState<number>();
  const dragging = useRef<number | undefined>(undefined);
  const lock = useRef(false);
  const cache = useQueryClient();
  const showNotice = useApp((state) => state.showNotice);
  const demoLocked = Boolean(settings.demo_keys_locked);
  const notifyDemoLocked = () => {
    const message = "演示用：当前已内嵌 API Key 与默认模型预设，不允许更改。";
    setError(message);
    showNotice(message);
  };
  const apply = useCallback(
    (data: Settings) => {
      cache.setQueryData<Settings>(cacheKey("/api/settings"), data);
      void cache.invalidateQueries({
        predicate: ({ queryKey }) =>
          typeof queryKey[1] === "string" &&
          /^\/api\/settings\/(provider-models|model-api)\?/.test(queryKey[1]),
      });
    },
    [cache],
  );
  const save: SaveSettings = useCallback(
    async (action, payload) => {
      const key = cacheKey("/api/settings");
      await cache.cancelQueries({ queryKey: key, exact: true });
      const response = await gateway.mutate<Settings>(action, payload, 90000);
      apply(response);
      return response;
    },
    [apply, cache],
  );
  const run = async (action: () => Promise<unknown>, message?: string) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
      if (message) showNotice(message);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "无法更新模型配置。",
      );
      await cache.invalidateQueries({
        queryKey: cacheKey("/api/settings"),
        exact: true,
      });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  const presets = settings.model_presets.filter((item) => !item.is_default);
  const order = settings.model_call_order ?? [];
  const ordered = new Map(presets.map((item) => [item.name, item]));
  const unused = presets.filter((item) => !order.includes(item.name));
  const migrate =
    !settings.model_call_order_editable &&
    settings.model_configuration_migratable !== false;
  const updateOrder = (items: string[]) => {
    if (items.length)
      void run(() =>
        save("settings.model_call_order.update", { order: items }),
      );
  };
  const move = (from: number, to: number) => {
    if (
      busy ||
      from === to ||
      to < 0 ||
      to >= order.length ||
      from < 0 ||
      from >= order.length
    )
      return;
    const next = [...order];
    const [name] = next.splice(from, 1);
    next.splice(to, 0, name);
    updateOrder(next);
  };
  const resetDrag = () => {
    dragging.current = undefined;
    setDragged(undefined);
    setTarget(undefined);
  };
  const renderPreset = (
    preset: ModelPreset | undefined,
    name: string,
    index?: number,
  ) => {
    const provider = preset && providerFor(settings, preset);
    const enabled = index !== undefined;
    const configured = Boolean(provider?.configured);
    return (
      <li
        className="model-settings-row"
        key={enabled ? "ordered-" + index + "-" + name : name}
        data-primary={index === 0 || undefined}
        data-dragging={
          (dragged !== undefined && dragged === index) || undefined
        }
        data-drop-target={
          (target !== undefined && target === index && target !== dragged) ||
          undefined
        }
        onDragOver={
          enabled
            ? (event) => {
                if (dragging.current === undefined || busy) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setTarget(index);
              }
            : undefined
        }
        onDrop={
          enabled
            ? (event) => {
                event.preventDefault();
                const from = dragging.current;
                if (from !== undefined) move(from, index);
                resetDrag();
              }
            : undefined
        }
      >
        <ProviderMark name={provider?.name ?? preset?.provider} />
        <div className="model-row-copy">
          <h3>
            <button
              type="button"
              disabled={!preset || busy}
              onClick={() =>
                demoLocked
                  ? notifyDemoLocked()
                  : preset && setEditor(preset)
              }
            >
              {name}
            </button>
            {index === 0 && <Badge tone="blue">主模型</Badge>}
            {index !== undefined && index > 0 && <small>回退 {index}</small>}
            {!enabled && <small>停用</small>}
          </h3>
          {preset && (
            <p>
              {preset.model} <span>·</span>{" "}
              {providerName(provider, preset.provider)}
              {!!preset.context_window_tokens && (
                <>
                  {" "}
                  <span>
                    ·
                  </span> {preset.context_window_tokens.toLocaleString()} Token
                </>
              )}
              {preset.reasoning_effort && (
                <>
                  {" "}
                  <span>·</span> {preset.reasoning_effort}
                </>
              )}
            </p>
          )}
          {preset && !configured && (
            <p className="model-provider-warning">服务商需要配置</p>
          )}
        </div>
        <div className="model-row-actions">
          <Button
            variant="ghost"
            disabled={!preset || busy}
            onClick={() =>
              demoLocked
                ? notifyDemoLocked()
                : preset && setEditor(preset)
            }
          >
            {demoLocked ? "演示用" : "配置"}
          </Button>
          {enabled && (
            <div className="model-order-controls">
              <IconButton
                type="button"
                icon={ArrowUp}
                label={"上移 " + name}
                disabled={busy || demoLocked || index === 0}
                onClick={() => move(index, index - 1)}
              />
              <IconButton
                type="button"
                icon={ArrowDown}
                label={"下移 " + name}
                disabled={busy || demoLocked || index === order.length - 1}
                onClick={() => move(index, index + 1)}
              />
              <span
                className="model-reorder-grip"
                draggable={!busy && !demoLocked && order.length > 1}
                aria-hidden="true"
                title="拖动调整顺序"
                onDragStart={(event) => {
                  event.dataTransfer.setData("text/plain", String(index));
                  event.dataTransfer.effectAllowed = "move";
                  const row = event.currentTarget.closest("li");
                  if (row) event.dataTransfer.setDragImage(row, 20, 25);
                  dragging.current = index;
                  setDragged(index);
                }}
                onDragEnd={resetDrag}
              >
                <GripVertical size={17} />
              </span>
            </div>
          )}
          <Toggle
            checked={enabled}
            label={enabled ? "从调用顺序移除 " + name : "加入调用顺序 " + name}
            disabled={busy || demoLocked || (enabled && order.length <= 1)}
            onChange={(checked) =>
              demoLocked
                ? notifyDemoLocked()
                : updateOrder(
                    checked
                      ? [...order, name]
                      : order.filter((_, position) => position !== index),
                  )
            }
          />
        </div>
      </li>
    );
  };
  return (
    <div className="model-settings">
      <LocalBrowserPresets />
      <div className="section-heading model-settings-heading">
        <div>
          <h2>
            模型预设 {demoLocked && <Badge tone="blue">演示用</Badge>}
          </h2>
          <p className="muted">
            {demoLocked
              ? "当前为演示模式，API Key 已内嵌且不允许更改，模型预设仅作演示展示。"
              : order.length
                ? "按顺序调用，首项为主模型，后续模型用于回退。"
                : "管理对话及任务使用的模型配置。"}
          </p>
        </div>
        <div className="model-row-actions">
          <Button
            onClick={() => (demoLocked ? notifyDemoLocked() : setManager({}))}
            disabled={busy}
          >
            <Settings2 size={16} />
            {demoLocked ? "内嵌密钥（演示用）" : "管理服务商"}
          </Button>
          {!migrate && (
            <Button
              variant="primary"
              disabled={busy}
              onClick={() =>
                demoLocked ? notifyDemoLocked() : setEditor("new")
              }
            >
              <Plus size={17} />
              {demoLocked ? "新建预设（演示用）" : "新建预设"}
            </Button>
          )}
        </div>
      </div>
      {error && !deleting && (
        <p className="inline-warning" role="alert">
          {error}
        </p>
      )}
      {migrate ? (
        <div className="model-migration">
          <ListOrdered size={24} strokeWidth={1.6} />
          <div>
            <h3>转换现有模型配置</h3>
            <p className="muted">
              将当前主模型和回退模型转换为预设，以便在此调整调用顺序。
            </p>
          </div>
          <Button
            variant="primary"
            busy={busy}
            onClick={() =>
              demoLocked
                ? notifyDemoLocked()
                : void run(
                    () => save("settings.model_configuration.migrate", {}),
                    "模型配置已转换",
                  )
            }
          >
            {demoLocked ? "演示用（已内嵌）" : "转换为预设"}
          </Button>
        </div>
      ) : (
        <div>
          {!!order.length && (
            <ol className="model-settings-list" aria-label="模型调用顺序">
              {order.map((name, index) =>
                renderPreset(ordered.get(name), name, index),
              )}
            </ol>
          )}
          {!!unused.length && (
            <section className="model-unused">
              <h2>其他预设</h2>
              <ul className="model-settings-list" aria-label="其他预设">
                {unused.map((item) => renderPreset(item, item.name))}
              </ul>
            </section>
          )}
          {!presets.length && !order.length && (
            <div className="model-migration">
              <div>
                <h3>暂无模型预设</h3>
                <p className="muted">
                  新建预设时，可以选择已配置的服务商或添加新服务商。
                </p>
              </div>
            </div>
          )}
        </div>
      )}
      {editor && (
        <ModelPresetEditor
          key={editor === "new" ? "/new" : editor.name}
          settings={settings}
          preset={editor === "new" ? undefined : editor}
          save={save}
          close={() => setEditor(undefined)}
          openProviders={(provider, selected) =>
            setManager({ provider, selected })
          }
          remove={(preset) => {
            setError("");
            setDeleting(preset);
          }}
        />
      )}
      {manager && (
        <ModelProviderManager
          settings={settings}
          initial={manager.provider}
          selected={manager.selected}
          save={save}
          apply={apply}
          close={() => setManager(undefined)}
        />
      )}
      {deleting && (
        <Modal
          open
          onOpenChange={(open) => {
            if (!open && !busy) {
              setDeleting(undefined);
              setError("");
            }
          }}
          title="删除模型预设"
          description={"删除「" + deleting.name + "」的模型配置。"}
        >
          {error && (
            <p className="inline-warning" role="alert">
              {error}
            </p>
          )}
          <div className="modal-footer">
            <Button
              disabled={busy}
              onClick={() => {
                setDeleting(undefined);
                setError("");
              }}
            >
              取消
            </Button>
            <Button
              variant="danger"
              busy={busy}
              onClick={() =>
                void run(async () => {
                  await save("settings.model_configuration.delete", {
                    name: deleting.name,
                  });
                  setDeleting(undefined);
                  setEditor(undefined);
                }, "模型预设已删除")
              }
            >
              删除预设
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function LocalBrowserPresets() {
  const presets = useLocalPresets();
  const showNotice = useApp((state) => state.showNotice);
  const cache = useQueryClient();
  const [editing, setEditing] = useState<Partial<LocalModelPreset> | null>(null);
  const [formError, setFormError] = useState("");
  const visitorId = getVisitorId();

  const submit = () => {
    if (!editing) return;
    const name = (editing.name || "").trim();
    const api_base = (editing.api_base || "").trim();
    const model = (editing.model || "").trim();
    const api_key = (editing.api_key || "").trim();
    if (!name || !api_base || !model || !api_key) {
      setFormError("请完整填写预设名称、API 地址、模型 ID 与 API Key。");
      return;
    }
    if (!/^https?:\/\//i.test(api_base)) {
      setFormError("API 地址必须以 https:// 或 http:// 开头。");
      return;
    }
    upsertLocalPreset({
      id: editing.id,
      name,
      api_base,
      model,
      api_key,
      reasoning_effort: editing.reasoning_effort,
    });
    setEditing(null);
    setFormError("");
    showNotice("已保存到当前浏览器本地，可在对话输入框下拉菜单中直接切换使用。");
  };

  return (
    <section
      className="settings-section"
      aria-label="我的浏览器本地模型预设"
      style={{ marginBottom: 24 }}
    >
      <div className="section-heading model-settings-heading">
        <div>
          <h2>
            我的浏览器模型预设 <Badge tone="blue">默认开启 · 仅存本机</Badge>
          </h2>
          <p className="muted">
            无需额外配置即可直接使用默认内嵌模型；如需使用自己的 OpenAI 兼容 API
            Key，可在此添加。所有个人密钥与对话记录均按当前浏览器独立隔离（访客标识{" "}
            <code>{visitorId}</code>），绝不写入云端共享配置，他人不可见。
          </p>
        </div>
        <div className="model-row-actions">
          <Button
            onClick={() => {
              clearAllBrowserLocalData();
              cache.clear();
              showNotice("已清空当前浏览器的个人缓存与本地模型密钥。");
            }}
          >
            <Trash2 size={15} />
            清空本机缓存
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setFormError("");
              setEditing({
                name: "",
                api_base: "https://api.deepseek.com/v1",
                model: "",
                api_key: "",
                reasoning_effort: "",
              });
            }}
          >
            <Plus size={16} />
            添加我的模型 API
          </Button>
        </div>
      </div>
      {presets.length > 0 ? (
        <ul className="model-settings-list" aria-label="浏览器本地模型预设列表">
          {presets.map((item) => (
            <li className="model-settings-row" key={item.id}>
              <KeyRound size={18} style={{ color: "#0071e3", flexShrink: 0 }} />
              <div className="model-row-copy">
                <h3>
                  <span>{item.name}</span>
                  <Badge tone="blue">仅本机浏览器</Badge>
                </h3>
                <p>
                  {item.model} <span>·</span> {item.api_base}
                  {item.reasoning_effort && (
                    <>
                      {" "}
                      <span>·</span> 思考强度 {item.reasoning_effort}
                    </>
                  )}
                </p>
              </div>
              <div className="model-row-actions">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setFormError("");
                    setEditing(item);
                  }}
                >
                  编辑
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    deleteLocalPreset(item.id);
                    showNotice("已删除该本地模型预设。");
                  }}
                >
                  删除
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted" style={{ marginTop: 8 }}>
          当前未添加自定义模型，对话将自动使用云端默认内嵌模型。添加后可在对话输入框右下角「选择模型」中一键切换。
        </p>
      )}
      {editing && (
        <Modal
          open
          onOpenChange={(open) => {
            if (!open) {
              setEditing(null);
              setFormError("");
            }
          }}
          title={editing.id ? "编辑我的本地模型预设" : "添加我的本地模型预设"}
          description="密钥仅保存在你的当前浏览器本地缓存中，仅在发起单次对话时加密透传并在服务端内存即时销毁，不会持久化到服务器。"
        >
          {formError && (
            <p className="inline-warning" role="alert">
              {formError}
            </p>
          )}
          <div className="form-grid">
            <FormField label="预设名称">
              <input
                type="text"
                placeholder="例如：我的 DeepSeek / OpenAI / Qwen"
                value={editing.name || ""}
                onChange={(e) =>
                  setEditing((cur) => ({ ...cur, name: e.target.value }))
                }
              />
            </FormField>
            <FormField label="OpenAI 兼容 API 地址">
              <input
                type="url"
                placeholder="https://api.openai.com/v1"
                value={editing.api_base || ""}
                onChange={(e) =>
                  setEditing((cur) => ({ ...cur, api_base: e.target.value }))
                }
              />
            </FormField>
            <FormField label="模型 ID">
              <input
                type="text"
                placeholder="例如：deepseek-chat / gpt-4o / qwen-max"
                value={editing.model || ""}
                onChange={(e) =>
                  setEditing((cur) => ({ ...cur, model: e.target.value }))
                }
              />
            </FormField>
            <FormField label="个人 API Key（仅存本机浏览器）">
              <input
                type="password"
                autoComplete="new-password"
                placeholder="sk-..."
                value={editing.api_key || ""}
                onChange={(e) =>
                  setEditing((cur) => ({ ...cur, api_key: e.target.value }))
                }
              />
            </FormField>
            <FormField label="思考强度（可选）">
              <select
                value={editing.reasoning_effort || ""}
                onChange={(e) =>
                  setEditing((cur) => ({
                    ...cur,
                    reasoning_effort: e.target.value,
                  }))
                }
              >
                <option value="">默认（不指定）</option>
                <option value="none">关闭 (none)</option>
                <option value="low">低 (low)</option>
                <option value="medium">中 (medium)</option>
                <option value="high">高 (high)</option>
              </select>
            </FormField>
          </div>
          <div className="modal-footer">
            <Button
              onClick={() => {
                setEditing(null);
                setFormError("");
              }}
            >
              取消
            </Button>
            <Button variant="primary" onClick={submit}>
              保存到本机浏览器
            </Button>
          </div>
        </Modal>
      )}
    </section>
  );
}
