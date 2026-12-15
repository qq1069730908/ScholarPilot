import { useQueryClient } from "@tanstack/react-query";
import { gateway } from "../core/gateway";
import { cacheKey, useAction } from "../core/hooks";
import type { Project, Workspaces } from "../core/types";
import { Button, Modal } from "./ui";

export function ProjectRemoval({
  project,
  onClose,
}: {
  project: Project | null;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const action = useAction();

  return (
    <Modal
      open={!!project}
      onOpenChange={(open) => {
        if (!open && !action.busy) onClose();
      }}
      title="移除项目"
      description={
        project
          ? `将“${project.name}”从项目列表移除。本机文件和对话会保留，可随时重新添加。`
          : undefined
      }
    >
      <div className="modal-footer">
        <Button onClick={onClose} disabled={action.busy}>
          取消
        </Button>
        <Button
          busy={action.busy}
          onClick={() => {
            if (!project) return;
            void action.run(async () => {
              const key = cacheKey("/api/workspaces");
              const workspaces = await gateway.mutate<Workspaces>(
                "workspace.remove_project",
                { path: project.path },
              );
              client.setQueryData(key, workspaces);
              onClose();
            }, "项目已从列表移除");
          }}
        >
          移除项目
        </Button>
      </div>
    </Modal>
  );
}
