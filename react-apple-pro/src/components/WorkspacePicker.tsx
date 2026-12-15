import { useState } from "react";
import { ArrowUp, ChevronRight, Folder, FolderOpen, Search } from "lucide-react";
import { useAction, useApi, useWorkspaces } from "../core/hooks";
import { gateway } from "../core/gateway";
import { query, type Project } from "../core/types";
import { Button, ErrorState, FormField, Loading, Modal } from "./ui";

export function WorkspacePicker({
  open,
  onOpenChange,
  onSelect,
  createProject = false,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  onSelect(project: Project): void;
  createProject?: boolean;
}) {
  const [path, setPath] = useState("");
  const [current, setCurrent] = useState("");
  const [manual, setManual] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickerError, setPickerError] = useState("");
  const action = useAction();
  const workspaces = useWorkspaces();
  const controls = workspaces.data?.controls;
  const native = controls?.can_pick_native_directory;
  const showPathInput = !native || manual;
  const busy = picking || action.busy;
  const directories = useApi<{
    path: string;
    parent: string | null;
    entries: Project[];
    truncated: boolean;
    partial?: boolean;
  }>(
    open && showPathInput && controls?.can_browse_directories
      ? `/api/workspaces/directories?${query({ path: current || undefined, partial: 1 })}`
      : null,
  );
  const selectedPath = path.trim() || (showPathInput ? directories.data?.path : undefined);
  const close = () => {
    setPath("");
    setCurrent("");
    setManual(false);
    setPickerError("");
    onOpenChange(false);
  };
  const pick = async () => {
    setPicking(true);
    setPickerError("");
    try {
      const selected = await gateway.mutate<{ path: string | null }>(
        "workspace.pick_directory",
        {},
        310_000,
      );
      if (selected.path) {
        setPath(selected.path);
        setCurrent(selected.path);
        setManual(false);
      }
    } catch (error) {
      setPickerError(error instanceof Error ? error.message : "打开文件夹选择窗口失败。");
    } finally {
      setPicking(false);
    }
  };
  const resolve = () => {
    if (!selectedPath || busy) return;
    void action.run(async () => {
      const project = await gateway.mutate<Project>(
        "workspace.resolve_project",
        { path: selectedPath },
      );
      onSelect(project);
      close();
    });
  };
  return (
    <Modal
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
      title={createProject ? "创建项目" : "选择项目"}
      description={createProject ? "项目默认使用所选文件夹的名称。" : "选择对话的工作文件夹。"}
    >
      {native && (
        <div className="workspace-folder-source">
          <strong>源文件夹</strong>
          <Button icon={FolderOpen} busy={picking} disabled={busy} onClick={() => void pick()}>
            {picking ? "等待选择文件夹…" : "选择本机文件夹"}
          </Button>
          {!!path && !showPathInput && <p className="workspace-folder-path">{path}</p>}
          {pickerError && <p role="alert" className="workspace-folder-error">{pickerError}</p>}
          {!manual && (
            <Button variant="ghost" disabled={busy} onClick={() => setManual(true)}>
              手动输入路径
            </Button>
          )}
        </div>
      )}
      {showPathInput && (
        <>
          <FormField label="文件夹路径">
            <div className="inline-input">
              <input
                placeholder="输入文件夹路径"
                value={path}
                disabled={busy}
                onChange={(event) => setPath(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && path.trim()) resolve();
                }}
              />
              {controls?.can_browse_directories && (
                <Button disabled={busy} onClick={() => setCurrent(path)}>
                  <Search size={16} />
                  浏览
                </Button>
              )}
            </div>
          </FormField>
          {directories.isLoading && <Loading />}
          {directories.error && (
            <ErrorState
              error={directories.error}
              retry={() => void directories.refetch()}
            />
          )}
          <div className="directory-list">
            {directories.data?.parent && (
              <button
                disabled={busy}
                onClick={() => {
                  const parent = directories.data?.parent;
                  if (!parent) return;
                  setCurrent(parent);
                  setPath(parent);
                }}
              >
                <ArrowUp size={16} />
                上一级
              </button>
            )}
            {directories.data?.entries.map((entry) => (
              <button
                key={entry.path}
                disabled={busy}
                onClick={() => {
                  setCurrent(entry.path);
                  setPath(entry.path);
                }}
              >
                <Folder size={17} />
                <span>{entry.name}</span>
                <ChevronRight size={16} />
              </button>
            ))}
          </div>
          {directories.data?.truncated && (
            <p className="muted">部分目录未列出，可以直接输入完整路径。</p>
          )}
        </>
      )}
      <div className="modal-footer">
        <Button disabled={busy} onClick={close}>取消</Button>
        <Button
          variant="primary"
          onClick={resolve}
          disabled={busy || !selectedPath || !controls?.can_resolve_project}
          busy={action.busy}
        >
          {createProject ? "创建项目" : "使用此目录"}
        </Button>
      </div>
    </Modal>
  );
}
