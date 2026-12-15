import {
  object,
  rows,
  string,
  type Media,
  type ThreadSnapshot,
  type WireEvent,
} from "./types";

export interface ChatItem {
  id: string;
  role: "user" | "assistant" | "activity" | "reasoning";
  text: string;
  turnId: string;
  streamId?: string;
  pending?: boolean;
  failed?: string;
  media?: Media[];
  renderAsText?: boolean;
  sources?: unknown;
  userIndex?: number;
  projectionIds?: string[];
  wikiMessageId?: string;
}
export interface ThreadProjection {
  items: ChatItem[];
  running: boolean;
  recovery?: Record<string, unknown>;
  error?: string;
}
export function parseSnapshot(value: unknown): ThreadSnapshot {
  const data = object(value);
  if (
    data.projection !== "events" ||
    typeof data.schemaVersion !== "number" ||
    !Array.isArray(data.events)
  )
    throw new Error("对话数据版本不兼容，请更新客户端或网关。");
  return {
    ...data,
    events: rows(data.events).filter(
      (event): event is WireEvent => typeof event.event === "string",
    ),
  } as unknown as ThreadSnapshot;
}
function identities(event: WireEvent): string[] {
  const ids: string[] = [];
  if (event.projection_id) ids.push(event.projection_id);
  if (event.turn_id && typeof event.turn_seq === "number")
    ids.push(`${event.turn_id}:${event.turn_seq}`);
  if (event.event === "user_message" && event.turn_id)
    ids.push(`user:${event.turn_id}`);
  return ids;
}
export function mergeEvents(
  snapshot: ThreadSnapshot,
  live: WireEvent[],
): WireEvent[] {
  const seen = new Set(snapshot.events.flatMap(identities));
  const completed = new Set(snapshot.completed_turn_ids || []);
  const receipts = snapshot.events.flatMap((event) =>
    rows(event.projection_receipts),
  );
  return [
    ...snapshot.events,
    ...live.filter((event) => {
      const ids = identities(event);
      if (ids.some((id) => seen.has(id))) return false;
      if (
        event.turn_id &&
        typeof event.turn_seq === "number" &&
        receipts.some(
          (receipt) =>
            receipt.turn_id === event.turn_id &&
            Array.isArray(receipt.ranges) &&
            receipt.ranges.some(
              (range) =>
                Array.isArray(range) &&
                event.turn_seq! >= Number(range[0]) &&
                event.turn_seq! <= Number(range[1]),
            ),
        )
      )
        return false;
      if (event.turn_id && completed.has(event.turn_id)) return false;
      ids.forEach((id) => seen.add(id));
      return true;
    }),
  ];
}
export function projectThread(
  events: WireEvent[],
  optimistic: ChatItem[] = [],
  userOffset: number | null = 0,
): ThreadProjection {
  const items: ChatItem[] = [];
  const seen = new Set<string>();
  let running = false,
    error: string | undefined,
    recovery: Record<string, unknown> | undefined;
  let currentTurn = "history",
    segment = 0;
  let users = 0;
  const findStream = (role: ChatItem["role"], turn: string, stream?: string) =>
    [...items]
      .reverse()
      .find(
        (item) =>
          item.role === role &&
          item.turnId === turn &&
          (stream ? item.streamId === stream : item.pending),
      );
  for (const event of events) {
    const ids = identities(event);
    if (ids.some((id) => seen.has(id))) continue;
    ids.forEach((id) => seen.add(id));
    const id = ids[0];
    const turn = event.turn_id || currentTurn;
    const text = string(event.text);
    if (event.event === "user_message") {
      currentTurn = event.turn_id || `turn-${items.length}`;
      segment = 0;
      if (
        !event.turn_id ||
        !items.some((item) => item.id === `user:${event.turn_id}`)
      ) {
        items.push({
          id: event.turn_id ? `user:${event.turn_id}` : `user-${items.length}`,
          role: "user",
          turnId: currentTurn,
          text,
          projectionIds: event.projection_id ? [event.projection_id] : undefined,
          wikiMessageId: !event.kind && !event.resuming && text.trim() ? event.projection_id : undefined,
          userIndex: userOffset === null ? undefined : userOffset + users,
          media: Array.isArray(event.media_urls)
            ? (event.media_urls as Media[])
            : undefined,
        });
        users++;
      }
      if (event.starts_turn !== false) running = true;
    } else if (event.event === "message_accepted") {
      if (event.starts_turn !== false) {
        running = true;
        currentTurn = event.turn_id || currentTurn;
      }
    } else if (event.event === "delta" || event.event === "reasoning_delta") {
      const role = event.event === "delta" ? "assistant" : "reasoning";
      let item = findStream(role, turn, event.stream_id);
      if (!item) {
        item = {
          id: `${role}:${turn}:${event.stream_id || segment++}`,
          role,
          turnId: turn,
          streamId: event.stream_id,
          text: "",
          pending: true,
          sources: event.response_sources,
        };
        items.push(item);
      }
      item.text += text;
      item.pending = true;
      running = true;
    } else if (
      event.event === "stream_end" ||
      event.event === "reasoning_end"
    ) {
      const role = event.event === "stream_end" ? "assistant" : "reasoning";
      const item = findStream(role, turn, event.stream_id);
      if (item) {
        if (text) item.text = text;
        item.pending = event.merge_next === true;
        if (event.projection_id) (item.projectionIds ??= []).push(event.projection_id);
        if (!event.merge_next && !event.kind && !event.resuming && text.trim() && event.projection_id)
          item.wikiMessageId = event.projection_id;
        if (event.response_sources) item.sources = event.response_sources;
      } else if (text)
        items.push({
          id: `${role}:${turn}:${event.stream_id || segment++}`,
          role,
          turnId: turn,
          streamId: event.stream_id,
          text,
          projectionIds: event.projection_id ? [event.projection_id] : undefined,
          wikiMessageId: !event.merge_next && !event.kind && !event.resuming && text.trim() ? event.projection_id : undefined,
          sources: event.response_sources,
        });
      // A stream boundary never ends the agent turn.
    } else if (event.event === "message") {
      if (["tool_hint", "progress", "reasoning"].includes(event.kind || "")) {
        if (text)
          items.push({
            id: id || `activity-${items.length}`,
            role: event.kind === "reasoning" ? "reasoning" : "activity",
            turnId: turn,
            text,
          });
      } else if (text || Array.isArray(event.media_urls)) {
        const last = [...items]
          .reverse()
          .find((item) => item.role === "assistant" && item.turnId === turn);
        if (last && (last.pending || last.text.trim() === text.trim())) {
          last.text = text || last.text;
          last.pending = false;
          if (event.projection_id) (last.projectionIds ??= []).push(event.projection_id);
          if (!event.kind && !event.resuming && text.trim() && event.projection_id) last.wikiMessageId = event.projection_id;
          last.media = event.media_urls as Media[] | undefined;
          if (event.response_sources) last.sources = event.response_sources;
        } else
          items.push({
            id: id || `assistant:${turn}:${segment++}`,
            role: "assistant",
            turnId: turn,
            text,
            projectionIds: event.projection_id ? [event.projection_id] : undefined,
            wikiMessageId: !event.kind && !event.resuming && text.trim() ? event.projection_id : undefined,
            media: event.media_urls as Media[] | undefined,
            renderAsText: event.render_as === "text",
            sources: event.response_sources,
          });
      }
    } else if (event.event === "turn_end") {
      running = false;
      items
        .filter((item) => item.turnId === turn)
        .forEach((item) => {
          item.pending = false;
        });
      if (
        event.outcome &&
        !["completed", "success", "stopped", "cancelled"].includes(
          string(event.outcome),
        )
      )
        error = string(
          event.failure_message || event.failure_reason || event.outcome,
        );
    } else if (event.event === "goal_status")
      running = event.status === "running";
    else if (event.event === "recovery_state") recovery = event;
    else if (event.event === "error") {
      error = string(event.detail || event.reason, "消息未被接收。");
      running = false;
    } else if (event.event === "file_edit")
      items.push({
        id: id || `edit-${items.length}`,
        role: "activity",
        turnId: turn,
        text: `已更新 ${
          rows(event.edits)
            .map((edit) => string(edit.path || edit.file))
            .filter(Boolean)
            .join("、") || "文件"
        }`,
      });
  }
  for (const pending of optimistic) {
    const acknowledged = items.find((item) => item.id === pending.id);
    if (!acknowledged) {
      const firstResponse = items.findIndex(
        (item) => item.turnId === pending.turnId,
      );
      if (firstResponse >= 0) items.splice(firstResponse, 0, pending);
      else items.push(pending);
    }
  }
  return { items, running, recovery, error };
}
