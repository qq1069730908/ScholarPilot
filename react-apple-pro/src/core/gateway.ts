import { getVisitorId } from "./browser-store";
import {
  object,
  string,
  type Bootstrap,
  type ObjectValue,
  type Scope,
  type Upload,
  type WireEvent,
} from "./types";

function publicGatewayOrigin(): URL | null {
  const value = import.meta.env.VITE_SCHOLARPILOT_GATEWAY_ORIGIN?.trim();
  if (!value) return null;

  const url = new URL(value);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    (!loopback && url.protocol !== "https:") ||
    !["https:", "http:"].includes(url.protocol) ||
    url.pathname !== "/" || url.search || url.hash || url.username || url.password
  ) throw new Error("公开工作台的网关地址必须是 HTTPS 源地址。");
  return url;
}

export function gatewayFetch(path: string, options: RequestInit = {}) {
  const origin = publicGatewayOrigin();
  if (!origin) return fetch(path, options);

  const url = new URL(path, origin);
  if (url.origin !== origin.origin || url.username || url.password) {
    throw new Error("请求地址超出当前工作台网关范围。");
  }
  return fetch(url.href, { ...options, credentials: "omit", redirect: "error" });
}

function websocketUrl(bootstrap: Bootstrap): URL {
  const publicOrigin = publicGatewayOrigin();
  const httpOrigin = publicOrigin || new URL(location.origin);
  const address = new URL(bootstrap.ws_path, httpOrigin);
  if (publicOrigin && address.origin !== publicOrigin.origin) {
    throw new Error("网关返回的实时连接路径无效。");
  }
  address.protocol = httpOrigin.protocol === "https:" ? "wss:" : "ws:";

  const url = bootstrap.ws_url ? new URL(bootstrap.ws_url) : address;
  if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("当前网页不支持网关返回的连接协议。");
  }
  if (publicOrigin && url.origin !== address.origin) {
    throw new Error("网关返回的实时连接地址与公开工作台配置不一致。");
  }
  return url;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public code?: string,
    public issues: string[] = [],
  ) {
    super(message);
    this.name = "ApiError";
  }
}
export async function responseError(response: Response) {
  const text = await response.text();
  let message = text,
    code: string | undefined;
  try {
    const error = object(JSON.parse(text)).error;
    if (typeof error === "string") message = error;
    else if (error && typeof error === "object") {
      const detail = object(error);
      message = string(detail.message, text);
      code = string(detail.code) || undefined;
    }
  } catch {
    /* Plain-text gateway errors remain readable. */
  }
  return new ApiError(
    message || `请求失败（${response.status}）`,
    response.status,
    code,
  );
}

type Connection = "connecting" | "ready" | "offline" | "auth";
type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
export function mutationError(value: unknown) {
  const outer = value && typeof value === "object" ? object(value) : {};
  let message = string(outer.message, "操作失败，请刷新后重试。");
  let code: string | undefined;
  let issues: string[] = [];
  try {
    const wrapped = object(JSON.parse(message));
    const detail =
      wrapped.error && typeof wrapped.error === "object"
        ? object(wrapped.error)
        : wrapped;
    if (typeof detail.message === "string") message = detail.message;
    else if (typeof detail.error === "string") message = detail.error;
    if (typeof detail.code === "string") code = detail.code;
    if (Array.isArray(detail.issues)) issues = detail.issues.filter((issue): issue is string => typeof issue === "string");
  } catch {
    /* Keep ordinary server messages. */
  }
  return new ApiError(message, Number(outer.status || 500), code, issues);
}
export class Gateway {
  private socket?: WebSocket;
  private pending = new Map<string, Pending>();
  private listeners = new Set<(event: WireEvent) => void>();
  private statusListeners = new Set<() => void>();
  private retry?: ReturnType<typeof setTimeout>;
  private opening?: Promise<void>;
  private stopped = false;
  private secret = sessionStorage.getItem("scholarpilot.access-key") || "";
  private attempts = 0;
  private generation = 0;
  private refreshPromise?: Promise<Bootstrap>;
  private expiresAt = 0;
  bootstrap?: Bootstrap;
  upload?: Upload;
  status: Connection = "connecting";
  error = "";
  chatId = "";

