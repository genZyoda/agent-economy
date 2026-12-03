// The one bridge between the window and the main process. The renderer gets
// exactly these calls through contextBridge and nothing else: no Node, no
// Electron, no network.
import type { QueueView } from "./model.ts";

export type ServiceName = "planner" | "backOffice";

export interface ConnectionInfo {
  plannerApi: string;
  plannerPage: string;
  backOffice: string;
  planner: { signedIn: boolean; canWrite: boolean };
  backOfficeSignedIn: boolean;
  keychain: boolean;
}

export interface AppState {
  view: QueueView;
  pinned: boolean;
  launchAtLogin: boolean;
  hotkey: string;
  demo: boolean;
  outbox: number;
  refreshing: boolean;
  connections: ConnectionInfo;
  checkin: Record<string, string>;
  /** Set when the window should open a given item or view. */
  focus?: { itemId?: string; mode?: "morning" | "night"; calendar?: boolean; settings?: boolean };
}

export interface LifeQueueApi {
  getState(): Promise<AppState>;
  onState(cb: (state: AppState) => void): () => void;
  refresh(): Promise<void>;
  done(itemId: string): Promise<void>;
  later(itemId: string): Promise<void>;
  undo(itemId: string): Promise<void>;
  open(url: string): Promise<void>;
  setPinned(pinned: boolean): Promise<void>;
  setLaunchAtLogin(on: boolean): Promise<void>;
  saveConnections(c: { plannerApi: string; plannerPage: string; backOffice: string }): Promise<void>;
  signIn(service: ServiceName): Promise<{ ok: boolean; message?: string }>;
  signOut(service: ServiceName): Promise<void>;
  saveCheckin(answers: Record<string, string>): Promise<void>;
  quickAdd(title: string, today: boolean): Promise<{ ok: boolean; queued: boolean; message?: string }>;
  closeQuickAdd(): Promise<void>;
}
