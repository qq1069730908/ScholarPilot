import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { gateway } from "../core/gateway";
import { useApp, viewFromPath } from "../core/state";
import type { Workspaces } from "../core/types";
import { Sidebar } from "./Sidebar";

const folder = { name: "实验记录", path: "D:/research/Experiments" };
const workspaces: Workspaces = {
  default_scope: { project_path: "D:/research/default", access_mode: "restricted" },
  default_access_mode: "default",
  recent_projects: [folder],
  controls: { can_change_project: true, can_resolve_project: true },
};
const sessions = [
  {
    key: "websocket:project-chat",
    title: "项目里的对话",
    workspace_scope: { project_path: "d:\\research\\experiments\\", access_mode: "restricted" },
  },
  {
    key: "websocket:general-chat",
    title: "普通对话",
  },
];

beforeEach(() => {
  gateway.status = "ready";
  useApp.setState({ activeKey: null, draftProject: undefined, view: "chat" });
});

afterEach(() => {
  cleanup();
  gateway.status = "connecting";
  history.replaceState(null, "", "/");
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Sidebar onNavigationIntent={vi.fn()} />
    </QueryClientProvider>,
  );
}

it("opens folder chats from the sidebar and uses the folder for new chats", async () => {
  vi.spyOn(gateway, "read").mockImplementation(async (path) =>
    path === "/api/workspaces" ? workspaces : { sessions },
  );
  const command = vi.spyOn(gateway, "commandAttached")
    .mockResolvedValue({ event: "attached", chat_id: "folder-draft" });
  mount();

  const folderButton = await screen.findByRole("button", { name: folder.name });
  expect(screen.queryByRole("button", { name: "我的课题" })).toBeNull();
  expect(viewFromPath("/projects")).toBe("chat");
  expect(await screen.findByRole("button", { name: "普通对话" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "项目里的对话" })).toBeNull();

  fireEvent.click(folderButton);
  expect(folderButton.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "项目里的对话" }));
  await waitFor(() => expect(useApp.getState().activeKey).toBe("websocket:project-chat"));
  expect(command).toHaveBeenCalledWith("attach", { chat_id: "project-chat" });

  fireEvent.click(screen.getByRole("button", { name: "在「实验记录」中新建对话" }));
  await waitFor(() => expect(useApp.getState().draftProject).toEqual(folder));
  expect(command).toHaveBeenCalledWith("new_chat", {
    workspace_scope: {
      project_path: folder.path,
      project_name: folder.name,
      access_mode: "full",
    },
  });
});

it("adds an existing directory without opening a project page", async () => {
  let added = false;
  vi.spyOn(gateway, "read").mockImplementation(async (path) =>
    path === "/api/workspaces"
      ? { ...workspaces, recent_projects: added ? [folder] : [] }
      : { sessions },
  );
  const resolve = vi.spyOn(gateway, "mutate").mockImplementation(async <T,>() => {
    added = true;
    return folder as T;
  });
  mount();

  await waitFor(() => {
    const add = screen.getByRole<HTMLButtonElement>("button", { name: "创建项目" });
    expect(add.disabled).toBe(false);
  });
  fireEvent.click(screen.getByRole("button", { name: "创建项目" }));
  const dialog = within(screen.getByRole("dialog", { name: "创建项目" }));
  fireEvent.change(screen.getByPlaceholderText("输入文件夹路径"), {
    target: { value: folder.path },
  });
  fireEvent.click(dialog.getByRole("button", { name: "创建项目" }));

  const folderButton = await screen.findByRole("button", { name: folder.name });
  expect(folderButton.getAttribute("aria-expanded")).toBe("true");
  expect(resolve).toHaveBeenCalledWith("workspace.resolve_project", { path: folder.path });
  expect(useApp.getState().view).toBe("chat");
});

it("previews the native selection and creates the project only after confirmation", async () => {
  let added = false;
  vi.spyOn(gateway, "read").mockImplementation(async (path) =>
    path === "/api/workspaces"
      ? {
          ...workspaces,
          controls: { ...workspaces.controls, can_pick_native_directory: true },
          recent_projects: added ? [folder] : [],
        }
      : { sessions },
  );
  const mutate = vi.spyOn(gateway, "mutate").mockImplementation(async <T,>(action: string) => {
    if (action === "workspace.pick_directory") return { path: folder.path } as T;
    added = true;
    return folder as T;
  });
  mount();

  const add = screen.getByRole<HTMLButtonElement>("button", { name: "创建项目" });
  await waitFor(() => expect(add.disabled).toBe(false));
  fireEvent.click(add);
  const dialog = within(screen.getByRole("dialog", { name: "创建项目" }));
  const create = dialog.getByRole<HTMLButtonElement>("button", { name: "创建项目" });
  expect(create.disabled).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "选择本机文件夹" }));
  expect(await dialog.findByText(folder.path)).toBeTruthy();
  expect(mutate).toHaveBeenCalledExactlyOnceWith("workspace.pick_directory", {}, 310_000);
  expect(create.disabled).toBe(false);

  fireEvent.click(create);
  expect(await screen.findByRole("button", { name: folder.name })).toBeTruthy();
  expect(mutate).toHaveBeenLastCalledWith("workspace.resolve_project", { path: folder.path });
});
