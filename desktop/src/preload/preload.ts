// Exposes the narrow LifeQueueApi to the sandboxed window. Every call is a
// named IPC channel; arguments are plain data checked again in main.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import type { AppState, LifeQueueApi } from "../shared/ipc.ts";

const api: LifeQueueApi = {
  getState: () => ipcRenderer.invoke("lq:getState"),
  onState(cb) {
    const listener = (_e: IpcRendererEvent, state: AppState) => cb(state);
    ipcRenderer.on("lq:state", listener);
    return () => ipcRenderer.removeListener("lq:state", listener);
  },
  refresh: () => ipcRenderer.invoke("lq:refresh"),
  done: (id) => ipcRenderer.invoke("lq:done", id),
  later: (id) => ipcRenderer.invoke("lq:later", id),
  undo: (id) => ipcRenderer.invoke("lq:undo", id),
  open: (url) => ipcRenderer.invoke("lq:open", url),
  setPinned: (on) => ipcRenderer.invoke("lq:setPinned", on),
  setLaunchAtLogin: (on) => ipcRenderer.invoke("lq:setLaunchAtLogin", on),
  saveConnections: (c) => ipcRenderer.invoke("lq:saveConnections", c),
  signIn: (s) => ipcRenderer.invoke("lq:signIn", s),
  signOut: (s) => ipcRenderer.invoke("lq:signOut", s),
  saveCheckin: (a) => ipcRenderer.invoke("lq:saveCheckin", a),
  quickAdd: (title, today) => ipcRenderer.invoke("lq:quickAdd", title, today),
  closeQuickAdd: () => ipcRenderer.invoke("lq:closeQuickAdd"),
};

contextBridge.exposeInMainWorld("lifeQueue", api);
