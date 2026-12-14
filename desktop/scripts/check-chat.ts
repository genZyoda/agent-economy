// Drives the real app's chat end to end, the way the owner uses it, against a
// synthetic `t3` (test/e2e/fake-t3.ts) and synthetic briefs: answer in a
// brief (nothing opens by itself; the peek bar does), send while a reply is
// still streaming in, press ↩ twice, send a long message, scroll up while a
// reply streams and the window redraws (the view must stay put), the box's
// rules (Send off while empty, ⇧↩ a new line, Markdown previewed as typed), comment again, let
// a new brief arrive and answer it (still one session), quit and reopen, and
// let the floating companion come up. While it runs it samples what the chat shows
// every 100 ms and reports every glitch it sees: a message that vanishes and
// comes back, one shown twice, one the owner sent that never shows, another
// session's messages under the open one, raw Markdown on screen, the view
// jumping away from the newest message. Screenshots go to --out.
//
//   npm run check:chat -- --out=/some/folder
//
// It runs in agent test mode (src/shared/agent-test.ts): hidden windows, a
// throwaway profile and HOME, and links logged instead of opened, so nothing
// reaches the owner's screen. Needs Electron's binary (not in CI); exits 1
// when it finds a glitch.

import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { argv, env, exit } from "node:process";
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core";
import { z } from "zod";
import { AGENT_TEST_FLAG, electronArgs } from "../src/shared/agent-test.ts";
import { ownerWords } from "../src/shared/conversation.ts";

const HERE = resolve(import.meta.dirname, "..");
const outArg = argv.find((a) => a.startsWith("--out="));
const OUT = outArg ? outArg.slice("--out=".length) : mkdtempSync(join(tmpdir(), "la-chat-shots-"));
mkdirSync(OUT, { recursive: true });
const ELECTRON = join(HERE, "node_modules", ".bin", "electron");

const work = realpathSync(mkdtempSync(join(tmpdir(), "la-chat-")));
const dataDir = join(work, "data");
mkdirSync(dataDir, { recursive: true });
const stateFile = join(work, "t3.json");
// The app's HOME is a throwaway folder too; conversations need a project folder inside it.
const home = join(work, "home");
const project = join(home, "project");
mkdirSync(project, { recursive: true });
writeFileSync(
  join(dataDir, "settings.json"),
  JSON.stringify({
    doIt: "t3code",
    agentProject: project,
    companion: true,
    arrival: "off",
    github: false,
    // The app as it is after the onboarding tour, which otherwise covers the window.
    tour: { welcomed: true, steps: { ai: "done", apps: "done", about: "done", proof: "done", brief: "done" } },
  }),
);
const now = Date.now();
const briefsFile = join(work, "briefs.json");
const BRIEFS = [
  {
    title: "Morning brief · synthetic",
    job: "morning-brief",
    createdAt: new Date(now - 3_600_000).toISOString(),
    body: "# Morning brief\n## Today\n- **10:00** A synthetic meeting\n\n## Journal\n1. What did you dream, even a fragment?\n2. What would make today feel finished?\n",
  },
  {
    title: "Night brief · synthetic",
    job: "night-brief",
    createdAt: new Date(now - 7_200_000).toISOString(),
    body: "# Night brief\n## Today\n- A synthetic day.\n\n## Check-in\n1. What resonated with you today?\n2. Any what-if ideas?\n",
  },
];
/** A newer morning brief that shows up mid-run. */
const NEW_BRIEF = {
  title: "Morning brief · synthetic, the next one",
  job: "morning-brief",
  createdAt: new Date(now - 60_000).toISOString(),
  body: "# Morning brief\n## Journal\n1. How did you sleep?\n",
};
writeFileSync(briefsFile, JSON.stringify(BRIEFS));

