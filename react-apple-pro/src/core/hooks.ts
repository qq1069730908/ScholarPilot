import { useEffect, useState, useSyncExternalStore } from "react";
import {
  keepPreviousData,
  QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { readSwrCache, writeSwrCache } from "./browser-store";
import { gateway } from "./gateway";
import { useApp } from "./state";
import {
  object,
  rows,
  string,
  type Session,
  type Settings,
  type Workspaces,
} from "./types";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 60_000,
      gcTime: 15 * 60 * 1000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
    mutations: { retry: false },
  },
});
export function useConnection() {
  useSyncExternalStore(
    gateway.subscribe,
    () => `${gateway.status}:${gateway.error}`,
  );
  return {
    status: gateway.status,
    error: gateway.error,
    ready: gateway.status === "ready",
  };
}
export const cacheKey = (...parts: unknown[]) => [
  gateway.bootstrap?.terminal?.gatewayId || "local",
  ...parts,
];
export function useApi<T>(
  path: string | null,
  validate?: (value: unknown) => T,
  interval?: number | false,
) {
  const { ready } = useConnection();
  const gatewayId = gateway.bootstrap?.terminal?.gatewayId || "local";
  return useQuery<T>({
    queryKey: cacheKey(path),
    queryFn: async ({ signal }) => {
      const value = await gateway.read(path!, signal);
      const parsed = validate ? validate(value) : (value as T);
      writeSwrCache(gatewayId, path, parsed);
      return parsed;
    },
    initialData: () => readSwrCache<T>(gatewayId, path),
    initialDataUpdatedAt: 0,
    placeholderData: keepPreviousData,
    enabled: ready && path !== null,
    refetchInterval: interval,
  });
}
export function useSessions() {
  return useApi<Session[]>("/api/sessions", (value) =>
    rows(object(value).sessions)
      .filter((row) => typeof row.key === "string")
      .map((row) => ({
        ...row,
        key: string(row.key),
        title: string(row.title),
        created_at: string(row.created_at),
        updated_at: string(row.updated_at),
      })),
  );
}
export const useWorkspaces = () => useApi<Workspaces>("/api/workspaces");
export const useSettings = () => useApi<Settings>("/api/settings");
export function useAction() {
  const [busy, setBusy] = useState(false);
  const showNotice = useApp((state) => state.showNotice);
  const client = useQueryClient();
  return {
    busy,
    run: async <T>(
      action: () => Promise<T>,
      message?: string,
    ): Promise<T | undefined> => {
      if (busy) return undefined;
      setBusy(true);
      try {
        const value = await action();
        if (message) showNotice(message);
        await client.invalidateQueries();
        return value;
      } catch (error) {
        showNotice(
          error instanceof Error ? error.message : "操作失败，请重试。",
        );
        return undefined;
      } finally {
        setBusy(false);
      }
    },
  };
}
export function useBlob(path: string | null) {
  const { ready } = useConnection();
  const binary = useQuery({
    queryKey: cacheKey("blob", path),
    queryFn: ({ signal }) => gateway.read<Blob>(path!, signal, true),
    enabled: ready && !!path,
    staleTime: 5 * 60 * 1000,
  });
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!binary.data) {
      setUrl("");
      return;
    }
    const next = URL.createObjectURL(binary.data);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [binary.data]);
  return { ...binary, url };
}
