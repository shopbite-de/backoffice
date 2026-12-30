const SAME_PLACE = 40;
const DEAF_MS = 800;

/**
 * A nervous finger taps twice. When the first tap has changed the page, the second one must not hit what came there
 * instead: "Rückgängig" where "Sind weg" was, a button of the page behind a sheet that has closed, the next guest.
 *
 * | the tap                                                                            | counts |
 * | ---------------------------------------------------------------------------------- | ------ |
 * | farther than 40 px from the one before                                             | yes    |
 * | on the same button with the same words: "+15 Min." as fast as one can              | yes    |
 * | on something else, 0.8 s after the one before or later, and after the page changed | yes    |
 * | on something else, earlier                                                         | no     |
 * | with the keyboard: the focus says where it is                                      | yes    |
 *
 * `changed`: an answer came, something was opened or closed. The answer can be slow and the second tap even slower.
 */
export function useSecondTap() {
  let last: { x: number; y: number; on: Element | null; says: string } | null = null;
  let isFresh = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** the next 0.8 s; counted again whenever the page changes */
  function changed() {
    isFresh = true;
    clearTimeout(timer);
    timer = setTimeout(() => (isFresh = false), DEAF_MS);
  }
  /** a label and its field are one */
  const meant = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const on = target?.closest("button, a, input, select, label, summary") ?? target;
    return on instanceof HTMLLabelElement ? (on.control ?? on) : on;
  };
  function onClick(event: MouseEvent) {
    if (!event.detail) return;
    const on = meant(event);
    const says = on?.textContent ?? "";
    const { clientX: x, clientY: y } = event;
    const isThere = !!last && Math.hypot(x - last.x, y - last.y) <= SAME_PLACE;
    if (isFresh && isThere && !(last!.on === on && last!.says === says)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    last = { x, y, on, says };
    changed();
  }
  onMounted(() => document.addEventListener("click", onClick, true));
  onScopeDispose(() => {
    document.removeEventListener("click", onClick, true);
    clearTimeout(timer);
  });
  return { changed };
}
