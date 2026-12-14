import { describe, it } from "node:test";
import { expect } from "./expect.ts";
import {
  DecideInput,
  decisionBody,
  decisionOutcome,
  decisionUrl,
  keepDecidedInbox,
  landedSignedIn,
  messageTarget,
  onBackOffice,
  backOfficeRequest,
  passIssueUrl,
  proposalMessage,
  proposalOpening,
  proposalsShown,
  runAnswerOutcome,
} from "../src/shared/decide.ts";
import { inboxBrief, type InboxItem, type Run } from "../src/shared/sources.ts";

const ORIGIN = "https://backoffice.example";
const approve = DecideInput.parse({ id: "inbox-1", decision: "approve" });
const reject = DecideInput.parse({ id: "inbox-1", decision: "reject", note: "  not this week  " });

describe("deciding a proposal sends what the approval page sends", () => {
  it("posts to the page's own decide route on this back office", () => {
    expect(decisionUrl(`${ORIGIN}/`, "inbox-1")).toBe(`${ORIGIN}/v1/mirror/inbox/inbox-1/decision`);
  });

  it("sends the note only when there is one, trimmed", () => {
    expect(JSON.parse(decisionBody(approve))).toEqual({ decision: "approve" });
    expect(JSON.parse(decisionBody(reject))).toEqual({ decision: "reject", note: "not this week" });
  });

  it("refuses ids and decisions the page would never send", () => {
    expect(DecideInput.safeParse({ id: "../owner/key", decision: "approve" }).success).toBe(false);
    expect(DecideInput.safeParse({ id: "inbox-1", decision: "maybe" }).success).toBe(false);
    expect(DecideInput.safeParse({ id: "inbox-1", decision: "approve", note: "x".repeat(1001) }).success).toBe(false);
  });
});

describe("the card says how a decision ended", () => {
  it("shows Approved ✓ or Rejected once the back office saved it", () => {
    expect(decisionOutcome(approve, 200, { item: { status: "approved" } })).toEqual({
      ok: true,
      status: "approved",
      message: "Approved ✓",
    });
    expect(decisionOutcome(reject, 200, { item: { status: "rejected" } })).toEqual({ ok: true, status: "rejected", message: "Rejected" });
  });

  it("asks to sign in again when the session is gone", () => {
    const out = decisionOutcome(approve, 401, { error: { code: "unauthenticated", message: "Sign in." } });
    expect(out.ok).toBe(false);
    expect(out.signedOut).toBe(true);
  });

  it("keeps the back office's words for a conflict, and says Didn't save otherwise", () => {
    expect(decisionOutcome(approve, 409, { error: { code: "conflict", message: "This item was already rejected." } }).message).toBe(
      "This item was already rejected.",
    );
    expect(decisionOutcome(approve, 500, "<html>").message).toBe("Didn't save. Try again.");
    expect(decisionOutcome(approve, 200, { item: { status: "pending" } }).ok).toBe(false);
    expect(decisionOutcome(approve, 200, null).ok).toBe(false);
  });
});

describe("the sign-in window stays on the back office", () => {
  it("allows only this back office's pages", () => {
    expect(onBackOffice(ORIGIN, `${ORIGIN}/login?returnTo=%2F`)).toBe(true);
    expect(onBackOffice(ORIGIN, "https://backoffice.example.evil.test/login")).toBe(false);
    expect(onBackOffice(ORIGIN, "http://backoffice.example/login")).toBe(false);
    expect(onBackOffice(ORIGIN, "javascript:alert(1)")).toBe(false);
  });

  it("lets the owner page's own requests reach its change feed's socket on the same host, and nothing else", () => {
    const home = new URL(ORIGIN);
    const wsScheme = home.protocol === "https:" ? "wss:" : "ws:";
    expect(backOfficeRequest(ORIGIN, `${ORIGIN}/v1/pages/front`)).toBe(true);
    expect(backOfficeRequest(ORIGIN, `${wsScheme}//${home.host}/v1/changes`)).toBe(true);
    expect(backOfficeRequest(ORIGIN, `${wsScheme === "wss:" ? "ws:" : "wss:"}//${home.host}/v1/changes`)).toBe(false);
    expect(backOfficeRequest(ORIGIN, `${wsScheme}//evil.example/v1/changes`)).toBe(false);
    expect(backOfficeRequest(ORIGIN, `${wsScheme}//user:pw@${home.host}/v1/changes`)).toBe(false);
    expect(onBackOffice(ORIGIN, `${wsScheme}//${home.host}/v1/changes`)).toBe(false);
  });

  it("is signed in once it lands on the approval page itself", () => {
    expect(landedSignedIn(ORIGIN, `${ORIGIN}/`)).toBe(true);
    expect(landedSignedIn(ORIGIN, `${ORIGIN}/login`)).toBe(false);
    expect(landedSignedIn(ORIGIN, "https://elsewhere.example/")).toBe(false);
  });
});

