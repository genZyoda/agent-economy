// The approval page's own session, the fallback for Approve, Deny and run
// answers when this Mac has no pass (main/pass.ts) or the owner switched it
// off; signed in here, main asks for a new pass through this session. Without a pass: the owner signs in
// on the back office's real login page, in a window of its own, and the
// back office sets its usual approval-page cookie. That cookie lives only in
// an in-memory partition (gone when the app quits, never written to disk) that
// no other window uses. The sign-in window has no preload and no bridge, can't
// leave the back office, open windows or ask for permissions, and requests to
// any other site are cancelled. Main never reads the cookie or the key: the
// owner types the key into the back office's own form, and main only sends the
// approval page's decide request through that partition, with this back
// office's Origin, exactly as the page does.
//
// The owner page (the back office's own `/`, the screen the web and this app
// share) opens in a window just as locked down, on the same partition: one
// sign-in there or in the sign-in window serves both for the rest of the app run.
import { BrowserWindow, session, type Session } from "electron";
import {
  decisionBody,
  decisionOutcome,
  decisionUrl,
  landedSignedIn,
  NOT_SAVED,
  onBackOffice,
  backOfficeRequest,
  runAnswerBody,
  runAnswerOutcome,
  runAnswerUrl,
  type DecideAsk,
  type DecideOutcome,
  type RunAnswerOutcome,
} from "../shared/decide.ts";
import { ownerPageNavigation, ownerPageUrl, sessionFromLanding, type OwnerPageLink } from "../shared/owner-page.ts";

/** No "persist:" prefix: Chromium keeps this partition in memory only. */
const PARTITION = "life-journey-approval-page";

let hardened = false;
let signedIn = false;
let signing: Promise<boolean> | undefined;
let signInWindow: BrowserWindow | undefined;
let ownerWindow: BrowserWindow | undefined;
let ownerOrigin = "";
/** Ends a sign-in that is waiting, when the owner signed in on the owner page instead. */
let finishSigning: ((ok: boolean) => void) | undefined;

/** The partition, locked down the first time it is used. */
function approvalSession(origin: string): Session {
  const ses = session.fromPartition(PARTITION, { cache: false });
  if (!hardened) {
    hardened = true;
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on("will-download", (e) => e.preventDefault());
  }
  // Only this back office (and its change feed's socket), re-checked on every request in case the address changed in
  // Connections.
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !backOfficeRequest(origin, details.url) }));
  return ses;
}

/**
 * A window on the approval partition with no preload and no bridge: sandboxed,
 * no new windows, no webviews, no dev tools. Hidden until the caller shows it
 * (never by the constructor), so agent test mode can keep it, and any parent, off screen.
 */
function lockedWindow(ses: Session, o: { width: number; height: number; title: string; parent?: BrowserWindow }): BrowserWindow {
  const win = new BrowserWindow({
    ...o,
    show: false,
    backgroundColor: "#0b0b0c",
    autoHideMenuBar: true,
    webPreferences: {
      session: ses,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: false,
      javascript: true,
      safeDialogs: true,
      navigateOnDragDrop: false,
    },
  });
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
  return win;
}

/** Whether the owner page's window is open. */
export const ownerPageOpen = () => !!ownerWindow && !ownerWindow.isDestroyed();

/** Whether this app run holds an approval-page session. */
export const approvalSignedIn = () => signedIn;

/**
 * Opens the back office's login page in its own window. Resolves true once it
 * lands on the approval page (already signed in, or the owner signed in), and
 * false if the owner closes it first.
 */
export function signInToApprovalPage(origin: string, parent?: BrowserWindow): Promise<boolean> {
  if (signing) {
    signInWindow?.show();
    signInWindow?.focus();
    return signing;
  }
  const ses = approvalSession(origin);
  const win = lockedWindow(ses, { width: 460, height: 560, title: "Sign in to decide from Life Journey", ...(parent ? { parent } : {}) });
  signInWindow = win;
  win.show();
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const stayHome = (e: Electron.Event, url: string) => {
    if (!onBackOffice(origin, url)) e.preventDefault();
  };
  win.webContents.on("will-navigate", stayHome);
  win.webContents.on("will-redirect", stayHome);
  signing = new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      signedIn = ok || signedIn;
      signing = undefined;
      signInWindow = undefined;
      finishSigning = undefined;
      if (!win.isDestroyed()) win.destroy();
      // An owner page still showing the login form moves on to the page, signed in.
      if (ok && ownerWindow && !ownerWindow.isDestroyed() && sessionFromLanding(ownerOrigin, ownerWindow.webContents.getURL()) === false)
        void ownerWindow.loadURL(ownerOrigin).catch(() => undefined);
      resolve(ok);
    };
    finishSigning = finish;
    win.webContents.on("did-navigate", (_e, url) => {
      if (landedSignedIn(origin, url)) finish(true);
    });
    win.on("closed", () => finish(false));
    void win.loadURL(`${origin.replace(/\/$/, "")}/login`).catch(() => {
      /* a failed load shows Chromium's error page; closing the window ends it */
    });
  });
  return signing;
}

