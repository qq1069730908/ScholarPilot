import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, gateway } from "../core/gateway";
import { LibraryPage } from "./LibraryPage";

beforeEach(() => {
  gateway.status = "ready";
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  gateway.status = "connecting";
  history.replaceState(null, "", "/");
});

function mount(hash: string) {
  history.replaceState(null, "", hash);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <LibraryPage />
    </QueryClientProvider>,
  );
}

it("renders rebuilt Knowledge Studio with Bento tiles, left directory, and Spotlight Ask", async () => {
  vi.spyOn(gateway, "read").mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/wiki/capabilities") {
      return {
        version: 1,
        workspace_overview: true,
        source_directory: true,
        workspace_graph: true,
        backlinks: true,
        page_archive: true,
      };
    }
    if (url.pathname === "/api/wiki/overview") {
      return {
        revision: 12,
        published_at: "2026-11-20T04:00:00Z",
        pages: {
          active: 2,
          archived: 0,
          by_kind: { concept: 1, entity: 0, synthesis: 1 },
          recently_updated: [],
        },
        sources: { total: 3, active: 3, by_kind: { paper: 2, note: 1 } },
      };
    }
    if (url.pathname === "/api/wiki/pages") {
      const kind = url.searchParams.get("kind");
      if (kind === "concept") {
        return {
          revision: 12,
          total: 1,
          pages: [
            {
              id: "concepts/fixmatch",
              title: "FixMatch 伪标签",
              kind: "concept",
              updated_revision: 12,
              source_count: 1,
              citation_count: 2,
              excerpt: "高置信度弱增强预测作为强增强目标。",
            },
          ],
        };
      }
      if (kind === "synthesis") {
        return {
          revision: 12,
          total: 1,
          pages: [
            {
              id: "synthesis/rag-eval",
              title: "RAG 检索评测专题",
              kind: "synthesis",
              updated_revision: 12,
              source_count: 2,
              citation_count: 4,
              excerpt: "对比不同检索预算下的事实一致性。",
            },
          ],
        };
      }
      return { revision: 12, total: 0, pages: [] };
    }
    return {};
  });

  const mutate = vi.spyOn(gateway, "mutate").mockImplementation(async (_, payload) => {
    if (payload?.action === "ask") {
      return {
        answer: "FixMatch 使用 **0.95** 置信度阈值筛选伪标签。",
        wiki_revision: 12,
        insufficient: false,
        citations: [{ page_id: "concepts/fixmatch", title: "FixMatch 伪标签" }],
      };
    }
    return {};
  });

  mount("#/library?tab=knowledge");

  // Left directory + Bento overview + category cards
  expect(await screen.findByText("高置信度弱增强预测作为强增强目标。")).toBeTruthy();
  expect(screen.getByRole("complementary", { name: "知识页目录" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "知识分类概览" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "RAG 检索评测专题" })).toBeTruthy();

  // Open Spotlight Ask modal and query
  fireEvent.click(screen.getByText("知识问答"));
  const input = await screen.findByPlaceholderText("基于已发布的知识页与论文原文提问…");
  fireEvent.change(input, { target: { value: "FixMatch 阈值是多少？" } });
  fireEvent.submit(input.closest("form")!);

  await waitFor(() => {
    expect(mutate).toHaveBeenCalledWith(
      "wiki.mutate",
      expect.objectContaining({ action: "ask", question: "FixMatch 阈值是多少？" }),
      180000,
    );
  });
  expect(await screen.findByText(/0\.95/)).toBeTruthy();
});

it("renders rebuilt Sources index & dossier and Graph with 404 recovery", async () => {
  vi.spyOn(gateway, "read").mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/wiki/capabilities") {
      return {
        version: 1,
        source_directory: true,
        workspace_graph: true,
        note_sources: true,
        bibliography_export: true,
      };
    }
    if (url.pathname === "/api/wiki/sources") {
      return {
        revision: 12,
        total: 1,
        sources: [
          {
            id: "SRC-0007",
            title: "Maple 基准评测",
            kind: "paper",
            status: "active",
            usage_scope: "full_text",
            citation_count: 4,
            active_page_count: 2,
            archived_page_count: 0,
            original_available: true,
            locator: { kind: "paper", paper_id: "paper-maple", version_id: "v2" },
          },
        ],
      };
    }
    if (url.pathname === "/api/wiki/graph") {
      throw new ApiError("Node missing", 404, "GRAPH_NODE_NOT_FOUND");
    }
    return {};
  });

  const { unmount } = mount("#/library?tab=sources");
  expect(await screen.findByText("Maple 基准评测")).toBeTruthy();
  expect(screen.getByRole("button", { name: /收录笔记/ })).toBeTruthy();
  expect(screen.getByRole("button", { name: /BibTeX/ })).toBeTruthy();
  unmount();

  mount("#/library?tab=graph&focus=concepts/missing");
  expect(await screen.findByText("当前版本中未找到该节点")).toBeTruthy();
  expect(screen.getByRole("link", { name: "包含归档重试" })).toBeTruthy();
});
