// The owner page's views as they show in a chat client: what needs the owner,
// what was done in the last 24 hours, and a brief. Every word, link and number
// comes worked out from the Worker (worker/src/models/app-views.ts, built from
// the owner page's own models); this lays it out with the owner page's class
// names, so the shared stylesheet gives it the same look. Agent text arrives
// as Markdown blocks and is drawn as text; links open only through the model's
// viewHref. Pure: it returns a tree (tree.ts), never touches the DOM.
import { CHART_BOX, type Visual } from "../../worker/src/models/brief-view.ts";
import {
  BUTTON_WORDS,
  SECTION_WORDS,
  type Block,
  type BriefView,
  type DoneRow,
  type NeedsRow,
} from "../../worker/src/models/front-page.ts";
import { ON_YOUR_PAGE, viewHref, type AppView, type BriefApp, type NeedsYouApp, type TodayApp } from "../../worker/src/models/app-views.ts";
import type { MdBlock, MdInline } from "../../worker/src/models/markdown-blocks.ts";
import { h, type Kid, type ViewNode } from "./tree.ts";

/** A link the host opens, or its words alone when the model gave it no address it accepts. */
function link(origin: string, href: string | null, words: readonly Kid[] | string, spec = "a"): Kid | ViewNode {
  const open = href === null ? null : viewHref(origin, href);
  const kids = typeof words === "string" ? [words] : words;
  if (!open) return kids.length === 1 && typeof kids[0] === "string" ? kids[0] : h("span", null, ...kids);
  return h(spec, { attrs: { href: open, rel: "noreferrer noopener" }, open }, ...kids);
}

// ---------------------------------------------------------------------------
// Markdown, as the owner page draws it (web/src/markdown.tsx).

function inlines(origin: string, nodes: readonly MdInline[]): Kid[] {
  return nodes.map((node): Kid => {
    switch (node.kind) {
      case "text":
        return node.text;
      case "strong":
        return h("strong", null, ...inlines(origin, node.children));
      case "em":
        return h("em", null, ...inlines(origin, node.children));
      case "del":
        return h("del", null, ...inlines(origin, node.children));
      case "code":
        return h("code", null, node.text);
      case "break":
        return h("br", null);
      case "link":
        return link(origin, node.href, inlines(origin, node.children));
      default: {
        const _exhaustive: never = node;
        return _exhaustive;
      }
    }
  });
}

function blocks(origin: string, list: readonly MdBlock[], inList: boolean): Kid[] {
  const only = list[0];
  if (inList && list.length === 1 && only?.kind === "paragraph") return inlines(origin, only.children);
  return list.map((block) => mdBlock(origin, block));
}

function mdBlock(origin: string, block: MdBlock): ViewNode {
  switch (block.kind) {
    case "heading":
      return h(block.level === "major" ? "h4" : "h5", null, ...inlines(origin, block.children));
    case "paragraph":
      return h("p", null, ...inlines(origin, block.children));
    case "list": {
      const items = block.items.map((item) =>
        h(
          item.checked === null ? "li" : "li.task",
          null,
          item.checked === null ? null : h("span", { attrs: { "aria-hidden": "true" } }, item.checked ? "☑ " : "☐ "),
          item.checked === null ? null : h("span.visually-hidden", null, item.checked ? "Done: " : "To do: "),
          ...blocks(origin, item.blocks, true),
        ),
      );
      return block.ordered
        ? h("ol", block.start === 1 ? null : { attrs: { start: String(block.start) } }, ...items)
        : h("ul", null, ...items);
    }
    case "code":
      return h("pre", null, h("code", null, block.text));
    case "quote":
      return h("blockquote", null, ...blocks(origin, block.blocks, false));
    case "rule":
      return h("hr", null);
    case "table":
      return h(
        "div.md-table",
        null,
        h(
          "table",
          null,
          h("thead", null, h("tr", null, ...block.header.map((cell) => h("th", null, ...inlines(origin, cell))))),
          h("tbody", null, ...block.rows.map((row) => h("tr", null, ...row.map((cell) => h("td", null, ...inlines(origin, cell)))))),
        ),
      );
    default: {
      const _exhaustive: never = block;
      return _exhaustive;
    }
  }
}