const fakeEnv = {
  ...env,
  HOME: home,
  FAKE_T3_STATE: stateFile,
  FAKE_T3_LATENCY_MS: env.FAKE_T3_LATENCY_MS ?? "900",
  FAKE_T3_SEND_LAG_MS: env.FAKE_T3_SEND_LAG_MS ?? "2000",
  FAKE_T3_REPLY_MS: env.FAKE_T3_REPLY_MS ?? "7000",
};

let current: ElectronApplication | undefined;
async function launch(): Promise<{ app: ElectronApplication; win: Page }> {
  const app = await electron.launch({
    executablePath: ELECTRON,
    cwd: HERE,
    args: electronArgs(
      ".",
      AGENT_TEST_FLAG,
      `--data-dir=${dataDir}`,
      `--briefs-file=${briefsFile}`,
      `--t3-bin=${join(HERE, "test/e2e/fake-t3.ts")}`,
    ),
    env: fakeEnv,
  });
  current = app;
  const win = await app.firstWindow();
  await win.waitForSelector("#app, .app", { timeout: 15_000 });
  await win.setViewportSize({ width: 1280, height: 860 }).catch(() => undefined);
  await watchStability(win);
  return { app, win };
}

/**
 * Counts shown messages the page takes off and puts back while their session
 * stays open: a chat that re-draws everything on each poll or streamed word
 * blinks and re-lays out even when the words look the same. Also numbers each
 * message node, so a sample can tell a kept node from a new copy.
 */
