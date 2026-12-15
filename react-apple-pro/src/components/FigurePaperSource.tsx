import { useEffect, useRef, useState } from "react";
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { gateway } from "../core/gateway";
import { ErrorState, IconButton, Loading, Modal } from "./ui";

GlobalWorkerOptions.workerSrc = pdfWorker;

export default function FigurePaperSource({
  path,
  page: initial,
  name,
  close,
}: {
  path: string;
  page: number;
  name: string;
  close: () => void;
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(initial);
  const [error, setError] = useState<unknown>();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    let loading: ReturnType<typeof getDocument> | undefined;
    void (async () => {
      try {
        const blob = await gateway.read<Blob>(path, controller.signal, true);
        const bytes = await blob.arrayBuffer();
        if (controller.signal.aborted) return;
        loading = getDocument({ data: new Uint8Array(bytes) });
        const doc = await loading.promise;
        if (controller.signal.aborted) return;
        setPage(Math.min(Math.max(initial, 1), doc.numPages));
        setPdf(doc);
      } catch (error) {
        if (!controller.signal.aborted) setError(error);
      }
    })();
    return () => {
      controller.abort();
      if (loading) void loading.destroy().catch(() => {});
    };
  }, [path, initial]);
  useEffect(() => {
    if (!pdf) return;
    let stopped = false;
    let task:
      | ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]>
      | undefined;
    void (async () => {
      try {
        const current = await pdf.getPage(page);
        const element = canvas.current;
        if (stopped || !element) return;
        const original = current.getViewport({ scale: 1 });
        const viewport = current.getViewport({
          scale: Math.min(2, 1250 / original.width),
        });
        element.width = Math.floor(viewport.width);
        element.height = Math.floor(viewport.height);
        task = current.render({ canvas: element, viewport });
        await task.promise;
      } catch (error) {
        if (!stopped) setError(error);
      }
    })();
    return () => {
      stopped = true;
      task?.cancel();
    };
  }, [pdf, page]);
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title="核对论文原文"
      description={name}
      wide
    >
      <div className="figure-draft-actions figure-paper-controls">
        <IconButton
          icon={ChevronLeft}
          label="上一页"
          disabled={!pdf || page <= 1}
          onClick={() => setPage(page - 1)}
        />
        <span>
          第 {page} / {pdf?.numPages ?? "—"} 页
        </span>
        <IconButton
          icon={ChevronRight}
          label="下一页"
          disabled={!pdf || page >= pdf.numPages}
          onClick={() => setPage(page + 1)}
        />
      </div>
      {error ? (
        <ErrorState error={error} />
      ) : (
        !pdf && <Loading label="正在读取原文" />
      )}
      <canvas
        ref={canvas}
        className="figure-paper-canvas"
        aria-label={`PDF 第 ${page} 页`}
        hidden={!pdf || !!error}
      />
    </Modal>
  );
}
