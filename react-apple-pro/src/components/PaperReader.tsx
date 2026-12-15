import { annotationPayload, normalizeRects } from "../core/paper-selection";
import {
  dominantPaperFont,
  paperBlockFonts,
  paperFontRatio,
  paperFontSize,
} from "../core/paper-font-scale";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import {
  indexPaperQuestions,
  paperTextSpans,
  questionPassages,
} from "../core/paper-questions";
import {
  isPaperFigureCaption,
  layoutPaperText,
  overlapsPaperFigure,
  translationRequests,
  translationsOnPage,
} from "../core/paper-layout";
import {
  paperTextRoles,
  placePaperTranslations,
  type PositionedTranslation,
} from "../core/paper-translation-layout";
import {
  extractPaperTables,
  isPaperTableCaption,
  tableContains,
  tableTranslationBlocks,
  tableTranslations,
  translationKey,
  type PaperTable,
} from "../core/paper-tables";
import { paperPageGeometry } from "../core/paper-page-geometry";
import {
  correspondingPosition,
  positionWithin,
  sourceBounds,
  sourceColumns,
  type ReadingAnchor,
} from "../core/paper-scroll";
import {
  getDocument,
  GlobalWorkerOptions,
  TextLayer,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import pdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  Highlighter,
  Underline,
  PencilLine,
  Languages,
  Columns2,
  LocateFixed,
  Maximize2,
  Type,
  X,
  MessageSquarePlus,
  Minus,
  MoreHorizontal,
  Plus,
  Quote,
} from "lucide-react";
import { gateway } from "../core/gateway";
import {
  cacheKey,
  queryClient,
  useAction,
  useApi,
  useConnection,
  useSettings,
  useWorkspaces,
} from "../core/hooks";
import { useApp, type Panel } from "../core/state";
import { query, segment } from "../core/types";
import type {
  PaperAnnotation,
  PaperAnnotationStyle,
  PaperDiscussion,
  PaperRect,
  PaperSelection,
  PaperState,
} from "../contracts/paper";
import {
  Badge,
  Button,
  Dropdown,
  ErrorState,
  IconButton,
  Loading,
} from "./ui";
import { Markdown } from "./Markdown";
import { PaperTableView } from "./PaperTableView";
import { PaperNotes, type PaperNoteDraft } from "./PaperNotes";
import { useComposerOptions } from "./ComposerOptions";
import { PaperConversation } from "./PaperConversation";
import { PaperTranslationSettings } from "./PaperTranslationSettings";
import "../styles/pdf-text-layer.css";

GlobalWorkerOptions.workerSrc = pdfWorker;
type PaperPanel = Extract<Panel, { kind: "paper" }>;
type ReaderTranslation = PositionedTranslation & {
  table?: PaperTable;
  caption?: boolean;
};

const readingLine = (pane: HTMLDivElement) =>
  Math.min(80, pane.clientHeight / 4);

async function readPaperBodyFont(pdf: PDFDocumentProxy) {
  const samples = await Promise.allSettled(
    Array.from({ length: Math.min(pdf.numPages, 2) }, async (_, index) => {
      const page = await pdf.getPage(index + 1);
      const { items } = await page.getTextContent();
      return items.flatMap((item) =>
        "str" in item
          ? [{ text: item.str, fontSize: paperFontSize(item.transform) }]
          : [],
      );
    }),
  );
  return dominantPaperFont(
    samples.flatMap((sample) =>
      sample.status === "fulfilled" ? sample.value : [],
    ),
  );
}