async function watchStability(win: Page): Promise<void> {
  await win.evaluate(() => {
    const ids = new WeakMap<Node, number>();
    let n = 0;
    Reflect.set(window, "__nodeId", (node: Node) => {
      if (!ids.has(node)) ids.set(node, ++n);
      return ids.get(node);
    });
    Reflect.set(window, "__remounts", 0);
    new MutationObserver((records) => {
      for (const r of records) {
        // Only a message taken out of the conversation it belongs to; a whole drawer swapped for another session doesn't count.
        if (!(r.target instanceof Element) || !r.target.matches(".ss-col")) continue;
        for (const node of r.removedNodes)
          if (node instanceof Element && node.matches(".ss-msg:not(.ss-typing)") && ids.has(node))
            Reflect.set(window, "__remounts", Number(Reflect.get(window, "__remounts")) + 1);
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
}

const SampleSchema = z.object({
  t: z.number(),
  header: z.string(),
  sel: z.string(),
  msgs: z.array(z.object({ role: z.string(), text: z.string() })),
  raw: z.array(z.string()),
  atBottom: z.boolean(),
  focused: z.string(),
  draft: z.string(),
  /** Each shown message: a stable number for its DOM node, and where it sits. */
  nodes: z.array(z.object({ id: z.number(), top: z.number(), height: z.number() })),
  /** Shown messages taken off the page while their session stayed open (re-drawn rather than updated), so far. */
  remounts: z.number(),
});
type Sample = z.infer<typeof SampleSchema>;
const samples: Sample[] = [];
let sampling = false;

async function sample(win: Page): Promise<void> {
  const got: unknown = await win
    .evaluate(() => {
      const chat = document.querySelector(".sess.open");
      const box = chat?.querySelector(".ss-msgs");
      const msgs = [...(chat?.querySelectorAll(".ss-msg:not(.ss-typing)") ?? [])].map((m) => ({
        role: m.classList.contains("ss-you") ? "you" : "agent",
        text:
          (m.querySelector(".md") ?? m).textContent
            ?.replace(/^Employee 0/, "")
            .replace(/^Answer to “[^”]*”/, "")
            .trim() ?? "",
      }));
      // Markdown markers a person would see as characters (not inside code).
      const raw = [...(chat?.querySelectorAll(".ss-agent") ?? [])]
        .map((m) => {
          const c = m.cloneNode(true);
          if (c instanceof Element) for (const code of c.querySelectorAll("code, pre")) code.remove();
          return c.textContent ?? "";
        })
        .filter((s) => /\*\*|\]\(|^\s*[-*] /m.test(s));
      const a = document.activeElement;
      return {
        t: Date.now(),
        header: chat?.querySelector(".ss-ch b")?.textContent ?? "",
        sel: chat?.querySelector(".ss-item.on b")?.textContent ?? "",
        msgs,
        raw,
        atBottom: !box || box.scrollTop + box.clientHeight >= box.scrollHeight - 4,
        focused: a instanceof HTMLTextAreaElement ? (a.dataset.draft ?? "textarea") : (a?.tagName ?? ""),
        draft: chat?.querySelector("textarea")?.value ?? "",
        nodes: [...(chat?.querySelectorAll(".ss-msg:not(.ss-typing)") ?? [])].map((m) => ({
          id: Number(Reflect.get(window, "__nodeId")?.(m) ?? 0),
          top: m instanceof HTMLElement ? m.offsetTop : 0,
          height: m instanceof HTMLElement ? m.offsetHeight : 0,
        })),
        remounts: Number(Reflect.get(window, "__remounts") ?? 0),
      };
    })
    .catch(() => undefined);
  const s = SampleSchema.safeParse(got);
  if (s.success) samples.push(s.data);
}

function startSampling(win: Page): () => Promise<void> {
  sampling = true;
  const loop = (async () => {
    while (sampling) {
      await sample(win);
      await win.waitForTimeout(100).catch(() => undefined);
    }
  })();
  return async () => {
    sampling = false;
    await loop;
  };
}

const shot = async (win: Page, name: string) => {
  await win.screenshot({ path: join(OUT, `${name}.png`) });
  console.log(`  screenshot ${name}.png`);
};

const ThreadsSchema = z.object({
  threads: z.record(z.string(), z.object({ title: z.string(), messages: z.array(z.object({ role: z.string(), text: z.string() })) })),
});
const sentToT3 = () => {
  const s = ThreadsSchema.parse(JSON.parse(readFileSync(stateFile, "utf8")));
  return Object.values(s.threads).flatMap((t) =>
    t.messages.filter((m) => m.role === "user").map((m) => ({ title: t.title, text: m.text.trim() })),
  );
};

async function typeInChat(win: Page, text: string): Promise<void> {
  const box = win.locator(".sess.open .ss-comp textarea");
  await box.click();
  await box.fill(text);
}

async function closeReader(win: Page): Promise<void> {
  if (!(await win.locator(".reader").count())) return;
  await win.keyboard.press("Escape");
  await win.waitForSelector(".reader", { state: "detached", timeout: 5000 }).catch(() => undefined);
}

async function answerInBrief(win: Page, briefIndex: number, text: string, title?: string): Promise<void> {
  // Can the answer box be reached with the drawer up? Scroll it into view, as a person would.
  if (await win.locator(".sess.open").count()) {
    const box = win.locator(".reader textarea[data-draft]").first();
    const covered = await box
      .evaluate((el) => {
        // As a person would: scroll the page until the box is near the top.
        el.scrollIntoView({ block: "start" });
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!top && !el.contains(top) && !!top.closest(".sess");
      })
      .catch(() => false);
    if (covered) note("with Sessions open, the brief's answer boxes sit under the drawer and can't be reached");
    await win.locator(".sess.open .ss-x").click();
    await win.waitForTimeout(400);
  }
  if (title) {
    await closeReader(win);
    await win.locator(`[data-brief][title="${title}"]`).first().click();
  } else {
    const inReader = await win.locator(".reader .rt[data-brief]").count();
    await (inReader ? win.locator(".reader .rt[data-brief]") : win.locator("[data-brief]")).nth(briefIndex).click();
  }
  await win.waitForSelector(".reader", { timeout: 5000 });
  const box = win.locator(".reader textarea[data-draft]").first();
  await box.click();
  await box.fill(text);
  await win.locator(".reader [data-send]").first().click();
}

/** The reply box's rules, as the owner meets them. Sends nothing. */
async function checkComposer(win: Page): Promise<void> {
  const box = win.locator(".sess.open .ss-comp textarea");
  const send = win.locator(".sess.open .ss-comp [data-compose-send]");
  const live = win.locator(".sess.open .ss-comp .mdlive");
  await box.click();
  await box.fill("");
  if (!(await send.isDisabled())) note("Send can be pressed with nothing typed");
  await win.keyboard.type("   ");
  if (!(await send.isDisabled())) note("Send can be pressed with only spaces typed");
  const before = sentToT3().length;
  await win.keyboard.press("Enter");
  await box.fill("");
  await win.keyboard.type("Synthetic **bold** words");
  await win.keyboard.press("Shift+Enter");
  await win.keyboard.type("and a `code` span");
  const value = await box.inputValue();
  if (!value.includes("\n")) note("Shift+Enter didn't make a new line in the reply box");
  if (await send.isDisabled()) note("Send stays off with words typed");
  if (!(await live.locator("strong").count()) || !(await live.locator("code").count()))
    note("what's typed doesn't show as Markdown while typing");
  await shot(win, "2a-typing-markdown");
  await box.fill("");
  if (await live.isVisible()) note("the Markdown preview stays up after the box is cleared");
  await win.waitForTimeout(1200);
  if (sentToT3().length !== before) note("Enter sent a reply with nothing in it");
}

/**
 * The owner scrolls up while a reply streams in, then does things that redraw
 * the window around the conversation (clicking in it, a refresh). The view must
 * stay where they put it, never jump to the top or the middle, and "Latest"
 * brings it back down.
 */
async function checkScrolledUp(win: Page): Promise<void> {
  const msgs = win.locator(".sess.open .ss-msgs");
  const room = await msgs.evaluate((el) => el.scrollHeight - el.clientHeight);
  if (room < 120) return console.log("  (the conversation isn't long enough to scroll yet)");
  await msgs.hover();
  await win.mouse.wheel(0, -Math.round(room / 2));
  await win.waitForTimeout(500);
  // A hidden window may not take wheel events: scroll it the way the page would see a person do it.
  if (await msgs.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2))
    await msgs.evaluate((el) => (el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2)));
  await win.waitForTimeout(300);
  const put = await msgs.evaluate((el) => el.scrollTop);
  await win.locator(".sess.open .ss-ch b").first().click();
  await win.keyboard.press("Meta+r");
  let moved = 0;
  let worst = put;
  for (let i = 0; i < 40; i++) {
    const top = await msgs.evaluate((el) => el.scrollTop).catch(() => put);
    if (Math.abs(top - put) > 4) {
      moved++;
      if (Math.abs(top - put) > Math.abs(worst - put)) worst = top;
    }
    await win.waitForTimeout(100);
  }
  if (moved) note(`the conversation moved from where the owner scrolled it (${put}px) to ${worst}px while a reply streamed in`);
  if (!(await win.locator(".sess.open .latest").isVisible())) note("no Latest button while scrolled up");
  await shot(win, "2b-scrolled-up");
  await win
    .locator(".sess.open .latest")
    .click()
    .catch(() => undefined);
  await win.waitForTimeout(400);
  if (!(await msgs.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 4)))
    note("Latest didn't bring the conversation back to the newest message");
}

const glitches: string[] = [];
const note = (g: string) => {
  if (!glitches.includes(g)) glitches.push(g);
  console.log(`  GLITCH: ${g}`);
};

/** Commenting, replies arriving and new briefs never open the chat by themselves. */
async function expectClosed(win: Page, when: string): Promise<void> {
  if (await win.locator(".sess.open").count()) note(`the chat opened by itself after ${when}`);
}

async function openFromPeek(win: Page): Promise<void> {
  if (!(await win.locator(".sess.open").count())) await win.locator(".ss-bar").click();
  await win.waitForSelector(".sess.open", { timeout: 15_000 });
}

const SavedSessionsSchema = z.array(
  z.object({ hidden: z.boolean().default(false), from: z.object({ kind: z.string(), briefTitle: z.string().optional() }) }),
);
/** The sessions the app keeps on disk: only ever the latest brief's conversation. */
function expectSessions(count: number, when: string, briefTitle?: string): void {
  const all = SavedSessionsSchema.parse(JSON.parse(readFileSync(join(dataDir, "sessions.json"), "utf8")));
  const saved = all.filter((x) => !x.hidden);
  if (saved.length !== count) note(`${saved.length} sessions listed ${when}; expected ${count}`);
  if (briefTitle && saved[0]?.from.briefTitle !== briefTitle) note(`the session kept ${when} isn't the latest brief's`);
}

function analyse(): void {
  // 1. A message shown, then gone, then back (flicker), or gone for good (lost).
  const seenAt = new Map<string, number[]>();
  samples.forEach((s, i) => {
    for (const m of s.msgs) {
      const k = `${s.header}|${m.role}|${m.text.slice(0, 40)}`;
      seenAt.set(k, [...(seenAt.get(k) ?? []), i]);
    }
  });
  for (const [k, idx] of seenAt) {
    const header = k.split("|")[0] ?? "";
    const sameHeader = samples.map((s, i) => (s.header === header ? i : -1)).filter((i) => i >= 0);
    const first = idx[0] ?? 0;
    const after = sameHeader.filter((i) => i > first);
    const gaps = after.filter((i) => !idx.includes(i));
    const back = gaps.some((g) => idx.some((j) => j > g));
    // Streaming text grows, so only whole messages that disappear count.
    if (back && k.includes("|you|")) note(`a message the owner sent vanished and came back: "${k.split("|")[2]}…"`);
  }
  // 2. The same message twice in one view.
  for (const s of samples) {
    const you = s.msgs.filter((m) => m.role === "you").map((m) => m.text);
    const dup = you.find((t, i) => you.indexOf(t) !== i);
    if (dup) note(`a sent message shows twice: "${dup.slice(0, 40)}…"`);
  }
  // 3. Another session's messages under the open one.
  for (const s of samples) if (s.sel && s.header && s.sel !== s.header) note(`the chat shows "${s.header}" while "${s.sel}" is selected`);
  // 4. Raw Markdown on screen.
  if (samples.some((s) => s.raw.length))
    note(`raw Markdown shows in agent messages, e.g. "${samples.find((s) => s.raw.length)?.raw[0]?.slice(0, 60)}"`);
  // 5. Messages re-drawn instead of updated: a shown message's node replaced, or an earlier one moving.
  const remounts = samples.at(-1)?.remounts ?? 0;
  if (remounts) note(`shown messages were re-drawn ${remounts} times instead of updated in place (the chat blinks)`);
  let replaced = 0;
  let shifted = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (!a || !b || a.header !== b.header || !a.header) continue;
    const kept = Math.min(a.nodes.length, b.nodes.length) - 1;
    // A message above that grew (a reply still streaming in) moves what follows it: that's expected.
    let grewAbove = false;
    for (let j = 0; j < kept; j++) {
      const x = a.nodes[j];
      const y = b.nodes[j];
      if (!x || !y) continue;
      if (x.id !== y.id) replaced++;
      else if (x.top !== y.top && !grewAbove) shifted++;
      if (x.height !== y.height) grewAbove = true;
    }
  }
  if (replaced) note(`earlier messages were swapped for new copies ${replaced} times`);
  if (shifted) note(`earlier messages moved ${shifted} times while new ones arrived`);
  // 6. The view not following new messages while the owner was at the bottom.
  let jumps = 0;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1];
    const b = samples[i];
    if (a && b && a.header === b.header && a.atBottom && !b.atBottom && b.msgs.length >= a.msgs.length) jumps++;
  }
  if (jumps > 2) note(`the chat stopped following the newest message ${jumps} times`);
}

