import { useSyncExternalStore } from "react";
import { ApiError, gateway } from "./gateway";
import { cacheKey, queryClient, useApi, useConnection } from "./hooks";
import { query, segment, type ObjectValue, type WireEvent } from "./types";

export const WIKI_KINDS = {
  concept: "概念",
  entity: "实体",
  synthesis: "专题",
} as const;
export type WikiKind = keyof typeof WIKI_KINDS;
export const WIKI_SOURCE_KINDS = {
  paper: "论文",
  chat: "对话",
  note: "笔记",
} as const;
export type WikiSourceKind = keyof typeof WIKI_SOURCE_KINDS;
export type WikiSourceStatus = "active" | "archived" | "superseded";
export type WikiLocator =
  | {
      kind: "paper";
      paper_id: string;
      version_id?: string;
      page?: number;
      field?: "title" | "abstract";
      document_url?: string;
    }
  | { kind: "chat"; session_key: string; message_id?: string }
  | { kind: "note"; source_id: string; block_id?: string };
export type WikiSelection =
  | { kind: "paper"; paper_id: string; version_id: string; pages?: number[] }
  | { kind: "chat"; session_key: string; message_ids: string[] };
export type WikiCitation = { source_id: string; anchor: string; quote: string };
export type WikiSource = {
  id: string;
  title: string;
  kind: WikiLocator["kind"];
  locator: WikiLocator;
  original_available?: boolean;
  added_date?: string;
  status?: WikiSourceStatus;
  anchor?: string;
  quote?: string;
};
export type WikiUsage =
  "uncited" | "title" | "abstract" | "full_text" | "chat" | "note";
export type WikiSourceDetail = WikiSource & {
  wiki_revision?: number;
  excerpts: ({ anchor: string; quote: string } & Partial<WikiLocator>)[];
  usage_scope?: WikiUsage;
  used_in?: {
    page_id: string;
    page_title: string;
    page_status?: "active" | "archived";
    anchor: string;
    quote: string;
  }[];
};
export type WikiEntry = {
  id: string;
  title: string;
  kind: WikiKind;
  status?: "active" | "archived";
  archive?: {
    reason: "no_active_sources";
    archived_revision: number;
    last_active_revision: number;
  };
};
export type WikiPages = {
  revision: number;
  total: number;
  pages: WikiPageSummary[];
};
export type WikiPageSummary = WikiEntry & {
  updated_revision: number;
  citation_count?: number;
  source_count?: number;
  excerpt?: string;
};
export type WikiOverview = {
  revision: number;
  published_at: string | null;
  pages: {
    active: number;
    archived: number;
    by_kind: Record<WikiKind, number>;
    recently_updated: WikiPageSummary[];
  };
  sources: {
    total: number;
    active: number;
    by_kind: Partial<Record<WikiSourceKind, number>>;
  };
};
export type WikiSourceSummary = WikiSource & {
  usage_scope: WikiUsage;
  citation_count: number;
  active_page_count: number;
  archived_page_count: number;
  authors?: string[];
};
export type WikiSources = {
  revision: number;
  total: number;
  sources: WikiSourceSummary[];
};
export type WikiNote = {
  source_id: string;
  revision: number;
  title: string;
  format: "markdown" | "text";
  text: string;
  blocks: { anchor: string; text: string }[];
};
export type WikiGraphNode = {
  id: string;
  title: string;
  status: WikiSourceStatus;
} & (
  | { node_type: "page"; kind: WikiKind }
  | { node_type: "source"; kind: WikiSourceKind }
);
export type WikiGraphData = {
  revision: number;
  focus: string | null;
  node_total: number;
  edge_total: number;
  truncated: boolean;
  nodes: WikiGraphNode[];
  edges: {
    from: string;
    to: string;
    kind: "link" | "citation" | "relation";
    relation_type?: string;
  }[];
};
export type WikiChatSavePreview = {
  preview_id: string;
  revision: number;
  session_key: string;
  message_id: string;
  answer_excerpt: string;
  recommended_page_id: string | null;
  targets: WikiPageSummary[];
  evidence: {
    title: string;
    anchor: string;
    excerpt: string;
    locator: WikiLocator;
  }[];
};
type WikiBody = {
  id: string;
  title: string;
  markdown: string;
  citations: WikiCitation[];
};
export type WikiPageDetail = WikiEntry &
  WikiBody & {
    wiki_revision: number;
    updated_revision: number;
    sources: WikiSource[];
    synthesis?: {
      references?: {
        field: string;
        text: string;
        citation_indexes: number[];
      }[];
    };
  };
export type WikiVersion = {
  revision: number;
  published_at: string;
  title: string;
};
export type WikiDraftPage = WikiBody & {
  change: "add" | "update";
  previous: WikiBody | null;
};
type DraftSource = { id: string; title: string } & (
  | { kind: "paper"; paper_id: string; version_id: string | null }
  | { kind: "chat"; session_key: string }
  | { kind: "note" }
);
export type WikiDraft = {
  id: string;
  base_revision: number;
  edit_version: number;
  status: "draft" | "stale" | "published";
  updated_at: string;
  published_revision: number | null;
  pages: WikiDraftPage[];
  sources: Record<string, DraftSource>;
};
export type WikiDraftSummary = Pick<
  WikiDraft,
  "id" | "base_revision" | "edit_version" | "status" | "updated_at"
