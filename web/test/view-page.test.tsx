// The owner's own view, drawn from what the Worker sent: drafts grouped as the
// view says, each with its words, link and comment box; links to pages
// outside the back office; a note; and Undo on the newest change. Everything
// agents wrote shows as text. Synthetic data only.
import test from "node:test";
import assert from "node:assert/strict";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { viewPageView, type ViewPageInput } from "../../worker/src/models/view-page.ts";
import { ViewDefinitionSchema } from "../../worker/src/models/views.ts";
import type { Draft } from "../../worker/src/models/drafts.ts";
import { ViewEdition } from "../src/view-page.tsx";

const NOW = "2026-03-02T12:00:00.000Z";

const draft = (id: string, fields: Partial<Draft>): Draft => ({
  id,
  title: `Draft ${id}`,
  status: "rough",
  body: "Some words.",
  link: "",
  tags: ["blog"],
  agent: "writing",
  runId: "",
  version: 1,
  createdAt: NOW,
  updatedAt: NOW,
  ...fields,
});

const input = (definition: unknown, extra: Partial<ViewPageInput> = {}): ViewPageInput => ({
  name: "example",
  removed: null,
  view: {
    name: "example",
    definition: ViewDefinitionSchema.parse(definition),
    version: 1,
    agent: "writing",
    createdAt: NOW,
    updatedAt: NOW,
  },
  changes: [],
  drafts: [],
  comments: [],
  timeZone: "UTC",
  now: NOW,
  ...extra,
});

const render = (view: ViewPageInput) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ViewEdition view={viewPageView(view)} />
    </QueryClientProvider>,
  );

test("a drafts part groups by status in the order of a draft's life, with words, link and a comment box", () => {
  const html = render(
    input(
      { title: "Example drafts", parts: [{ type: "drafts", title: "Blog" }] },
      {
        drafts: [
          draft("a", { status: "rough", title: "Second post", link: "https://example.com/artifact" }),
          draft("b", { status: "research", title: "First post", version: 3 }),
        ],
        comments: [
          {
            id: "c1",
            draftId: "b",
            version: 2,
            body: "Lead with the example.",
            createdAt: NOW,
            addressedVersion: 3,
            addressedAt: NOW,
          },
        ],
      },
    ),
  );
  assert.match(html, /Example drafts/);
  assert.ok(html.indexOf("Research") < html.indexOf("Rough draft"), "research comes before the rough draft");
  assert.match(html, /href="https:\/\/example.com\/artifact"/);
  assert.match(html, /Lead with the example\./);
  assert.match(html, /Addressed in version 3/);
  assert.match(html, /Comment on version 3/);
  assert.match(html, /<textarea/);
});

test("an empty view part says so, and a fresh view has no changes listed", () => {
  const html = render(input({ title: "Empty", parts: [{ type: "drafts", tags: ["newsletter"] }] }));
  assert.match(html, /No drafts here yet/);
  assert.doesNotMatch(html, /Changes to this view/);
});

test("links open as links, a note is drawn as text, and raw HTML in either stays text", () => {
  const html = render(
    input({
      title: "Links",
      parts: [
        { type: "links", links: [{ title: "<b>Research page</b>", url: "https://example.com/r", note: "The sources." }] },
        { type: "note", body: "**Read** this <script>alert(1)</script>" },
      ],
    }),
  );
  assert.match(html, /href="https:\/\/example.com\/r"/);
  assert.match(html, /&lt;b&gt;Research page&lt;\/b&gt;/);
  assert.match(html, /<strong>Read<\/strong>/);
  assert.doesNotMatch(html, /<script>/);
});

test("comments are left out when the part says so, and a preview keeps the rest behind Read it all", () => {
  const long = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
  const html = render(
    input({ title: "Quiet", parts: [{ type: "drafts", comments: false, text: "preview" }] }, { drafts: [draft("a", { body: long })] }),
  );
  assert.doesNotMatch(html, /<textarea/);
  assert.match(html, /Read it all/);
});

test("the newest change carries Undo; older ones don't", () => {
  const html = render(
    input(
      { title: "Changed", parts: [{ type: "note", body: "Hello." }] },
      {
        changes: [
          { id: "new", at: NOW, agent: "writing", undoes: "", made: false, removed: false, undoable: true },
          { id: "old", at: NOW, agent: "owner", undoes: "", made: true, removed: false, undoable: false },
        ],
      },
    ),
  );
  assert.match(html, /Changed this view · Mar 2, 12:00 PM UTC · writing/);
  assert.match(html, /Made this view · Mar 2, 12:00 PM UTC · you/);
  assert.equal((html.match(/>Undo</g) ?? []).length, 1);
});

test("a removed view's page says so and keeps its changes, with Undo on the removal", () => {
  const html = render(
    input(
      { title: "t", parts: [{ type: "note", body: "n" }] },
      {
        view: null,
        removed: { definition: ViewDefinitionSchema.parse({ title: "Old drafts", parts: [{ type: "note", body: "n" }] }), at: NOW },
        changes: [{ id: "c2", at: NOW, agent: "writing", undoes: "", made: false, removed: true, undoable: true }],
      },
    ),
  );
  assert.ok(html.includes("Removed view"));
  assert.ok(html.includes("Old drafts"));
  assert.ok(html.includes("Undo below brings it back"));
  assert.ok(html.includes("Removed this view"));
  assert.ok(html.includes(">Undo<"));
});
