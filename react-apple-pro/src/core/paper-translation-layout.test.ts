import { describe, expect, it } from "vitest";
import type { PaperSelection, PaperTranslation } from "../contracts/paper";
import { translationRequests } from "./paper-layout";
import {
  paperTextRoles,
  placePaperTranslations,
} from "./paper-translation-layout";

describe("paper typography", () => {
  it("distinguishes a split title, byline, abstract, and numbered sections", () => {
    const text = (quote: string, y: number, h = 0.013) => ({
      page: 1,
      quote,
      rects: [{ x: 0.2, y, w: 0.6, h }],
    });
    const title = "Robust Graph Learning under Label Poisoning";
    const blocks = [
      text(title, 0.11, 0.022),
      text("A Study of Certification Methods", 0.137, 0.022),
      text("Alex Lee and Sam Lin", 0.195),
      text("Abstract", 0.24, 0.016),
      text("We study robust graph classification.", 0.27),
      text("1. Introduction", 0.34),
      text("2 Graph types are considered in this work.", 0.37),
      text("1.1 Threat Model", 0.42),
    ];
    const roles = paperTextRoles(blocks, title);
    expect(blocks.map(({ rects }) => roles.get(rects))).toEqual([
      "title",
      "title",
      "byline",
      "abstract-heading",
      "abstract",
      "section",
      "body",
      "subsection",
    ]);
  });

  it("keeps a later running title small and treats a figure caption separately", () => {
    const title = "Robust Graph Learning under Label Poisoning";
    const head = {
      page: 3,
      quote: title,
      rects: [{ x: 0.2, y: 0.065, w: 0.6, h: 0.012 }],
    };
    const caption = {
      page: 3,
      quote: "Figure 1. The model overview.",
      rects: [{ x: 0.1, y: 0.45, w: 0.8, h: 0.013 }],
    };
    const roles = paperTextRoles([head, caption], title);
    expect(roles.get(head.rects)).toBe("running-head");
    expect(roles.get(caption.rects)).toBe("caption");
  });
});

describe("paragraph translation layout", () => {
  it("renders one paragraph from several replies and keeps a merged legacy reply in history", () => {
    const source: PaperSelection = {
      page: 2,
      quote: "A long original paragraph with a sentence. ".repeat(120).trim(),
      rects: [{ x: 0.1, y: 0.2, w: 0.38, h: 0.3 }],
      prefix: "",
      suffix: "",
    };
    const record = (quote: string, id: string): PaperTranslation => ({
      ...source,
      id,
      quote,
      text: id,
      target_language: "zh-CN",
      model: "test",
      created_at: "",
      updated_at: "",
    });
    const legacy = record(
      source.quote + " Text from a different column.",
      "legacy",
    );
    const chunks = translationRequests(source).map((part, index) =>
      record(part.quote, `chunk-${index}`),
    );
    expect(chunks.length).toBeGreaterThan(1);
    expect(
      placePaperTranslations([source], [legacy, chunks[0]]).entries,
    ).toHaveLength(0);
    const view = placePaperTranslations([source], [legacy, ...chunks]);
    expect(view.entries).toHaveLength(1);
    expect(view.entries[0]).toMatchObject({
      quote: source.quote,
      rects: source.rects,
      text: chunks.map((chunk) => chunk.text).join(" "),
    });
    expect(view.history).toEqual([legacy]);
    expect(view.missing).toBe(0);
  });
});
