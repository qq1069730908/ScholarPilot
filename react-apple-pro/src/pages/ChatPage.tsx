import { ComposerAccess, ComposerModel, useComposerOptions } from "../components/ComposerOptions";
import { VoiceInput } from "../components/VoiceInput";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  FileChartColumn,
  FileText,
  Folder,
  GitBranch,
  ImagePlus,
  Lightbulb,
  LoaderCircle,
  Network,
  NotebookText,
  Paperclip,
  Plus,
  RotateCw,
  Sparkles,
  Square,
  Telescope,
  WandSparkles,
  X,
} from "lucide-react";
import { APPLE_EASE, SpotlightSurface } from "../components/AppleMotion";
import { getVisitorId } from "../core/browser-store";
import { gateway } from "../core/gateway";
import {
  cacheKey,
  useApi,
  useConnection,
  useSessions,
  useSettings,
  useWorkspaces,
} from "../core/hooks";
import { useApp } from "../core/state";
import { hashParams, isWikiMessage, useHash, useWikiCapability, wikiApi, wikiChatHref, wikiMutation, type WikiEntry } from "../core/wiki";
import {
  mergeEvents,
  parseSnapshot,
  projectThread,
  type ChatItem,
} from "../core/thread";
import {
  idFor,
  isProjectScope,
  keyFor,
  object,
  rows,
  segment,
  string,
  type Project,
  type ThreadSnapshot,
  type WireEvent,
} from "../core/types";
import {
  BrandMark,
  Button,
  Dropdown,
  ErrorState,
  Glass,
  IconButton,
  Loading,
  Modal,
} from "../components/ui";
import { WorkspacePicker } from "../components/WorkspacePicker";
import { WikiPagePicker } from "../components/WikiPagePicker";
import { useQueryClient } from "@tanstack/react-query";

const Markdown = lazy(() =>
  import("../components/Markdown").then((mod) => ({ default: mod.Markdown })),
);
const PrivateImage = lazy(() =>
  import("../components/Markdown").then((mod) => ({ default: mod.PrivateImage })),
);

