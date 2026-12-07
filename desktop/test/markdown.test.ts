import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { healPartial, markdownHtml, markdownPlain, markdownPreview } from "../src/shared/markdown.ts";

/** The text a person reads, with tags taken out. */
const words = (html: string) => html.replace(/<[^>]+>/g, "");

describe("agent messages as Markdown", () => {
  it("draws bold, italics, lists, headings and code as elements, never as raw markers", () => {
    const html = markdownHtml(
      "## Where things stand\n\n**Merged** and *deployed*.\n\n- one `npm test`\n- two\n\n1. first\n2. second\n\n```\nconst a = 1 < 2;\n```",
    );
    assert.match(html, /<h4>Where things stand<\/h4>/);
    assert.match(html, /<strong>Merged<\/strong> and <em>deployed<\/em>/);
    assert.match(html, /<ul><li>one <code>npm test<\/code><\/li><li>two<\/li><\/ul>/);
    assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
    assert.match(html, /<pre><code>const a = 1 &#60; 2;<\/code><\/pre>/);
    assert.doesNotMatch(words(html), /\*\*|```|^- /m);
  });

  it("shows a link by its label; T3 Code threads and web pages open, nothing else does", () => {
    const html = markdownHtml(
      "See [the thread](t3-thread://v2/env-1/mcp:3f2a9c1e-aaaa-bbbb-cccc-1234567890ab), [the PR](https://example.com/pr/1) and [this](javascript:alert(1)).",
    );
    assert.match(html, /data-open="t3-thread:\/\/v2\/env-1\/mcp:3f2a9c1e-aaaa-bbbb-cccc-1234567890ab"[^>]*>the thread<\/button>/);
    assert.match(html, /data-open="https:\/\/example.com\/pr\/1"[^>]*>the PR<\/button>/);
    assert.doesNotMatch(html, /javascript/);
    // The long address never shows as words.
    assert.doesNotMatch(words(html), /t3-thread|mcp:3f2a/);
    assert.match(words(html), /the thread, the PR and this\./);
  });

  it("never passes HTML through: tags in a message show as text", () => {
    const html = markdownHtml('Hi <img src=x onerror="alert(1)"> <script>alert(1)</script>\n\n<div onclick="x()">block</div>');
    assert.doesNotMatch(html, /<img|<script|<div onclick/);
    assert.match(html, /&#60;script&#62;/);
    assert.match(html, /&#60;img src=x onerror=&#34;alert\(1\)&#34;&#62;/);
  });

  it("escapes quotes in link addresses and labels", () => {
    const html = markdownHtml('[a "b"](https://example.com/?q="x")');
    assert.doesNotMatch(html, /data-open="https:\/\/example.com\/\?q="x"/);
    assert.match(html, /a &#34;b&#34;/);
  });

  it("keeps blockquotes and line breaks", () => {
    const html = markdownHtml("> quoted line\n\nfirst\nsecond");
    assert.match(html, /<blockquote><p>quoted line<\/p><\/blockquote>/);
    assert.match(html, /first<br>second/);
  });
});

describe("a reply still streaming in", () => {
  it("never flashes raw markers for half-finished bold, italics, code or links", () => {
    for (const partial of [
      "**Got it",
      "**Got ",
      "One *idea ",
      "Run `npm ",
      "Here is **the",
      "One *idea",
      "Run `npm te",
      "See [the thr",
      "See [the thread](t3-thread://v2/env/mc",
      "- **one** and **tw",
      "Done **",
    ]) {
      const shown = words(markdownHtml(partial, true));
      assert.doesNotMatch(shown, /\*|`|\[|\]\(|t3-thread/, `${partial} → ${shown}`);
    }
  });

  it("closes an open code fence instead of showing the fence", () => {
    const html = markdownHtml("Try this:\n\n```\nnpm run check", true);
    assert.match(html, /<pre><code>npm run check<\/code><\/pre>/);
    assert.doesNotMatch(words(html), /```/);
  });

  it("leaves finished text alone", () => {
    assert.equal(healPartial("**done** and *done*."), "**done** and *done*.");
    assert.equal(healPartial("- a\n- b"), "- a\n- b");
    assert.equal(healPartial("5 * 3 = 15 and 2 * 2 = 4"), "5 * 3 = 15 and 2 * 2 = 4");
  });
});

describe("a preview line", () => {
  it("reads the Markdown as words, without markers or link addresses", () => {
    assert.equal(
      markdownPlain("**PR inbox zero** is done.\n\n- [#14](https://example.com/14) merged\n- `#15` waiting"),
      "PR inbox zero is done. #14 merged · #15 waiting",
    );
  });

  it("cuts at a word with an ellipsis, never mid-word", () => {
    const long = `**Summary.** ${"alpha beta gamma delta ".repeat(20)}`;
    const p = markdownPlain(long, 60);
    assert.ok(p.length <= 60, p);
    assert.match(p, /…$/);
    assert.match(p, /^Summary\. alpha/);
    assert.match(p, /(alpha|beta|gamma|delta)…$/);
  });
});

describe("a rendered preview", () => {
  it("draws the Markdown and stops at a word with an ellipsis", () => {
    const html = markdownPreview(
      "**PR inbox zero** is done. Merged four pull requests across three repositories today, and two wait on you.",
      60,
    );
    assert.match(html, /<strong>PR inbox zero<\/strong>/);
    assert.doesNotMatch(words(html), /\*\*/);
    assert.match(words(html), /[a-z]…$/);
    assert.ok(words(html).length <= 64, words(html));
  });

  it("never leaves a marker open where it cuts", () => {
    const html = markdownPreview("Short intro.\n\n- **a much longer bold item that runs past the cut** and more", 30);
    assert.doesNotMatch(words(html), /\*|\[/);
  });

  it("shows a short message whole", () => {
    assert.equal(markdownPreview("Done. **Nothing** waits."), "<p>Done. <strong>Nothing</strong> waits.</p>");
  });
});
