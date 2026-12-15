import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, Gateway, gatewayFetch, mutationError } from "./gateway";

class Socket {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    Socket.instances.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  emit(event: unknown) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}
const clients: Gateway[] = [];
const bootstrap = (token = "handshake-one", api = "http-api-one") =>
  Response.json({
    ws_path: "/",
    ws_url: "ws://127.0.0.1:8766/",
    token,
    api_token: api,
  });
beforeEach(() => {
  sessionStorage.clear();
  Socket.instances = [];
  vi.stubGlobal("WebSocket", Socket);
});
afterEach(() => {
  clients.splice(0).forEach((client) => client.disconnect());
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
async function connected() {
  const client = new Gateway();
  clients.push(client);
  const pending = client.connect();
  await vi.waitFor(() => expect(Socket.instances).toHaveLength(1));
  const socket = Socket.instances[0];
  socket.emit({
    event: "ready",
    chat_id: "chat",
    client_id: "client",
    upload: { path: "/api/attachments", token: "connection-upload" },
  });
  await pending;
  return { client, socket };
}
describe("gateway authentication and request ownership", () => {
  it("preserves the Wiki validation details sent in a WebSocket error", () => {
    expect(mutationError({ status: 422, message: '{"error":"校验失败","code":"WIKI_VALIDATION_FAILED","issues":["缺少链接"]}' }))
      .toMatchObject({ status: 422, message: "校验失败", code: "WIKI_VALIDATION_FAILED", issues: ["缺少链接"] });
  });
  it("extracts a figure business error from the WebSocket error message envelope", () => {
    expect(
      mutationError({
        status: 403,
        message: JSON.stringify({
          error: {
            code: "CONSENT_REQUIRED",
            message: "缺少当前服务商授权",
            retryable: false,
          },
        }),
      }),
    ).toMatchObject({
      status: 403,
      code: "CONSENT_REQUIRED",
      message: "缺少当前服务商授权",
    });
  });
  it("correlates out-of-order mutation responses by request id", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(bootstrap()));
    const { client, socket } = await connected();
    const first = client.mutate("research.mutate", {
      action: "update_question",
      id: "q1",
    });
    const second = client.mutate("library.mutate", {
      action: "set_star",
      paper_id: "p1",
      starred: true,
    });
    socket.emit({
      event: "webui_response",
      request_id: socket.sent[1].request_id,
      ok: true,
      result: { paper: "p1" },
    });
    socket.emit({
      event: "webui_response",
      request_id: socket.sent[0].request_id,
      ok: true,
      result: { question: "q1" },
    });
    expect(await first).toEqual({ question: "q1" });
    expect(await second).toEqual({ paper: "p1" });
  });
  it("refreshes an expired HTTP token and never uses the handshake token as a read credential", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(
        Response.json({ error: "expired" }, { status: 401 }),
      )
      .mockResolvedValueOnce(bootstrap("handshake-two", "http-api-two"))
      .mockResolvedValueOnce(Response.json({ sessions: [] }));
    vi.stubGlobal("fetch", fetch);
    const { client } = await connected();
    expect(await client.read("/api/sessions")).toEqual({ sessions: [] });
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe(
      "Bearer http-api-one",
    );
    expect(fetch.mock.calls[3][1].headers.Authorization).toBe(
      "Bearer http-api-two",
    );
  });
  it("preserves a permission error without silently requesting a new credential", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(
        Response.json({ error: "资料未授权" }, { status: 403 }),
      );
    vi.stubGlobal("fetch", fetch);
    const { client } = await connected();
    await expect(client.read("/api/library/state")).rejects.toMatchObject({
      status: 403,
      message: "资料未授权",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("shares one credential refresh across concurrent expired reads", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(Response.json({}, { status: 401 }))
      .mockResolvedValueOnce(Response.json({}, { status: 401 }))
      .mockResolvedValueOnce(bootstrap("new-handshake", "new-api"))
      .mockResolvedValueOnce(Response.json({ ok: 1 }))
      .mockResolvedValueOnce(Response.json({ ok: 2 }));
    vi.stubGlobal("fetch", fetch);
    const { client } = await connected();
    await Promise.all([
      client.read("/api/sessions"),
      client.read("/api/workspaces"),
    ]);
    expect(
      fetch.mock.calls.filter(([url]) => url === "/webui/bootstrap"),
    ).toHaveLength(2);
    expect(
      fetch.mock.calls
        .slice(-2)
        .every(
          ([, options]) => options.headers.Authorization === "Bearer new-api",
        ),
    ).toBe(true);
  });
  it("uses a one-time PDF ticket rather than the connection attachment credential", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(bootstrap())
      .mockResolvedValueOnce(
        Response.json(
          { paper_id: "paper", version_id: "version" },
          { status: 201 },
        ),
      );
    vi.stubGlobal("fetch", fetch);
    const { client } = await connected();
    vi.spyOn(client, "mutate").mockResolvedValue({ ticket: "pdf-ticket" });
    const file = new File(["%PDF-1.4"], "paper.pdf", {
      type: "application/pdf",
    });
    await client.uploadPaper(file);
    expect(fetch.mock.calls[1][1].headers.Authorization).toBe(
      "Bearer pdf-ticket",
    );
    expect(fetch.mock.calls[1][1].body).toBe(file);
  });
  it("rejects a pending mutation when the connection closes without automatically resending it", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(bootstrap()));
    const { client, socket } = await connected();
    const pending = client.mutate("figures.mutate", {
      action: "create",
      request_id: "persistent-intent",
    });
    const result = expect(pending).rejects.toThrow("操作可能已被服务器接收");
    socket.close();
    await result;
    expect(socket.sent).toHaveLength(1);
  });
});


describe("public frontend gateway", () => {
  const origin = "https://scholarpilot-api.example.test";

  it("uses the configured origin for bootstrap, realtime, reads and uploads", async () => {
    vi.stubEnv("VITE_SCHOLARPILOT_GATEWAY_ORIGIN", origin);
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({
        ws_path: "/", ws_url: "wss://scholarpilot-api.example.test/",
        token: "short-lived-socket", api_token: "api-token",
      }))
      .mockResolvedValueOnce(Response.json({ sessions: [] }))
      .mockResolvedValueOnce(Response.json({ reference: "sample-attachment" }));
    vi.stubGlobal("fetch", fetcher);
    const { client, socket } = await connected();
    expect(String(socket.url)).toBe("wss://scholarpilot-api.example.test/?token=short-lived-socket");
    await expect(client.read("/api/sessions")).resolves.toEqual({ sessions: [] });
    const file = new File(["data"], "example.txt", { type: "text/plain" });
    await expect(client.uploadAttachment(file)).resolves.toBe("sample-attachment");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      origin + "/webui/bootstrap", origin + "/api/sessions", origin + "/api/attachments",
    ]);
    expect(fetcher.mock.calls[2][1]).toMatchObject({
      headers: { Authorization: "Bearer connection-upload" }, credentials: "omit", redirect: "error",
    });
    expect(() => gatewayFetch("https://unrelated.example.test/upload", {
      headers: { Authorization: "Bearer api-token" },
    })).toThrow();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("keeps the handshake token off a server-supplied unrelated WebSocket endpoint", async () => {
    vi.stubEnv("VITE_SCHOLARPILOT_GATEWAY_ORIGIN", origin);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
      ws_path: "//unrelated.example.test/",
      ws_url: "wss://unrelated.example.test/",
      token: "short-lived-socket",
    })));
    const client = new Gateway();
    clients.push(client);
    await client.connect();
    expect(client.status).toBe("offline");
    expect(Socket.instances).toHaveLength(0);
  });
});
