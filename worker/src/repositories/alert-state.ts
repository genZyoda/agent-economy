// When each alert path last worked, for the alert health signal: the last
// outage alert a receiver took, and the last Sentry delivery with a valid
// signature. Two small key-value records, not D1, so the outage path can
// record a send while the database is down. Only times are kept, never what
// an alert or a delivery said.
import { z } from "zod";

const KEYS = { outage: "alerts:outage-sent", sentry: "alerts:sentry-delivery" } as const;
export type AlertPath = keyof typeof KEYS;

/** A time already recorded this recently isn't written again, so a burst of deliveries costs one write. */
const MIN_GAP_MS = 5 * 60 * 1000;
/** A record no path refreshed in this long is forgotten. */
const KEEP_SECONDS = 90 * 24 * 60 * 60;

const At = z.iso.datetime();

export interface AlertStateRepo {
  /** When the path last worked, or null if it hasn't (or the record can't be read). */
  last(path: AlertPath): Promise<string | null>;
  /** Records that the path worked at `at`. Never throws: a health record must not break the path it describes. */
  mark(path: AlertPath, at: Date): Promise<void>;
}

export function alertStateRepo(kv: KVNamespace): AlertStateRepo {
  const last = async (path: AlertPath) => {
    try {
      const saved = At.safeParse(await kv.get(KEYS[path]));
      return saved.success ? saved.data : null;
    } catch {
      return null;
    }
  };
  return {
    last,
    async mark(path, at) {
      try {
        const before = await last(path);
        if (before !== null && at.getTime() - Date.parse(before) < MIN_GAP_MS) return;
        await kv.put(KEYS[path], at.toISOString(), { expirationTtl: KEEP_SECONDS });
      } catch {
        // Not recorded: the health signal shows an older time, and the alert itself already went.
      }
    },
  };
}
