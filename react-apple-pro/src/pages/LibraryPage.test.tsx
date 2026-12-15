import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Markdown } from "../components/Markdown";
import { WikiEvidence, WikiOrigin } from "../components/WikiEvidence";
import { ApiError, gateway } from "../core/gateway";
import { useApp } from "../core/state";
import { LibraryPage } from "./LibraryPage";

const paper = {
  id: "paper-a",
  title: "版本定位论文",
  authors: [],
  primary_version_id: "v2",
  progress: { page: 3 },
  versions: [
    { id: "v1", label: "旧版", available: true, pages: 8, reading_progress: { page: 2 } },
    { id: "v2", label: "新版", available: true, pages: 3 },
    { id: "missing", label: "缺失版本", available: false, pages: 8 },
  ],
};

beforeEach(() => {
  gateway.status = "ready";
  vi.spyOn(gateway, "read").mockImplementation(async (path) => {
    if (path === "/api/settings") return { agent: {} };
    if (path === "/api/library/papers/paper-a") return paper;
    if (path === "/api/library/papers/removed") throw new ApiError("论文条目不存在", 404);
    return {};
  });
});

afterEach(() => {
  cleanup();
  useApp.getState().setPanel(null);
  gateway.status = "connecting";
  history.replaceState(null, "", "/");
});

function mount(hash: string) {
  history.replaceState(null, "", hash);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LibraryPage />
      <Markdown text="[旧版第 8 页](#/library?paper=paper-a&pdf=v1&page=8)" sessionKey="websocket:chat" />
    </QueryClientProvider>,
  );
}

function changeHash(hash: string) {
  act(() => {
    history.pushState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

it("opens an archived knowledge page and follows its last active revision", async () => {
  const entry = { id: "concepts/retrieval", title: "检索预算", kind: "concept", updated_revision: 5 };
  vi.mocked(gateway.read).mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/wiki/capabilities") return { version: 1, page_archive: true };
    if (url.pathname === "/api/wiki/pages") {
      const kind = url.searchParams.get("kind");
      const pages = url.searchParams.get("status") === "archived" && (!kind || kind === entry.kind) ? [entry] : [];
      return { revision: 5, total: pages.length, pages };
    }
    if (url.pathname === "/api/wiki/page") {
      const old = url.searchParams.get("revision") === "4";
      return { ...entry, markdown: old ? "原版本正文" : "归档正文", sources: [], citations: [],
        wiki_revision: old ? 4 : 5, status: old ? "active" : "archived",
        archive: old ? undefined : { reason: "no_active_sources", archived_revision: 5, last_active_revision: 4 } };
    }
    return {};
  });
  mount("#/library?tab=knowledge");
  fireEvent.click(await screen.findByRole("link", { name: "查看归档" }));
  const concepts = await screen.findByRole("region", { name: "概念知识页" });
  fireEvent.click(within(concepts).getByRole("link", { name: /检索预算/ }));
  expect(await screen.findByText("归档正文")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "修订正文" })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: "查看归档前版本" }));
  expect(await screen.findByText("原版本正文")).toBeTruthy();
});

it("withdraws and restores a paper through the library without changing its identity", async () => {
  let withdrawn = false;
  vi.mocked(gateway.read).mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/settings") return { agent: {} };
    if (url.pathname === "/api/wiki/capabilities") return { version: 1, paper_withdrawal: true };
    if (url.pathname === "/api/library/papers/paper-a") return { ...paper, withdrawn };
    if (url.pathname === "/api/library/papers") {
      return { papers: withdrawn === (url.searchParams.get("withdrawn") === "true") ? [{ ...paper, withdrawn }] : [] };
    }
    if (url.pathname === "/api/wiki/paper-links") return { revision: 1, pages: [] };
    return {};
  });
  const mutate = vi.spyOn(gateway, "mutate").mockImplementation(async (_, payload) => {
    withdrawn = payload?.action === "withdraw_paper";
    return { paper_id: paper.id, withdrawn };
  });
  mount("#/library?paper=paper-a");
  fireEvent.click(await screen.findByRole("button", { name: "移出论文库" }));
  await screen.findByRole("button", { name: "恢复到论文库" });
  fireEvent.click(screen.getAllByRole("button", { name: "关闭" })[0]);
  fireEvent.click(screen.getByRole("button", { name: "已移出的论文" }));
  fireEvent.click(await screen.findByRole("heading", { name: paper.title }));
  fireEvent.click(await screen.findByRole("button", { name: "恢复到论文库" }));
  await waitFor(() => expect(withdrawn).toBe(false));
  expect(mutate.mock.calls.map(([action, payload]) => [action, payload?.action, payload?.paper_id])).toEqual([
    ["library.mutate", "withdraw_paper", paper.id], ["library.mutate", "restore_paper", paper.id],
  ]);
});

