// The quick-add window: one line, Enter for the planner inbox, Cmd+Enter for
// today. It closes itself after a save; Esc closes it without one.
import type { LifeJourneyApi } from "../shared/ipc.ts";

declare global {
  interface Window {
    lifeJourney: LifeJourneyApi;
  }
}

const api = window.lifeJourney;
const form = document.getElementById("qa");
const input = document.getElementById("title");
const status = document.getElementById("status");

function say(text: string, warn = false): void {
  if (!status) return;
  status.textContent = text;
  status.className = `qa-status${warn ? " warn" : ""}`;
}

async function save(today: boolean): Promise<void> {
  if (!(input instanceof HTMLInputElement)) return;
  const title = input.value.trim();
  if (!title) return;
  const r = await api.quickAdd(title, today);
  if (!r.ok) return say(r.message ?? "Not added.", true);
  input.value = "";
  if (r.queued) {
    say(r.message ?? "Saved on this Mac.", true);
    window.setTimeout(() => void api.closeQuickAdd(), 2200);
  } else {
    say(today ? "Added for today." : "Added to the inbox.");
    window.setTimeout(() => void api.closeQuickAdd(), 700);
  }
}

form?.addEventListener("submit", (e) => e.preventDefault());
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") void api.closeQuickAdd();
  if (e.key === "Enter") {
    e.preventDefault();
    void save(e.metaKey);
  }
});
window.addEventListener("focus", () => {
  say("");
  if (input instanceof HTMLInputElement) input.focus();
});
if (input instanceof HTMLInputElement) input.focus();
