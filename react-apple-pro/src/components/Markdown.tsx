import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Copy, FileText } from "lucide-react";
import { useApp } from "../core/state";
import { gateway } from "../core/gateway";
import { segment, query } from "../core/types";
import { useEffect, useState } from "react";
import { wikiPageHref } from "../core/wiki";

type WikiMarkdownNode = { type: string; value?: string; url?: string; children?: WikiMarkdownNode[] };
function wikiReferences(revision?: number) {
  return (root: WikiMarkdownNode) => {
    const visit = (node: WikiMarkdownNode) => {
      if (!node.children || node.type === "link" || node.type === "linkReference") return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== "text" || !child.value) {
          visit(child);
          return [child];
        }
        const parts: WikiMarkdownNode[] = [];
        let cursor = 0;
        for (const match of child.value.matchAll(/\[\^(SRC-\d{4})\]|\[\[((?:concepts|entities|synthesis)\/[a-z0-9][a-z0-9-]{0,79})(?:\|([^\]\r\n]+))?\]\]/g)) {
          if (match.index > cursor) parts.push({ type: "text", value: child.value.slice(cursor, match.index) });
          parts.push({ type: "link", url: match[1] ? `#wiki-source-${match[1]}` : wikiPageHref(match[2], revision),
            children: [{ type: "text", value: match[1] || match[3] || match[2].split("/").at(-1) }] });
          cursor = match.index + match[0].length;
        }
        if (!cursor) return [child];
        if (cursor < child.value.length) parts.push({ type: "text", value: child.value.slice(cursor) });
        return parts;
      });
    };
    visit(root);
  };
}

export function Markdown({
  text,
  sessionKey,
  headingLevel,
  wiki,
}: {
  text: string;
  sessionKey?: string;
  headingLevel?: 1 | 2 | 3;
  wiki?: { revision?: number; onSource: (id: string) => void };
}) {
  const setPanel = useApp((state) => state.setPanel);
  const showNotice = useApp((state) => state.showNotice);
  const content = headingLevel
    ? text
        .replace(/^\s*#{1,6}[ \t]+/, "")
        .replace(/^(\s*\d+)([.)])(?=\s)/, "$1\\$2")
    : text;
  return (
    <div
      className="markdown"
      role={headingLevel ? "heading" : undefined}
      aria-level={headingLevel}
    >
      <ReactMarkdown
        remarkPlugins={wiki ? [remarkGfm, remarkMath, [wikiReferences, wiki.revision]] : [remarkGfm, remarkMath]}
        rehypePlugins={[
          [
            rehypeKatex,
            { trust: false, maxExpand: 500, maxSize: 20, strict: "warn" },
          ],
        ]}
        urlTransform={(url) =>
          url.startsWith("research-paper:") ? url : defaultUrlTransform(url)
        }
        components={{
          a: ({ href = "", children }) => {
            if (href.startsWith("#/library?") || href.startsWith("#/wiki?") || href === "#/wiki")
              return <a href={href}>{children}</a>;
            if (wiki && /^#wiki-source-SRC-\d{4}$/.test(href))
              return <button type="button" className="wiki-inline-reference" onClick={() => wiki.onSource(href.slice(13))}>{children}</button>;
            if (href.startsWith("research-paper:"))
              return (
                <button
                  className="citation-link"
                  onClick={() => {
                    try {
                      const raw = href.slice("research-paper:".length);
                      const index = raw.indexOf("?");
                      const path = decodeURIComponent(
                        index < 0 ? raw : raw.slice(0, index),
                      );
                      const params = new URLSearchParams(
                        index < 0 ? "" : raw.slice(index + 1),
                      );
                      if (!sessionKey)
                        throw new Error("请先打开引用所属的对话。");
                      setPanel({
                        kind: "paper",
                        title:
                          path.replaceAll("\\", "/").split("/").at(-1) ||
                          "论文原文",
                        sessionKey,
                        path,
                        page: Number(params.get("page")) || 1,
                      });
                    } catch (error) {
                      showNotice(
                        error instanceof Error ? error.message : "无法打开引用",
                      );
                    }
                  }}
                >
                  <FileText size={14} />
                  {children}
                </button>
              );
            if (
              sessionKey &&
              href &&
              !/^[a-z]+:/i.test(href) &&
              !href.startsWith("#")
            )
              return (
                <button
                  className="citation-link"
                  onClick={() =>
                    setPanel({
                      kind: /\.pdf$/i.test(href) ? "paper" : "file",
                      title: href.split("/").at(-1) || "研究产物",
                      path: href,
                      sessionKey,
                    })
                  }
                >
                  {children}
                </button>
              );
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
          pre: ({ children }) => (
            <div className="code-block">
              <button
                aria-label="复制代码"
                onClick={(event) => {
                  const text =
                    event.currentTarget.parentElement?.querySelector("pre")
                      ?.textContent || "";
                  void navigator.clipboard.writeText(text).then(
                    () => showNotice("代码已复制"),
                    () => showNotice("复制失败，请手动选择代码。"),
                  );
                }}
              >
                <Copy size={14} />
              </button>
              <pre>{children}</pre>
            </div>
          ),
          img: ({ src, alt }) => (
            <PrivateImage path={src || null} alt={alt || "图片"} />
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
export function PrivateImage({
  path,
  alt,
  className,
}: {
  path: string | null;
  alt: string;
  className?: string;
}) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!path) {
      setUrl("");
      return;
    }
    if (!path.startsWith("/api/") || path.startsWith("/api/media/")) {
      setUrl(path);
      return;
    }
    const controller = new AbortController();
    let blobUrl = "";
    void gateway
      .read<Blob>(path, controller.signal, true)
      .then((blob) => {
        if (controller.signal.aborted) return;
        blobUrl = URL.createObjectURL(blob);
        setUrl(blobUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setUrl("");
      });
    return () => {
      controller.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [path]);
  return url ? (
    <img src={url} alt={alt} className={className} loading="lazy" />
  ) : (
    <div className={`image-placeholder ${className || ""}`} aria-label={alt}>
      <FileText size={24} />
    </div>
  );
}
export const thumbnailPath = (paperId: string, versionId: string) =>
  `/api/library/papers/${segment(paperId)}/versions/${segment(versionId)}/thumbnail`;
export const paperDocument = (sessionKey: string, path: string) =>
  `/api/sessions/${segment(sessionKey)}/paper/document?${query({ path })}`;
