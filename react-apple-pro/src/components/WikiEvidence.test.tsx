import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gateway } from "../core/gateway";
import { PaperWikiLinks } from "./WikiEvidence";

beforeEach(() => {
  gateway.status = "ready";
});

afterEach(() => {
  cleanup();
  gateway.status = "connecting";
});

function mount(versionId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PaperWikiLinks paperId="paper" versionId={versionId} autoIndex onNavigate={() => undefined} />
    </QueryClientProvider>,
  );
}

it("shows coverage for the selected PDF version and summarizes long unreadable-page lists", async () => {
  vi.spyOn(gateway, "read").mockResolvedValueOnce({
    revision: 2,
    papers: [
      { paper_id: "paper", version_id: "old", status: "ready", coverage: { pages: 3, text_pages: 3 } },
      { paper_id: "paper", version_id: "current", status: "ready",
        coverage: { pages: 12, text_pages: 2, unreadable_pages: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11] } },
    ],
  }).mockResolvedValueOnce({ revision: 2, pages: [] });
  mount("current");

  expect(await screen.findByText(/PDF 可检索内容 2 \/ 12 页/)).toBeTruthy();
  expect(screen.getByText(/未完整读出第 2、3、4、5、6、7、8、9 页，另有 2 页/)).toBeTruthy();
  expect(screen.queryByText(/PDF 可检索内容 3 \/ 3 页/)).toBeNull();
});

it.each([undefined, "legacy"])("omits coverage for a bibliography or older response (%s)", async (versionId) => {
  vi.spyOn(gateway, "read").mockResolvedValueOnce({
    revision: 2,
    papers: [
      { paper_id: "paper", version_id: null, status: "ready", coverage: { pages: 0, text_pages: 0 } },
      { paper_id: "paper", version_id: "legacy", status: "ready" },
    ],
  }).mockResolvedValueOnce({ revision: 2, pages: [] });
  mount(versionId);

  expect(await screen.findByText("还没有知识页引用这篇论文。")).toBeTruthy();
  expect(screen.queryByText(/PDF 可检索内容/)).toBeNull();
});