describe("messages to the agent behind a proposal", () => {
  const ref = { id: "inbox-7", title: "Always   run the system test", agent: "cto · for cto · memory", runId: "run-3" };

  it("puts the owner's words first and names the proposal", () => {
    const m = proposalMessage(ref, "  Why both suites?  ");
    expect(m).toMatch(/^Why both suites\?\n\n\(About your proposal in my inbox, item inbox-7: "Always run the system test"\./);
    expect(m).toMatch(/still in the inbox/);
  });

  it("opens a conversation with Employee 0 when the run has no thread, keeping decisions with the owner", () => {
    const m = proposalOpening(ref, "Ask cto why.");
    expect(m).toMatch(/proposal inbox-7 \(cto · for cto · memory, run run-3\)/);
    expect(m).toMatch(/Approving and rejecting stay with me\./);
    expect(m.endsWith("Ask cto why.")).toBe(true);
  });

  it("says where a message goes before it is sent", () => {
    expect(messageTarget({ agent: "cto", threadUrl: "t3-thread://v2/env/th1" }, true)).toMatch(/thread of the run that filed it/);
    expect(messageTarget({ agent: "cto" }, true)).toMatch(/Employee 0/);
    expect(messageTarget({ agent: "cto" }, false)).toMatch(/note on your decision/);
  });
});

describe("decided cards stay where they were", () => {
  it("keeps a decided proposal in its place after a refresh drops it", () => {
    const a = { id: "a", at: "2026-01-05T10:00:00Z" };
    const b = { id: "b", at: "2026-01-05T09:00:00Z" };
    const c = { id: "c", at: "2026-01-05T08:00:00Z" };
    expect(proposalsShown([a, c], { b }).map((p) => p.id)).toEqual(["a", "b", "c"]);
    expect(proposalsShown([a, b, c], { b }).map((p) => p.id)).toEqual(["a", "b", "c"]);
  });
});

describe("the inbox brief carries what the buttons need", () => {
  const item = (id: string, runId?: string): InboxItem => ({
    id,
    kind: "memory",
    namespace: "cto",
    reason: "",
    agent: "cto",
    status: "pending",
    createdAt: "2026-01-05T10:00:00Z",
    payload: { body: `Proposal ${id}` },
    ...(runId ? { runId } : {}),
  });
  const run: Run = {
    id: "run-1",
    agent: "cto",
    status: "done",
    summary: "",
    needsDecision: "",
    job: "x",
    startedAt: "2026-01-05T09:00:00Z",
    updatedAt: "2026-01-05T09:30:00Z",
    threadUrl: "t3-thread://v2/env-1/thread-1",
  };

  it("gives each proposal its inbox id, its run and that run's thread", () => {
    const b = inboxBrief([item("i1", "run-1"), item("i2", "run-9"), item("i3")], `${ORIGIN}/`, [run]);
    const [p1, p2, p3] = b.proposals ?? [];
    expect(p1).toMatchObject({ id: "i1", runId: "run-1", threadUrl: "t3-thread://v2/env-1/thread-1" });
    expect(p2?.runId).toBe("run-9");
    expect(p2?.threadUrl).toBe(undefined);
    expect(p3?.runId).toBe(undefined);
  });
});

describe("the inbox pane after its last proposal is decided", () => {
  const base = { inboxInQueue: false, selected: true, folderShowsInbox: true, lastDecidedHereAt: 20, inboxLastSeenAt: 10 };
  it("stays up when the owner decided the last ones here", () => {
    expect(keepDecidedInbox(base)).toBe(true);
  });
  it("lets go while proposals are still in the queue, in another folder, or once deselected", () => {
    expect(keepDecidedInbox({ ...base, inboxInQueue: true })).toBe(false);
    expect(keepDecidedInbox({ ...base, folderShowsInbox: false })).toBe(false);
    expect(keepDecidedInbox({ ...base, selected: false })).toBe(false);
  });
  it("lets go when the queue was emptied elsewhere, after the last decision here", () => {
    expect(keepDecidedInbox({ ...base, lastDecidedHereAt: 5 })).toBe(false);
    expect(keepDecidedInbox({ ...base, lastDecidedHereAt: undefined })).toBe(false);
  });
});

describe("this Mac's pass", () => {
  const ask = DecideInput.parse({ id: "abc", decision: "approve" });
  it("treats a pass the back office no longer takes as signed out, so the app forgets it and nothing was decided", () => {
    const refused = { error: { code: "invalid_token", message: "The access token is invalid or has expired." } };
    expect(decisionOutcome(ask, 401, refused).signedOut).toBe(true);
    expect(runAnswerOutcome(401, refused).signedOut).toBe(true);
    expect(decisionOutcome(ask, 200, { item: { status: "approved" } }).ok).toBe(true);
  });
  it("asks for a new pass on this back office's own route", () => {
    expect(passIssueUrl("https://back.example/")).toBe("https://back.example/v1/connections/app-pass");
  });
});