/**
 * Opens the owner page (the back office's own `/`) in its window, or brings
 * that window forward. Signed out, the back office shows its own login form
 * there; once the owner signs in, the session serves Approve, Deny and answers
 * too. A link to anywhere else goes to `leave` (main opens it through its
 * allowlist, in the browser or T3 Code, or tells the owner it can't); the
 * window itself never leaves the back office. `changed` hears when the
 * session's state changed.
 */
export function openOwnerPage(
  origin: string,
  leave: (where: Exclude<OwnerPageLink, { where: "stay" }>, from: BrowserWindow) => void,
  changed: () => void,
): BrowserWindow {
  const home = ownerPageUrl(origin);
  if (ownerWindow && !ownerWindow.isDestroyed() && ownerOrigin === home) {
    ownerWindow.show();
    ownerWindow.focus();
    return ownerWindow;
  }
  // The address changed in Connections: the old back office's window goes.
  if (ownerWindow && !ownerWindow.isDestroyed()) ownerWindow.destroy();
  const ses = approvalSession(origin);
  const win = lockedWindow(ses, { width: 1180, height: 820, title: "Owner page" });
  ownerWindow = win;
  ownerOrigin = home;
  // A new window is never made: a link meant for one goes where a click on it would (the back office's own pages
  // load in this window, on its session; anywhere else goes to main).
  win.webContents.setWindowOpenHandler(({ url }) => {
    const where = ownerPageNavigation(origin, url);
    if (where.where === "stay") void win.loadURL(url).catch(() => undefined);
    else leave(where, win);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    const where = ownerPageNavigation(origin, url);
    if (where.where === "stay") return;
    e.preventDefault();
    leave(where, win);
  });
  // A redirect off the back office is never followed, nor handed on.
  win.webContents.on("will-redirect", (e, url) => {
    if (ownerPageNavigation(origin, url).where !== "stay") e.preventDefault();
  });
  win.webContents.on("did-navigate", (_e, url) => {
    const now = sessionFromLanding(origin, url);
    if (now === undefined) return;
    // Signed in here while a sign-in window waits: that one is done too, and the press behind it goes ahead.
    if (now) finishSigning?.(true);
    if (now === signedIn) return;
    signedIn = now;
    changed();
  });
  win.on("closed", () => {
    if (ownerWindow === win) ownerWindow = undefined;
  });
  win.once("ready-to-show", () => {
    win.show();
    win.focus();
  });
  void win.loadURL(home).catch(() => {
    /* a failed load shows Chromium's error page; the owner closes the window or reloads */
  });
  return win;
}

/** Sends the approval page's decide request through its session. Never retries a decision on its own. */
export async function decideThroughApprovalPage(origin: string, ask: DecideAsk): Promise<DecideOutcome> {
  const ses = approvalSession(origin);
  let response: Response;
  try {
    response = await ses.fetch(decisionUrl(origin, ask.id), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", origin: new URL(origin).origin },
      body: decisionBody(ask),
      redirect: "error",
      cache: "no-store",
    });
  } catch {
    return { ok: false, message: `${NOT_SAVED} Couldn't reach your back office.` };
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON: decisionOutcome says it plainly.
  }
  const out = decisionOutcome(ask, response.status, body);
  if (out.signedOut) signedIn = false;
  return out;
}

/** Sends the approval page's answer request for one run through its session. Never retries an answer on its own. */
export async function answerThroughApprovalPage(
  origin: string,
  id: string,
  answer: string,
  expectedUpdatedAt: string,
): Promise<RunAnswerOutcome> {
  const ses = approvalSession(origin);
  let response: Response;
  try {
    response = await ses.fetch(runAnswerUrl(origin, id), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", origin: new URL(origin).origin },
      body: runAnswerBody(answer, expectedUpdatedAt),
      redirect: "error",
      cache: "no-store",
    });
  } catch {
    return { ok: false, message: "Didn't send: couldn't reach your back office. Your answer is still here." };
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Not JSON: runAnswerOutcome says it plainly.
  }
  const out = runAnswerOutcome(response.status, body);
  if (out.signedOut) signedIn = false;
  return out;
}

/** One JSON POST through the approval page's session, with this back office's Origin, as the page sends it. Never retried. */
export async function sessionPost(origin: string, url: string, body: string): Promise<{ status: number; body: unknown } | undefined> {
  const ses = approvalSession(origin);
  let response: Response;
  try {
    response = await ses.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", origin: new URL(origin).origin },
      body,
      redirect: "error",
      cache: "no-store",
    });
  } catch {
    return undefined;
  }
  let parsed: unknown = null;
  try {
    parsed = await response.json();
  } catch {
    // Not JSON.
  }
  return { status: response.status, body: parsed };
}

/** Ends the approval-page session here and on the back office, through the page's own sign-out. */
export async function signOutOfApprovalPage(origin: string): Promise<void> {
  const ses = approvalSession(origin);
  try {
    await ses.fetch(`${origin.replace(/\/$/, "")}/logout`, {
      method: "POST",
      headers: { origin: new URL(origin).origin, "content-type": "application/x-www-form-urlencoded" },
      body: "",
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    // Offline: the local cookie is cleared below, and the back office's session expires on its own.
  }
  await ses.clearStorageData();
  signedIn = false;
  // An open owner page goes back to the back office's login form.
  if (ownerWindow && !ownerWindow.isDestroyed()) void ownerWindow.loadURL(ownerOrigin).catch(() => undefined);
}