async function main(): Promise<void> {
  console.log(`Chat check: screenshots in ${OUT}`);
  let { app, win } = await launch();
  let stop = startSampling(win);

  console.log("1. Answer a journal question in the morning brief: nothing opens");
  await answerInBrief(win, 0, "Synthetic dream: a library under water, books floating.");
  await win.waitForSelector(".ss-bar, .sess.open", { timeout: 15_000 });
  await win.waitForTimeout(2500);
  await expectClosed(win, "answering in a brief");
  await shot(win, "1-answered-peek-only");
  // The owner chooses to look: the peek bar at the bottom opens it.
  await openFromPeek(win);
  await win.waitForTimeout(2000);
  await shot(win, "1-first-reply-streaming");

  console.log("2a. The box: Send is off while empty, ⇧↩ is a new line, Markdown shows as it's typed");
  await checkComposer(win);

  console.log("2. Send while the reply is still streaming, and press ↩ twice");
  await typeInChat(win, "Synthetic follow-up one: what's on today?");
  await win.keyboard.press("Enter");
  await win.keyboard.press("Enter");
  await win.waitForTimeout(600);
  await typeInChat(win, `Synthetic long message. ${"This line is here to make the message long enough to wrap several times. ".repeat(8)}`);
  await win.keyboard.press("Meta+Enter");
  await win.waitForTimeout(1500);
  await shot(win, "2-sent-while-streaming");

  console.log("2b. Scroll up while a reply streams and the window redraws: the view stays where the owner put it");
  await checkScrolledUp(win);

  console.log("3. Comment on the same brief again: same session, nothing opens");
  await answerInBrief(win, 0, "Synthetic second thought: the books were all blank.");
  await win.waitForTimeout(2500);
  await expectClosed(win, "commenting a second time");
  expectSessions(1, "after commenting twice on one brief");

  console.log("4. A new brief arrives, and the owner answers it: still one session");
  writeFileSync(briefsFile, JSON.stringify([...BRIEFS, NEW_BRIEF]));
  await closeReader(win);
  await win.locator('[data-act="refresh"]').click();
  await win.waitForSelector(`[data-brief][title="${NEW_BRIEF.title}"]`, { timeout: 15_000 });
  await win.waitForTimeout(1500);
  await expectClosed(win, "a new brief arriving");
  expectSessions(1, "after a new brief arrived");
  await answerInBrief(win, 0, "Synthetic answer to the new brief: slept well.", NEW_BRIEF.title);
  await win.waitForTimeout(2500);
  await expectClosed(win, "answering the new brief");
  expectSessions(1, "after answering the new brief", NEW_BRIEF.title);
  await openFromPeek(win);
  await win.waitForTimeout(1500);
  const listed = await win.locator(".sess.open .ss-item").count();
  if (listed > 1) note(`Sessions lists ${listed} conversations; only the latest brief's should show`);
  await shot(win, "4-one-session");

  console.log("4b. With Sessions open, answer the night brief: the drawer moves to it, still one session");
  // The drawer stays up; the night brief is picked from the reader's list and answered above it.
  await win.locator(".reader .rt[data-brief]", { hasText: "Night" }).first().click();
  const nightBox = win.locator(".reader textarea[data-draft]").first();
  await nightBox.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await nightBox.fill("Synthetic check-in with the drawer up: the walk resonated.");
  // With the drawer up, the send button can sit under it; this step is about what happens after sending.
  await win.locator(".reader [data-send]").first().dispatchEvent("click");
  if (!(await win.locator(".sess.open").count())) note("Sessions closed while answering a brief with it open");
  await win.waitForTimeout(3500);
  expectSessions(1, "after answering another brief with Sessions open", BRIEFS[1]?.title);
  const nowShowing = (await win.locator(".sess.open .ss-ch b").first().textContent()) ?? "";
  if (!nowShowing.includes("Night brief"))
    note(`with Sessions open, the drawer still shows "${nowShowing}" after a newer brief's session replaced it`);
  if ((await win.locator(".sess.open .ss-item").count()) > 1) note("Sessions lists more than one brief conversation");
  await shot(win, "4b-moved-to-night");

  console.log("5. Wait for every reply to finish");
  await win.waitForTimeout(Number(fakeEnv.FAKE_T3_REPLY_MS) * 3 + 6000);
  await shot(win, "5-settled");
  await stop();

  // What the owner sent vs. what reached T3 Code.
  const sent = sentToT3();
  const twice = sent.filter((m, i) => sent.findIndex((x) => x.text === m.text) !== i);
  if (twice.length) note(`T3 Code got the same message ${twice.length + 1} times: "${twice[0]?.text.slice(0, 40)}…"`);

  console.log("6. Quit and reopen");
  await app.close();
  ({ app, win } = await launch());
  stop = startSampling(win);
  await win.locator('[data-act="agent"]').click();
  await win.waitForSelector(".sess.open .ss-msg", { timeout: 15_000 });
  await win.waitForTimeout(3000);
  await shot(win, "6-reopened");
  const shownYou = await win.locator(".sess.open .ss-you").allTextContents();
  const header = (await win.locator(".sess.open .ss-ch b").first().textContent()) ?? "";
  // Only the open conversation's own messages (an older brief's thread is no longer listed).
  for (const m of sent.filter((x) => header && x.title.endsWith(header)))
    if (!shownYou.some((t) => t.includes(ownerWords(m.text).text.slice(0, 30))))
      note(`after reopening, a sent message is missing: "${m.text.slice(0, 40)}…"`);

  console.log("7. The floating companion");
  await typeInChat(win, "Synthetic: ping me when you're done.");
  await win.keyboard.press("Enter");
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.getTitle() === "Life Journey") w.hide();
  });
  let companion: Page | undefined;
  for (let waited = 0; !companion && waited < Number(fakeEnv.FAKE_T3_REPLY_MS) + 45_000; waited += 500) {
    companion = app.windows().find((p) => p.url().includes("companion.html"));
    if (!companion) await new Promise((r) => setTimeout(r, 500));
  }
  if (companion) {
    await companion.waitForSelector(".cp .said, .cp .msgs", { timeout: 10_000 });
    await companion.waitForTimeout(800);
    await companion.screenshot({ path: join(OUT, "7-companion.png") });
    const said =
      (await companion
        .locator(".said")
        .textContent()
        .catch(() => "")) ?? "";
    if (/\*\*|\]\(/.test(said)) note(`the companion preview shows raw Markdown: "${said.slice(0, 60)}"`);
    await companion.locator(".said").click();
    await companion.waitForTimeout(1200);
    await companion.screenshot({ path: join(OUT, "7-companion-open.png") });
    const raw = await companion.locator(".m.agent").allTextContents();
    if (raw.some((t) => /\*\*|\]\(/.test(t))) note("the opened companion shows raw Markdown");
  } else console.log("  (the companion didn't come up in time)");
  await stop();
  await app.close();

  analyse();
  writeFileSync(join(OUT, "samples.json"), JSON.stringify(samples));
  console.log(glitches.length ? `\n${glitches.length} glitch(es):\n- ${glitches.join("\n- ")}` : "\nNo glitches seen.");
  rmSync(work, { recursive: true, force: true });
  exit(glitches.length ? 1 : 0);
}

main().catch(async (e: unknown) => {
  console.error(e);
  for (const w of current?.windows() ?? [])
    await w.screenshot({ path: join(OUT, `error-${w.url().split("/").pop() ?? "w"}.png`) }).catch(() => undefined);
  await current?.close().catch(() => undefined);
  rmSync(work, { recursive: true, force: true });
  exit(2);
});
