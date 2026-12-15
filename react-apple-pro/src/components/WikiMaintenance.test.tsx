import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApiError, gateway } from "../core/gateway";
import { WikiMaintenance } from "./WikiMaintenance";

beforeEach(() => {
  gateway.status = "ready";
});

afterEach(() => {
  cleanup();
  gateway.status = "connecting";
});

function mount(coverageEnabled: boolean, previewEnabled: boolean, revision?: number) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <WikiMaintenance coverageEnabled={coverageEnabled} previewEnabled={previewEnabled} revision={revision} />
    </QueryClientProvider>,
  );
}

it("loads the selected snapshot on expansion and links its findings to their sources", async () => {
  const read = vi.spyOn(gateway, "read")
    .mockResolvedValueOnce({
      source_coverage: {
        revision: 4,
        active_paper_sources: 3,
        cited_paper_sources: 2,
        uncited_paper_sources: 1,
        coverage_ratio: 2 / 3,
        uncited_sources: [{ source_id: "SRC-0003", paper_id: "paper&1", version_id: null, title: "待引用论文" }],
      },
    })
    .mockResolvedValueOnce({
      revision: 4,
      candidates: [{
        from_page_id: "concepts/b",
        to_page_id: "concepts/a",
        from_page_title: "知识页 B",
        to_page_title: "知识页 A",
        reasons: ["missing_backlink", "shared_papers"],
        shared_paper_ids: ["paper-a", "paper-b"],
      }],
    });
  mount(true, true, 4);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("来源覆盖与链接维护"));

  const paper = await screen.findByRole("link", { name: "待引用论文" });
  expect(paper.getAttribute("href")).toBe("#/library?paper=paper%261");
  expect(screen.getByText("66.7%")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "当时可补的链接" })).toBeTruthy();
  expect(screen.getByText("缺少反向链接 · 共同引用 2 篇论文")).toBeTruthy();
  expect(screen.getByRole("link", { name: "知识页 B" }).getAttribute("href"))
    .toBe("#/library?page=concepts%2Fb&revision=4&tab=knowledge");
  expect(read.mock.calls.map(([path]) => path)).toEqual([
    "/api/wiki/health?revision=4", "/api/wiki/maintenance-preview?revision=4",
  ]);
});

it("hides unsupported maintenance and keeps coverage visible if the preview returns 404", async () => {
  const read = vi.spyOn(gateway, "read");
  const legacy = mount(false, false);
  expect(screen.queryByText("来源覆盖与链接维护")).toBeNull();
  expect(read).not.toHaveBeenCalled();
  legacy.unmount();

  read.mockResolvedValueOnce({
    source_coverage: {
      revision: 0, active_paper_sources: 0, cited_paper_sources: 0,
      uncited_paper_sources: 0, coverage_ratio: null, uncited_sources: [],
    },
  }).mockRejectedValueOnce(new ApiError("missing preview", 404));
  mount(true, true);
  fireEvent.click(screen.getByText("来源覆盖与链接维护"));
  expect(await screen.findByText("该版本尚无已收录的有效论文来源。")).toBeTruthy();
  expect(screen.queryByText("missing preview")).toBeNull();
});