> & { titles: string[] };
export type WikiPublished = {
  id: string;
  revision: number;
  pages: WikiEntry[];
};
export type WikiLibraryIndex = {
  revision: number;
  papers: {
    paper_id: string;
    version_id: string | null;
    status: "queued" | "processing" | "ready" | "failed";
    error: string | null;
    coverage?: {
      pages?: number;
      text_pages?: number;
      unreadable_pages?: number[];
    };
  }[];
};
export type WikiSourceCoverage = {
  revision: number;
  active_paper_sources: number;
  cited_paper_sources: number;
  uncited_paper_sources: number;
  coverage_ratio: number | null;
  uncited_sources: {
    source_id: string;
    paper_id: string;
    version_id: string | null;
    title: string;
  }[];
};
export type WikiMaintenancePreview = {
  revision: number;
  candidates: {
    from_page_id: string;
    to_page_id: string;
    from_page_title?: string;
    to_page_title?: string;
    reasons: ("missing_backlink" | "shared_papers")[];
    shared_paper_ids: string[];
  }[];
};
export type WikiBacklinks = {
  revision: number;
  page_id: string;
  incoming: WikiEntry[];
  outgoing: WikiEntry[];
};
export type WikiRelation = {
  id?: string;
  relation_type: string;
  status?: string;
  from_source?: Partial<WikiSource>;
  to_source?: Partial<WikiSource>;
  from_source_id?: string;
  to_source_id?: string;
  from_title?: string;
  to_title?: string;
  quote?: string;
  excerpt?: string;
};
export type WikiAskResult = {
  answer: string;
  wiki_revision?: number;
  insufficient?: boolean;
  citations?: {
    page_id: string;
    title: string;
    sources?: WikiSource[];
  }[];
  paper_evidence?: {
    title?: string;
    anchor?: string;
    excerpt?: string;
    quote?: string;
    locator?: WikiLocator;
  }[];
};
export type WikiCapabilities = {
  version: number;
  chat_default_enabled: boolean;
  library_auto_index?: boolean;
  full_text_search?: boolean;
  backlinks?: boolean;
  source_relations?: boolean;
  maintenance?: boolean;
  source_coverage?: boolean;
  maintenance_preview?: boolean;
  page_archive?: boolean;
  paper_withdrawal?: boolean;
  structured_synthesis?: boolean;
  source_usage?: boolean;
  bibliography_export?: boolean;
  workspace_overview?: boolean;
  source_directory?: boolean;
  workspace_graph?: boolean;
  chat_save_sidebar?: boolean;
  note_sources?: boolean;
  max_note_chars?: number;
  source_kinds: WikiLocator["kind"][];
  max_selections: number;
  max_pdf_pages: number;
  max_chat_messages: number;
};
export const DEFAULT_WIKI_LIMITS: WikiCapabilities = {
  version: 1,
  chat_default_enabled: true,
  source_kinds: ["paper", "chat"],
  max_selections: 6,
  max_pdf_pages: 20,
  max_chat_messages: 8,
};

export const wikiApi = (
  path: string,
  params?: Record<string, string | number | undefined>,
) => `/api/wiki/${path}${params ? `?${query(params)}` : ""}`;
export const wikiMutation = <T>(
  action: string,
  payload: ObjectValue,
  usesModel = false,
) =>
  gateway.mutate<T>(
    "wiki.mutate",
    { action, ...payload },
    usesModel ? 180000 : 30000,
  );

export const wikiHref = (
  params: Record<string, string | number | undefined> = {},
) => {
  return "#/library?" + query({ ...params, tab: params.tab ?? "knowledge" });
};
export const wikiPageHref = (id: string, revision?: number) =>
  wikiHref({ page: id, revision });
export function wikiExcerptText(text: string) {
  return text
    .replace(/\[\^SRC-\d+\]/g, "")
    .replace(/\[([^\]\n]+)\]\((?:https?:\/\/|#\/)[^)\n]*(?:\)|$)/g, "$1")
    .trim();
}
export const wikiSourceHref = (
  source?: string,
  revision?: number,
  block?: string,
) => wikiHref({ tab: "sources", source, revision, block });
export const wikiGraphHref = (
  focus?: string,
  revision?: number,
  inactive?: boolean,
) =>
  wikiHref({
    tab: "graph",
    focus,
    revision,
    inactive: inactive ? "true" : undefined,
  });
export function refreshWikiWorkspace() {
  return queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === cacheKey()[0] &&
      typeof queryKey[1] === "string" &&
      /^\/api\/wiki\/(overview|pages|page|sources|source|source-text|graph|versions|paper-links|drafts|health|maintenance-preview)(\?|$)/.test(
        queryKey[1],
      ),
  });
}
export const wikiPaperHref = (paper: string, pdf?: string, pages?: number) =>
  wikiHref({ tab: "organize", paper, pdf, pages });
