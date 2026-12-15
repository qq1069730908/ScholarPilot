import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gateway } from "../core/gateway";
import { WikiChatDrawer } from "./WikiChatSave";

beforeEach(() => {
  gateway.status = "ready";
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  gateway.status = "connecting";
});

function mount(props: { sessionKey: string; messageId?: string; conversation?: boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <WikiChatDrawer {...props} />
    </QueryClientProvider>,
  );
}

it("switches to multi-message organizer in the drawer and shows published pages via onPublished", async () => {
  vi.spyOn(gateway, "read").mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/wiki/capabilities") {
      return {
        version: 1,
        chat_default_enabled: true,
        source_kinds: ["paper", "chat"],
        max_selections: 6,
        max_pdf_pages: 20,
        max_chat_messages: 8,
      };
    }
    if (url.pathname === "/api/sessions") {
      return { sessions: [{ key: "websocket:s1", title: "RAG 讨论" }] };
    }
    if (url.pathname.includes("/webui-thread")) {
      return {
        projection: "events",
        schemaVersion: 1,
        events: [
          {
            event: "user_message",
            projection_id: "m1",
            text: "FixMatch 的伪标签阈值如何选择？",
          },
          {
            event: "message",
            projection_id: "m2",
            text: "通常使用 0.95 的高置信度阈值过滤弱增强预测。",
          },
        ],
      };
    }
    return {};
  });

  const mutate = vi.spyOn(gateway, "mutate").mockImplementation(async (_, payload) => {
    if (payload?.action === "preview_chat_save") {
      return {
        preview_id: "pv-1",
        revision: 3,
        session_key: "websocket:s1",
        message_id: "m2",
        answer_excerpt: "高置信度阈值过滤弱增强预测。",
        recommended_page_id: null,
        targets: [],
        evidence: [],
      };
    }
    if (payload?.action === "organize_notes") {
      return {
        id: "pub-1",
        revision: 4,
        pages: [{ id: "concepts/fixmatch", title: "FixMatch 伪标签", kind: "concept" }],
      };
    }
    return {};
  });

  mount({ sessionKey: "websocket:s1", messageId: "m2", conversation: true });
  expect(await screen.findByText("高置信度阈值过滤弱增强预测。")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "选择多条消息" }));
  expect(await screen.findByText("FixMatch 的伪标签阈值如何选择？")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "整理并发布" }));

  const link = await screen.findByRole("link", { name: /FixMatch 伪标签/ });
  expect(link.getAttribute("href")).toContain("concepts%2Ffixmatch");
  expect(link.getAttribute("href")).toContain("revision=4");
  await waitFor(() =>
    expect(mutate).toHaveBeenCalledWith(
      "wiki.mutate",
      expect.objectContaining({
        action: "organize_notes",
        sources: [{ kind: "chat", session_key: "websocket:s1", message_ids: ["m2"] }],
      }),
      180000,
    ),
  );
});
