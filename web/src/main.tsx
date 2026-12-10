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

const router = createRouter({ routeTree: rootRoute.addChildren([frontRoute, moreRoute]), scrollRestoration: false });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const queryClient = new QueryClient({
  defaultOptions: {
    // The page reloads its data after every action and when the owner comes back to the tab; one quiet retry for reads.
    queries: { retry: 1, refetchOnWindowFocus: true, staleTime: 15_000 },
    mutations: { retry: false },
  },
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
