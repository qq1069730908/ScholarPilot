import { describe, expect, it } from "vitest";
import { mergeEvents, parseSnapshot, projectThread } from "./thread";
import type { ThreadSnapshot, WireEvent } from "./types";

describe("history and stream projection", () => {
  it("locates either persisted answer event after the transcript merges the display rows", () => {
    const projection = projectThread([
      { event: "delta", turn_id: "turn", stream_id: "text", text: "答" },
      { event: "stream_end", turn_id: "turn", stream_id: "text", projection_id: "stream-end", text: "答案" },
      { event: "message", turn_id: "turn", projection_id: "final-message", text: "答案" },
    ]);
    expect(projection.items).toHaveLength(1);
    expect(projection.items[0]).toMatchObject({ wikiMessageId: "final-message", projectionIds: ["stream-end", "final-message"] });
  });
  it("keeps the turn running after an answer segment ends", () => {
    const events: WireEvent[] = [
      { event: "user_message", turn_id: "t1", text: "问题", starts_turn: true },
      { event: "delta", turn_id: "t1", stream_id: "s1", text: "第一段" },
      { event: "stream_end", turn_id: "t1", stream_id: "s1", text: "第一段" },
    ];
    expect(projectThread(events).running).toBe(true);
    expect(
      projectThread([
        ...events,
        { event: "turn_end", turn_id: "t1", outcome: "completed" },
      ]).running,
    ).toBe(false);
  });
  it("does not duplicate an acknowledged optimistic user message", () => {
    const events: WireEvent[] = [
      { event: "user_message", turn_id: "t1", text: "问题", starts_turn: true },
      { event: "message_accepted", turn_id: "t1", starts_turn: false },
    ];
    const output = projectThread(events, [
      {
        id: "user:t1",
        role: "user",
        turnId: "t1",
        text: "问题",
        pending: false,
      },
    ]);
    expect(output.items).toHaveLength(1);
    expect(output.running).toBe(true);
  });
  it("uses the server-provided absolute user offset for branches in a paginated transcript", () => {
    const output = projectThread(
      [
        { event: "user_message", turn_id: "t7", text: "第七个问题" },
        { event: "message", turn_id: "t7", text: "回答" },
        { event: "user_message", turn_id: "t8", text: "第八个问题" },
      ],
      [],
      6,
    );
    expect(
      output.items
        .filter((item) => item.role === "user")
        .map((item) => item.userIndex),
    ).toEqual([6, 7]);
    expect(
      projectThread(
        [{ event: "user_message", turn_id: "t1", text: "未知起点" }],
        [],
        null,
      ).items[0].userIndex,
    ).toBeUndefined();
  });
  it("reconciles the authoritative full answer with the streamed segment", () => {
    const output = projectThread([
      { event: "delta", turn_id: "t1", stream_id: "s1", text: "流式" },
      { event: "delta", turn_id: "t1", stream_id: "s1", text: "回复" },
      { event: "message", turn_id: "t1", text: "流式回复" },
      { event: "turn_end", turn_id: "t1" },
    ]);
    expect(output.items).toHaveLength(1);
    expect(output.items[0].text).toBe("流式回复");
    expect(output.running).toBe(false);
  });
  it("honors compacted projection receipts when merging a refresh and live events", () => {
    const snapshot: ThreadSnapshot = {
      schemaVersion: 1,
      projection: "events",
      events: [
        {
          event: "message",
          turn_id: "t1",
          text: "完整回复",
          projection_id: "saved1",
          projection_receipts: [{ turn_id: "t1", ranges: [[1, 8]] }],
        },
      ],
    };
    const merged = mergeEvents(snapshot, [
      { event: "delta", turn_id: "t1", turn_seq: 5, text: "已收录" },
      { event: "turn_end", turn_id: "t1", turn_seq: 9 },
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[1].event).toBe("turn_end");
  });
  it("matches the live turn sequence even when the persisted event also has a projection id", () => {
    const snapshot: ThreadSnapshot = {
      schemaVersion: 1,
      projection: "events",
      events: [
        {
          event: "delta",
          projection_id: "saved-delta",
          turn_id: "t1",
          turn_seq: 2,
          text: "只显示一次",
        },
      ],
    };
    const result = mergeEvents(snapshot, [
      { event: "delta", turn_id: "t1", turn_seq: 2, text: "只显示一次" },
    ]);
    expect(result).toHaveLength(1);
    expect(projectThread(result).items[0].text).toBe("只显示一次");
  });
  it("does not restore a completed turn to running because a buffered ACK arrived late", () => {
    const snapshot: ThreadSnapshot = {
      schemaVersion: 1,
      projection: "events",
      events: [
        { event: "message", turn_id: "t1", text: "完成" },
        { event: "turn_end", turn_id: "t1" },
      ],
      completed_turn_ids: ["t1"],
    };
    expect(
      projectThread(
        mergeEvents(snapshot, [
          { event: "message_accepted", turn_id: "t1", starts_turn: true },
        ]),
      ).running,
    ).toBe(false);
  });
  it("restores the real model source from a persisted stream_end snapshot", () => {
    const source = {
      provider: "deepseek",
      model: "deepseek-flash",
      preset: "主力",
      fallback: false,
    };
    const snapshot = parseSnapshot({
      schemaVersion: 3,
      projection: "events",
      completed_turn_ids: ["accepted-turn"],
      events: [
        {
          event: "user_message",
          turn_id: "accepted-turn",
          turn_seq: 0,
          text: "验证连接",
        },
        {
          event: "stream_end",
          turn_id: "accepted-turn",
          turn_seq: 1,
          stream_id: "answer",
          text: "正式后端连接成功",
          response_sources: [source],
        },
        { event: "turn_end", turn_id: "accepted-turn", turn_seq: 2 },
      ],
    });
    const result = projectThread(snapshot.events);
    expect(
      result.items.find((item) => item.role === "assistant")?.sources,
    ).toEqual([source]);
    expect(result.running).toBe(false);
  });
  it("rejects model-internal history instead of treating it as rendered conversation", () => {
    expect(() =>
      parseSnapshot({
        schemaVersion: 1,
        projection: "messages",
        messages: [{ role: "assistant", content: "internal" }],
      }),
    ).toThrow("不兼容");
  });
});