export function PaperReader({ panel }: { panel: PaperPanel }) {
  const libraryBase =
    panel.paperId && panel.versionId
      ? `/api/library/papers/${segment(panel.paperId)}/versions/${segment(panel.versionId)}`
      : null;
  const sessionBase = panel.sessionKey
    ? `/api/sessions/${segment(panel.sessionKey)}/paper`
    : null;
  const statePath = libraryBase
    ? `${libraryBase}/state?${query({ project: panel.projectPath })}`
    : sessionBase && panel.path
      ? `${sessionBase}/state?${query({ path: panel.path, thread: "paper" })}`
      : null;
  const documentPath =
    panel.documentUrl ||
    (libraryBase
      ? `${libraryBase}/document`
      : `${sessionBase}/document?${query({ path: panel.path })}`);
  const { onCitationError } = panel;
  const citationPage = onCitationError ? panel.page : undefined;
  const state = useApi<PaperState>(statePath);
  const discussionPath = libraryBase
    ? `${libraryBase}/discussions?thread=paper`
    : null;
  const discussions = useApi<{ discussions: PaperDiscussion[] }>(
    discussionPath,
  );
  const personal = useApi<{ annotations: PaperAnnotation[] }>(
    !libraryBase && sessionBase && panel.path
      ? `${sessionBase}/personal-annotations?${query({ path: panel.path })}`
      : null,
  );
  const settings = useSettings();
  const workspaces = useWorkspaces();
  const composer = useComposerOptions(
    `paper:${panel.paperId || panel.sessionKey || ""}:${panel.paperId ? "" : panel.path || ""}`,
    settings.data,
    workspaces.data?.default_scope.access_mode ?? "full",
  );
  const action = useAction();
  const { ready } = useConnection();
  const app = useApp();
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [paperBodyFont, setPaperBodyFont] = useState<number>();
  const [error, setError] = useState<unknown>(null);
  const [pageNumber, setPageNumber] = useState(panel.page || 1);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(500);
  const [loading, setLoading] = useState(true);
  const [selection, setSelection] = useState<PaperSelection | null>(null);
  const [recentExcerpt, setRecentExcerpt] = useState<PaperSelection>();
  const [noteDraft, setNoteDraft] = useState<PaperNoteDraft | null>(null);
  const [toolbarBelow, setToolbarBelow] = useState(false);
  const [question, setQuestion] = useState("");
  const [questionExcerpt, setQuestionExcerpt] = useState<PaperSelection>();
  const [pendingQuestion, setPendingQuestion] = useState<{
    question: string;
    excerpt?: PaperSelection;
  } | null>(null);
  const [questionError, setQuestionError] = useState("");
  const questionIndex = useRef<
    | { document: PDFDocumentProxy; promise: Promise<PaperSelection[]> }
    | undefined
  >(undefined);
  const readerDiscussions =
    discussions.data?.discussions ?? state.data?.discussions ?? [];
  const [activeTab, setActiveTab] = useState<string>(
    panel.readerTab || "translations",
  );
  const [openSources, setOpenSources] = useState<string[]>([]);
  const [narrowPane, setNarrowPane] = useState("original");
  const [sideVisible, setSideVisible] = useState(true);
  const [wide, setWide] = useState(false);
  const [split, setSplit] = useState(56);
  const [translationSize, setTranslationSize] = useState(() => {
    const saved = Number(localStorage.getItem("scholarpilot.translationSize"));
    return saved >= 16 && saved <= 24 ? saved : 18;
  });
  const [pageBlocks, setPageBlocks] = useState<{
    page: number;
    blocks: PaperSelection[];
    tables: PaperTable[];
    paragraphs: PaperSelection[];
    gutter: number | null;
    footnotes: Set<PaperRect[]>;
    figureRegions: PaperRect[];
    fonts: Map<PaperRect[], number>;
    bodyFont?: number;
  }>({
    page: 0,
    blocks: [],
    tables: [],
    paragraphs: [],
    gutter: null,
    footnotes: new Set(),
    figureRegions: [],
    fonts: new Map(),
  });
  const [located, setLocated] = useState<{
    page: number;
    rects: PaperRect[];
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const noteContentRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef(false);
  const scrollTarget = useRef<{ page: number; rect: PaperRect } | null>(
    panel.rects?.[0] ? { page: panel.page || 1, rect: panel.rects[0] } : null,
  );
  const scrollWrites = useRef(new WeakMap<HTMLDivElement, number>());
  const sourceX = useRef<number | undefined>(undefined);
  const tables = pageBlocks.page === pageNumber ? pageBlocks.tables : [];
  const paragraphs =
    pageBlocks.page === pageNumber ? pageBlocks.paragraphs : [];
  const figureRegions =
    pageBlocks.page === pageNumber ? pageBlocks.figureRegions : [];
  const touchesFigure = (item: { rects: PaperRect[] }) =>
    item.rects.some((rect) => overlapsPaperFigure(rect, figureRegions));
  const storedTranslations = (state.data?.translations || []).filter(
    (item) => item.page === pageNumber && !touchesFigure(item),
  );
  const tableTexts = tableTranslations(storedTranslations);
  const arranged = placePaperTranslations(
    paragraphs,
    storedTranslations.filter(
      (item) =>
        !tables.some(
          (table) =>
            item.rects.length &&
            item.rects.every((rect) => tableContains(table, rect)),
        ),
    ),
    recentExcerpt?.page === pageNumber && !touchesFigure(recentExcerpt)
      ? recentExcerpt
      : undefined,
  );
  const translations = translationsOnPage<ReaderTranslation>(
    [
      ...arranged.entries,
      ...tables.flatMap((table): ReaderTranslation[] => [
        {
          id: table.id,
          page: table.page,
          rects: table.rects,
          table,
          quote: "",
          text: "",
        },
        {
          ...table.caption,
          id: `${table.id}-caption`,
          caption: true,
          text:
            tableTexts.get(translationKey(table.caption.quote)) ||
            table.caption.quote,
        },
      ]),
    ],
    pageNumber,
    pageBlocks.page === pageNumber ? pageBlocks.gutter : undefined,
    pageBlocks.footnotes,
  );
  const textRoles = paperTextRoles(
    paragraphs.length ? paragraphs : translations,
    panel.title,
    pageBlocks.footnotes,
  );
  const selectedTables = selection
    ? tables.filter((table) =>
        selection.rects.some((rect) => tableContains(table, rect)),
      )
    : [];
  const selectedParagraphs = selection
    ? paragraphs.filter((paragraph) =>
        paragraph.rects.some((line) =>
          selection.rects.some((rect) => {
            const xOverlap =
              Math.min(line.x + line.w, rect.x + rect.w) -
              Math.max(line.x, rect.x);
            const yOverlap =
              Math.min(line.y + line.h, rect.y + rect.h) -
              Math.max(line.y, rect.y);
            return (
              xOverlap > Math.min(line.w, rect.w) * 0.45 &&
              yOverlap > Math.min(line.h, rect.h) * 0.55
            );
          }),
        ),
      )
    : [];
  const translatedPages = [
    ...new Set((state.data?.translations || []).map((t) => t.page)),
  ].sort((a, b) => a - b);
  const selectionTouchesFigure = selection ? touchesFigure(selection) : false;
  const figureOnlySelection =
    selectionTouchesFigure &&
    !selectedTables.length &&
    !selectedParagraphs.length;
  const openTab = (tab: string) => {
    setActiveTab(tab);
    setNarrowPane(tab);
    setSideVisible(true);
  };
  const changeSize = (delta: number) =>
    setTranslationSize((size) => {
      const next = Math.max(16, Math.min(24, size + delta));
      localStorage.setItem("scholarpilot.translationSize", String(next));
      return next;
    });
  const writeScroll = (
    pane: HTMLDivElement,
    top: number,
    left = pane.scrollLeft,
  ) => {
    pane.scrollTo({ top, left, behavior: "instant" });
    // Record the browser's clamped offset so the other pane cannot echo it.
    scrollWrites.current.set(pane, pane.scrollTop);
  };
  const revealSource = (rect: PaperRect) => {
    const pane = viewportRef.current;
    const sheet = sheetRef.current;
    if (!pane?.clientHeight || !sheet?.offsetHeight) return false;
    const pageBox = sheet.getBoundingClientRect();
    const paneBox = pane.getBoundingClientRect();
    const left = pageBox.left - paneBox.left + rect.x * pageBox.width;
    const right = left + rect.w * pageBox.width;
    const needsHorizontalScroll = left < 0 || right > pane.clientWidth;
    writeScroll(
      pane,
      pane.scrollTop +
        pageBox.top -
        paneBox.top +
        rect.y * pageBox.height -
        readingLine(pane),
      needsHorizontalScroll ? pane.scrollLeft + left - 24 : pane.scrollLeft,
    );
    return true;
  };
  const locate = (
    item: { page: number; rects: PaperRect[] },
    rect: PaperRect | undefined = item.rects[0],
  ) => {
    setPageNumber(item.page);
    setLocated(item);
    setNarrowPane("original");
    scrollTarget.current = null;
    if (rect && !(item.page === pageNumber && !loading && revealSource(rect))) {
      scrollTarget.current = { page: item.page, rect };
    }
  };
  const locateTranslation = (
    translation: ReaderTranslation,
    article: HTMLElement,
    pointerY: number,
  ) => {
    const text = article.querySelector(".markdown")?.getBoundingClientRect();
    if (!text || !translation.rects.length) return;
    let fraction = positionWithin(text, pointerY);
    const columns = sourceColumns(translation.rects, pageBlocks.gutter);
    let lines = columns[0];
    if (columns.length === 2) {
      const split = lines.length / translation.rects.length;
      if (fraction >= split) {
        lines = columns[1];
        fraction = (fraction - split) / (1 - split);
      } else fraction /= split;
    }
    const bounds = sourceBounds(lines)!;
    const originalY = bounds.top + fraction * (bounds.bottom - bounds.top);
    const rect = lines.reduce((closest, current) =>
      Math.abs(current.y - originalY) < Math.abs(closest.y - originalY)
        ? current
        : closest,
    );
    locate(translation, rect);
  };
  const syncScroll = (from: "source" | "translation") => {
    const pdf = viewportRef.current;
    const notes = noteContentRef.current;
    const sheet = sheetRef.current;
    if (
      !wide ||
      !sideVisible ||
      loading ||
      activeTab !== "translations" ||
      !pdf?.clientHeight ||
      !notes?.clientHeight ||
      !sheet ||
      !translations.length
    )
      return;
    const origin = from === "source" ? pdf : notes;
    const destination = from === "source" ? notes : pdf;
    if (
      Math.abs(origin.scrollTop - (scrollWrites.current.get(origin) ?? -2)) < 1
    )
      return;
    scrollWrites.current.delete(origin);
    if (origin.scrollTop <= 1) {
      writeScroll(destination, 0);
      return;
    }
    const sheetBox = sheet.getBoundingClientRect();
    const pdfTop =
      sheetBox.top - pdf.getBoundingClientRect().top + pdf.scrollTop;
    const notesTop = notes.getBoundingClientRect().top - notes.scrollTop;
    const articles = notes.querySelectorAll<HTMLElement>(
      ".translation-passage",
    );
    const anchors: ReadingAnchor[] = translations.flatMap(
      (translation, index) => {
        const article = articles[index]?.getBoundingClientRect();
        if (!translation.rects.length || !article) return [];
        const step = article.height / translation.rects.length;
        let top = article.top - notesTop;
        return sourceColumns(translation.rects, pageBlocks.gutter).map(
          (lines) => {
            const bounds = sourceBounds(lines)!;
            const bottom = top + step * lines.length;
            const anchor = {
              source: {
                top: pdfTop + bounds.top * sheetBox.height,
                bottom: pdfTop + bounds.bottom * sheetBox.height,
              },
              translation: { top, bottom },
              left: bounds.left,
              right: bounds.right,
            };
            top = bottom;
            return anchor;
          },
        );
      },
    );
    const target = correspondingPosition(
      anchors,
      from,
      origin.scrollTop + readingLine(origin),
      destination.scrollTop + readingLine(destination),
      from === "source" ? sourceX.current : undefined,
    );
    if (target !== undefined)
      writeScroll(destination, target - readingLine(destination));
  };
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new ResizeObserver((entries) =>
      setWide(entries[0].contentRect.width >= 820),
    );
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (!dragRef.current || !splitRef.current) return;
      const bounds = splitRef.current.getBoundingClientRect();
      setSplit(
        Math.max(
          38,
          Math.min(68, ((event.clientX - bounds.left) / bounds.width) * 100),
        ),
      );
    };
    const end = () => {
      if (!dragRef.current) return;
      dragRef.current = false;
      window.document.body.style.removeProperty("cursor");
      window.document.body.style.removeProperty("user-select");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    return () => {
      end();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
  }, []);
  useEffect(() => {
    if (viewportRef.current) writeScroll(viewportRef.current, 0, 0);
    if (noteContentRef.current) writeScroll(noteContentRef.current, 0);
    setOpenSources([]);
    if (scrollTarget.current?.page !== pageNumber) scrollTarget.current = null;
    setLocated((current) => (current?.page === pageNumber ? current : null));
  }, [pageNumber]);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [sheetSize, setSheetSize] = useState({ width: 460, height: 650 });
  useEffect(() => {
    if (!viewportRef.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) {
        setWidth(Math.max(180, entry.contentRect.width - 48));
      }
    });
    observer.observe(viewportRef.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let task: ReturnType<typeof getDocument> | undefined;
    let gone = false;
    setLoading(true);
    setDocument(null);
    setPaperBodyFont(undefined);
    setError(null);
    void gateway
      .read<Blob>(documentPath, controller.signal, true)
      .then((blob) => blob.arrayBuffer())
      .then((buffer) => {
        if (gone) return;
        task = getDocument({ data: new Uint8Array(buffer) });
        return task.promise;
      })
      .then(async (pdf) => {
        if (!pdf || gone) return;
        if (citationPage !== undefined && citationPage > pdf.numPages) {
          onCitationError?.("invalid-page");
          return;
        }
        const font = await readPaperBodyFont(pdf);
        if (gone) return;
        setPaperBodyFont(font);
        setDocument(pdf);
      })
      .catch((error) => {
        if (!gone) {
          if (onCitationError) onCitationError("unavailable");
          else {
            setError(error);
            setLoading(false);
          }
        }
      });
    return () => {
      gone = true;
      controller.abort();
      void task?.destroy();
    };
  }, [documentPath, citationPage, onCitationError]);
  useEffect(() => {
    if (document) setPageNumber(Math.max(1, Math.min(panel.page || 1, document.numPages)));
  }, [document, panel]);
  useEffect(() => {
    if (!document || !canvasRef.current || !textRef.current) return;
    let gone = false;
    let renderTask:
      | ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]>
      | undefined;
    let textLayer: TextLayer | undefined;
    setLoading(true);
    setSelection(null);
    setError(null);
    void document
      .getPage(pageNumber)
      .then(async (page) => {
        if (gone || !canvasRef.current || !textRef.current) return;
        const initial = page.getViewport({ scale: 1 });
        const scale = (width / initial.width) * zoom;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("浏览器无法绘制 PDF。");
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        setSheetSize({ width: viewport.width, height: viewport.height });
        textRef.current.replaceChildren();
        textRef.current.style.setProperty("--scale-factor", String(scale));
        textRef.current.style.setProperty(
          "--total-scale-factor",
          String(scale),
        );
        renderTask = page.render({
          canvas,
          canvasContext: context,
          viewport,
          transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
        });
        const [{ text, spans }] = await Promise.all([
          paperTextSpans(page),
          renderTask.promise,
        ]);
        if (gone) return;
        const geometry = spans.some(
          ({ text, y }) =>
            isPaperTableCaption(text) ||
            isPaperFigureCaption(text) ||
            (y > 0.75 && /^[*†‡1-9]$/.test(text.trim())),
        )
          ? await paperPageGeometry(page).catch(() => ({
              rules: [],
              graphics: [],
            }))
          : { rules: [], graphics: [] };
        if (gone) return;
        const layout = extractPaperTables(
          spans,
          pageNumber,
          geometry.rules,
          (rect) => {
            const padding = rect.h * 0.12;
            const x = Math.max(
              0,
              Math.floor((rect.x - padding) * canvas.width),
            );
            const y = Math.max(
              0,
              Math.floor((rect.y - padding) * canvas.height),
            );
            const w = Math.min(
              canvas.width - x,
              Math.ceil((rect.w + 2 * padding) * canvas.width),
            );
            const h = Math.min(
              canvas.height - y,
              Math.ceil((rect.h + 2 * padding) * canvas.height),
            );
            if (w < 1 || h < 1) return;
            const symbol = canvas.ownerDocument.createElement("canvas");
            symbol.width = w;
            symbol.height = h;
            const context = symbol.getContext("2d");
            if (!context) return;
            context.drawImage(canvas, x, y, w, h, 0, 0, w, h);
            return symbol.toDataURL();
          },
        );
        const { paragraphs, gutter, footnotes, figureRegions } =
          layoutPaperText(layout.prose, pageNumber, geometry);
        setPageBlocks({
          page: pageNumber,
          tables: layout.tables,
          paragraphs,
          gutter,
          footnotes,
          figureRegions,
          fonts: paperBlockFonts(spans, [
            ...paragraphs,
            ...layout.tables.flatMap((table) => [table, table.caption]),
          ]),
          bodyFont: dominantPaperFont(layout.prose),
          blocks: [
            ...layout.tables.flatMap(tableTranslationBlocks),
            ...paragraphs,
          ],
        });
        textLayer = new TextLayer({
          textContentSource: text,
          container: textRef.current,
          viewport,
        });
        await textLayer.render();
        if (!gone) setLoading(false);
      })
      .catch((error) => {
        if (
          !gone &&
          !(
            error instanceof Error &&
            error.name === "RenderingCancelledException"
          )
        ) {
          if (onCitationError && pageNumber === citationPage) {
            onCitationError("unavailable");
            return;
          }
          setError(error);
          setLoading(false);
        }
      });
    return () => {
      gone = true;
      renderTask?.cancel();
      textLayer?.cancel();
    };
  }, [document, pageNumber, width, zoom, citationPage, onCitationError]);
  useEffect(() => {
    const target = scrollTarget.current;
    if (
      !loading &&
      pageBlocks.page === pageNumber &&
      target?.page === pageNumber &&
      revealSource(target.rect)
    ) {
      scrollTarget.current = null;
    }
  }, [loading, pageNumber, pageBlocks.page, sheetSize, narrowPane]);
  useEffect(() => {
    if (!document || !libraryBase || loading) return;
    const timeout = setTimeout(() => {
      void gateway
        .mutate("library.mutate", {
          action: "set_progress",
          paper_id: panel.paperId,
          version_id: panel.versionId,
          page: pageNumber,
          ratio: pageNumber / document.numPages,
        })
        .catch((error) =>
          app.showNotice(
            `阅读进度未保存：${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }, 600);
    return () => clearTimeout(timeout);
  }, [document, libraryBase, pageNumber, loading]);
  const mutate = (action: string, payload: Record<string, unknown>) =>
    libraryBase
      ? gateway.mutate(
          "library.mutate",
          {
            action,
            paper_id: panel.paperId,
            version_id: panel.versionId,
            ...(panel.projectPath ? { project_path: panel.projectPath } : {}),
            ...payload,
          },
          150000,
        )
      : gateway.mutate(
          `paper.${({ annotation_create: "annotation.create", annotation_update: "annotation.update", annotation_delete: "annotation.delete", translation_delete: "translation.delete", discussion_delete: "discussion.delete" } as Record<string, string>)[action] || action}`,
          { key: panel.sessionKey, paper_path: panel.path, ...payload },
          150000,
        );
  const clearSelection = () => {
    const native = window.getSelection();
    if (native?.anchorNode && sheetRef.current?.contains(native.anchorNode))
      native.removeAllRanges();
    setSelection(null);
  };
  const captureSelection = () => {
    const selected = window.getSelection();
    const sheet = sheetRef.current;
    if (
      !selected?.rangeCount ||
      !sheet ||
      !selected.toString().trim() ||
      !sheet.contains(selected.anchorNode) ||
      !sheet.contains(selected.focusNode)
    )
      return false;
    const bounds = sheet.getBoundingClientRect();
    const rects = normalizeRects(
      selected.getRangeAt(0).getClientRects(),
      bounds,
    );
    if (!rects.length) return false;
    setToolbarBelow(
      bounds.top +
        rects[0].y * bounds.height -
        (viewportRef.current?.getBoundingClientRect().top ?? 0) <
        52,
    );
    setSelection({
      page: pageNumber,
      rects,
      quote: selected.toString().trim(),
      prefix: "",
      suffix: "",
      kind: "text",
    });
    return true;
  };
  const newNote = (
    source: PaperSelection,
    style: PaperAnnotationStyle,
  ): PaperNoteDraft => ({
    ...source,
    note: "",
    style,
    color: style === "underline" ? "blue" : "yellow",
  });
  const editNote = (annotation: PaperAnnotation) => {
    setNoteDraft({
      ...annotation,
      kind: "text",
      style: annotation.style || "highlight",
    });
    openTab("annotations");
  };
  const selectOrEdit = (event: MouseEvent<HTMLDivElement>) => {
    if (
      (event.target as HTMLElement).closest(".selection-toolbar") ||
      event.button !== 0
    )
      return;
    if (captureSelection()) return;
    setSelection(null);
    const bounds = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    const annotation = state.data?.annotations.find(
      (item) =>
        item.page === pageNumber &&
        item.rects.some(
          (rect) =>
            x >= rect.x &&
            x <= rect.x + rect.w &&
            y >= rect.y &&
            y <= rect.y + rect.h,
        ),
    );
    if (annotation) editNote(annotation);
  };
  const saveNote = (draft: PaperNoteDraft, inline: boolean) =>
    void action.run(
      async () => {
        const fields = {
          note: draft.note,
          color: draft.color,
          style: draft.style,
        };
        if (draft.id) {
          await mutate("annotation_update", {
            annotation_id: draft.id,
            ...fields,
          });
        } else {
          await mutate("annotation_create", {
            ...annotationPayload(draft, draft.note),
            ...fields,
            quote: draft.quote.slice(0, 4000),
            rects: draft.rects.slice(0, 200),
          });
        }
        if (inline) setNoteDraft(null);
        else clearSelection();
        await state.refetch();
      },
      inline
        ? "批注已保存"
        : draft.style === "underline"
          ? "划线已保存"
          : "高亮已保存",
    );
  const locateDiscussion = (
    item: { page: number; rects: PaperRect[] },
    versionId?: string,
  ) => {
    if (libraryBase && versionId && versionId !== panel.versionId) {
      useApp.setState({
        panel: {
          ...panel,
          versionId,
          ...item,
          documentUrl: undefined,
          readerTab: "discussions",
        },
      });
    } else {
      locate(item);
    }
  };
  const sendQuestion = async () => {
    const text = question.trim();
    if (!text || pendingQuestion || !document || !ready || !statePath) return;
    const excerpt = questionExcerpt;
    setPendingQuestion({ question: text, excerpt });
    setQuestion("");
    setQuestionExcerpt(undefined);
    setQuestionError("");
    try {
      if (questionIndex.current?.document !== document) {
        questionIndex.current = {
          document,
          promise: indexPaperQuestions(document),
        };
      }
      const index = await questionIndex.current.promise;
      const blocks = questionPassages(
        index.length ? index : paragraphs,
        text,
        excerpt?.page ?? pageNumber,
        excerpt,
      );
      if (!blocks.length)
        throw new Error(
          "这篇 PDF 没有可读取的文本。可以打开有文本层的版本后再试。",
        );
      const result = (await mutate("ask", {
        access_mode: composer.accessMode,
        ...composer.modelOptions,
        ...(composer.preset ? { model_preset: composer.preset.name } : {}),
        question: text,
        selection: blocks[0],
        selection_attached: !!excerpt,
        blocks,
        thread: "paper",
      })) as { discussion?: PaperDiscussion };
      if (!result.discussion) throw new Error("未收到论文回答，请重试。");
      const record = {
        ...result.discussion,
        ...(panel.versionId ? { version_id: panel.versionId } : {}),
      };
      queryClient.setQueryData<{ discussions: PaperDiscussion[] }>(
        cacheKey(discussionPath || statePath),
        (old) => ({
          ...old,
          discussions: [
            ...(old?.discussions ?? []).filter((turn) => turn.id !== record.id),
            record,
          ],
        }),
      );
      if (panel.paperId) {
        const prefix = `/api/library/papers/${segment(panel.paperId)}/versions/`;
        void queryClient.invalidateQueries({
          predicate: ({ queryKey }) =>
            typeof queryKey[1] === "string" &&
            queryKey[1].startsWith(prefix) &&
            queryKey[1].endsWith("/discussions?thread=paper") &&
            queryKey[1] !== discussionPath,
          refetchType: "none",
        });
      }
    } catch (error) {
      setQuestionError(error instanceof Error ? error.message : String(error));
      setQuestion((draft) => draft || text);
      setQuestionExcerpt((current) => current ?? excerpt);
    } finally {
      setPendingQuestion(null);
    }
  };
  const sendTranslationBlocks = async (
    blocks: PaperSelection[],
    force = false,
  ) => {
    const unique = [
      ...new Map(
        blocks
          .flatMap((block) => translationRequests(block))
          .map((block) => [translationKey(block.quote), block]),
      ).values(),
    ];
    let failed = 0;
    try {
      for (let offset = 0; offset < unique.length; offset += 16) {
        const result = (await mutate("translate_blocks", {
          blocks: unique.slice(offset, offset + 16),
          target_language: "zh-CN",
          ...(force ? { force: true } : {}),
        })) as { failed?: number };
        failed += result.failed ?? 0;
      }
      if (failed) throw new Error(`已保存成功的译文，还有 ${failed} 段待翻译。请重试或切换接口。`);
    } finally {
      await state.refetch();
    }
  };
  const missingTableBlocks = (table: PaperTable) =>
    tableTranslationBlocks(table).filter(
      ({ quote }) => !tableTexts.has(translationKey(quote)),
    );
  const translateTable = (table: PaperTable) =>
    void action.run(() =>
      sendTranslationBlocks(missingTableBlocks(table), true),
    );
  const translate = () =>
    void action.run(
      async () => {
        if (!selection || figureOnlySelection) return;
        if (selectedTables.length) {
          await sendTranslationBlocks(
            selectedTables.flatMap(missingTableBlocks),
            true,
          );
        } else if (selectionTouchesFigure || selectedParagraphs.length > 1) {
          await sendTranslationBlocks(selectedParagraphs);
          setRecentExcerpt(undefined);
        } else {
          await sendTranslationBlocks([selection]);
          setRecentExcerpt(selection);
        }
        setPageNumber(selection.page);
        openTab("translations");
        setSelection(null);
      },
      selectedTables.length
        ? "表格译文已保存"
        : selectionTouchesFigure || selectedParagraphs.length > 1
          ? "段落译文已保存"
          : "选段翻译已保存",
    );
  const translatePage = () =>
    void action.run(async () => {
      if (pageBlocks.page !== pageNumber || !pageBlocks.blocks.length) return;
      openTab("translations");
      await sendTranslationBlocks(pageBlocks.blocks);
    }, "本页翻译已保存");
  const download = () =>
    void action.run(async () => {
      const blob = await gateway.read<Blob>(documentPath, undefined, true);
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement("a");
      anchor.href = url;
      anchor.download = /\.pdf$/i.test(panel.title)
        ? panel.title
        : `${panel.title}.pdf`;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  return (
    <div
      ref={rootRef}
      className={`paper-reader ${wide ? "reader-wide" : "reader-narrow"} ${sideVisible && statePath ? "with-reader-side" : ""} pane-${narrowPane}`}
      style={
        {
          "--translation-size": `${translationSize}px`,
          "--reader-split": `${split}%`,
        } as CSSProperties
      }
    >
      <div className="reader-toolbar glass-chrome">
        <div className="reader-pagination">
          <IconButton
            icon={ChevronLeft}
            label="上一页"
            disabled={pageNumber <= 1 || !document}
            onClick={() => setPageNumber((n) => n - 1)}
          />
          <label>
            <input
              aria-label="PDF 页码"
              disabled={!document}
              type="number"
              min={1}
              max={document?.numPages || 1}
              value={pageNumber}
              onChange={(event) => {
                const n = Number(event.target.value);
                if (document && n >= 1 && n <= document.numPages)
                  setPageNumber(n);
              }}
            />
            <span>/ {document?.numPages || "—"}</span>
          </label>
          <IconButton
            icon={ChevronRight}
            label="下一页"
            disabled={!document || pageNumber >= document.numPages}
            onClick={() => setPageNumber((n) => n + 1)}
          />
        </div>
        <div className="reader-zoom">
          <IconButton
            icon={Minus}
            label="缩小 PDF"
            disabled={zoom <= 0.5}
            onClick={() => setZoom((n) => Math.max(0.5, n - 0.2))}
          />
          <button title="恢复适合宽度" onClick={() => setZoom(1)}>
            {zoom === 1 ? "适合宽度" : `${Math.round(zoom * 100)}%`}
          </button>
          <IconButton
            icon={Plus}
            label="放大 PDF"
            disabled={zoom >= 2.5}
            onClick={() => setZoom((n) => Math.min(2.5, n + 0.2))}
          />
        </div>
        <div className="reader-view-actions">
          {statePath &&
            (wide ? (
              <button
                className={`reader-view-button ${sideVisible ? "active" : ""}`}
                aria-pressed={sideVisible}
                onClick={() => setSideVisible((v) => !v)}
              >
                <Columns2 size={18} />
                双语对照
              </button>
            ) : (
              <button
                className="reader-view-button"
                onClick={() => {
                  setSideVisible(true);
                  useApp.setState({ panelFull: true });
                }}
              >
                <Maximize2 size={18} />
                展开对照
              </button>
            ))}
          <IconButton
            icon={Download}
            label="下载 PDF 原文"
            onClick={download}
            disabled={!document}
          />
        </div>
      </div>
      {!wide && statePath && (
        <nav className="reader-pane-tabs" aria-label="阅读视图">
          {[
            ["original", "原文"],
            ["translations", "译文"],
            ["annotations", "批注"],
            ["discussions", "对话"],
          ].map(([key, label]) => (
            <button
              key={key}
              aria-pressed={narrowPane === key}
              onClick={() => {
                setNarrowPane(key);
                if (key !== "original") openTab(key);
              }}
            >
              {label}
            </button>
          ))}
        </nav>
      )}
      {!!error && <ErrorState error={error} />}
      <div className="reader-workspace" ref={splitRef}>
        <section className="reader-original" aria-label="论文原文">
          <div className="reader-column-label">
            <span>
              <BookOpen size={17} />
              原文
            </span>
            <span>PDF · 第 {pageNumber} 页</span>
          </div>
          <div
            className="reader-document"
            ref={viewportRef}
            onScroll={() => syncScroll("source")}
            onWheel={(event) => {
              const bounds = sheetRef.current?.getBoundingClientRect();
              const x = bounds?.width
                ? (event.clientX - bounds.left) / bounds.width
                : -1;
              sourceX.current = x >= 0 && x <= 1 ? x : undefined;
            }}
            onPointerDown={() => {
              sourceX.current = undefined;
            }}
            onPointerLeave={() => {
              sourceX.current = undefined;
            }}
          >
            {loading && (
              <div className="pdf-loading">
                <Loading label="正在渲染原文" />
              </div>
            )}
            <div
              className="pdf-sheet"
              ref={sheetRef}
              style={{ width: sheetSize.width, height: sheetSize.height }}
              onMouseUp={selectOrEdit}
              onTouchEnd={captureSelection}
            >
              <canvas ref={canvasRef} />
              <div ref={textRef} className="textLayer" />
              <div className="annotation-layer">
                {[
                  ...(state.data?.annotations || []),
                  ...(personal.data?.annotations || []),
                ]
                  .filter((annotation) => annotation.page === pageNumber)
                  .flatMap((annotation) =>
                    annotation.rects.map((rect, index) => (
                      <span
                        className={`annotation-highlight ${annotation.color}`}
                        data-style={annotation.style || "highlight"}
                        title={`${annotation.note || annotation.quote}${personal.data?.annotations.includes(annotation) ? " · 个人批注" : ""}`}
                        key={`${annotation.id}-${index}`}
                        style={{
                          left: `${rect.x * 100}%`,
                          top: `${rect.y * 100}%`,
                          width: `${rect.w * 100}%`,
                          height: `${rect.h * 100}%`,
                        }}
                      />
                    )),
                  )}
                {located?.page === pageNumber &&
                  located.rects.map((rect, index) => (
                    <span
                      className="target-highlight"
                      key={`located-${index}`}
                      style={{
                        left: `${rect.x * 100}%`,
                        top: `${rect.y * 100}%`,
                        width: `${rect.w * 100}%`,
                        height: `${rect.h * 100}%`,
                      }}
                    />
                  ))}
                {panel.page === pageNumber &&
                  panel.rects?.map((rect, index) => (
                    <span
                      className="target-highlight"
                      key={index}
                      style={{
                        left: `${rect.x * 100}%`,
                        top: `${rect.y * 100}%`,
                        width: `${rect.w * 100}%`,
                        height: `${rect.h * 100}%`,
                      }}
                    />
                  ))}
              </div>
              {selection && selection.page === pageNumber && (
                <div
                  className="selection-toolbar glass"
                  role="toolbar"
                  aria-label="划词工具"
                  onMouseDown={(event) => event.preventDefault()}
                  style={{
                    left: Math.max(
                      8,
                      Math.min(
                        selection.rects[0].x * sheetSize.width,
                        sheetSize.width - 238,
                      ),
                    ),
                    top: Math.max(
                      4,
                      (selection.rects[0].y +
                        (toolbarBelow ? selection.rects[0].h : 0)) *
                        sheetSize.height +
                        (toolbarBelow ? 8 : -46),
                    ),
                  }}
                >
                  <IconButton
                    icon={Highlighter}
                    label="高亮"
                    disabled={action.busy || !statePath || !ready}
                    onClick={() =>
                      saveNote(newNote(selection, "highlight"), false)
                    }
                  />
                  <IconButton
                    icon={Underline}
                    label="划线"
                    disabled={action.busy || !statePath || !ready}
                    onClick={() =>
                      saveNote(newNote(selection, "underline"), false)
                    }
                  />
                  <IconButton
                    icon={PencilLine}
                    label="添加批注"
                    disabled={!statePath || !ready}
                    onClick={() => {
                      setNoteDraft(newNote(selection, "note"));
                      clearSelection();
                      openTab("annotations");
                    }}
                  />
                  <span className="selection-toolbar-divider" aria-hidden />
                  <IconButton
                    icon={Languages}
                    label={
                      figureOnlySelection
                        ? "图内文字保留原文"
                        : selectedTables.length
                          ? "翻译表格"
                          : selectionTouchesFigure ||
                              selectedParagraphs.length > 1
                            ? "翻译 " + selectedParagraphs.length + " 段"
                            : "翻译"
                    }
                    disabled={action.busy || !statePath || figureOnlySelection}
                    onClick={translate}
                  />
                  <IconButton
                    icon={MessageSquarePlus}
                    label="问这段"
                    disabled={!statePath}
                    onClick={() => {
                      setQuestionExcerpt(selection);
                      clearSelection();
                      openTab("discussions");
                    }}
                  />
                  <IconButton
                    icon={Quote}
                    label="引用"
                    disabled={!app.activeKey || action.busy || !state.data}
                    onClick={() =>
                      void action.run(
                        () =>
                          gateway.mutate("evidence.mutate", {
                            key: app.activeKey,
                            action: "add",
                            item: {
                              kind: "paper",
                              paper_path: state.data!.paper.path,
                              page: selection.page,
                              rects: selection.rects,
                              quote: selection.quote,
                              title: panel.title,
                            },
                          }),
                        "已加入当前对话的证据托盘",
                      )
                    }
                  />
                  <IconButton
                    icon={X}
                    label="取消选区"
                    onClick={clearSelection}
                  />
                </div>
              )}
            </div>
          </div>
        </section>
        {statePath && (
          <>
            <div
              className="reader-divider"
              role="separator"
              aria-label="调整原文与译文宽度"
              aria-orientation="vertical"
              aria-valuemin={38}
              aria-valuemax={68}
              aria-valuenow={Math.round(split)}
              tabIndex={0}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                dragRef.current = true;
                window.document.body.style.cursor = "col-resize";
                window.document.body.style.userSelect = "none";
              }}
              onKeyDown={(event) => {
                if (["ArrowLeft", "ArrowRight"].includes(event.key)) {
                  event.preventDefault();
                  setSplit((n) =>
                    Math.max(
                      38,
                      Math.min(68, n + (event.key === "ArrowLeft" ? -2 : 2)),
                    ),
                  );
                }
              }}
            />
            <aside className="reader-notes" aria-label="论文阅读助手">
              <div
                className="reader-side-tabs"
                role="tablist"
                aria-label="阅读助手"
              >
                {[
                  ["translations", "译文"],
                  ["annotations", "批注"],
                  ["discussions", "对话"],
                ].map(([key, label]) => (
                  <button
                    key={key}
                    role="tab"
                    id={`reader-tab-${key}`}
                    aria-controls="reader-side-content"
                    aria-selected={activeTab === key}
                    onClick={() => openTab(key)}
                  >
                    {label}
                    {key === "translations" &&
                      !!state.data?.translations.length && (
                        <span>{state.data.translations.length}</span>
                      )}
                  </button>
                ))}
              </div>
              {activeTab === "translations" && (
                <div className="reader-side-tools">
                  <label className="reader-page-select">
                    <span>第</span>
                    <select
                      aria-label="阅读助手页码"
                      value={pageNumber}
                      onChange={(event) =>
                        setPageNumber(Number(event.target.value))
                      }
                    >
                      {Array.from(
                        { length: document?.numPages || 1 },
                        (_, i) => (
                          <option key={i + 1} value={i + 1}>
                            {i + 1}
                            {translatedPages.includes(i + 1) ? " · 已译" : ""}
                          </option>
                        ),
                      )}
                    </select>
                    <span>页</span>
                  </label>
                  <div className="reader-side-actions">
                    <PaperTranslationSettings presets={settings.data?.model_presets ?? []} disabled={action.busy} />
                    {activeTab === "translations" && (
                      <Button
                        className="reader-translate-page"
                        variant="ghost"
                        disabled={
                          !document ||
                          loading ||
                          pageBlocks.page !== pageNumber ||
                          !pageBlocks.blocks.length
                        }
                        busy={action.busy}
                        onClick={translatePage}
                      >
                        <Languages size={17} />
                        翻译本页
                      </Button>
                    )}
                    <div className="reader-type-tools">
                      <button
                        aria-label="缩小译文字号"
                        disabled={translationSize <= 16}
                        onClick={() => changeSize(-1)}
                      >
                        <Type size={15} />−
                      </button>
                      <span>{translationSize}</span>
                      <button
                        aria-label="放大译文字号"
                        disabled={translationSize >= 24}
                        onClick={() => changeSize(1)}
                      >
                        <Type size={19} />+
                      </button>
                    </div>
                  </div>
                </div>
              )}
              {activeTab !== "discussions" && state.error && (
                <ErrorState error={state.error} />
              )}
              <div
                className={`reader-note-content ${activeTab === "translations" ? "translation-reading" : activeTab === "discussions" ? "reader-chat-content" : ""}`}
                ref={noteContentRef}
                onScroll={() => syncScroll("translation")}
                id="reader-side-content"
                role="tabpanel"
                aria-labelledby={`reader-tab-${activeTab}`}
              >
                {activeTab === "translations" && (
                  <>
                    {translations.map((translation) => {
                      const sourceOpen = openSources.includes(translation.id);
                      const hasExcerpt =
                        !translation.table &&
                        (!translation.caption ||
                          translation.text !== translation.quote);
                      const role = translation.table
                        ? "table"
                        : translation.caption
                          ? "caption"
                          : (!translation.excerpt &&
                              textRoles.get(translation.rects)) ||
                            "body";
                      const headingLevel =
                        role === "title"
                          ? 1
                          : role === "subsection"
                            ? 3
                            : role === "abstract-heading" || role === "section"
                              ? 2
                              : undefined;
                      const fontRatio = paperFontRatio(
                        pageBlocks.fonts.get(translation.rects),
                        paperBodyFont ?? pageBlocks.bodyFont,
                      );
                      return (
                        <article
                          className={`translation-passage${located?.rects === translation.rects ? " is-located" : ""}`}
                          data-paper-role={role}
                          style={
                            fontRatio
                              ? ({
                                  "--source-reading-size": `calc(var(--translation-size) * ${fontRatio})`,
                                } as CSSProperties)
                              : undefined
                          }
                          lang="zh-CN"
                          aria-label={
                            translation.excerpt ? "选段译文" : undefined
                          }
                          key={translation.id}
                          onMouseUp={(event) => {
                            const target = event.target;
                            if (
                              event.button !== 0 ||
                              !(target instanceof Element) ||
                              !event.currentTarget.contains(target) ||
                              target.closest(
                                "a, button, summary, input, select, textarea",
                              )
                            )
                              return;
                            locateTranslation(
                              translation,
                              event.currentTarget,
                              event.clientY,
                            );
                          }}
                        >
                          <div className="translation-passage-menu">
                            <Dropdown
                              label="段落操作"
                              trigger={
                                <IconButton
                                  icon={MoreHorizontal}
                                  label="段落操作"
                                />
                              }
                              items={[
                                {
                                  label: "定位原文",
                                  icon: LocateFixed,
                                  onSelect: () => locate(translation),
                                },
                                ...(hasExcerpt
                                  ? [
                                      {
                                        label: sourceOpen
                                          ? "收起英文原文"
                                          : "查看英文原文",
                                        icon: BookOpen,
                                        onSelect: () =>
                                          setOpenSources((current) =>
                                            sourceOpen
                                              ? current.filter(
                                                  (id) => id !== translation.id,
                                                )
                                              : [...current, translation.id],
                                          ),
                                      },
                                    ]
                                  : []),
                              ]}
                            />
                          </div>
                          {translation.table ? (
                            <>
                              {missingTableBlocks(translation.table).length >
                                0 && (
                                <button
                                  className="translation-table-action"
                                  disabled={action.busy}
                                  onClick={() =>
                                    translateTable(translation.table!)
                                  }
                                >
                                  <Languages size={15} /> 翻译表格
                                </button>
                              )}
                              <PaperTableView
                                table={translation.table}
                                values={tableTexts}
                                locatedRects={located?.rects}
                                onLocate={locate}
                              />
                            </>
                          ) : (
                            <>
                              <Markdown
                                text={translation.text}
                                sessionKey={panel.sessionKey}
                                headingLevel={headingLevel}
                              />
                              {hasExcerpt && sourceOpen && (
                                <div className="translation-source">
                                  <p lang="en">{translation.quote}</p>
                                </div>
                              )}
                            </>
                          )}
                        </article>
                      );
                    })}
                    {!translations.length && !arranged.history.length && (
                      <div className="reader-empty">
                        <Languages size={30} strokeWidth={1.3} />
                        <h3>本页还没有译文</h3>
                        <p>
                          点击“翻译本页”，或选中原文中的一段进行翻译。译文会与当前页一起保存。
                        </p>
                        {!!translatedPages.length && (
                          <label>
                            跳转到已译页
                            <select
                              aria-label="跳转到已译页"
                              value=""
                              onChange={(event) =>
                                setPageNumber(Number(event.target.value))
                              }
                            >
                              <option value="" disabled>
                                选择页码
                              </option>
                              {translatedPages.map((page) => (
                                <option key={page} value={page}>
                                  第 {page} 页
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                      </div>
                    )}
                    {arranged.history.length > 0 && (
                      <div className="reader-translation-history">
                        {arranged.missing > 0 && (
                          <p>点击「翻译本页」，可按原文段落更新译文。</p>
                        )}
                        <details>
                          <summary>
                            历史译文与选段（{arranged.history.length}）
                          </summary>
                          {arranged.history.map((item) => (
                            <article
                              key={item.id}
                              className="reader-history-passage"
                            >
                              <button
                                className="text-link"
                                onClick={() => locate(item)}
                              >
                                定位原文
                              </button>
                              <Markdown
                                text={item.text}
                                sessionKey={panel.sessionKey}
                              />
                              <details className="translation-source">
                                <summary>查看英文原文</summary>
                                <p lang="en">{item.quote}</p>
                              </details>
                            </article>
                          ))}
                        </details>
                      </div>
                    )}
                  </>
                )}
                {activeTab === "annotations" && (
                  <PaperNotes
                    annotations={[...(state.data?.annotations ?? [])].sort(
                      (a, b) =>
                        a.page - b.page ||
                        (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0),
                    )}
                    draft={noteDraft}
                    scope={
                      panel.projectPath || !libraryBase
                        ? "当前课题"
                        : "个人论文库"
                    }
                    busy={action.busy || !ready}
                    onChange={setNoteDraft}
                    onCancel={() => setNoteDraft(null)}
                    onSave={() => {
                      if (noteDraft) saveNote(noteDraft, true);
                    }}
                    onLocate={locate}
                    onEdit={editNote}
                    onDelete={(annotation) =>
                      void action.run(async () => {
                        await mutate("annotation_delete", {
                          annotation_id: annotation.id,
                        });
                        setNoteDraft((draft) =>
                          draft?.id === annotation.id ? null : draft,
                        );
                        await state.refetch();
                      }, "批注已删除")
                    }
                  />
                )}
                {activeTab === "discussions" && (
                  <PaperConversation
                    turns={readerDiscussions}
                    pending={pendingQuestion}
                    draft={question}
                    excerpt={questionExcerpt}
                    error={questionError}
                    historyError={(libraryBase ? discussions : state).error}
                    loading={(libraryBase ? discussions : state).isLoading}
                    disabled={!ready || !document || !state.data}
                    sessionKey={panel.sessionKey}
                    onDraft={setQuestion}
                    onClearExcerpt={() => setQuestionExcerpt(undefined)}
                    onSend={() => void sendQuestion()}
                    onLocate={locateDiscussion}
                    onRetry={() =>
                      void (libraryBase ? discussions : state).refetch()
                    }
                    composer={composer}
                    onSettings={() => {
                      app.setPanel(null);
                      app.setView("settings");
                    }}
                  />
                )}
              </div>
              {activeTab === "translations" && (
                <footer className="reader-side-footer">
                  <span>
                    {wide &&
                    activeTab === "translations" &&
                    translations.some((item) => item.rects.length)
                      ? "与原文同步滚动"
                      : "与原文页码同步"}
                  </span>
                </footer>
              )}
            </aside>
          </>
        )}
      </div>
    </div>
  );
}
