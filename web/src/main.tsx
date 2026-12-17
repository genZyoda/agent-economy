// The front page's entry: TanStack Router for the owner page at `/` and its
// More page at `/more` (whose `?log=` filters the memory log in place),
// TanStack Query for reading each page and for every button's request.
// Rendered into <main id="root"> of the shell the Worker serves at both.
import "./zod-config.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./fonts.css";
import "virtual:page.css";
import { logFilter } from "../../worker/src/models/approval.ts";
import type { MemoryLogOp } from "../../worker/src/models/mirror.ts";
import { FrontPage } from "./front-page.tsx";
import { MorePage } from "./more-page.tsx";
import { ViewPage } from "./view-page.tsx";
import { PAGES } from "./actions.ts";
import { followChanges, liveUrl, readAgain } from "./live.ts";

const rootRoute = createRootRoute({ component: Outlet });

const frontRoute = createRoute({ getParentRoute: () => rootRoute, path: "/", component: FrontPage });

const moreRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/more",
  validateSearch: (search: Record<string, unknown>): { log?: MemoryLogOp } => {
    const log = logFilter(typeof search.log === "string" ? search.log : undefined);
    return log ? { log } : {};
  },
  component: MorePage,
});

const viewRoute = createRoute({ getParentRoute: () => rootRoute, path: "/views/$name", component: ViewPage });

const router = createRouter({ routeTree: rootRoute.addChildren([frontRoute, moreRoute, viewRoute]), scrollRestoration: false });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    // The page reloads its data after every action, when the back office says something changed (live.ts), and, while
    // it can't say (signed out, or a copy too old for its feed), when the owner comes back to the tab. One quiet retry.
    queries: { retry: 1, refetchOnWindowFocus: (query) => !live.feed.live || stale(query.state.dataUpdatedAt), staleTime: 15_000 },
    mutations: { retry: false },
  },
});

/** The page's date, sky and last-24-hours list come from when it was read: back after a while, read it again. */
const STALE_AFTER_MS = 10 * 60_000;
const stale = (readAt: number) => Date.now() - readAt > STALE_AFTER_MS;

const live = followChanges(liveUrl(location.origin), {
  readNow: () => void readAgain(queryClient, PAGES),
  markStale: () => void queryClient.invalidateQueries({ queryKey: PAGES, refetchType: "none" }),
  visible: () => document.visibilityState === "visible",
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") live.shown();
});

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
