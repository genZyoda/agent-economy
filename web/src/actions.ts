// How a button on the front page does its work: it calls the Worker, and
// once that saved, marks its item settled (so the item keeps its place and
// shows what the owner chose) and reloads the page's data in the background.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import type { ActionError } from "./api.ts";
import { HoldContext } from "./stay-put.ts";

/**
 * Marks an item settled: it stays where it is, showing its result, even after the reload drops it from the data. With
 * `kept` false it is let go again (a question asked anew after it was answered).
 */
export const SettleContext = createContext<(id: string, kept?: boolean) => void>(() => {});

/** Both pages' data sit under one key, so an action on either reloads both. */
export const PAGES = ["page"] as const;
export const FRONT_PAGE = [...PAGES, "front"] as const;
export const MORE_PAGE = [...PAGES, "more"] as const;
export const VIEW_PAGE = (name: string) => [...PAGES, "view", name] as const;

/**
 * One action for one item. `settles` is the item to keep in the list once it saved (a decided proposal, an answered
 * question, a revoked connection), or null when the item stays in the data anyway (a reaction, an undo). `anchor` is
 * the id of the item's element, held where it is on the screen from the click on.
 */
export function useAction<I>(perform: (input: I) => Promise<void>, { settles, anchor }: { settles: string | null; anchor: string }) {
  const queryClient = useQueryClient();
  const settle = useContext(SettleContext);
  const hold = useContext(HoldContext);
  return useMutation<void, ActionError, I>({
    mutationFn: perform,
    onMutate: () => hold(anchor),
    onSuccess: () => {
      if (settles !== null) settle(settles);
      void queryClient.invalidateQueries({ queryKey: PAGES });
    },
  });
}