/** Markdown blocks as a column of text; nothing when there are none. */
export function markdown(origin: string, list: readonly MdBlock[], className = ""): ViewNode | null {
  if (!list.length) return null;
  return h(className ? `div.md.${className.split(" ").join(".")}` : "div.md", null, ...blocks(origin, list, false));
}

// ---------------------------------------------------------------------------
// Needs you.

const holdsUp = (words: string) => (words ? h("p.op-blocks", null, h("span.label", null, "Holds up"), ` ${words}`) : null);

/** A card's body blocks, as the owner page draws them (web/src/parts.tsx). */
function cardBlocks(origin: string, list: readonly Block[]): ViewNode[] {
  return list.map((block) => {
    switch (block.kind) {
      case "quote":
        return markdown(origin, block.md, "quote") ?? h("div", null);
      case "note":
        return h("p.muted.small", null, block.text);
      case "text":
        return h("div", null, h("span.label", null, block.label), markdown(origin, block.md, "text"));
      case "facts":
        return h(
          "div.tags.muted.small",
          null,
          ...block.facts.map((fact) =>
            fact.name ? h("span", null, `${fact.name}: `, h("strong", null, fact.value)) : h("span.tag", null, fact.value),
          ),
        );
      case "notice":
        return h(`p.notice.${block.tone}`, null, h("strong", null, block.tone === "warn" ? "Note:" : "Problem:"), ` ${block.text}`);
      case "list":
        return h(
          "div",
          null,
          h("span.label", null, block.label),
          h(
            "ul.plain",
            null,
            ...block.items.map((item) => h("li", null, h("strong", null, item.title), markdown(origin, item.md, "text small"))),
          ),
        );
      case "more":
        return h("details", null, h("summary", null, block.summary), markdown(origin, block.md, "text small"));
      default: {
        const _exhaustive: never = block;
        return _exhaustive;
      }
    }
  });
}

/** Where the owner answers when the view can't send it: their own page. */
const onYourPage = (origin: string, words = ON_YOUR_PAGE) => h("p.small.sans.av-page", null, link(origin, "/", words));

function needsRow(view: NeedsYouApp, row: NeedsRow): ViewNode {
  const { origin, decisions } = view;
  switch (row.kind) {
    case "run":
      return h(
        `article.card.asks.hue-${row.hue}${row.long ? ".long" : ""}`,
        { attrs: { id: `run-${row.id}` } },
        h("div.card-head", null, h("span.kicker", null, `The ${row.agent} department asks`), h("span.meta-line", null, row.when)),
        h("h3", null, ...(row.ask.length ? inlines(origin, row.ask) : ["A question for you"])),
        h(
          "div.body",
          null,
          markdown(origin, row.askMore, "ask-more"),
          holdsUp(row.holdsUp),
          markdown(origin, row.summary, "muted"),
          row.thread ? h("p.small.sans", null, link(origin, row.thread.href, row.thread.label)) : null,
        ),
        decisions
          ? h(
              "form.decide",
              null,
              h("label.field", null, "Your answer", h("textarea", { attrs: { name: "answer", rows: "3", maxlength: "2000" } })),
              h(
                "div.actions",
                null,
                h(
                  "button.approve",
                  { attrs: { type: "button" }, action: { kind: "answer", id: row.id, updatedAt: row.updatedAt, agent: row.agent } },
                  BUTTON_WORDS.answer.idle,
                ),
              ),
              h("p.said.small", { attrs: { role: "status", "aria-live": "polite" } }),
            )
          : onYourPage(origin),
      );
    case "item":
      return h(
        "article.card.asks",
        { attrs: { id: `inbox-${row.id}` } },
        h("div.card-head", null, h("span.kicker", null, row.card.kind), h("span.meta-line", null, row.card.when)),
        h("h3", null, row.card.headline, row.card.subject ? h("span.subject", null, `“${row.card.subject}”`) : null),
        h(
          "div.body",
          null,
          holdsUp(row.holdsUp),
          ...cardBlocks(origin, row.card.blocks),
          h(
            "p.meta-line",
            null,
            row.card.source,
            row.card.thread ? " · " : null,
            row.card.thread ? link(origin, row.card.thread.href, row.card.thread.label) : null,
          ),
        ),
        decisions
          ? h(
              "form.decide",
              null,
              h(
                "div.actions",
                null,
                h(
                  "button.approve",
                  { attrs: { type: "button" }, action: { kind: "decide", id: row.id, decision: "approve", headline: row.card.headline } },
                  BUTTON_WORDS.approve.idle,
                ),
                h(
                  "button.reject",
                  { attrs: { type: "button" }, action: { kind: "decide", id: row.id, decision: "reject", headline: row.card.headline } },
                  BUTTON_WORDS.reject.idle,
                ),
              ),
              h("p.said.small", { attrs: { role: "status", "aria-live": "polite" } }),
            )
          : onYourPage(origin, "Decide on your page"),
      );
    case "queue":
      return h(
        "article.op-row.asks",
        null,
        h(
          "div.op-row-head",
          null,
          row.app ? h("span.op-app", null, row.app) : null,
          h("span.tag.attention", null, row.need || row.tier),
          row.count ? h("span.tag", null, row.count) : null,
          h("span.meta-line", null, row.when),
        ),
        h("h3", null, link(origin, row.href, row.title)),
        holdsUp(row.holdsUp),
      );
    case "proposals":
      return h("article.op-row", null, h("h3", null, link(origin, row.href, row.title)), holdsUp(row.holdsUp));
    default: {
      const _exhaustive: never = row;
      return _exhaustive;
    }
  }
}

