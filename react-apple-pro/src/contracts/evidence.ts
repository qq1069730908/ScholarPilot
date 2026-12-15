// Protocol DTO snapshot from vendor/nanobot/webui/src/lib/evidence.ts.
// No UI or runtime implementation is imported from the previous client.
import type { PaperMutate, PaperRect } from "./paper";

export type EvidenceKind = "paper" | "file" | "note";

export interface PaperEvidenceItem {
  id: string;
  kind: "paper";
  paper_path: string;
  page: number;
  rects: PaperRect[];
  quote: string;
  source_id: string;
  title: string;
  added_at: string;
}

export interface FileEvidenceItem {
  id: string;
  kind: "file";
  path: string;
  name: string;
  title: string;
  added_at: string;
}

export interface NoteEvidenceItem {
  id: string;
  kind: "note";
  text: string;
  title: string;
  added_at: string;
}

export type EvidenceItem =
  PaperEvidenceItem | FileEvidenceItem | NoteEvidenceItem;

export interface EvidenceGroup {
  id: string;
  name: string;
  items: EvidenceItem[];
  created_at: string;
  updated_at?: string;
}

export interface EvidenceState {
  tray: EvidenceItem[];
  groups: EvidenceGroup[];
}

export interface NewPaperEvidence {
  kind: "paper";
  paper_path: string;
  page: number;
  rects: PaperRect[];
  quote: string;
  source_id?: string;
  title?: string;
}

export interface NewFileEvidence {
  kind: "file";
  path: string;
  title?: string;
}

export interface NewNoteEvidence {
  kind: "note";
  text: string;
  title?: string;
}

export type NewEvidenceItem =
  NewPaperEvidence | NewFileEvidence | NewNoteEvidence;

export type EvidenceMutation = (
  action: string,
  payload: Record<string, unknown>,
) => Promise<unknown>;