it("follows a chat link to its older PDF, then follows page changes for that same version", async () => {
  mount("#/library?paper=paper-a");
  await screen.findByRole("dialog", { name: paper.title });
  expect(useApp.getState().panel).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "关闭" })[0]);
  const anchor = screen.getByRole("link", { name: "旧版第 8 页" });
  expect(anchor.getAttribute("target")).toBeNull();
  fireEvent.click(anchor);
  await waitFor(() => expect(useApp.getState().panel).toMatchObject({ paperId: "paper-a", versionId: "v1", page: 8 }));

  changeHash("#/library?paper=paper-a&pdf=v1&page=4");
  await waitFor(() => expect(useApp.getState().panel).toMatchObject({ paperId: "paper-a", versionId: "v1", page: 4 }));
  expect(screen.queryByRole("dialog")).toBeNull();

  changeHash("#/library?paper=paper-a");
  expect(await screen.findByRole("dialog", { name: paper.title })).toBeTruthy();
  expect(useApp.getState().panel).toBeNull();
});

it.each(["0", "-1", "1.5", "2e0", "9007199254740993", "", "%208"])(
  "shows paper details for invalid page %s",
  async (page) => {
    mount(`#/library?paper=paper-a&pdf=v1&page=${page}`);
    expect(await screen.findByText("引用的 PDF 页码无效。")).toBeTruthy();
    expect(await screen.findByRole("dialog", { name: paper.title })).toBeTruthy();
    expect(useApp.getState().panel).toBeNull();
  },
);

it.each([
  ["paper-a", "another-papers-version"],
  ["paper-a", "missing"],
  ["paper-a", ""],
  ["removed", "v1"],
])("shows details when the cited version is unavailable (%s/%s)", async (id, version) => {
  mount(`#/library?paper=${id}&pdf=${version}&page=8`);
  expect(await screen.findByText("引用的原文版本不可用。")).toBeTruthy();
  expect(await screen.findByRole("dialog")).toBeTruthy();
  expect(useApp.getState().panel).toBeNull();
});

it("keeps Wiki evidence cards on their direct reader entry point", () => {
  history.replaceState(null, "", "#/wiki");
  render(<WikiOrigin source={{
    id: "SRC-0001",
    title: paper.title,
    kind: "paper",
    locator: { kind: "paper", paper_id: "paper-a", version_id: "v1", page: 8 },
  }} />);
  fireEvent.click(screen.getByRole("button", { name: "打开 PDF 第 8 页" }));
  expect(location.hash).toBe("#/wiki");
  expect(useApp.getState().panel).toEqual({
    kind: "paper", title: paper.title, paperId: "paper-a", versionId: "v1", page: 8,
  });
});

it("groups cited excerpts by knowledge page and keeps source links on the requested revision", async () => {
  const source = { id: "SRC-0001", title: paper.title, kind: "paper" as const,
    locator: { kind: "paper" as const, paper_id: paper.id, version_id: "v1" } };
  vi.mocked(gateway.read).mockResolvedValue({ ...source, excerpts: [], usage_scope: "abstract",
    used_in: ["第一段", "第二段"].map((quote) => ({ page_id: "synthesis/test", page_title: "论文对照",
      page_status: "archived", anchor: "abstract", quote })) });
  render(<QueryClientProvider client={new QueryClient()}>
    <WikiEvidence sources={[source]} revision={7} sourceId={source.id} />
  </QueryClientProvider>);
  fireEvent.click(screen.getByRole("button", { name: "查看此版本使用的全部摘录" }));
  const link = await screen.findByRole("link", { name: /论文对照.*已归档/ });
  expect(link.getAttribute("href")).toContain("revision=7");
  expect(screen.getByText("此版本的论文依据限于题名和摘要。")).toBeTruthy();
  expect(screen.getAllByRole("link", { name: /论文对照/ })).toHaveLength(1);
});