const problems = (list: readonly string[]) =>
  list.map((message) => h("p.notice.bad", { attrs: { role: "alert" } }, h("strong", null, "Problem:"), ` ${message}`));

/** The view's own header: which part of the owner page it is, its headline and date. */
const head = (kicker: string, headline: string, dateline: string, quiet = false) =>
  h(
    "header.av-head",
    null,
    h(`span.kicker${quiet ? ".quiet" : ""}`, null, kicker),
    h("h2.op-headline", null, headline),
    dateline ? h("p.muted.small", null, dateline) : null,
  );

export function drawNeedsYou(view: NeedsYouApp): ViewNode {
  const words = SECTION_WORDS.needsYou;
  const { needsYou } = view;
  return h(
    "section.op-section.op-needs",
    { attrs: { "aria-label": words.title } },
    head(words.title, view.headline, view.dateline, needsYou.count === 0),
    ...problems(needsYou.problems),
    needsYou.list.length
      ? h("div.op-needs-list", null, ...needsYou.list.map((row) => needsRow(view, row)))
      : needsYou.problems.length
        ? null
        : h("p.op-empty", null, words.empty),
    needsYou.note ? h("p.muted.small", null, needsYou.note) : null,
  );
}

// ---------------------------------------------------------------------------
// Done in the last 24 hours.

function doneRow(origin: string, row: DoneRow): ViewNode {
  const kicker =
    row.kind === "run"
      ? row.agent
      : row.kind === "brief"
        ? "Brief"
        : row.kind === "log"
          ? "Log"
          : row.kind === "queue"
            ? row.app || "Queue"
            : "Memory";
  const detail = (): (ViewNode | null)[] => {
    switch (row.kind) {
      case "run":
        return [
          markdown(origin, row.summary, "small"),
          row.thread ? h("p.small", null, link(origin, row.thread.href, row.thread.label)) : null,
          row.summary.length || row.thread ? null : h("p.muted.small", null, "No summary."),
        ];
      case "brief":
        return [h("p.small", null, h("span.muted", null, `${row.kicker} · `), link(origin, row.href, "Read it on your page"))];
      case "log":
        return [h("p.muted.small", null, `From the ${row.agent} department's log of the day.`)];
      case "queue":
        return [
          row.href ? h("p.small", null, link(origin, row.href, "Open it")) : h("p.muted.small", null, "From your agents' queue brief."),
        ];
      case "change":
      case "department":
        // Memory and department changes are undone on the history page only; this view never lists them.
        return [h("p.muted.small", null, row.who), h("p.small", null, link(origin, "/history", "Undo it in your history"))];
      default: {
        const _exhaustive: never = row;
        return _exhaustive;
      }
    }
  };
  return h(
    `li.op-done.k-${row.kind}`,
    null,
    h(
      "details",
      null,
      h(
        "summary",
        null,
        h("span.op-done-kind", null, kicker),
        h("span.op-done-line", null, row.line),
        h(
          "span.op-done-end",
          null,
          row.kind === "run" ? h(`span.tag${row.status.tone === "running" ? "" : `.${row.status.tone}`}`, null, row.status.words) : null,
          h("span.op-done-when", null, row.when),
        ),
      ),
      h("div.op-done-all", null, ...detail()),
    ),
  );
}

