import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "./Markdown";

describe("research answer rendering", () => {
  it("renders equations through the installed remark, rehype and KaTeX versions", () => {
    const html = renderToStaticMarkup(
      <Markdown text={"能量关系：$E=mc^2$\n\n$$\n\\sum_{i=1}^{n} x_i\n$$"} />,
    );
    expect(html).toContain('class="katex"');
    expect(html).toContain("katex-display");
    expect(html).not.toContain("katex-error");
  });
  it("does not interpret raw model-supplied HTML or script links", () => {
    const html = renderToStaticMarkup(
      <Markdown
        text={
          "<script>window.injected=true</script>\n\n[unsafe](javascript:alert(1))"
        }
      />,
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('href="javascript:');
  });
  it("renders upstream Wiki links and citation marks at the requested revision", () => {
    const html = renderToStaticMarkup(<Markdown
      text={"参见 [[concepts/reranking|重排]]。[^SRC-0001]\n\n`[^SRC-0002]`"}
      wiki={{ revision: 3, onSource: () => undefined }} />);
    expect(html).toContain('href="#/library?page=concepts%2Freranking&amp;revision=3&amp;tab=knowledge"');
    expect(html).toContain('class="wiki-inline-reference">SRC-0001</button>');
    expect(html).toContain("<code>[^SRC-0002]</code>");
  });
  it("opens ordinary chat Wiki references in the same tab", () => {
    const html = renderToStaticMarkup(<Markdown text="[重排](#/wiki?page=concepts%2Freranking&revision=2)" sessionKey="websocket:chat" />);
    expect(html).toContain('href="#/wiki?page=concepts%2Freranking&amp;revision=2"');
    expect(html).not.toContain('target="_blank"');
  });
});