export const wikiChatHref = (chat: string, message?: string) =>
  wikiHref({ tab: "organize", chat, message });
export const chatMessageHref = (key: string, message?: string) =>
  `#/chat/${segment(key)}${message ? `?${query({ message })}` : ""}`;

function subscribeHash(callback: () => void) {
  window.addEventListener("hashchange", callback);
  window.addEventListener("popstate", callback);
  return () => {
    window.removeEventListener("hashchange", callback);
    window.removeEventListener("popstate", callback);
  };
}
export function useHash() {
  return useSyncExternalStore(subscribeHash, () => location.hash);
}
export function hashParams(hash: string) {
  return new URLSearchParams(
    hash.includes("?") ? hash.slice(hash.indexOf("?") + 1) : "",
  );
}
export function readRevision(value: string | null) {
  return value && /^[1-9]\d*$/.test(value) && Number(value) <= 1e9
    ? Number(value)
    : undefined;
}

export function useWikiCapability(probe = false) {
  const { ready } = useConnection();
  const advertised =
    gateway.bootstrap?.terminal?.webui?.capabilities?.includes(
      "webui.research-wiki.v1",
    ) === true;
  const capabilities = useApi<WikiCapabilities>(
    ready && (probe || !advertised) ? wikiApi("capabilities") : null,
  );
  return {
    available: ready && (advertised || capabilities.data?.version === 1),
    ready,
    capabilities,
  };
}

export function wikiErrorCode(error: unknown) {
  return error instanceof ApiError ? error.code : undefined;
}

export function isWikiMessage(event: WireEvent) {
  return (
    !!event.projection_id &&
    !event.kind &&
    !event.resuming &&
    !(event.event === "stream_end" && event.merge_next) &&
    ["user_message", "message", "stream_end"].includes(event.event) &&
    typeof event.text === "string" &&
    !!event.text.trim()
  );
}

export function parseWikiPages(value: string, max: number, pageCount?: number) {
  if (!value.trim()) return undefined;
  const pages = new Set<number>();
  for (const part of value
    .trim()
    .replace(/\s*([-–－])\s*/g, "$1")
    .split(/[，,、\s]+/)) {
    const match = /^(\d+)(?:\s*[-–－]\s*(\d+))?$/.exec(part);
    const start = Number(match?.[1]);
    const end = Number(match?.[2] ?? start);
    if (
      !match ||
      !Number.isSafeInteger(end) ||
      start < 1 ||
      end < start ||
      (pageCount && end > pageCount)
    )
      throw new Error(
        pageCount
          ? `请输入 1–${pageCount} 之间的页码，例如 2, 4–6。`
          : "请输入有效的页码，例如 2, 4–6。",
      );
    if (end - start >= max) throw new Error(`最多选择 ${max} 个 PDF 页码。`);
    for (let page = start; page <= end; page++) pages.add(page);
    if (pages.size > max) throw new Error(`最多选择 ${max} 个 PDF 页码。`);
  }
  return Array.from(pages).sort((a, b) => a - b);
}

export function draftOrigin(
  source: DraftSource | undefined,
  citation: WikiCitation,
): WikiSource | undefined {
  if (!source) return undefined;
  const locator: WikiLocator =
    source.kind === "paper"
      ? {
          kind: "paper",
          paper_id: source.paper_id,
          version_id: source.version_id || undefined,
          page: Number(citation.anchor.slice(1)) || undefined,
          field:
            citation.anchor === "ABSTRACT"
              ? "abstract"
              : citation.anchor === "TITLE"
                ? "title"
                : undefined,
        }
      : source.kind === "note"
        ? {
            kind: "note",
            source_id: citation.source_id,
            block_id: citation.anchor,
          }
        : {
            kind: "chat",
            session_key: source.session_key,
            message_id: citation.anchor,
          };
  return {
    id: citation.source_id,
    kind: source.kind,
    title: source.title,
    locator,
    anchor: citation.anchor,
    quote: citation.quote,
  };
}

export type RecentWikiItem = {
  id: string;
  title: string;
  kind: WikiKind;
  revision?: number;
};

const RECENT_WIKI_PREFIX = "scholarpilot.wiki.recent.v1:";

function recentStorageKey() {
  const host = typeof location !== "undefined" ? location.host : "local";
  return `${RECENT_WIKI_PREFIX}${host}`;
}

export function readRecentWikiPages(): RecentWikiItem[] {
  try {
    const raw = localStorage.getItem(recentStorageKey());
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is RecentWikiItem =>
          item &&
          typeof item.id === "string" &&
          typeof item.title === "string" &&
          typeof item.kind === "string",
      )
      .slice(0, 6);
  } catch {
    return [];
  }
}

export function recordRecentWikiPage(item: RecentWikiItem): RecentWikiItem[] {
  const prev = readRecentWikiPages().filter((entry) => entry.id !== item.id);
  const next = [item, ...prev].slice(0, 6);
  try {
    localStorage.setItem(recentStorageKey(), JSON.stringify(next));
  } catch {
    // ignore quota errors
  }
  return next;
}
