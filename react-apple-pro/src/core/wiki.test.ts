import { describe, expect, it } from "vitest";
import { hashParams, parseWikiPages, readRevision, wikiPageHref } from "./wiki";

describe("Wiki links and source selection", () => {
  it("round-trips the backend's slash-containing page identifiers with their exact revision", () => {
    const params = hashParams(wikiPageHref("synthesis/reranking", 12));
    expect(params.get("page")).toBe("synthesis/reranking");
    expect(readRevision(params.get("revision"))).toBe(12);
  });
  it("allows sparse selections and ranges, and validates the requested PDF pages", () => {
    expect(parseWikiPages(" 6，2, 4 – 6 ", 20, 8)).toEqual([2, 4, 5, 6]);
    expect(parseWikiPages("", 20)).toBeUndefined();
    expect(() => parseWikiPages("1-9", 20, 8)).toThrow();
    expect(() => parseWikiPages("1-21", 20)).toThrow();
    expect(() => parseWikiPages("6-2", 20)).toThrow();
  });
});
