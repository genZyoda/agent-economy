// What the app keeps on this Mac, in its own Application Support folder:
// settings (service addresses, no secrets), local done/later marks, the
// quick-add outbox, when the owner last caught up, and the sign-in tokens.
//
// Tokens live in tokens.json, readable only by the owner's account (0600 in a
// 0700 folder), the same way the kit keeps its back-office token for each
// engine. They are not in the Keychain: an app that isn't signed by an Apple
// developer account looks like a new app to the Keychain after every update,
// so macOS asked for the login password on every launch. The back-office token
// can only read; the planner token is the one the owner chose on its consent
// page. Tokens are never logged or shown.
import { app } from "electron";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
  /** Read pull requests, merges and deployments through the GitHub CLI (`gh`) on this Mac. */
  github: z.boolean().default(true),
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
  chmodSync(d, 0o700);
  return d;
}

export const dataDir = dir;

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
  rmSync(`${path}.tmp`, { force: true });
  writeFileSync(`${path}.tmp`, data, { mode: 0o600 });
  chmodSync(`${path}.tmp`, 0o600);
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

const SeenSchema = z.object({ lastSeenAt: z.string().nullable().default(null) });

/** When the owner last looked at "What you missed", kept on this Mac. */
export const seen = {
  get: (): string | null => readJson("seen.json", SeenSchema, { lastSeenAt: null }).lastSeenAt,
  set: (at: string) => writeJson("seen.json", { lastSeenAt: at }),
};

export const tokens = {
  read(): z.infer<typeof TokensSchema> {
    return readJson("tokens.json", TokensSchema, {});
  },
  get(service: Service): Grant | undefined {
    const g = this.read()[service];
    if (!g) return undefined;
    if (g.expiresAt !== null && g.expiresAt < Date.now() + 60_000) return undefined;
    return g;
  },
  set(service: Service, grant: Grant | undefined): void {
    const all = this.read();
    if (grant) all[service] = grant;
    else delete all[service];
    writeJson("tokens.json", all);
  },
  /** The earlier Keychain-encrypted file can't be read without a password prompt; drop it. */
  forgetLegacy(): void {
    rmSync(join(dir(), "tokens.bin"), { force: true });
  },
};
