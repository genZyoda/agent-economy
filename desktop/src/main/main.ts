// Life Queue's main process: the menu-bar icon with the "now" count, the
// main window, the pin-to-float mode, the quick-add hotkey, launch at login,
// sign-in and the refresh loop. Windows are sandboxed, isolated and load only
// the app's own files; links open in the default browser.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  session,
  shell,
  Tray,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
  type Rectangle,
} from "electron";
import { z } from "zod";
import { dayOf } from "../shared/dates.ts";
import { demoBackOffice, demoPlanner } from "../shared/demo.ts";
import type { AppState, ServiceName } from "../shared/ipc.ts";
import type { QueueView, Snapshot } from "../shared/model.ts";
import { buildView, pruneLocal } from "../shared/rank.ts";
import { mapBackOffice, mapPlanner } from "../shared/sources.ts";
import { addPlannerItem, buildSnapshot, canWritePlanner, completePlannerItem, finishSnapshot } from "./api.ts";
import { signIn } from "./oauth.ts";
import { takeScreenshots } from "./screenshots.ts";
import { checkins, local, outbox, settings, tokens, type Service } from "./store.ts";

const argv = process.argv.slice(1);
const DEMO = argv.includes("--demo");
// Screenshots only ever show the synthetic demo, never the owner's real queue.
const SCREENSHOTS = argv.includes("--screenshots") && DEMO;
const outArg = argv.find((a) => a.startsWith("--out="));
const SHOTS_DIR = outArg ? outArg.slice("--out=".length) : join(process.cwd(), "screenshots");
const RENDERER = join(__dirname, "renderer");

if (DEMO) app.setPath("userData", join(app.getPath("temp"), `life-queue-demo-${process.pid}`));
const FIRST_INSTANCE = app.requestSingleInstanceLock();
if (!FIRST_INSTANCE) app.exit(0);

let tray: Tray | null = null;
let main: BrowserWindow | null = null;
let quick: BrowserWindow | null = null;
let snapshot: Snapshot | null = null;
let view: QueueView | null = null;
let pinned = false;
let unpinnedBounds: Rectangle | null = null;
let refreshing = false;
let refreshTimer: NodeJS.Timeout | null = null;
let pendingFocus: AppState["focus"];

// ------------------------------------------------------------------ data

const today = () => dayOf(new Date());

function emptySnapshot(): Snapshot {
  return {
    day: today(),
    asOf: new Date().toISOString(),
    items: [],
    events: [],
    tallies: { jobsDone: 0, toRead: 0, fyi: [] },
    status: { backOffice: { state: "unavailable", message: "Not set up" }, queueBrief: { state: "unavailable" }, connectors: {} },
    sources: ["agents"],
  };
}

function demoSnapshot(now: Date): Snapshot {
  const day = dayOf(now);
  const planner = mapPlanner(demoPlanner(day, now), day, "https://planner.example/");
  const office = mapBackOffice(demoBackOffice(day, now), day, now, "https://backoffice.example/");
  return finishSnapshot({
    day,
    asOf: now.toISOString(),
    items: [...planner.items, ...office.items],
    events: [...planner.events, ...office.events],
    tallies: office.tallies,
    status: { backOffice: { state: "ok" }, queueBrief: { state: "ok" }, connectors: { planner: { state: "ok" } } },
    sources: ["agents", "planner"],
    approvalPageUrl: "https://backoffice.example/",
    plannerUrl: "https://planner.example/",
  });
}

function recompute(): void {
  const now = new Date();
  const snap = snapshot ?? emptySnapshot();
  view = buildView(snap, local.get(), now);
  updateTray();
  broadcast();
}

async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  broadcast();
  try {
    const now = new Date();
    if (DEMO) {
      snapshot = demoSnapshot(now);
    } else {
      await flushOutbox();
      const s = settings.get();
      snapshot = await buildSnapshot(
        {
          backOffice: tokens.get("backOffice"),
          backOfficeOrigin: s.backOffice,
          planner: tokens.get("planner"),
          plannerApi: s.plannerApi,
          plannerPage: s.plannerPage,
        },
        dayOf(now),
        now,
      );
      // Forget marks for items that are gone, but only when both sources answered.
      if (snapshot.status.backOffice.state === "ok" && Object.values(snapshot.status.connectors).every((c) => c.state === "ok"))
        local.set(pruneLocal(local.get(), new Set(snapshot.items.map((i) => i.id)), snapshot.day, now));
    }
  } finally {
    refreshing = false;
    recompute();
    schedule();
  }
}

