import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  FileText,
  Maximize2,
  Minimize2,
  NotebookText,
  Plus,
  Quote,
  Trash2,
  X,
} from "lucide-react";
import { gateway } from "../core/gateway";
import { useAction, useApi, useBlob } from "../core/hooks";
import { useApp, type Panel } from "../core/state";
import {
  fileName,
  object,
  query,
  segment,
  string,
  type ObjectValue,
} from "../core/types";
import type { EvidenceItem, EvidenceState } from "../contracts/evidence";
import {
  Badge,
  Button,
  Empty,
  ErrorState,
  FormField,
  IconButton,
  Loading,
  Modal,
} from "./ui";
const PaperReader = lazy(() =>
  import("./PaperReader").then((module) => ({ default: module.PaperReader })),
);
const FiguresPanel = lazy(() =>
  import("./FiguresPanel").then((module) => ({ default: module.FiguresPanel })),
);
const WikiChatDrawer = lazy(() =>
  import("./WikiChatSave").then((module) => ({ default: module.WikiChatDrawer })),
);

export function MaterialPanel() {
  const app = useApp();
  const panel = app.panel;
  const dragOrigin = useRef<{ x: number; width: number } | null>(null);
  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (dragOrigin.current)
        useApp.setState({
          panelWidth: Math.max(
            360,
            Math.min(
              window.innerWidth - 380,
              dragOrigin.current.width + dragOrigin.current.x - event.clientX,
            ),
          ),
        });
    };
    const up = () => {
      if (dragOrigin.current) {
        localStorage.setItem(
          "scholarpilot.panelWidth",
          String(useApp.getState().panelWidth),
        );
        dragOrigin.current = null;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      up();
    };
  }, []);
  if (!panel) return null;
  return (
    <aside
      className={`material-panel ${app.panelFull ? "material-fullscreen" : ""}`}
      style={{ width: app.panelFull ? undefined : app.panelWidth }}
      aria-label={panel.title}
    >
      <div
        className="panel-resizer"
        role="separator"
        aria-label="调整材料面板宽度"
        aria-orientation="vertical"
        tabIndex={0}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          dragOrigin.current = { x: event.clientX, width: app.panelWidth };
          document.body.style.cursor = "col-resize";
          document.body.style.userSelect = "none";
        }}
        onKeyDown={(event) => {
          if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
            event.preventDefault();
            const width = Math.max(
              360,
              Math.min(
                window.innerWidth - 380,
                app.panelWidth + (event.key === "ArrowLeft" ? 32 : -32),
              ),
            );
            useApp.setState({ panelWidth: width });
            localStorage.setItem("scholarpilot.panelWidth", String(width));
          }
        }}
      />
      <header className="panel-header glass-chrome">
        <span className="panel-type">
          {panel.kind === "wiki-chat-save" ? <NotebookText size={17} /> : <FileText size={17} />}
        </span>
        <strong title={panel.title}>{panel.title}</strong>
        <IconButton
          icon={app.panelFull ? Minimize2 : Maximize2}
          label={app.panelFull ? "退出全屏" : "全屏查看"}
          onClick={() => useApp.setState({ panelFull: !app.panelFull })}
        />
        <IconButton
          icon={X}
          label="关闭材料"
          onClick={() => app.setPanel(null)}
        />
      </header>
      <div className="panel-body">
        <Suspense fallback={<Loading label="正在打开材料" />}>
          {panel.kind === "paper" ? (
            <PaperReader
              key={JSON.stringify([
                panel.paperId || panel.path,
                panel.versionId,
                panel.projectPath,
                panel.onCitationError ? panel.page : undefined,
              ])}
              panel={panel}
            />
          ) : panel.kind === "figures" ? (
            <FiguresPanel
              key={panel.sessionKey}
              sessionKey={panel.sessionKey}
              initialFigureId={panel.figureId}
            />
          ) : panel.kind === "evidence" ? (
            <EvidencePanel sessionKey={panel.sessionKey} />
          ) : panel.kind === "wiki-chat-save" ? (
            <WikiChatDrawer
              key={JSON.stringify([panel.sessionKey, panel.messageId, panel.conversation])}
              sessionKey={panel.sessionKey}
              messageId={panel.messageId}
              conversation={panel.conversation}
            />
          ) : (
            <FilePreview panel={panel} />
          )}
        </Suspense>
      </div>
    </aside>
  );
}
function FilePreview({ panel }: { panel: Extract<Panel, { kind: "file" }> }) {
  const path = panel.projectPath
    ? `/api/projects/research/asset?${query({ path: panel.projectPath, file: panel.path, session: panel.sessionKey || undefined })}`
    : `/api/sessions/${segment(panel.sessionKey)}/file-preview?${query({ path: panel.path })}`;
  const data = useApi<ObjectValue>(path);
  const app = useApp();
  if (data.isLoading) return <Loading />;
  if (data.error)
    return <ErrorState error={data.error} retry={() => void data.refetch()} />;
  const value = data.data;
  if (!value) return null;
  const image = string(value.data_url || value.url);
  if (
    /\.pdf$/i.test(panel.path) ||
    value.kind === "pdf" ||
    value.type === "pdf"
  )
    return (
      <Suspense fallback={<Loading />}>
        <PaperReader
          key={JSON.stringify([
            panel.sessionKey,
            panel.projectPath,
            panel.path,
          ])}
          panel={{
            kind: "paper",
            title: panel.title,
            path: panel.path,
            sessionKey: panel.sessionKey || undefined,
            projectPath: panel.projectPath,
            ...(panel.projectPath ? { documentUrl: `${path}&document=1` } : {}),
          }}
        />
      </Suspense>
    );
  return (
    <div className="file-preview">
      {image && <img src={image} alt={panel.title} />}{" "}
      {value.truncated === true && (
        <p className="inline-warning">当前预览已截断，内容并非完整文件。</p>
      )}
      {typeof value.text === "string" ? (
        <pre>{value.text}</pre>
      ) : typeof value.content === "string" ? (
        <pre>{value.content}</pre>
      ) : !image ? (
        <p className="muted">
          {string(value.message, "此材料暂时没有可展示的预览。")}
        </p>
      ) : null}
    </div>
  );
}
function EvidencePanel({ sessionKey }: { sessionKey: string }) {
  const evidence = useApi<EvidenceState>(
    `/api/sessions/${segment(sessionKey)}/evidence`,
  );
  const action = useAction();
  const app = useApp();
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [addingNote, setAddingNote] = useState(false);
  const [deleting, setDeleting] = useState<{
    action: string;
    payload: ObjectValue;
    title: string;
  } | null>(null);
  const openItem = (item: EvidenceItem) => {
    if (item.kind === "paper")
      app.setPanel({
        kind: "paper",
        title: item.title || fileName(item.paper_path),
        sessionKey,
        path: item.paper_path,
        page: item.page,
        rects: item.rects,
      });
    else if (item.kind === "file")
      app.setPanel({
        kind: "file",
        title: item.title || fileName(item.path),
        sessionKey,
        path: item.path,
      });
  };
  return (
    <div className="evidence-panel">
      <div className="section-heading">
        <h3>当前对话的证据</h3>
        <Button variant="ghost" onClick={() => setAddingNote(true)}>
          <Plus size={16} />
          笔记
        </Button>
      </div>
      <p className="muted">在这里收集材料，命名保存后可在课题中再次引用。</p>
      {evidence.isLoading && <Loading />}
      {evidence.error && <ErrorState error={evidence.error} />}{" "}
      {!evidence.data?.tray.length && (
        <Empty icon={Quote} title="还没有收集证据">
          在论文中选取原文，或添加一条研究笔记。
        </Empty>
      )}
      {evidence.data?.tray.map((item) => (
        <article className="evidence-item" key={item.id}>
          <div>
            <Badge>
              {item.kind === "paper"
                ? `原文第 ${item.page} 页`
                : item.kind === "file"
                  ? "研究产物"
                  : "研究笔记"}
            </Badge>
            <IconButton
              icon={Trash2}
              label="从托盘移除"
              onClick={() =>
                setDeleting({
                  action: "remove",
                  payload: { item_id: item.id },
                  title: "从当前证据托盘移除这份材料？原始材料会保留。",
                })
              }
            />
          </div>
          <button
            onClick={() => openItem(item)}
            disabled={item.kind === "note"}
          >
            <strong>
              {item.title ||
                (item.kind === "file" ? fileName(item.path) : "研究材料")}
            </strong>
            <p>
              {item.kind === "paper"
                ? item.quote
                : item.kind === "note"
                  ? item.text
                  : item.path}
            </p>
          </button>
        </article>
      ))}
      {!!evidence.data?.tray.length && (
        <div className="save-evidence-group">
          <FormField label="保存为课题证据组">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="给这组证据取个名字…"
            />
          </FormField>
          <Button
            variant="primary"
            busy={action.busy}
            disabled={!name.trim()}
            onClick={() =>
              void action.run(async () => {
                await gateway.mutate("evidence.mutate", {
                  key: sessionKey,
                  action: "save_group",
                  name: name.trim(),
                });
                setName("");
              }, "证据组已保存")
            }
          >
            保存证据组
          </Button>
        </div>
      )}
      <h3 className="section-title">课题证据组</h3>
      {evidence.data?.groups.map((group) => (
        <div className="document-row" key={group.id}>
          <Quote size={17} />
          <span>
            <strong>{group.name}</strong>
            <small>{group.items.length} 项材料</small>
          </span>
          <Button
            onClick={() =>
              void action.run(
                () =>
                  gateway.mutate("evidence.mutate", {
                    key: sessionKey,
                    action: "reference_group",
                    group_id: group.id,
                  }),
                "已引用到当前对话",
              )
            }
          >
            引用
          </Button>
          <IconButton
            icon={Trash2}
            label="删除证据组"
            onClick={() =>
              setDeleting({
                action: "delete_group",
                payload: { group_id: group.id },
                title: `删除证据组“${group.name}”？原始材料会保留。`,
              })
            }
          />
        </div>
      ))}
      <Modal
        open={addingNote}
        onOpenChange={setAddingNote}
        title="添加研究笔记"
      >
        <FormField label="笔记内容">
          <textarea
            rows={5}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </FormField>
        <div className="modal-footer">
          <Button
            variant="primary"
            busy={action.busy}
            disabled={!note.trim()}
            onClick={() =>
              void action.run(async () => {
                await gateway.mutate("evidence.mutate", {
                  key: sessionKey,
                  action: "add",
                  item: {
                    kind: "note",
                    text: note.trim(),
                    title: note.trim().split("\n")[0].slice(0, 50),
                  },
                });
                setAddingNote(false);
                setNote("");
              }, "笔记已加入证据托盘")
            }
          >
            添加笔记
          </Button>
        </div>
      </Modal>
      <Modal
        open={!!deleting}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="移除证据"
        description={deleting?.title}
      >
        <div className="modal-footer">
          <Button onClick={() => setDeleting(null)}>取消</Button>
          <Button
            variant="danger"
            busy={action.busy}
            onClick={() =>
              void action.run(async () => {
                await gateway.mutate("evidence.mutate", {
                  key: sessionKey,
                  action: deleting!.action,
                  ...deleting!.payload,
                });
                setDeleting(null);
              })
            }
          >
            确认移除
          </Button>
        </div>
      </Modal>
    </div>
  );
}
