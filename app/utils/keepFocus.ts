/**
 * Changes what a page shows without dropping the keyboard focus. A browser takes it from a control that is moved,
 * mounted anew or gone: it goes back to the same control, to the one that has its id now, or else to `neighbour`.
 */
export async function keepFocus(change: () => void, neighbour: () => HTMLElement | null | undefined) {
  const used = document.activeElement as HTMLElement | null;
  change();
  await nextTick();
  if (!used || used === document.body || used === document.activeElement) return;
  (used.isConnected ? used : (document.getElementById(used.id) ?? neighbour()))?.focus();
}
