// The approval page's own session, so the owner can approve or reject a
// proposal without leaving the app. Nothing new can decide: the owner signs in
// on the back office's real login page, in a window of its own, and the
// back office sets its usual approval-page cookie. That cookie lives only in
// an in-memory partition (gone when the app quits, never written to disk) that
// no other window uses. The sign-in window has no preload and no bridge, can't
// leave the back office, open windows or ask for permissions, and requests to
// any other site are cancelled. Main never reads the cookie or the key: the
// owner types the key into the back office's own form, and main only sends the
// approval page's decide request through that partition, with this back
// office's Origin, exactly as the page does.
import { BrowserWindow, session, type Session } from "electron";
import {
  decisionBody,
  decisionOutcome,
  decisionUrl,
  landedSignedIn,
  NOT_SAVED,
  onBackOffice,
  runAnswerBody,
  runAnswerOutcome,
  runAnswerUrl,
  type DecideAsk,
  type DecideOutcome,
  type RunAnswerOutcome,
} from "../shared/decide.ts";

/** No "persist:" prefix: Chromium keeps this partition in memory only. */
const PARTITION = "life-journey-approval-page";

let hardened = false;
let signedIn = false;
let signing: Promise<boolean> | undefined;
let signInWindow: BrowserWindow | undefined;

/** The partition, locked down the first time it is used. */
function approvalSession(origin: string): Session {
  const ses = session.fromPartition(PARTITION, { cache: false });
  if (!hardened) {
    hardened = true;
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on("will-download", (e) => e.preventDefault());
  }
  // Only this back office, re-checked on every request in case the address changed in Connections.
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !onBackOffice(origin, details.url) }));
  return ses;
}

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
  const win = new BrowserWindow({
    width: 460,
    height: 560,
    title: "Sign in to decide from Life Journey",
    // Shown below through show(), never by the constructor, so agent test mode can keep it (and its parent) off screen.
    show: false,
    ...(parent ? { parent } : {}),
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
  signInWindow = win;
  win.show();
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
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
      if (!win.isDestroyed()) win.destroy();
      resolve(ok);
    };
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
}

/** What hiding or restoring an integration came to. */
export interface HideOutcome {
  ok: boolean;
  message: string;
  signedOut?: boolean;
}

/**
 * Removes an integration from the app and the briefs, or restores it, through the approval page's session:
 * hiding is the owner's own choice, so no token can do it. Only hides: disconnecting happens in the harness.
 */
export async function hideThroughApprovalPage(origin: string, app: string, hidden: boolean): Promise<HideOutcome> {
  const ses = approvalSession(origin);
  let response: Response;
  try {
    response = await ses.fetch(`${origin.replace(/\/$/, "")}/v1/mirror/integrations/${encodeURIComponent(app)}/hidden`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", origin: new URL(origin).origin },
      body: JSON.stringify({ hidden }),
      redirect: "error",
      cache: "no-store",
    });
  } catch {
    return { ok: false, message: "Didn't save: couldn't reach your back office." };
  }
  if (response.status === 401 || response.status === 403) {
    signedIn = false;
    return { ok: false, signedOut: true, message: "Sign in again to change this." };
  }
  if (response.status === 409)
    return { ok: false, message: "You have too many integrations hidden. Restore one in Connections to hide another." };
  if (!response.ok) return { ok: false, message: "Didn't save. Try again." };
  return { ok: true, message: hidden ? "Removed from Life Journey and your briefs." : "Restored." };
}
