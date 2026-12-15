// Protocol DTO snapshot from vendor/nanobot/webui/src/lib/paper.ts.
// No UI or runtime implementation is imported from the previous client.
/** Shared paper-reader identities: the same locator feeds annotations,
 * message citations and the reader itself. */

export interface PaperRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type PaperAnnotationColor = "yellow" | "green" | "blue" | "red";
export type PaperAnnotationStyle = "highlight" | "underline" | "note";

export interface PaperAnnotation {
  id: string;
  kind: "annotation" | "citation";
  page: number;
  rects: PaperRect[];
  quote: string;
  prefix: string;
  suffix: string;
  note: string;
  color: PaperAnnotationColor;
  style?: PaperAnnotationStyle;
  display_quote?: string;
  created_at: string;
  updated_at: string;
}

/** A translated paragraph saved against its original page location. */
export interface PaperTranslation {
  id: string;
  page: number;
  rects: PaperRect[];
  quote: string;
  prefix: string;
  suffix: string;
  text: string;
  target_language: string;
  model: string;
  created_at: string;
  updated_at: string;
}

export interface PaperMeta {
  path: string;
  display_path: string;
  project_path: string;
  sha256: string;
  size: number;
  page_count: number | null;
}

export interface PaperDiscussion {
  id: string;
  question: string;
  answer: string;
  selection: PaperSelection;
  selection_attached?: boolean;
  version_id?: string;
  evidence: Array<{ page: number; rects: PaperRect[]; quote: string }>;
  insufficient: boolean;
  created_at: string;
}

export interface PaperState {
  paper: PaperMeta;
  annotations: PaperAnnotation[];
  citations: PaperAnnotation[];
  translations: PaperTranslation[];
  discussions: PaperDiscussion[];
  revision: number;
}

/** A request to reveal one place in a paper. `path` is the project-relative
 * path stored in the citation; the reader accepts it when it matches the open
 * paper. */
export interface PaperTarget {
  path: string;
  page?: number;
  selectionId?: string;
  /** Arbitrary locator (for evidence items that are not annotations). */
  rects?: PaperRect[];
}

export interface PaperSelection {
  page: number;
  rects: PaperRect[];
  quote: string;
  prefix: string;
  suffix: string;
  kind?: "text" | "figure";
}

export interface PaperCitation {
  path: string;
  page?: number;
  selectionId?: string;
  quote?: string;
}

export type PaperMutate = (
  action: string,
  payload: Record<string, unknown>,
) => Promise<unknown>;
