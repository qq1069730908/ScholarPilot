import { useSyncExternalStore } from "react";

const VISITOR_STORAGE_KEY = "scholarpilot.visitor_id.v1";
const PRESETS_STORAGE_KEY = "scholarpilot.local_presets.v1";
const IMAGE_MODEL_STORAGE_KEY = "scholarpilot.local_image_model.v1";
const CACHE_PREFIX = "scholarpilot.swr.v1:";
const CACHE_MAX_BYTES = 180_000;
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface LocalModelPreset {
  id: string;
  name: string;
  api_base: string;
  model: string;
  api_key: string;
  reasoning_effort?: string;
}

export interface LocalImageModelConfig {
  api_base: string;
  model: string;
  api_key: string;
}

const listeners = new Set<() => void>();
let cachedPresetsRaw: string | null | undefined;
let cachedPresetsSnapshot: LocalModelPreset[] = [];
let cachedImageRaw: string | null | undefined;
let cachedImageSnapshot: LocalImageModelConfig | null = null;
let memoryVisitorId = "";

function safeStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < bytes; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function getVisitorId(): string {
  const storage = safeStorage();
  const stored = storage?.getItem(VISITOR_STORAGE_KEY) || memoryVisitorId;
  if (/^v_[a-f0-9]{16}$/.test(stored)) {
    memoryVisitorId = stored;
    return stored;
  }
  const generated = `v_${randomHex(8)}`;
  memoryVisitorId = generated;
  try {
    storage?.setItem(VISITOR_STORAGE_KEY, generated);
  } catch {
    /* Storage quota or privacy mode; keep in-memory for this session. */
  }
  return generated;
}

const HOT_CACHE_PATHS = [
  "/api/sessions",
  "/api/workspaces",
  "/api/settings",
  "/api/library/state",
  "/api/library/papers",
  "/api/wiki/overview",
  "/api/figures/capabilities?session=library:figures",
];

export function isCacheableReadPath(path: string | null): boolean {
  return !!path && HOT_CACHE_PATHS.includes(path);
}

function cacheStorageKey(gatewayId: string, path: string): string {
  return `${CACHE_PREFIX}${getVisitorId()}:${gatewayId}:${path}`;
}

export function readSwrCache<T>(gatewayId: string, path: string | null): T | undefined {
  if (!isCacheableReadPath(path)) return undefined;
  const storage = safeStorage();
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(cacheStorageKey(gatewayId, path!));
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: T };
    if (typeof parsed.savedAt !== "number" || Date.now() - parsed.savedAt > CACHE_TTL_MS) {
      storage.removeItem(cacheStorageKey(gatewayId, path!));
      return undefined;
    }
    return parsed.data;
  } catch {
    return undefined;
  }
}

export function writeSwrCache<T>(gatewayId: string, path: string | null, data: T): void {
  if (!isCacheableReadPath(path)) return;
  const storage = safeStorage();
  if (!storage) return;
  try {
    const serialized = JSON.stringify({ savedAt: Date.now(), data });
    if (serialized.length > CACHE_MAX_BYTES) return;
    storage.setItem(cacheStorageKey(gatewayId, path!), serialized);
  } catch {
    /* Ignore quota errors in private browsing. */
  }
}

export function readLocalPresets(): LocalModelPreset[] {
  const storage = safeStorage();
  const raw = storage?.getItem(PRESETS_STORAGE_KEY) ?? null;
  if (raw === cachedPresetsRaw) return cachedPresetsSnapshot;
  cachedPresetsRaw = raw;
  if (!raw) {
    cachedPresetsSnapshot = [];
    return cachedPresetsSnapshot;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      cachedPresetsSnapshot = [];
      return cachedPresetsSnapshot;
    }
    cachedPresetsSnapshot = parsed.filter(
      (item): item is LocalModelPreset =>
        !!item &&
        typeof item === "object" &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        typeof item.api_base === "string" &&
        typeof item.model === "string" &&
        typeof item.api_key === "string",
    );
  } catch {
    cachedPresetsSnapshot = [];
  }
  return cachedPresetsSnapshot;
}

