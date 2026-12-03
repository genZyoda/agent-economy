// What the app keeps on this Mac, in its own Application Support folder:
// settings (service addresses, no secrets), local done/later marks, the
// quick-add outbox, and the sign-in tokens. Tokens are encrypted with
// Electron safeStorage, whose key lives in the macOS Keychain, and are never
// written in plain text or logged.
import { app, safeStorage } from "electron";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { LocalState } from "../shared/model.ts";
import type { Grant } from "./oauth.ts";

export const SettingsSchema = z.object({
  /** The planner's REST resource, e.g. https://api.example.com/v1. */
  plannerApi: z.string().default(""),
  /** The planner page people open in a browser. */
  plannerPage: z.string().default(""),
  /** The back office origin; its approval page is the root. */
  backOffice: z.string().default(""),
  launchAtLogin: z.boolean().default(false),
  hotkey: z.string().default("Control+Alt+Space"),
});
export type Settings = z.infer<typeof SettingsSchema>;

const LocalSchema = z.object({
  done: z.record(z.string(), z.string()).default({}),
  later: z.record(z.string(), z.string()).default({}),
});

export const OutboxItemSchema = z.object({
  key: z.string(),
  title: z.string(),
  date: z.string().nullable(),
  createdAt: z.string(),
});
export type OutboxItem = z.infer<typeof OutboxItemSchema>;

const CheckinSchema = z.record(z.string(), z.record(z.string(), z.string()));

const GrantSchema = z.object({
  accessToken: z.string(),
  expiresAt: z.number().nullable(),
  scopes: z.array(z.string()),
  resource: z.string(),
});
const TokensSchema = z.object({ planner: GrantSchema.optional(), backOffice: GrantSchema.optional() });
export type Service = "planner" | "backOffice";

function dir(): string {
  const d = app.getPath("userData");
  if (!existsSync(d)) mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

function readJson<T>(name: string, schema: z.ZodType<T>, fallback: T): T {
  try {
    const parsed = schema.safeParse(JSON.parse(readFileSync(join(dir(), name), "utf8")));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

function writeAtomic(name: string, data: string | Buffer): void {
  const path = join(dir(), name);
  writeFileSync(`${path}.tmp`, data, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

const writeJson = (name: string, value: unknown) => writeAtomic(name, JSON.stringify(value, null, 2));

export const settings = {
  get: (): Settings => readJson("settings.json", SettingsSchema, SettingsSchema.parse({})),
  set: (next: Settings) => writeJson("settings.json", SettingsSchema.parse(next)),
};

export const local = {
  get: (): LocalState => readJson("local.json", LocalSchema, { done: {}, later: {} }),
  set: (next: LocalState) => writeJson("local.json", next),
};

export const outbox = {
  get: (): OutboxItem[] => readJson("outbox.json", z.array(OutboxItemSchema), []),
  set: (next: OutboxItem[]) => writeJson("outbox.json", next),
};

export const checkins = {
  get: (day: string): Record<string, string> => readJson("checkins.json", CheckinSchema, {})[day] ?? {},
  set: (day: string, answers: Record<string, string>) => {
    const all = readJson("checkins.json", CheckinSchema, {});
    all[day] = answers;
    writeJson("checkins.json", all);
  },
};

export const tokens = {
  available: () => safeStorage.isEncryptionAvailable(),
  read(): z.infer<typeof TokensSchema> {
    const path = join(dir(), "tokens.bin");
    if (!existsSync(path) || !safeStorage.isEncryptionAvailable()) return {};
    try {
      const parsed = TokensSchema.safeParse(JSON.parse(safeStorage.decryptString(readFileSync(path))));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  },
  get(service: Service): Grant | undefined {
    const g = this.read()[service];
    if (!g) return undefined;
    if (g.expiresAt !== null && g.expiresAt < Date.now() + 60_000) return undefined;
    return g;
  },
  set(service: Service, grant: Grant | undefined): void {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("The Keychain isn't available, so the app can't keep a sign-in safely.");
    const all = this.read();
    if (grant) all[service] = grant;
    else delete all[service];
    writeAtomic("tokens.bin", safeStorage.encryptString(JSON.stringify(all)));
  },
};
