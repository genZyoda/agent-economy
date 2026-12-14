// Exposes the narrow LifeJourneyApi to the sandboxed window. Every call is a
// named IPC channel; arguments are plain data checked again in main.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { AppState, LifeJourneyApi } from "../shared/ipc.ts";

const api: LifeJourneyApi = {
  getState: () => ipcRenderer.invoke("la:getState"),
  onState(cb) {
    const listener = (_e: IpcRendererEvent, state: AppState) => cb(state);
    ipcRenderer.on("la:state", listener);
    return () => ipcRenderer.removeListener("la:state", listener);
  },
  refresh: () => ipcRenderer.invoke("la:refresh"),
  done: (id) => ipcRenderer.invoke("la:done", id),
  later: (id) => ipcRenderer.invoke("la:later", id),
  undo: (id) => ipcRenderer.invoke("la:undo", id),
  open: (url) => ipcRenderer.invoke("la:open", url),
  reveal: (path) => ipcRenderer.invoke("la:reveal", path),
  markSeen: () => ipcRenderer.invoke("la:markSeen"),
  setGithub: (on) => ipcRenderer.invoke("la:setGithub", on),
  setPinned: (on) => ipcRenderer.invoke("la:setPinned", on),
  setLaunchAtLogin: (on) => ipcRenderer.invoke("la:setLaunchAtLogin", on),
  saveConnections: (c) => ipcRenderer.invoke("la:saveConnections", c),
  signIn: (s) => ipcRenderer.invoke("la:signIn", s),
  signOut: (s) => ipcRenderer.invoke("la:signOut", s),
  reply: (briefId, key, r, att) => ipcRenderer.invoke("la:reply", briefId, key, r, att ?? []),
  attach: (bytes) => ipcRenderer.invoke("la:attach", bytes),
  chooseRepliesDir: () => ipcRenderer.invoke("la:chooseRepliesDir"),
  setArrival: (style) => ipcRenderer.invoke("la:setArrival", style),
  getArrival: () => ipcRenderer.invoke("la:getArrival"),
  openBrief: (id) => ipcRenderer.invoke("la:openBrief", id),
  dismissArrival: () => ipcRenderer.invoke("la:dismissArrival"),
  briefRead: (id) => ipcRenderer.invoke("la:briefRead", id),
  mergePull: (ask) => ipcRenderer.invoke("la:mergePull", ask),
  copyRoutinePrompt: (agent, routine) => ipcRenderer.invoke("la:copyRoutinePrompt", agent, routine),
  doIt: (id) => ipcRenderer.invoke("la:doIt", id),
  decideProposal: (ask) => ipcRenderer.invoke("la:decideProposal", ask),
  answerRun: (ask) => ipcRenderer.invoke("la:answerRun", ask),
  hideIntegration: (app, hidden) => ipcRenderer.invoke("la:hideIntegration", app, hidden),
  askItem: (ask) => ipcRenderer.invoke("la:askItem", ask),
  replyItem: (ask) => ipcRenderer.invoke("la:replyItem", ask),
  itemContext: (item) => ipcRenderer.invoke("la:itemContext", item),
  messageProposal: (id, text) => ipcRenderer.invoke("la:messageProposal", id, text),
  approvalSignOut: () => ipcRenderer.invoke("la:approvalSignOut"),
  openOwnerPage: () => ipcRenderer.invoke("la:openOwnerPage"),
  sessions: () => ipcRenderer.invoke("la:sessions"),
  session: (id) => ipcRenderer.invoke("la:session", id),
  sessionSend: (id, text, att) => ipcRenderer.invoke("la:sessionSend", id, text, att ?? []),
  sessionSeen: (id) => ipcRenderer.invoke("la:sessionSeen", id),
  setAgent: (a) => ipcRenderer.invoke("la:setAgent", a),
  setDoIt: (how) => ipcRenderer.invoke("la:setDoIt", how),
  getCompanion: () => ipcRenderer.invoke("la:getCompanion"),
  onCompanion(cb) {
    const listener = () => cb();
    ipcRenderer.on("la:companion", listener);
    return () => ipcRenderer.removeListener("la:companion", listener);
  },
  onSessions(cb) {
    const listener = (_e: IpcRendererEvent, threadId: unknown) => cb(typeof threadId === "string" ? threadId : "");
    ipcRenderer.on("la:sessions", listener);
    return () => ipcRenderer.removeListener("la:sessions", listener);
  },
  companionExpand: (on) => ipcRenderer.invoke("la:companionExpand", on),
  companionOpen: () => ipcRenderer.invoke("la:companionOpen"),
  companionClose: () => ipcRenderer.invoke("la:companionClose"),
  setCompanion: (on) => ipcRenderer.invoke("la:setCompanion", on),
  runUpdate: (version) => ipcRenderer.invoke("la:runUpdate", version),
  dismissUpdate: () => ipcRenderer.invoke("la:dismissUpdate"),
  tourEngines: () => ipcRenderer.invoke("la:tourEngines"),
  tourLookAgain: () => ipcRenderer.invoke("la:tourLookAgain"),
  tourWelcome: (show) => ipcRenderer.invoke("la:tourWelcome", show),
  tourAway: () => ipcRenderer.invoke("la:tourAway"),
  tourResume: () => ipcRenderer.invoke("la:tourResume"),
  tourStep: (step, state) => ipcRenderer.invoke("la:tourStep", step, state),
  tourSignIn: (engine) => ipcRenderer.invoke("la:tourSignIn", engine),
  tourFolder: () => ipcRenderer.invoke("la:tourFolder"),
  tourUseAi: (engine) => ipcRenderer.invoke("la:tourUseAi", engine),
  tourConnect: (app) => ipcRenderer.invoke("la:tourConnect", app),
  tourCheckApps: () => ipcRenderer.invoke("la:tourCheckApps"),
  tourAbout: (answers) => ipcRenderer.invoke("la:tourAbout", answers),
  tourTeach: (rule) => ipcRenderer.invoke("la:tourTeach", rule),
  tourProof: () => ipcRenderer.invoke("la:tourProof"),
  tourBrief: () => ipcRenderer.invoke("la:tourBrief"),
  tourReplay: () => ipcRenderer.invoke("la:tourReplay"),
  quickAdd: (title, today) => ipcRenderer.invoke("la:quickAdd", title, today),
  closeQuickAdd: () => ipcRenderer.invoke("la:closeQuickAdd"),
};

contextBridge.exposeInMainWorld("lifeJourney", api);