function saveLocalPresets(next: LocalModelPreset[]) {
  const storage = safeStorage();
  const raw = JSON.stringify(next);
  cachedPresetsRaw = raw;
  cachedPresetsSnapshot = next;
  try {
    storage?.setItem(PRESETS_STORAGE_KEY, raw);
  } catch {
    /* Keep in memory if localStorage fails. */
  }
  listeners.forEach((listener) => listener());
}

export function upsertLocalPreset(
  preset: Omit<LocalModelPreset, "id"> & { id?: string },
): LocalModelPreset {
  const list = readLocalPresets();
  const normalized: LocalModelPreset = {
    id: preset.id || `lp_${randomHex(6)}`,
    name: preset.name.trim(),
    api_base: preset.api_base.trim().replace(/\/+$/, ""),
    model: preset.model.trim(),
    api_key: preset.api_key.trim(),
    ...(preset.reasoning_effort?.trim()
      ? { reasoning_effort: preset.reasoning_effort.trim() }
      : {}),
  };
  const exists = list.some((item) => item.id === normalized.id);
  const next = exists
    ? list.map((item) => (item.id === normalized.id ? normalized : item))
    : [...list, normalized];
  saveLocalPresets(next);
  return normalized;
}

export function deleteLocalPreset(id: string): void {
  saveLocalPresets(readLocalPresets().filter((item) => item.id !== id));
}

export function readLocalImageModel(): LocalImageModelConfig | null {
  const storage = safeStorage();
  const raw = storage?.getItem(IMAGE_MODEL_STORAGE_KEY) ?? null;
  if (raw === cachedImageRaw) return cachedImageSnapshot;
  cachedImageRaw = raw;
  if (!raw) {
    cachedImageSnapshot = null;
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.api_base === "string" &&
      typeof parsed.model === "string" &&
      typeof parsed.api_key === "string" &&
      parsed.api_base.trim() &&
      parsed.model.trim() &&
      parsed.api_key.trim()
    ) {
      cachedImageSnapshot = {
        api_base: parsed.api_base.trim().replace(/\/+$/, ""),
        model: parsed.model.trim(),
        api_key: parsed.api_key.trim(),
      };
      return cachedImageSnapshot;
    }
  } catch {
    /* ignore malformed cache */
  }
  cachedImageSnapshot = null;
  return null;
}

export function saveLocalImageModel(config: LocalImageModelConfig): LocalImageModelConfig {
  const normalized: LocalImageModelConfig = {
    api_base: config.api_base.trim().replace(/\/+$/, ""),
    model: config.model.trim(),
    api_key: config.api_key.trim(),
  };
  const raw = JSON.stringify(normalized);
  cachedImageRaw = raw;
  cachedImageSnapshot = normalized;
  try {
    safeStorage()?.setItem(IMAGE_MODEL_STORAGE_KEY, raw);
  } catch {
    /* keep in memory if storage fails */
  }
  listeners.forEach((listener) => listener());
  return normalized;
}

export function clearLocalImageModel(): void {
  cachedImageRaw = null;
  cachedImageSnapshot = null;
  try {
    safeStorage()?.removeItem(IMAGE_MODEL_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  listeners.forEach((listener) => listener());
}

export function useLocalImageModel(): LocalImageModelConfig | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    readLocalImageModel,
    () => null,
  );
}

export function clearAllBrowserLocalData(): void {
  const storage = safeStorage();
  if (storage) {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (
        k &&
        (k.startsWith(CACHE_PREFIX) ||
          k === PRESETS_STORAGE_KEY ||
          k === IMAGE_MODEL_STORAGE_KEY)
      ) {
        keys.push(k);
      }
    }
    keys.forEach((k) => storage.removeItem(k));
  }
  cachedImageRaw = null;
  cachedImageSnapshot = null;
  saveLocalPresets([]);
}

export function useLocalPresets(): LocalModelPreset[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    readLocalPresets,
    () => [],
  );
}