/** Every minute while the window is on screen, every five otherwise. */
function schedule(): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  const visible = !!main?.isVisible() && !main.isMinimized();
  refreshTimer = setTimeout(() => void refresh(), visible ? 60_000 : 5 * 60_000);
}

// ---------------------------------------------------------------- state

function connections(): AppState["connections"] {
  const s = settings.get();
  const planner = tokens.get("planner");
  return {
    plannerApi: s.plannerApi,
    plannerPage: s.plannerPage,
    backOffice: s.backOffice,
    planner: { signedIn: DEMO || !!planner, canWrite: DEMO || canWritePlanner(planner) },
    backOfficeSignedIn: DEMO || !!tokens.get("backOffice"),
    keychain: DEMO || tokens.available(),
  };
}

function state(): AppState {
  if (!view) recompute();
  const s = settings.get();
  const v = view ?? buildView(emptySnapshot(), { done: {}, later: {} }, new Date());
  const st: AppState = {
    view: v,
    pinned,
    launchAtLogin: s.launchAtLogin,
    hotkey: s.hotkey,
    demo: DEMO,
    outbox: outbox.get().length,
    refreshing,
    connections: connections(),
    checkin: checkins.get(v.snapshot.day),
    focus: pendingFocus,
  };
  pendingFocus = undefined;
  return st;
}

function broadcast(): void {
  if (main && !main.isDestroyed()) main.webContents.send("lq:state", state());
}

// ----------------------------------------------------------------- tray

function trayIcon() {
  const img = nativeImage.createFromPath(join(__dirname, "assets", "trayTemplate.png"));
  img.setTemplateImage(true);
  return img;
}

function updateTray(): void {
  if (!tray || !view) return;
  tray.setTitle(view.count > 0 ? ` ${view.count}` : "", { fontType: "monospacedDigit" });
  tray.setToolTip(view.count > 0 ? `Life Queue · ${view.count} to zero` : "Life Queue · nothing needs you");
  tray.setContextMenu(trayMenu());
}

function trayMenu(): Menu {
  const v = view;
  const s = settings.get();
  const c = connections();
  const top = (v?.ranked ?? []).filter((i) => i.group === "needs-you").slice(0, 5);
  const items: MenuItemConstructorOptions[] = [
    { label: v && v.count > 0 ? `${v.count} to zero` : "Nothing needs you", enabled: false },
    ...top.map((i, n) => ({
      label: `${n + 1}.  ${i.title.length > 54 ? `${i.title.slice(0, 53)}…` : i.title}`,
      sublabel: i.why,
      click: () => showMain({ itemId: i.id }),
    })),
    { type: "separator" },
    { label: "Open Life Queue", accelerator: "CommandOrControl+O", click: () => showMain() },
    ...(s.plannerApi || DEMO ? [{ label: "Quick add to planner…", accelerator: s.hotkey, click: () => showQuickAdd() }] : []),
    { label: "Calendar", click: () => showMain({ calendar: true }) },
    { label: "Night check-in", click: () => showMain({ mode: "night" }) },
    { label: "Float on top", type: "checkbox", checked: pinned, click: () => setPinned(!pinned) },
    { type: "separator" },
    {
      label: c.backOfficeSignedIn ? "Back office: connected (read only)" : "Back office: sign in…",
      click: () => (c.backOfficeSignedIn ? showMain({ settings: true }) : void startSignIn("backOffice")),
    },
    ...(s.plannerApi || DEMO
      ? [
          {
            label: c.planner.signedIn ? `Planner: connected${c.planner.canWrite ? "" : " (read only)"}` : "Planner: sign in…",
            click: () => (c.planner.signedIn ? showMain({ settings: true }) : void startSignIn("planner")),
          },
        ]
      : []),
    { label: "Connections…", click: () => showMain({ settings: true }) },
    { label: "Launch at login", type: "checkbox", checked: s.launchAtLogin, click: () => setLaunchAtLogin(!s.launchAtLogin) },
    { label: "Refresh now", accelerator: "CommandOrControl+R", click: () => void refresh() },
    { type: "separator" },
    { label: "Quit Life Queue", accelerator: "CommandOrControl+Q", click: () => app.quit() },
  ];
  return Menu.buildFromTemplate(items);
}