const EMPTY_EVENTS: WireEvent[] = [];
const EMPTY_ITEMS: ChatItem[] = [];
export function ChatPage() {
  const reducedMotion = useReducedMotion();
  const state = useApp();
  const connection = useConnection();
  const client = useQueryClient();
  const settings = useSettings();
  const sessions = useSessions();
  const workspaces = useWorkspaces();
  const wiki = useWikiCapability(true);
  const chatSave = wiki.capabilities.data?.chat_save_sidebar === true;
  const messageTarget = hashParams(useHash()).get("message");
  const [wikiPicker, setWikiPicker] = useState(false);
  const [wikiPages, setWikiPages] = useState<WikiEntry[]>([]);
  const [draftWikiEnabled, setDraftWikiEnabled] = useState<boolean>();
  const [savingWiki, setSavingWiki] = useState(false);
  const wikiSettingsPath = wiki.available && state.activeKey ? wikiApi("chat-settings", { session_key: state.activeKey }) : null;
  const wikiSettings = useApi<{ enabled: boolean }>(wikiSettingsPath);
  const wikiPreference = (state.activeKey ? wikiSettings.data?.enabled : draftWikiEnabled);
  const wikiEnabled = wikiPreference ?? true;
  const setChatWiki = async (key: string, enabled: boolean) => {
    const result = await wikiMutation<{ enabled: boolean }>("set_chat_enabled", { session_key: key, enabled });
    client.setQueryData(cacheKey(wikiApi("chat-settings", { session_key: key })), result);
  };
  const toggleWiki = async () => {
    if (!state.activeKey) { setDraftWikiEnabled(!wikiEnabled); return; }
    setSavingWiki(true);
    try { await setChatWiki(state.activeKey, !wikiEnabled); }
    catch (error) { state.showNotice(error instanceof Error ? error.message : "无法保存 Wiki 设置。"); }
    finally { setSavingWiki(false); }
  };
  const path =
    state.activeKey &&
    (messageTarget || sessions.data?.some((session) => session.key === state.activeKey))
      ? `/api/sessions/${segment(state.activeKey)}/webui-thread?direction=latest&limit=100`
      : null;
  const thread = useApi<ThreadSnapshot>(path, parseSnapshot);
  const [older, setOlder] = useState<WireEvent[]>([]);
  const savedAnswers = useMemo(() => new Set([...older, ...(thread.data?.events ?? [])]
    .filter((event) => event.event !== "user_message" && isWikiMessage(event))
    .map((event) => event.projection_id!)), [older, thread.data]);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [olderOffset, setOlderOffset] = useState<number | undefined>(undefined);
  const live = state.activeKey
    ? state.live[state.activeKey] || EMPTY_EVENTS
    : EMPTY_EVENTS;
  const optimistic = state.activeKey
    ? state.optimistic[state.activeKey] || EMPTY_ITEMS
    : EMPTY_ITEMS;
  const events = useMemo(
    () => (thread.data ? [...older, ...mergeEvents(thread.data, live)] : live),
    [older, thread.data, live],
  );
  const userOffset =
    olderOffset ??
    thread.data?.page?.user_message_offset ??
    (thread.data?.page?.has_more_before ? null : 0);
  const projection = useMemo(
    () => projectThread(events, optimistic, userOffset),
    [events, optimistic, userOffset],
  );
  const running =
    projection.running ||
    !!(
      thread.data?.active_turn_id &&
      !events.some(
        (event) =>
          event.event === "turn_end" &&
          event.turn_id === thread.data?.active_turn_id,
      )
    );
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [picker, setPicker] = useState(false);
  const [nearBottom, setNearBottom] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sendLock = useRef(false);
  const locatedMessage = useRef("");
  const session = sessions.data?.find(
    (session) => session.key === state.activeKey,
  );
  const scope = session?.workspace_scope || thread.data?.workspace_scope;
  const composer = useComposerOptions(
    state.activeKey || "new",
    settings.data,
    scope?.access_mode ?? workspaces.data?.default_scope.access_mode ?? "full",
    session?.model_preset,
  );
  const project: Project | undefined = isProjectScope(
    scope,
    workspaces.data?.default_scope,
  )
    ? {
        path: scope!.project_path,
        name:
          scope!.project_name ||
          scope!.project_path.replaceAll("\\", "/").split("/").at(-1) ||
          "项目",
      }
    : state.draftProject;
  const hasMessages = projection.items.some((item) =>
    ["user", "assistant"].includes(item.role),
  );
  const savedAnswerId = (item: ChatItem) =>
    chatSave && item.role === "assistant" && !item.pending
      ? item.projectionIds?.findLast((id) => savedAnswers.has(id))
      : undefined;
  const openWikiConversation = (sessionKey: string) =>
    state.setPanel({
      kind: "wiki-chat-save",
      title: "整理到知识页",
      sessionKey,
      conversation: true,
      messageId: projection.items.map(savedAnswerId).findLast(Boolean),
    });

  useEffect(() => {
    setOlder([]);
    setOlderCursor(null);
    setOlderOffset(undefined);
    setFiles([]);
    setWikiPages([]);
    setDraftWikiEnabled(undefined);
    setText(
      sessionStorage.getItem(
        `scholarpilot.draft.${state.activeKey || "new"}`,
      ) || "",
    );
  }, [state.activeKey]);
  useEffect(() => {
    if (!thread.data || !state.activeKey) return;
    const latest = useApp.getState();
    const key = state.activeKey;
    const remaining = mergeEvents(thread.data, latest.live[key] || []).slice(
      thread.data.events.length,
    );
    const confirmed = new Set(
      thread.data.events
        .filter((event) => event.event === "user_message")
        .map((event) => event.turn_id),
    );
    useApp.setState({
      live: { ...latest.live, [key]: remaining },
      optimistic: {
        ...latest.optimistic,
        [key]: (latest.optimistic[key] || []).filter(
          (item) => !confirmed.has(item.turnId),
        ),
      },
    });
  }, [thread.data, state.activeKey]);
  useEffect(() => {
    if (state.composerDraft) {
      setText(state.composerDraft);
      useApp.setState({ composerDraft: undefined });
      inputRef.current?.focus();
    }
  }, [state.composerDraft]);
  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.style.height = "auto";
      inputRef.current.style.height = `${Math.min(180, inputRef.current.scrollHeight)}px`;
    }
  }, [text]);
  useEffect(() => {
    if (nearBottom && (!messageTarget || locatedMessage.current === `${state.activeKey}:${messageTarget}`))
      scrollRef.current?.scrollTo({
        top: scrollRef.current.scrollHeight,
        behavior: "instant",
      });
  }, [projection.items, nearBottom, messageTarget, state.activeKey]);
  useEffect(() => { locatedMessage.current = ""; }, [state.activeKey, messageTarget]);
  useEffect(() => {
    if (!messageTarget || !path || !thread.data || !state.activeKey) return;
    const controller = new AbortController();
    const targetKey = `${state.activeKey}:${messageTarget}`;
    if (locatedMessage.current === targetKey || thread.data.events.some((event) => event.projection_id === messageTarget)) return;
    const load = async () => {
      let current: ThreadSnapshot = thread.data!;
      let eventPages: WireEvent[][] = [];
      const visited = new Set<string>();
      while (current.page?.has_more_before && current.page.before_cursor && !controller.signal.aborted) {
        const cursor = current.page.before_cursor;
        if (visited.has(cursor)) break;
        visited.add(cursor);
        current = parseSnapshot(await gateway.read(`${path.split("?")[0]}?before=${segment(cursor)}&limit=100`, controller.signal));
        eventPages.push(current.events);
        if (current.events.some((event) => event.projection_id === messageTarget)) {
          setOlder(eventPages.reverse().flat());
          setOlderOffset(current.page?.user_message_offset);
          setOlderCursor(current.page?.has_more_before ? current.page.before_cursor || "" : "");
          return;
        }
      }
      if (!controller.signal.aborted) state.showNotice("原消息已找不到，可返回 Wiki 查看保存的摘录。");
    };
    void load().catch((error) => { if (!controller.signal.aborted) state.showNotice(error instanceof Error ? error.message : "无法定位原消息。"); });
    return () => controller.abort();
  }, [state.activeKey, messageTarget, path, thread.data]);
  useEffect(() => {
    if (!messageTarget || !state.activeKey) return;
    const key = `${state.activeKey}:${messageTarget}`;
    if (locatedMessage.current === key) return;
    const target = scrollRef.current?.querySelector("[data-wiki-message-target]");
    if (target instanceof HTMLElement) {
      locatedMessage.current = key;
      setNearBottom(false);
      target.scrollIntoView({ block: "center" });
      target.focus({ preventScroll: true });
    }
  }, [projection.items, messageTarget, state.activeKey]);
  useEffect(() => {
    return gateway.onEvent((event) => {
      if (event.event === "turn_end" || event.event === "session_updated")
        void client.invalidateQueries({ queryKey: cacheKey("/api/sessions") });
      if (
        event.event === "turn_end" &&
        path &&
        event.chat_id === (state.activeKey ? idFor(state.activeKey) : "")
      )
        void client.invalidateQueries({ queryKey: cacheKey(path) });
    });
  }, [state.activeKey, path, client]);
  const updateText = (value: string) => {
    setText(value);
    sessionStorage.setItem(
      `scholarpilot.draft.${state.activeKey || "new"}`,
      value,
    );
  };
  const useTool = (value: string) => {
    updateText(value);
    inputRef.current?.focus();
  };
  const openFigures = async () => {
    try {
      const key = state.activeKey || (await state.newChat(state.draftProject, composer.accessMode));
      if (!state.activeKey) composer.moveTo(key);
      state.setPanel({ kind: "figures", title: "科研绘图", sessionKey: key });
    } catch (error) {
      state.showNotice(error instanceof Error ? error.message : "无法打开绘图");
    }
  };
  const send = async () => {
    if (
      (!text.trim() && !files.length) ||
      sendLock.current ||
      !connection.ready
    )
      return;
    sendLock.current = true;
    setSending(true);
    let sentKey: string | undefined, turnId: string | undefined;
    try {
      const content = text.trim();
      const limits = gateway.bootstrap?.limits;
      if (
        limits?.message?.max_text_bytes &&
        new TextEncoder().encode(content).length > limits.message.max_text_bytes
      )
        throw new Error("消息超出当前服务的长度限制，请分段发送。");
      const attachments = limits?.attachments;
      if (files.length > (attachments?.max_count ?? 4))
        throw new Error("所选附件数量超出本次允许的上限。");
      const total = files.reduce((sum, file) => sum + file.size, 0);
      if (total > (attachments?.max_total_bytes ?? 24 * 1024 ** 2))
        throw new Error("附件合计大小超出本次允许的上限。");
      if (
        files.some(
          (file) =>
            file.size >
            (file.type.startsWith("video/")
              ? 20 * 1024 ** 2
              : (attachments?.max_file_bytes ?? 6 * 1024 ** 2)),
        )
      )
        throw new Error("有附件超出服务允许的大小。");
      sentKey = state.activeKey || (await state.newChat(state.draftProject, composer.accessMode));
      if (!state.activeKey) composer.moveTo(sentKey);
      if (wiki.available && !state.activeKey && draftWikiEnabled !== undefined) {
        try { await setChatWiki(sentKey, draftWikiEnabled); }
        catch { state.showNotice("未能保存长期 Wiki 设置，本轮仍会使用你的选择。"); }
      }
      const media = [];
      for (const file of files)
        media.push({
          reference: await gateway.uploadAttachment(file),
          name: file.name,
        });
      turnId = `turn-${crypto.randomUUID()}`;
      const pending: ChatItem = {
        id: `user:${turnId}`,
        role: "user",
        turnId,
        text: content,
        pending: true,
        media: files.map((file) => ({ name: file.name, mime: file.type })),
      };
      const latest = useApp.getState();
      useApp.setState({
        optimistic: {
          ...latest.optimistic,
          [sentKey]: [...(latest.optimistic[sentKey] || []), pending],
        },
      });
      gateway.send({
        type: "message",
        chat_id: idFor(sentKey),
        turn_id: turnId,
        webui: true,
        visitor_id: getVisitorId(),
        content,
        access_mode: composer.accessMode,
        ...composer.modelOptions,
        ...(state.composeIntent ? { intent: state.composeIntent } : {}),
        ...(media.length ? { media } : {}),
        ...(wiki.available && wikiPreference !== undefined ? { wiki_enabled: wikiPreference } : {}),
        ...(wiki.available && wikiEnabled && wikiPages.length ? { wiki_page_ids: wikiPages.map((entry) => entry.id) } : {}),
      });
      useApp.setState({ composeIntent: undefined });
      setText("");
      setFiles([]);
      setWikiPages([]);
      sessionStorage.removeItem(
        `scholarpilot.draft.${state.activeKey || "new"}`,
      );
      sessionStorage.removeItem(`scholarpilot.draft.${sentKey}`);
      setNearBottom(true);
      // ACK changes delivery state. A disconnect never automatically resends the turn.
      const key = sentKey,
        id = turnId;
      setTimeout(() => {
        const latest = useApp.getState();
        const item = latest.optimistic[key]?.find((item) => item.turnId === id);
        if (item?.pending)
          latest.showNotice(
            "尚未收到接收确认。请检查连接与历史记录，避免重复发送。",
          );
      }, 16000);
    } catch (error) {
      state.showNotice(error instanceof Error ? error.message : "发送失败");
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  };
  const stop = () => {
    if (state.activeKey) {
      try {
        gateway.send({
          type: "message",
          chat_id: idFor(state.activeKey),
          content: "/stop",
          turn_id: `turn-${crypto.randomUUID()}`,
          webui: true,
        });
      } catch (error) {
        state.showNotice(String(error));
      }
    }
  };
  const loadOlder = async () => {
    const cursor = olderCursor || thread.data?.page?.before_cursor;
    if (!cursor || !state.activeKey) return;
    setLoadingOlder(true);
    try {
      const snapshot = parseSnapshot(
        await gateway.read(
          `/api/sessions/${segment(state.activeKey)}/webui-thread?before=${segment(cursor)}&limit=100`,
        ),
      );
      setOlder((value) => [...snapshot.events, ...value]);
      setOlderOffset(snapshot.page?.user_message_offset);
      setOlderCursor(
        snapshot.page?.has_more_before ? snapshot.page.before_cursor || "" : "",
      );
    } catch (error) {
      state.showNotice(String(error));
    } finally {
      setLoadingOlder(false);
    }
  };
  const branch = async (item: ChatItem) => {
    if (!state.activeKey || item.userIndex === undefined || running) return;
    try {
      const result = await gateway.commandAttached("fork_chat", {
        source_chat_id: idFor(state.activeKey),
        before_user_index: item.userIndex,
      });
      const key = keyFor(string(result.chat_id));
      useApp.setState({
        activeKey: key,
        view: "chat",
        draftProject: project,
        panel: null,
        composerDraft: item.text,
      });
      history.pushState(null, "", `#/chat/${encodeURIComponent(key)}`);
      void client.invalidateQueries();
    } catch (error) {
      state.showNotice(
        error instanceof Error ? error.message : "无法分出对话。",
      );
    }
  };
  return (
    <section
      className={`chat-page ${hasMessages ? "has-messages" : "is-empty"}`}
      aria-label="对话"
    >
      {hasMessages && (
        <div
          className="conversation-scroll"
          ref={scrollRef}
          onScroll={(event) => {
            const element = event.currentTarget;
            setNearBottom(
              element.scrollHeight - element.scrollTop - element.clientHeight <
                150,
            );
          }}
        >
          <div className="conversation-body">
            {olderCursor !== "" && thread.data?.page?.has_more_before && (
              <Button
                className="older-messages"
                variant="ghost"
                busy={loadingOlder}
                onClick={() => void loadOlder()}
              >
                加载更早的消息
              </Button>
            )}
            {projection.items.map((item) => {
              const sessionKey = state.activeKey;
              const messageId = savedAnswerId(item);
              return (
              <Message
                key={item.id}
                item={item}
                sessionKey={state.activeKey || undefined}
                wikiHref={!chatSave && wiki.available && sessionKey && item.wikiMessageId && !item.pending ? wikiChatHref(sessionKey, item.wikiMessageId) : undefined}
                onWikiSave={sessionKey && messageId ? () => state.setPanel({ kind: "wiki-chat-save", title: "整理到知识页", sessionKey, messageId }) : undefined}
                anchorTarget={!!messageTarget && item.projectionIds?.includes(messageTarget)}
                onBranch={
                  item.role === "user" &&
                  item.userIndex !== undefined &&
                  !running
                    ? () => void branch(item)
                    : undefined
                }
              />
            ); })}
            {running && (
              <div className="agent-working">
                <BrandMark size={22} />
                <span className="working-shimmer">正在推进你的研究</span>
                <LoaderCircle size={14} className="spin" />
              </div>
            )}
            {projection.error && <ErrorState error={projection.error} />}
            {thread.data?.page?.truncated_oversized_turn && (
              <p className="inline-warning">
                本轮内容较长，当前显示不完整。可查看原始执行记录。
              </p>
            )}
          </div>
        </div>
      )}
      {!hasMessages && (
        <div className="ap-hero-backdrop" aria-hidden="true">
          <div
            className="ap-hero-backdrop-img"
            style={{ backgroundImage: 'url("/apple-pro/hero-backdrop.jpg")' }}
          />
          <div className="ap-hero-backdrop-fade" />
        </div>
      )}
      {!hasMessages && (
        <motion.div
          className="welcome"
          initial={reducedMotion ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: APPLE_EASE }}
        >
          <motion.div
            className="welcome-symbol"
            initial={reducedMotion ? false : { opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5, ease: APPLE_EASE }}
          >
            <BrandMark size={48} hero />
          </motion.div>
          <div className="welcome-eyebrow">
            <Sparkles size={13} strokeWidth={2} />
            <span>ScholarPilot · Research Workspace</span>
          </div>
          <h1>从问题出发，推进你的研究</h1>
          <p>文献精读、课题推演、知识沉淀与科研绘图。</p>
        </motion.div>
      )}
      {thread.isLoading && (
        <div className="thread-loading">
          <Loading label="正在打开对话" />
        </div>
      )}
      {thread.error && (
        <ErrorState error={thread.error} retry={() => void thread.refetch()} />
      )}
      <div className="composer-area">
        {projection.recovery?.can_continue === true && (
          <div className="recovery-bar">
            <span>上次执行已中断，可以从保存的位置继续。</span>
            <Button
              onClick={() =>
                void gateway
                  .mutate("recovery.continue", {
                    chat_id: idFor(state.activeKey!),
                    recovery_id: projection.recovery?.recovery_id,
                  })
                  .catch((error) => state.showNotice(String(error)))
              }
            >
              继续执行
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                void gateway
                  .mutate("recovery.dismiss", {
                    chat_id: idFor(state.activeKey!),
                    recovery_id: projection.recovery?.recovery_id,
                  })
                  .catch((error) => state.showNotice(String(error)))
              }
            >
              忽略
            </Button>
          </div>
        )}
        {!nearBottom && hasMessages && (
          <IconButton
            className="scroll-to-bottom glass"
            icon={ArrowDown}
            label="回到最新消息"
            onClick={() => {
              setNearBottom(true);
              scrollRef.current?.scrollTo({
                top: scrollRef.current.scrollHeight,
                behavior: "smooth",
              });
            }}
          />
        )}
        <Glass className={`composer ${sending ? "composer-busy" : ""}`}>
          {!!files.length && (
            <div className="attachment-chips">
              {files.map((file, i) => (
                <span key={`${file.name}-${i}`}>
                  <FileText size={15} />
                  {file.name}
                  <button
                    aria-label={`移除${file.name}`}
                    onClick={() =>
                      setFiles((current) =>
                        current.filter((_, index) => i !== index),
                      )
                    }
                  >
                    <X size={13} />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            ref={inputRef}
            rows={2}
            value={text}
            onChange={(event) => updateText(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                void send();
              }
            }}
            placeholder="向 ScholarPilot 提问，或添加你的研究材料…"
            aria-label="研究问题"
          />
          <div className="composer-toolbar">
            <div className="composer-tools">
              <Dropdown
                trigger={
                  <button
                    className="composer-add"
                    aria-label="添加材料或使用工具"
                  >
                    <Plus size={23} strokeWidth={1.5} />
                  </button>
                }
                items={[
                  {
                    label: "添加附件",
                    icon: Paperclip,
                    onSelect: () => fileRef.current?.click(),
                  },
                  {
                    label: "科研绘图",
                    icon: WandSparkles,
                    disabled: !connection.ready,
                    onSelect: () => void openFigures(),
                  },
                  {
                    label: "实验分析",
                    icon: FileChartColumn,
                    onSelect: () =>
                      useTool(
                        "请帮我分析实验结果。我会提供数据、比较口径和需要判断的问题。",
                      ),
                  },
                  {
                    label: "论文阅读",
                    icon: BookOpen,
                    onSelect: () => state.setView("library"),
                  },
                  ...(wiki.available ? [
                    { label: "指定 Wiki 知识页", icon: NotebookText, disabled: !wikiEnabled, onSelect: () => setWikiPicker(true) },
                    ...(session ? [{
                      label: "整理此对话到 Wiki",
                      icon: NotebookText,
                      onSelect: () => openWikiConversation(session.key),
                    }] : []),
                  ] : []),
                ]}
              />
              <ComposerAccess options={composer} disabled={!connection.ready || running || sending} />
              <button
                className="scope-selector"
                onClick={() => setPicker(true)}
                disabled={!!session?.project_locked}
                title={
                  session?.project_locked
                    ? "此对话已绑定项目"
                    : "选择项目"
                }
              >
                {project ? <Folder size={15} /> : <Telescope size={15} />}
                <span>{project?.name || "自由对话"}</span>
                <ChevronDown size={12} />
              </button>
              {wiki.available && <button type="button" className="scope-selector wiki-chat-toggle" aria-label="使用 Wiki"
                aria-pressed={wikiEnabled} title={wikiEnabled ? "使用已发布的科研 Wiki" : "当前对话不使用 Wiki"}
                disabled={savingWiki || sending || (!!state.activeKey && !wikiSettings.data && !wikiSettings.error)} onClick={() => void toggleWiki()}>
                <NotebookText size={16} /><span>Wiki{wikiEnabled && wikiPages.length ? ` · ${wikiPages.length}` : ""}</span>
              </button>}
            </div>
            <div className="composer-right">
              <ComposerModel
                options={composer}
                disabled={!connection.ready || sending}
                onSettings={() => state.setView("settings")}
              />
              <VoiceInput
                key={state.activeKey || "draft"}
                enabled={
                  object(settings.data?.transcription || {}).enabled === true
                }
                disabled={!connection.ready || sending}
                maxDuration={
                  Number(
                    object(settings.data?.transcription || {}).max_duration_sec,
                  ) || 60
                }
                maxMegabytes={
                  Number(
                    object(settings.data?.transcription || {}).max_upload_mb,
                  ) || 20
                }
                onTranscript={(value) => {
                  const next = text ? `${text}\n${value}` : value;
                  updateText(next);
                  inputRef.current?.focus();
                }}
              />
              {running ? (
                <button
                  className="send-button stop-button"
                  aria-label="停止生成"
                  onClick={stop}
                >
                  <Square size={15} fill="currentColor" />
                </button>
              ) : (
                <button
                  className="send-button"
                  aria-label="发送消息"
                  disabled={
                    (!text.trim() && !files.length) ||
                    !connection.ready ||
                    sending
                  }
                  onClick={() => void send()}
                >
                  {sending ? (
                    <LoaderCircle size={19} className="spin" />
                  ) : (
                    <ArrowUp size={21} />
                  )}
                </button>
              )}
            </div>
          </div>
        </Glass>
        {!hasMessages && (
          <>
            <div className="quick-actions">
              <button onClick={() => state.setView("library")}>
                <BookOpen size={16} />
                阅读论文
              </button>
              <button
                onClick={() =>
                  useTool("我想讨论一个研究想法，请先帮我澄清需要验证的问题。")
                }
              >
                <Lightbulb size={16} />
                探索想法
              </button>
              <button
                onClick={() =>
                  useTool("请帮我分析实验结果。我会提供实验方案和原始输出。")
                }
              >
                <FileChartColumn size={16} />
                分析实验
              </button>
              <button
                onClick={() => void openFigures()}
                disabled={!connection.ready}
              >
                <WandSparkles size={16} />
                科研绘图
              </button>
            </div>
            <div className="ap-home-deck" aria-label="核心工作区入口">
              {[
                {
                  title: "论文库与精读",
                  sub: "PDF 原文对照 · 批注溯源",
                  icon: BookOpen,
                  image: "/apple-pro/sources-banner.jpg",
                  onClick: () => state.setView("library"),
                },
                {
                  title: "科研知识页",
                  sub: "概念沉淀 · 关系图谱",
                  icon: Network,
                  image: "/apple-pro/knowledge-banner.jpg",
                  onClick: () => {
                    location.hash = "#/library?tab=knowledge";
                  },
                },
                {
                  title: "科研绘图工作台",
                  sub: "论文提纲 · 矢量与位图",
                  icon: WandSparkles,
                  image: "/apple-pro/figures-banner.jpg",
                  onClick: () => state.setView("figures"),
                },
              ].map((card, index) => {
                const Icon = card.icon;
                return (
                  <SpotlightSurface
                    key={card.title}
                    delay={0.08 + index * 0.05}
                    className="ap-home-card-wrap"
                  >
                    <button
                      type="button"
                      className="ap-home-card"
                      onClick={card.onClick}
                    >
                      <div
                        className="ap-home-card-media"
                        style={{ backgroundImage: `url("${card.image}")` }}
                        aria-hidden="true"
                      />
                      <div className="ap-home-card-body">
                        <div className="ap-home-card-top">
                          <span className="ap-home-card-icon">
                            <Icon size={17} strokeWidth={1.85} />
                          </span>
                          <ArrowUpRight size={16} className="ap-home-card-arrow" />
                        </div>
                        <strong>{card.title}</strong>
                        <small>{card.sub}</small>
                      </div>
                    </button>
                  </SpotlightSurface>
                );
              })}
            </div>
          </>
        )}
        <p className="composer-footnote">
          {project
            ? `项目 · ${project.name}`
            : "从问题到证据，与你一起探索。"}
          <span>重要研究判断请核对原始依据</span>
        </p>
      </div>
      <input
        ref={fileRef}
        type="file"
        multiple
        className="sr-only"
        aria-label="选择研究附件"
        onChange={(event) => {
          setFiles((current) => [
            ...current,
            ...Array.from(event.target.files || []),
          ]);
          event.target.value = "";
        }}
      />
      <Modal open={wikiPicker} onOpenChange={setWikiPicker} title="为下一条消息指定知识页" description="可指定最多 4 页。发送后清除本轮选择。">
        <WikiPagePicker selected={wikiPages} onChange={setWikiPages} />
        <div className="modal-footer"><Button variant="primary" onClick={() => setWikiPicker(false)}>完成</Button></div>
      </Modal>
      <WorkspacePicker
        open={picker}
        onOpenChange={setPicker}
        onSelect={(project) => {
          if (state.activeKey && !session?.project_locked) {
            void gateway
              .mutate("workspace.resolve_project", { path: project.path })
              .then(() => {
                gateway.send({
                  type: "set_workspace_scope",
                  chat_id: idFor(state.activeKey!),
                  workspace_scope: gateway.scope(project, composer.accessMode),
                });
                useApp.setState({ draftProject: project });
              })
              .catch((error) => state.showNotice(String(error)));
          } else useApp.setState({ draftProject: project });
        }}
      />
    </section>
  );
}
function Message({
  item,
  sessionKey,
  onBranch,
  wikiHref,
  onWikiSave,
  anchorTarget,
}: {
  item: ChatItem;
  sessionKey?: string;
  onBranch?: () => void;
  wikiHref?: string;
  onWikiSave?: () => void;
  anchorTarget?: boolean;
}) {
  const notice = useApp((state) => state.showNotice);
  const [copied, setCopied] = useState(false);
  if (item.role === "activity" || item.role === "reasoning")
    return (
      <details className="activity-row">
        <summary>
          <LoaderCircle size={14} className={item.pending ? "spin" : ""} />
          {item.role === "reasoning"
            ? "思考过程"
            : item.text.split("\n")[0]?.slice(0, 70) || "执行活动"}
        </summary>
        <Suspense fallback={<div className="plain-message">{item.text}</div>}>
          <Markdown text={item.text} sessionKey={sessionKey} />
        </Suspense>
      </details>
    );
  return (
    <article className={`message message-${item.role}`} tabIndex={anchorTarget ? -1 : undefined} data-wiki-message-target={anchorTarget || undefined}>
      <div className="message-content">
        {item.role === "assistant" && (
          <div className="assistant-label">
            <BrandMark size={22} />
            <span>ScholarPilot</span>
          </div>
        )}
        {item.renderAsText || item.role === "user" ? (
          <div className="plain-message">{item.text}</div>
        ) : (
          <Suspense fallback={<div className="plain-message">{item.text}</div>}>
            <Markdown text={item.text} sessionKey={sessionKey} />
          </Suspense>
        )}{" "}
        {!!item.media?.length && (
          <div className="message-media">
            {item.media.map((media, index) =>
              media.url && /^image\//.test(media.mime || "") ? (
                <Suspense key={index} fallback={null}>
                  <PrivateImage
                    path={media.url}
                    alt={media.name || "附件"}
                  />
                </Suspense>
              ) : (
                <a
                  key={index}
                  className="attachment-tag"
                  href={media.url || undefined}
                  target="_blank"
                  rel="noreferrer"
                >
                  <FileText size={15} />
                  {media.name || "研究附件"}
                </a>
              ),
            )}
          </div>
        )}
        {item.failed && <p className="error-text">{item.failed}</p>}
        {item.role === "user" && item.pending && (
          <span className="delivery-state">正在发送</span>
        )}
        {item.role === "user" && (onBranch || wikiHref) && (
          <div className="message-actions">
            {onBranch && <IconButton
              icon={GitBranch}
              label="从这里分出对话"
              onClick={onBranch}
            />}
            {wikiHref && <a className="icon-button" href={wikiHref} title="整理到 Wiki" aria-label="整理此消息到 Wiki"><NotebookText size={19} /></a>}
          </div>
        )}
        {item.role === "assistant" && !item.pending && (
          <div className="message-actions">
            {onWikiSave && <IconButton icon={NotebookText} label="整理到知识页" onClick={onWikiSave} />}
            {wikiHref && <a className="icon-button" href={wikiHref} title="整理到 Wiki" aria-label="整理此消息到 Wiki"><NotebookText size={19} /></a>}
            <IconButton
              icon={copied ? Check : Copy}
              label="复制回复"
              onClick={() =>
                void navigator.clipboard.writeText(item.text).then(
                  () => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  },
                  () => notice("复制失败，请手动选择内容。"),
                )
              }
            />
            {rows(item.sources).map((source, index) => (
              <span
                className="response-source"
                key={index}
                title={`实际响应来源：${string(source.provider)} / ${string(source.model)}`}
              >
                {string(source.preset) || string(source.model)}
                {source.fallback === true ? " · 备用模型" : ""}
              </span>
            ))}
          </div>
        )}
      </div>
    </article>
  );
}