  subscribe = (listener: () => void) => {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  };
  onEvent(listener: (event: WireEvent) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private setStatus(status: Connection, error = "") {
    this.status = status;
    this.error = error;
    this.statusListeners.forEach((fn) => fn());
  }
  private async bootstrapRequest() {
    const response = await gatewayFetch("/webui/bootstrap", {
      headers: this.secret ? { "X-Nanobot-Auth": this.secret } : {},
      credentials: "same-origin",
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw await responseError(response);
    const data = object(await response.json());
    if (typeof data.ws_path !== "string")
      throw new Error("网关没有返回有效连接地址。");
    this.bootstrap = data as unknown as Bootstrap;
    this.expiresAt =
      typeof data.expires_in === "number"
        ? Date.now() + data.expires_in * 1000
        : 0;
    return this.bootstrap;
  }
  private refreshApi() {
    if (!this.refreshPromise)
      this.refreshPromise = this.bootstrapRequest().finally(() => {
        this.refreshPromise = undefined;
      });
    return this.refreshPromise;
  }
  connect(secret?: string): Promise<void> {
    if (secret !== undefined) {
      this.secret = secret;
      if (secret) sessionStorage.setItem("scholarpilot.access-key", secret);
      else sessionStorage.removeItem("scholarpilot.access-key");
    }
    this.stopped = false;
    if (this.status === "ready") return Promise.resolve();
    if (this.opening) return this.opening;
    if (this.retry) clearTimeout(this.retry);
    const generation = ++this.generation;
    this.setStatus("connecting");
    this.opening = (async () => {
      try {
        const bootstrap = await this.bootstrapRequest();
        if (this.stopped || generation !== this.generation) return;
        const url = websocketUrl(bootstrap);
        if (bootstrap.token) url.searchParams.set("token", bootstrap.token);
        const socket = new WebSocket(url);
        this.socket = socket;
        await new Promise<void>((resolve, reject) => {
          const deadline = setTimeout(() => {
            socket.close();
            reject(new Error("连接网关超时。"));
          }, 15000);
          socket.onmessage = ({ data }) => {
            try {
              const event = object(JSON.parse(String(data)));
              if (
                typeof event.event !== "string" ||
                generation !== this.generation
              )
                return;
              const wire = event as WireEvent;
              if (wire.event === "ready") {
                clearTimeout(deadline);
                this.attempts = 0;
                this.chatId = string(wire.chat_id);
                const upload = wire.upload;
                this.upload =
                  upload &&
                  typeof upload === "object" &&
                  typeof object(upload).token === "string"
                    ? (upload as Upload)
                    : undefined;
                this.setStatus("ready");
                resolve();
              }
              if (wire.event === "webui_response") {
                const pending = this.pending.get(string(wire.request_id));
                if (pending) {
                  clearTimeout(pending.timer);
                  this.pending.delete(string(wire.request_id));
                  if (wire.ok) pending.resolve(wire.result);
                  else pending.reject(mutationError(wire.error));
                }
              }
              this.listeners.forEach((listener) => listener(wire));
            } catch (error) {
              console.warn("Ignored invalid gateway event", error);
            }
          };
          socket.onerror = () => {
            clearTimeout(deadline);
            reject(new Error("暂时无法连接本机服务。"));
          };
          socket.onclose = () => {
            clearTimeout(deadline);
            reject(new Error("网关连接已断开。"));
            if (generation !== this.generation) return;
            this.upload = undefined;
            this.pending.forEach((p) => {
              clearTimeout(p.timer);
              p.reject(
                new Error(
                  "连接中断，操作可能已被服务器接收。请刷新状态核对，避免重复执行。",
                ),
              );
            });
            this.pending.clear();
            if (!this.stopped) {
              this.setStatus("offline", "连接已断开，正在重新连接。");
              this.scheduleReconnect();
            }
          };
        });
      } catch (error) {
        if (this.stopped || generation !== this.generation) return;
        const auth =
          error instanceof ApiError && [401, 403].includes(error.status);
        this.setStatus(
          auth ? "auth" : "offline",
          error instanceof Error ? error.message : "本机服务未连接。",
        );
        if (!auth) this.scheduleReconnect();
      }
    })().finally(() => {
      this.opening = undefined;
    });
    return this.opening;
  }
  private scheduleReconnect() {
    if (this.retry) clearTimeout(this.retry);
    this.retry = setTimeout(
      () => {
        void this.connect();
      },
      Math.min(15000, 2000 * 2 ** this.attempts++),
    );
  }
  disconnect() {
    this.stopped = true;
    ++this.generation;
    if (this.retry) clearTimeout(this.retry);
    this.socket?.close();
    this.upload = undefined;
    this.pending.forEach((pending) => {
      clearTimeout(pending.timer);
      pending.reject(new Error("连接已关闭，请核对操作的实际状态。"));
    });
    this.pending.clear();
    this.setStatus("offline");
  }
  send(payload: ObjectValue) {
    if (this.status !== "ready" || this.socket?.readyState !== WebSocket.OPEN)
      throw new Error("请先连接本机服务。");
    this.socket.send(JSON.stringify(payload));
  }
  mutate<T = unknown>(
    action: string,
    payload: ObjectValue = {},
    timeout = 30000,
  ): Promise<T> {
    const request_id = `sp-${crypto.randomUUID()}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request_id);
        reject(new Error("等待结果超时，任务可能仍在执行。请先查看实际状态。"));
      }, timeout);
      this.pending.set(request_id, {
        resolve: (value) => resolve(value as T),
        reject,
        timer,
      });
      try {
        this.send({
          type: "webui_request",
          request_id,
          action,
          payload,
          visitor_id: getVisitorId(),
        });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(request_id);
        reject(error);
      }
    }).finally(() => {
      if (
        typeof window !== "undefined" &&
        (action === "figures.mutate" ||
          action === "library.mutate" ||
          action === "paper.ask")
      ) {
        window.dispatchEvent(new Event("scholarpilot.quota-refresh"));
      }
    });
  }
  commandAttached(
    type: "new_chat" | "new_temporary_chat" | "attach" | "fork_chat",
    payload: ObjectValue = {},
  ): Promise<WireEvent> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error("无法打开对话，请重试。"));
      }, 15000);
      const off = this.onEvent((event) => {
        if (
          event.event === "attached" &&
          (type !== "attach" || event.chat_id === payload.chat_id)
        ) {
          clearTimeout(timer);
          off();
          resolve(event);
        }
        if (event.event === "error") {
          clearTimeout(timer);
          off();
          reject(new Error(string(event.detail, "无法打开对话。")));
        }
      });
      try {
        this.send(
          type === "new_chat"
            ? { type, visitor_id: getVisitorId(), ...payload }
            : { type, ...payload },
        );
      } catch (error) {
        clearTimeout(timer);
        off();
        reject(error);
      }
    });
  }
  async read<T = unknown>(
    path: string,
    signal?: AbortSignal,
    binary = false,
    retry = true,
  ): Promise<T> {
    if (
      this.bootstrap?.api_token &&
      this.expiresAt &&
      Date.now() > this.expiresAt - 5000
    )
      await this.refreshApi();
    const token = this.bootstrap?.api_token;
    const headers: Record<string, string> = {
      "X-ScholarPilot-Visitor": getVisitorId(),
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await gatewayFetch(path, {
      headers,
      credentials: "same-origin",
      cache: "no-store",
      signal: signal || AbortSignal.timeout(25000),
    });
    if (response.status === 401 && retry) {
      if (token === this.bootstrap?.api_token) await this.refreshApi();
      return this.read(path, signal, binary, false);
    }
    if (!response.ok) throw await responseError(response);
    return (binary ? response.blob() : response.json()) as Promise<T>;
  }
  async uploadAttachment(file: File) {
    const credentials = this.upload;
    if (!credentials) throw new Error("附件连接尚未就绪。");
    if (!file.type) throw new Error("无法识别文件类型，请选择受支持的文件。");
    const response = await gatewayFetch(credentials.path, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${credentials.token}`,
        "Content-Type": file.type,
        "X-Attachment-Name": encodeURIComponent(file.name),
      },
      body: file,
    });
    if (!response.ok) throw await responseError(response);
    return string(object(await response.json()).reference);
  }
  async uploadPaper(file: File) {
    if (
      !/\.pdf$/i.test(file.name) ||
      file.size <= 0 ||
      file.size > 200 * 1024 ** 2
    )
      throw new Error("请选择不超过 200 MB 的有效 PDF 文件。");
    const ticket = await this.mutate<{ ticket: string }>("library.mutate", {
      action: "begin_pdf_upload",
      name: file.name,
      size: file.size,
    });
    const response = await gatewayFetch("/api/library/upload", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ticket.ticket}`,
        "Content-Type": "application/pdf",
      },
      body: file,
    });
    if (!response.ok) throw await responseError(response);
    return object(await response.json());
  }
  scope(
    project?: { path: string; name: string },
    accessMode?: Scope["access_mode"],
  ): Scope | undefined {
    return project
      ? {
          project_path: project.path,
          project_name: project.name,
          access_mode: accessMode ?? "full",
        }
      : undefined;
  }
}
export const gateway = new Gateway();