// -------------------------------------------------------------- windows

const webPreferences = () => ({
  preload: join(__dirname, "preload.js"),
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
  spellcheck: false,
  devTools: !app.isPackaged,
});

function harden(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    void openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!url.startsWith("file://")) e.preventDefault();
  });
  win.webContents.on("will-attach-webview", (e) => e.preventDefault());
}

function createMain(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1240,
    height: 780,
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: "Life Queue",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 18, y: 22 },
    backgroundColor: "#0b1530",
    webPreferences: webPreferences(),
  });
  harden(win);
  void win.loadFile(join(RENDERER, "index.html"));
  win.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
  win.on("show", () => {
    app.dock?.show();
    schedule();
  });
  win.on("hide", () => {
    if (!pinned) app.dock?.hide();
    schedule();
  });
  return win;
}

function showMain(focus?: AppState["focus"]): void {
  if (!main || main.isDestroyed()) main = createMain();
  pendingFocus = focus;
  const win = main;
  const reveal = () => {
    win.show();
    win.focus();
    broadcast();
  };
  if (win.webContents.isLoading()) win.once("ready-to-show", reveal);
  else reveal();
}

function setPinned(on: boolean): void {
  if (!main || main.isDestroyed()) main = createMain();
  pinned = on;
  const win = main;
  if (on) {
    unpinnedBounds = win.getBounds();
    const area = screen.getDisplayMatching(unpinnedBounds).workArea;
    win.setAlwaysOnTop(true, "floating");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setBounds({ width: 400, height: 640, x: area.x + area.width - 416, y: area.y + 16 }, true);
  } else {
    win.setAlwaysOnTop(false);
    win.setVisibleOnAllWorkspaces(false);
    if (unpinnedBounds) win.setBounds(unpinnedBounds, true);
  }
  if (!win.isVisible()) showMain();
  updateTray();
  broadcast();
}

function createQuickAdd(): BrowserWindow {
  const win = new BrowserWindow({
    width: 620,
    height: 132,
    show: false,
    frame: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: "#142650",
    roundedCorners: true,
    webPreferences: webPreferences(),
  });
  harden(win);
  void win.loadFile(join(RENDERER, "quickadd.html"));
  win.on("blur", () => win.hide());
  return win;
}

function showQuickAdd(): void {
  if (!quick || quick.isDestroyed()) quick = createQuickAdd();
  const win = quick;
  const cursor = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(cursor).workArea;
  win.setPosition(Math.round(area.x + (area.width - 620) / 2), Math.round(area.y + area.height * 0.22));
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const reveal = () => {
    win.show();
    win.focus();
    win.webContents.send("lq:quickadd-open", connections());
  };
  if (win.webContents.isLoading()) win.once("ready-to-show", reveal);
  else reveal();
}

// --------------------------------------------------------------- actions

async function openExternal(url: string): Promise<void> {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || u.protocol === "http:") await shell.openExternal(u.toString());
  } catch {
    /* not a link */
  }
}

function setLaunchAtLogin(on: boolean): void {
  settings.set({ ...settings.get(), launchAtLogin: on });
  if (app.isPackaged && !DEMO) app.setLoginItemSettings({ openAtLogin: on });
  updateTray();
  broadcast();
}

const PLANNER_SCOPES = ["planner:read", "planner:write"];
const BACK_OFFICE_SCOPES = ["mirror:read"];

