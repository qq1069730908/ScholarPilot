import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gateway } from "../core/gateway";
import { libraryFigureScope } from "../core/figures";
import { FigureDraftWorkspace } from "./FigureDraftWorkspace";

beforeEach(() => {
  gateway.status = "ready";
  gateway.bootstrap = {
    ws_path: "/ws",
    capabilities: ["webui.figures.drafts.v1"],
  } as unknown as typeof gateway.bootstrap;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  gateway.status = "connecting";
  gateway.bootstrap = undefined;
});

function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <FigureDraftWorkspace
        scope={libraryFigureScope}
        legacy={(id) => <div data-testid="direct-studio">direct:{id}</div>}
      />
    </QueryClientProvider>,
  );
}

it("renders the Apple Studio Hub, switches to reference gallery, and starts a draft with preset target", async () => {
  vi.spyOn(gateway, "read").mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/figures/capabilities") {
      return {
        version: 1,
        modes: [
          { id: "svg", available: true },
          { id: "bitmap", available: true },
        ],
        targets: [
          { id: "overview", label: "论文总览图" },
          { id: "architecture", label: "方法架构图" },
          { id: "pipeline", label: "流程图" },
          { id: "results", label: "实验结果图" },
          { id: "custom", label: "自定义图" },
        ],
        gallery: { ready: true, count: 120 },
        figureforge: {
          editable_available: true,
          bitmap_import: true,
          svg_editable: true,
          editable_formats: ["svg", "drawio", "pptx"],
        },
      };
    }
    if (url.pathname.endsWith("/figures")) {
      return {
        items: [
          {
            id: "task-1",
            status: "completed",
            draft_title: "M-len 指令遵循架构图",
            version_count: 3,
            latest_version_number: 3,
            latest_kind: "bitmap",
          },
          {
            id: "task-2",
            status: "draft",
            draft_title: "检索增强流程草稿",
            version_count: 0,
          },
        ],
      };
    }
    if (url.pathname.endsWith("/figures/task-new")) {
      return {
        id: "task-new",
        status: "draft",
        draft_title: "论文绘图草稿",
        draft_stage: "source",
        draft: {},
        versions: [],
      };
    }
    if (url.pathname === "/api/figures/gallery") {
      return {
        items: [
          {
            id: "ref-1",
            title: "Hierarchical Diffusion Transformer",
            venue: "CVPR",
            year: 2025,
            tier: "Oral",
            pattern: "architecture",
            tags: ["diffusion", "transformer"],
            image_url: "",
          },
        ],
        total: 1,
        next_cursor: "",
      };
    }
    return {};
  });

  const mutate = vi.spyOn(gateway, "mutate").mockImplementation(async (_, payload) => {
    if (payload?.action === "start_draft") {
      return {
        id: "task-new",
        status: "draft",
        draft_title: "论文绘图草稿",
        draft_stage: "source",
        draft: {},
        versions: [],
      };
    }
    return {};
  });

  mount();

  // Studio Hub shows 5 target cards + user's figure gallery
  expect(await screen.findByText("M-len 指令遵循架构图")).toBeTruthy();
  expect(screen.getByText("论文总览图")).toBeTruthy();
  expect(screen.getByText("方法架构图")).toBeTruthy();
  expect(screen.getByText("检索增强流程草稿")).toBeTruthy();
  expect(screen.getByRole("button", { name: /图片复刻/ })).toBeTruthy();

  // Filter "已完成" hides draft-only cards
  fireEvent.click(screen.getByRole("button", { name: "已完成" }));
  expect(screen.getByText("M-len 指令遵循架构图")).toBeTruthy();
  expect(screen.queryByText("检索增强流程草稿")).toBeNull();

  // Direct figure creation tab is removed
  expect(screen.queryByRole("button", { name: /直接绘图/ })).toBeNull();

  // Switch to inline Reference Gallery
  fireEvent.click(screen.getByRole("button", { name: /参考图库/ }));
  expect(await screen.findByText("Hierarchical Diffusion Transformer")).toBeTruthy();

  // Back to Hub and launch a draft directly from "方法架构图"
  fireEvent.click(screen.getByRole("button", { name: /工作台/ }));
  fireEvent.click(await screen.findByText("方法架构图"));

  await waitFor(() => {
    expect(mutate).toHaveBeenCalledWith(
      "figures.mutate",
      expect.objectContaining({ action: "start_draft" }),
      expect.any(Number),
    );
  });
  expect(
    await screen.findByRole("radio", { name: "方法架构图", checked: true }),
  ).toBeTruthy();
  expect(screen.getByText("来源论文")).toBeTruthy();
});

it("only exposes bitmap generation mode in output settings and submits bitmap mode", async () => {
  vi.spyOn(gateway, "read").mockImplementation(async (path) => {
    const url = new URL(path, "http://localhost");
    if (url.pathname === "/api/figures/capabilities") {
      return {
        version: 1,
        modes: [
          { id: "svg", available: true, model: "text-model" },
          { id: "bitmap", available: true, model: "image-model" },
        ],
        targets: [{ id: "architecture", label: "方法架构图" }],
        gallery: { ready: true, count: 10 },
      };
    }
    if (url.pathname.endsWith("/figures")) {
      return {
        items: [
          {
            id: "task-ready",
            status: "draft",
            draft_title: "测试图稿",
            version_count: 0,
          },
        ],
      };
    }
    if (url.pathname.endsWith("/figures/task-ready")) {
      return {
        id: "task-ready",
        status: "draft",
        mode: "svg",
        revision: 2,
        draft_title: "测试图稿",
        draft_stage: "style",
        draft: {
          paper: { title: "Demo Paper", pages: 4 },
          outline: [{ title: "阶段一", content: "输入处理" }],
          style: {
            canvas: { width: 1200, height: 675 },
            palette: {
              background: "#ffffff",
              primary: "#1d4ed8",
              accent: "#0f766e",
              text: "#111827",
            },
            typography: { heading: 18, label: 14, note: 12 },
            panels: [{ id: "p1", label: "输入模块", x: 10, y: 10, width: 100, height: 60 }],
            connections: [],
            description: "Clean diagram",
          },
        },
        versions: [],
      };
    }
    return {};
  });

  const mutate = vi.spyOn(gateway, "mutate").mockResolvedValue({
    id: "task-ready",
    status: "queued",
    mode: "bitmap",
    revision: 3,
    draft_title: "测试图稿",
    draft_stage: "style",
    draft: {},
    versions: [],
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <FigureDraftWorkspace
        scope={libraryFigureScope}
        initialFigureId="task-ready"
        legacy={(id) => <div data-testid="direct-studio">direct:{id}</div>}
      />
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole("button", { name: "下一步 · 生成" }));

  expect(screen.getByRole("radio", { name: "高清位图", checked: true })).toBeTruthy();
  expect(screen.queryByRole("radio", { name: /SVG/i })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "生成图稿" }));

  await waitFor(() => {
    expect(mutate).toHaveBeenCalledWith(
      "figures.mutate",
      expect.objectContaining({
        action: "generate_draft",
        figure_id: "task-ready",
        mode: "bitmap",
      }),
      expect.any(Number),
    );
  });
});
