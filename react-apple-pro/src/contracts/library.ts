// Protocol DTO snapshot from vendor/nanobot/webui/src/lib/library.ts.
// No UI or runtime implementation is imported from the previous client.
import type {
  PaperAnnotation,
  PaperMutate,
  PaperRect,
  PaperState,
} from "./paper";

export type LibraryVenueType =
  "conference" | "workshop" | "journal" | "preprint" | "unknown";
export type LibraryScieStatus =
  "covered" | "not_covered" | "unverified" | "not_applicable";
export type LibraryReadingStatus = "unread" | "reading" | "read";

export interface LibraryReadingProgress {
  page: number;
  ratio: number;
  anchor?: string;
  updated_at?: string;
}

export interface LibraryDirection {
  id: string;
  name: string;
}

export interface LibraryCcf {
  category: "A" | "B" | "C" | "none" | "unknown" | string;
  version: string;
  note: string;
}

export interface LibraryJcr {
  id: string;
  year: number | null;
  subject: string;
  quartile: string;
  source: string;
  manual: boolean;
}

export interface LibraryScie {
  id: string;
  covered_from: string;
  covered_to: string;
  evidence: string;
  manual: boolean;
}

export interface LibraryPaper {
  id: string;
  withdrawn?: boolean;
  withdrawn_at?: string | null;
  title: string;
  authors: string[];
  year: number | null;
  venue: string;
  venue_type: LibraryVenueType;
  ccf: LibraryCcf;
  directions: LibraryDirection[];
  jcr: LibraryJcr[];
  scie_status: LibraryScieStatus;
  scie: LibraryScie[];
  has_pdf: boolean;
  version_count: number;
  primary_version_id: string | null;
  reading_status: LibraryReadingStatus;
  starred: boolean;
  last_read_at: string | null;
  progress: LibraryReadingProgress | null;
  created_at: string;
  updated_at: string;
  status: "classified" | "uncategorized" | string;
}

export interface LibraryVersion {
  id: string;
  label: string;
  original_name: string;
  original_path: string;
  imported_at: string;
  arxiv_id: string;
  doi: string;
  year: number | null;
  venue: string;
  pages: number;
  size: number;
  reading_progress?: LibraryReadingProgress | null;
  available: boolean;
}

export interface LibraryPaperDetail extends LibraryPaper {
  abstract: string;
  doi: string;
  arxiv_id: string;
  issn: string;
  eissn: string;
  keywords: string[];
  project_paths: string[];
  versions: LibraryVersion[];
  classification_source: string;
  merge_candidates: Array<{
    id: string;
    title: string;
    year: number | null;
    authors: string[];
    venue: string;
    version_count: number;
    reason: string;
    score: number;
  }>;
  jcr_records: Array<
    LibraryJcr & {
      journal_name?: string;
      issn?: string;
      eissn?: string;
      manual: boolean;
    }
  >;
  scie_records: Array<
    LibraryScie & { journal_name?: string; issn?: string; eissn?: string }
  >;
}

export interface LibraryShelf {
  id: string;
  name: string;
  count: number;
  recent: Array<{ id: string; title: string }>;
}

export interface LibraryFolder {
  path: string;
  enabled?: boolean;
  last_scan?: string;
  last_result?: {
    imported: number;
    duplicates: number;
    versions: number;
    failed: number;
    total: number;
  };
}

export interface LibraryHome {
  recent_count?: number;
  starred_count?: number;
  total: number;
  uncategorized: number;
  shelves: LibraryShelf[];
  recent: Array<{
    id: string;
    title: string;
    last_read_at: string | null;
    progress: LibraryReadingProgress | null;
  }>;
  folders: LibraryFolder[];
  jcr_count: number;
  scie_count: number;
  jcr_records: Array<
    LibraryJcr & {
      journal_name?: string;
      issn?: string;
      eissn?: string;
      created_at?: string;
    }
  >;
  scie_records: Array<
    LibraryScie & {
      journal_name?: string;
      issn?: string;
      eissn?: string;
      created_at?: string;
    }
  >;
  settings?: {
    model_classification?: { provider?: string; granted_at?: string };
    full_text_processing?: {
      provider?: string;
      granted_at?: string;
      scopes?: string[];
    };
  };
}

export interface LibraryScanResult {
  folder: string;
  imported: number;
  duplicates: number;
  versions: number;
  failed: number;
  errors: string[];
  revision: number;
}

export type LibraryActionMutate = (
  action: string,
  payload?: Record<string, unknown>,
) => Promise<unknown>;