export function drawToday(view: TodayApp): ViewNode {
  const words = SECTION_WORDS.done;
  const { done, origin } = view;
  return h(
    "section.op-section.op-done-section",
    { attrs: { "aria-label": words.title } },
    head("Last 24 hours", done.count === "0" ? "Nothing finished yet" : `${done.count} done`, view.dateline, done.count === "0"),
    ...problems(done.problems),
    done.list.length
      ? h("ul.op-done-list", null, ...done.list.map((row) => doneRow(origin, row)))
      : done.problems.length
        ? null
        : h("p.op-empty", null, words.empty),
    h("p.small", null, link(origin, view.history.href, view.history.label)),
    h("p.small", null, link(origin, done.more.href, done.more.label)),
  );
}

// ---------------------------------------------------------------------------
// A brief, as the owner page sets it (web/src/brief.tsx), read-only.

type Chart = Extract<Visual, { kind: "chart" }>;
type Feed = Extract<Visual, { kind: "feed" }>;

const svg = (tag: string, attrs: Record<string, string>, ...kids: ViewNode[]) => h(tag, { attrs, svg: true }, ...kids);

function chartCard(chart: Chart, id: string): ViewNode {
  const { width, height } = CHART_BOX;
  const single = chart.series.length === 1 ? chart.series[0] : undefined;
  const grid = [0.25, 0.5, 0.75].map((f) =>
    svg("line", { x1: "0", x2: String(width), y1: String(height * f), y2: String(height * f), class: "op-grid" }),
  );
  return h(
    "section.op-visual.op-chart",
    { attrs: { "aria-label": chart.title } },
    h(
      "header",
      null,
      h("span.op-visual-kind", null, "Chart"),
      h("h3", null, chart.title),
      chart.caption ? h("p.op-visual-cap", null, chart.caption) : null,
    ),
    h(
      "ul.op-syms",
      null,
      ...chart.series.map((s) =>
        h(
          `li.c-${s.color}`,
          null,
          h("span.op-sym", null, s.symbol),
          s.name ? h("span.op-sym-name", null, s.name) : null,
          h("span.op-sym-last", null, s.last),
          h(`span.op-sym-move.${s.tone}`, null, s.change),
        ),
      ),
    ),
    h(
      "figure.op-plot",
      null,
      svg(
        "svg",
        { viewBox: `0 0 ${width} ${height}`, preserveAspectRatio: "none", role: "img", "aria-label": `${chart.title}: ${chart.range}` },
        ...(single
          ? [
              svg(
                "defs",
                {},
                svg(
                  "linearGradient",
                  { id: `${id}-fill`, x1: "0", y1: "0", x2: "0", y2: "1" },
                  svg("stop", { offset: "0", class: `stop-${single.color}` }),
                  svg("stop", { offset: "1", class: "stop-clear" }),
                ),
              ),
            ]
          : []),
        ...grid,
        ...(single
          ? [svg("polygon", { points: `0,${height} ${single.points} ${width},${height}`, fill: `url(#${id}-fill)`, class: "op-area" })]
          : []),
        ...chart.series.map((s) =>
          svg("polyline", { points: s.points, class: `op-line ln-${s.color}`, "vector-effect": "non-scaling-stroke" }),
        ),
      ),
      h("span.op-axis.hi", null, chart.high),
      h("span.op-axis.lo", null, chart.low),
      h(
        "figcaption",
        null,
        h("span", null, chart.range),
        chart.percent ? h("span", null, "Change from the first day shown") : null,
        chart.sources ? h("span", null, `Source: ${chart.sources}`) : null,
      ),
    ),
  );
}

