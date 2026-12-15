import { create } from "zustand";
import { gateway } from "./gateway";
import {
  idFor,
  keyFor,
  string,
  type Project,
  type Scope,
  type Session,
  type WireEvent,
} from "./types";
import type { ChatItem } from "./thread";
import type { PaperRect } from "../contracts/paper";

export type View =
  "chat" | "library" | "figures" | "apps" | "settings" | "tasks";
export type Panel =
  | {
      kind: "paper";
      title: string;
      path?: string;
      sessionKey?: string;
      paperId?: string;
      versionId?: string;
      projectPath?: string;
      page?: number;
      onCitationError?: (reason: "unavailable" | "invalid-page") => void;
      rects?: PaperRect[];
      documentUrl?: string;
      readerTab?: "discussions";
    }
  | {
      kind: "file";
      title: string;
      path: string;
      sessionKey: string;
      projectPath?: string;
    }
  | { kind: "figures"; title: string; sessionKey: string; figureId?: string }
  | { kind: "evidence"; title: string; sessionKey: string }
  | ({
      kind: "wiki-chat-save";
      title: string;
      sessionKey: string;
    } & (
      | { conversation?: never; messageId: string }
      | { conversation: true; messageId?: string }
    ));

export function viewFromPath(path: string): View {
  if (path === "/wiki") return "library";
  if (path === "/library/figures") return "figures";
  return ["/library", "/apps", "/settings", "/tasks"].includes(
    path,
  )
    ? (path.slice(1) as View)
    : "chat";
}

function initialRoute() {
  const hash = location.hash.slice(1).split("?")[0];
  const chat = /^\/chat\/(.+)$/.exec(hash);
  let activeKey: string | null = null;
  try {
    activeKey = chat ? decodeURIComponent(chat[1]) : null;
  } catch {
    /* Invalid links open an empty conversation. */
  }
  return {
    view: viewFromPath(hash),
    activeKey,
  };
}
interface State {
  view: View;
  activeKey: string | null;
  draftProject?: Project;
  composerDraft?: string;
  composeIntent?: "create_automation";
  sidebar: boolean;
  mobileSidebar: boolean;
  panel: Panel | null;
  panelFull: boolean;
  panelWidth: number;
  live: Record<string, WireEvent[]>;
  optimistic: Record<string, ChatItem[]>;
  notice: string;
  opening: boolean;
  setView(view: View): void;
  selectChat(session: Session): Promise<void>;
  newChat(project?: Project, accessMode?: Scope["access_mode"]): Promise<string>;
  setPanel(panel: Panel | null): void;
  setSidebar(open: boolean): void;
  showNotice(message: string): void;
}
export const useApp = create<State>((set, get) => ({
  ...initialRoute(),
  sidebar: localStorage.getItem("scholarpilot.sidebar") !== "closed",
  mobileSidebar: false,
  panel: null,
  panelFull: false,
  panelWidth: Math.max(
    360,
    Math.min(
      900,
      Number(localStorage.getItem("scholarpilot.panelWidth")) || 560,
    ),
  ),
  live: {},
  optimistic: {},
  notice: "",
  opening: false,
  setView: (view) => {
    history.pushState(
      null,
      "",
      `#/${view === "chat" ? "" : view === "figures" ? "library/figures" : view}`,
    );
    set({
      view,
      mobileSidebar: false,
      ...(view === "figures" || view === "library" || (view !== "chat" && get().panel?.kind === "wiki-chat-save") ? { panel: null, panelFull: false } : {}),
    });
  },
  selectChat: async (session) => {
    if (get().opening) return;
    set({ opening: true });
    try {
      await gateway.commandAttached("attach", { chat_id: idFor(session.key) });
      set({
        activeKey: session.key,
        draftProject: undefined,
        view: "chat",
        mobileSidebar: false,
        panel: null,
      });
      history.pushState(null, "", `#/chat/${encodeURIComponent(session.key)}`);
    } catch (error) {
      get().showNotice(error instanceof Error ? error.message : "打开失败");
    } finally {
      set({ opening: false });
    }
  },
  newChat: async (project, accessMode) => {
    if (get().opening) throw new Error("正在打开对话，请稍候。");
    set({ opening: true });
    try {
      const scope: Scope | undefined = gateway.scope(project, accessMode);
      const event = await gateway.commandAttached(
        "new_chat",
        scope ? { workspace_scope: scope } : accessMode ? { access_mode: accessMode } : {},
      );
      const key = keyFor(string(event.chat_id));
      set({
        activeKey: key,
        draftProject: project,
        view: "chat",
        mobileSidebar: false,
        panel: null,
      });
      history.pushState(null, "", `#/chat/${encodeURIComponent(key)}`);
      return key;
    } finally {
      set({ opening: false });
    }
  },
  setPanel: (panel) => set({ panel, panelFull: false }),
  setSidebar: (sidebar) => {
    localStorage.setItem("scholarpilot.sidebar", sidebar ? "open" : "closed");
    set({ sidebar });
  },
  showNotice: (notice) => set({ notice }),
}));

gateway.onEvent((event) => {
  const state = useApp.getState();
  if (event.chat_id) {
    const key = keyFor(event.chat_id);
    if (["ready", "attached", "webui_response"].includes(event.event)) return;
    useApp.setState({
      live: { ...state.live, [key]: [...(state.live[key] || []), event] },
    });
    if (event.event === "message_accepted") {
      const messages = (state.optimistic[key] || []).map((message) =>
        message.turnId === event.turn_id
          ? { ...message, pending: false }
          : message,
      );
      useApp.setState({
        optimistic: { ...useApp.getState().optimistic, [key]: messages },
      });
    }
    if (event.event === "error") {
      const errorMessage = string(event.reason) || string(event.detail, "发送失败");
      const messages = (state.optimistic[key] || []).map((message) =>
        !event.turn_id || message.turnId === event.turn_id
          ? {
              ...message,
              pending: false,
              failed: errorMessage,
            }
          : message,
      );
      useApp.setState({
        optimistic: { ...useApp.getState().optimistic, [key]: messages },
        ...(event.reason ? { notice: errorMessage } : {}),
      });
    }
  }
});