async function startSignIn(service: ServiceName): Promise<{ ok: boolean; message?: string }> {
  if (DEMO) return { ok: true };
  const s = settings.get();
  const resource = service === "planner" ? s.plannerApi : s.backOffice ? `${s.backOffice.replace(/\/$/, "")}/v1` : "";
  if (!resource) {
    showMain({ settings: true });
    return { ok: false, message: "Add the address first." };
  }
  try {
    const grant = await signIn({
      resource,
      scopes: service === "planner" ? PLANNER_SCOPES : BACK_OFFICE_SCOPES,
      clientName: "Life Queue (this Mac)",
      openBrowser: (url) => openExternal(url),
    });
    // The back office token must never carry more than read access.
    if (service === "backOffice") grant.scopes = grant.scopes.filter((sc) => sc === "mirror:read");
    tokens.set(service, grant);
    void refresh();
    return { ok: true };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "The sign-in didn't finish." };
  } finally {
    updateTray();
    broadcast();
  }
}

async function flushOutbox(): Promise<void> {
  const grant = tokens.get("planner");
  if (!canWritePlanner(grant) || !grant) return;
  const left = [];
  for (const item of outbox.get()) {
    try {
      await addPlannerItem(grant, item);
    } catch {
      left.push(item);
    }
  }
  outbox.set(left);
}

async function quickAdd(title: string, todayFlag: boolean): Promise<{ ok: boolean; queued: boolean; message?: string }> {
  const item = {
    key: randomUUID(),
    title: title.trim().slice(0, 200),
    date: todayFlag ? today() : null,
    createdAt: new Date().toISOString(),
  };
  if (!item.title) return { ok: false, queued: false, message: "Type something first." };
  if (DEMO) return { ok: true, queued: false };
  const grant = tokens.get("planner");
  if (grant && canWritePlanner(grant)) {
    try {
      await addPlannerItem(grant, item);
      void refresh();
      return { ok: true, queued: false };
    } catch {
      /* fall through to the outbox */
    }
  }
  outbox.set([...outbox.get(), item]);
  broadcast();
  return {
    ok: true,
    queued: true,
    message:
      grant && canWritePlanner(grant)
        ? "Saved here; it'll reach the planner when it's back online."
        : "Saved on this Mac. Sign in to the planner with write access to send it.",
  };
}

async function markDone(id: string): Promise<void> {
  const item = snapshot?.items.find((i) => i.id === id);
  const l = local.get();
  l.done[id] = snapshot?.day ?? today();
  delete l.later[id];
  local.set(l);
  recompute();
  // Done on a planner task also completes it in the planner when allowed, but only
  // once the Undo window has passed, so Undo never has to reopen it remotely.
  const grant = tokens.get("planner");
  if (!DEMO && item?.planner && grant && canWritePlanner(grant)) {
    const target = item.planner;
    clearTimeout(pendingComplete.get(id)?.timer);
    const send = async () => {
      pendingComplete.delete(id);
      try {
        await completePlannerItem(grant, target.id, target.version);
      } catch {
        /* the local mark still holds; the next refresh shows the truth */
      }
    };
    pendingComplete.set(id, { timer: setTimeout(() => void send(), UNDO_WINDOW_MS), send });
  }
}

/** A little longer than the window's Undo toast (5 s). */
const UNDO_WINDOW_MS = 6_000;
const pendingComplete = new Map<string, { timer: ReturnType<typeof setTimeout>; send: () => Promise<void> }>();

/** On quit, send the completions still waiting out their Undo window. */
async function flushPendingCompletions(): Promise<void> {
  const waiting = [...pendingComplete.values()];
  for (const p of waiting) clearTimeout(p.timer);
  await Promise.allSettled(waiting.map((p) => p.send()));
}

function markLater(id: string): void {
  const l = local.get();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(6, 0, 0, 0);
  l.later[id] = tomorrow.toISOString();
  local.set(l);
  recompute();
}

function undo(id: string): void {
  const pending = pendingComplete.get(id);
  if (pending) {
    clearTimeout(pending.timer);
    pendingComplete.delete(id);
  }
  const l = local.get();
  delete l.done[id];
  delete l.later[id];
  local.set(l);
  recompute();
}

// ------------------------------------------------------------------ IPC

const Str = z.string().max(2000);
const ConnectionsInput = z.object({ plannerApi: Str, plannerPage: Str, backOffice: Str });
const ServiceInput = z.enum(["planner", "backOffice"]);
const Answers = z.record(z.string().max(40), z.string().max(4000));