function feedCard(origin: string, feed: Feed): ViewNode {
  return h(
    "section.op-visual.op-feed",
    { attrs: { "aria-label": feed.title } },
    h(
      "header",
      null,
      h("span.op-visual-kind", null, "To read and watch"),
      h("h3", null, feed.title),
      feed.caption ? h("p.op-visual-cap", null, feed.caption) : null,
    ),
    h(
      "ol.op-feed-list",
      null,
      ...feed.items.map((it) =>
        h(
          `li.tone-${it.tone}`,
          null,
          h("span.op-initial", { attrs: { "aria-hidden": "true" } }, it.kind.slice(0, 1)),
          h(
            "div",
            null,
            h(
              "p.op-feed-meta",
              null,
              h("span.op-feed-kind", null, it.kind),
              h("span", null, it.source),
              it.meta ? h("span", null, it.meta) : null,
              h("span.op-topic", null, it.topic),
            ),
            h("h4", null, link(origin, it.href, it.title)),
            h("p.op-why", null, it.why),
          ),
        ),
      ),
    ),
  );
}

export function briefReader(origin: string, brief: BriefView): ViewNode {
  const anchor = (key: string) => `brief-${brief.id}-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
  return h(
    `article.op-brief${brief.slot ? `.${brief.slot}` : ""}`,
    { attrs: { "aria-label": brief.title } },
    h(
      "header.op-brief-head",
      null,
      h("span.kicker", null, brief.kicker),
      brief.greeting ? h("p.op-greeting", null, brief.greeting) : null,
      h(brief.greeting ? "h3.op-brief-title" : "h3.op-greeting", null, brief.title),
      h(
        "p.op-brief-meta",
        null,
        h("span", null, brief.when),
        h("span", null, brief.minutes),
        brief.thread ? link(origin, brief.thread.href, brief.thread.label) : null,
      ),
    ),
    markdown(origin, brief.lead, "op-lead-text"),
    brief.visuals.length
      ? h("div.op-visuals", null, ...brief.visuals.map((v) => (v.kind === "chart" ? chartCard(v, anchor(v.key)) : feedCard(origin, v))))
      : null,
    ...brief.sections.map((section) =>
      h(
        "section.op-bs",
        { attrs: { "aria-label": section.heading } },
        h("h4.op-bs-h", null, section.heading),
        markdown(origin, section.body, "op-reading"),
      ),
    ),
    brief.items.length
      ? h(
          "section.op-bs",
          { attrs: { "aria-label": "Items" } },
          h("h4.op-bs-h", null, "Items"),
          h(
            "ul.plain.items",
            null,
            ...brief.items.map((item) =>
              h(
                "li",
                null,
                h("strong", null, link(origin, item.href, item.title)),
                item.source ? h("span.meta-line", null, ` · ${item.source}`) : null,
                markdown(origin, item.summary, "small"),
              ),
            ),
          ),
        )
      : null,
    h("footer.whole", null, link(origin, `#brief-${brief.id}`, "Read it on your page, and tell your agents what you want more of")),
  );
}

export function drawBrief(view: BriefApp): ViewNode {
  return view.brief
    ? h("section.op-section.op-briefs", { attrs: { "aria-label": SECTION_WORDS.briefs.title } }, briefReader(view.origin, view.brief))
    : h("section.op-section.op-briefs", null, head(SECTION_WORDS.briefs.title, view.empty, "", true));
}

/** Any result, drawn; the masthead's sky follows the brief or stays at day. */
export function drawView(view: AppView): ViewNode {
  const body = view.view === "needs-you" ? drawNeedsYou(view) : view.view === "today" ? drawToday(view) : drawBrief(view);
  return h(
    "div.op.av",
    null,
    h("p.av-nameplate.small", null, link(view.origin, "/", "The Mirror")),
    body,
    view.view === "needs-you" && view.decisions && view.needsYou.list.some((row) => row.kind === "run")
      ? h("p.muted.small", null, "Send answer passes your words to the department, as if you answered on your page.")
      : null,
  );
}
