// Keeping the owner's place. When they decide something, the page reloads
// its data in the background (so counts, the headline and the harbour catch
// up), and the item they decided drops out of the new data. It stays where it
// was, showing what they chose, until they leave the page.

/**
 * The new list, with each settled item from the previous one that the new list no longer has put back where it was:
 * after the item it followed, or first when it led the list.
 */
export function keepSettled<T extends { id: string }>(previous: readonly T[], next: readonly T[], settled: ReadonlySet<string>): T[] {
  const present = new Set(next.map((item) => item.id));
  const result = [...next];
  previous.forEach((item, index) => {
    if (present.has(item.id) || !settled.has(item.id)) return;
    let at = 0;
    for (let before = index - 1; before >= 0; before--) {
      const neighbour = previous[before];
      const found = neighbour ? result.findIndex((r) => r.id === neighbour.id) : -1;
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    result.splice(at, 0, item);
    present.add(item.id);
  });
  return result;
}