function fromOurPage(e: IpcMainInvokeEvent): boolean {
  return (e.senderFrame?.url ?? "").startsWith("file://");
}

function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!fromOurPage(e)) throw new Error("Refused");
    return fn(...args);
  });
}

const httpsOrEmpty = (s: string) => {
  const t = s.trim().replace(/\/$/, "");
  if (!t) return "";
  const u = new URL(t);
  if (u.protocol !== "https:" && !(u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")))
    throw new Error("Use an https address.");
  return u.toString().replace(/\/$/, "");
};

function registerIpc(): void {
  handle("lq:getState", () => state());
  handle("lq:refresh", () => refresh());
  handle("lq:done", (id) => markDone(z.string().max(300).parse(id)));
  handle("lq:later", (id) => markLater(z.string().max(300).parse(id)));
  handle("lq:undo", (id) => undo(z.string().max(300).parse(id)));
  handle("lq:open", (url) => openExternal(Str.parse(url)));
  handle("lq:setPinned", (on) => setPinned(z.boolean().parse(on)));
  handle("lq:setLaunchAtLogin", (on) => setLaunchAtLogin(z.boolean().parse(on)));
  handle("lq:saveConnections", (raw) => {
    const c = ConnectionsInput.parse(raw);
    const prev = settings.get();
    const next = {
      ...prev,
      plannerApi: httpsOrEmpty(c.plannerApi),
      plannerPage: httpsOrEmpty(c.plannerPage),
      backOffice: httpsOrEmpty(c.backOffice),
    };
    // A changed address invalidates the token issued for the old one.
    if (next.plannerApi !== prev.plannerApi) tokens.set("planner", undefined);
    if (next.backOffice !== prev.backOffice) tokens.set("backOffice", undefined);
    settings.set(next);
    broadcast();
    void refresh();
  });
  handle("lq:signIn", (s) => startSignIn(ServiceInput.parse(s)));
  handle("lq:signOut", (s) => {
    const svc: Service = ServiceInput.parse(s);
    if (!DEMO) tokens.set(svc, undefined);
    void refresh();
  });
  handle("lq:saveCheckin", (a) => checkins.set(view?.snapshot.day ?? today(), Answers.parse(a)));
  handle("lq:quickAdd", (title, t) => quickAdd(Str.parse(title), z.boolean().parse(t)));
  handle("lq:closeQuickAdd", () => quick?.hide());
}

// ------------------------------------------------------------ lifecycle

let quitting = false;
app.on("before-quit", (e) => {
  quitting = true;
  if (pendingComplete.size === 0) return;
  e.preventDefault();
  void flushPendingCompletions().finally(() => app.quit());
});
app.on("second-instance", () => showMain());
app.on("activate", () => showMain());
app.on("window-all-closed", () => {
  /* stay in the menu bar */
});
app.on("will-quit", () => globalShortcut.unregisterAll());

app.whenReady().then(async () => {
  app.setName("Life Queue");
  // No window may ask for the camera, location, notifications or anything else.
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  registerIpc();

  tray = new Tray(trayIcon());
  tray.setIgnoreDoubleClickEvents(true);
  recompute();

  const s = settings.get();
  if (!globalShortcut.register(s.hotkey, showQuickAdd)) console.warn("Quick-add shortcut is taken by another app.");

  powerMonitor.on("resume", () => void refresh());
  powerMonitor.on("unlock-screen", () => void refresh());

  if (SCREENSHOTS) {
    await refresh();
    await takeScreenshots({
      outDir: SHOTS_DIR,
      showMain,
      setPinned,
      showQuickAdd,
      getMain: () => main,
      getQuick: () => quick,
      getTray: () => tray,
      trayMenu,
      markAllDone: () => {
        const l = local.get();
        for (const i of view?.ranked ?? []) if (i.group === "needs-you") l.done[i.id] = view?.snapshot.day ?? today();
        local.set(l);
        recompute();
      },
    });
    quitting = true;
    app.quit();
    return;
  }

  await refresh();
  // First launch, or nothing set up yet: open the window so there's something to see.
  const atLogin = app.getLoginItemSettings().wasOpenedAtLogin;
  if (DEMO || !s.backOffice || !atLogin) showMain();
});
