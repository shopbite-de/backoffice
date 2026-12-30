/**
 * How much of the screen is left above the keyboard, as `--seen` and `--seen-top` on the page. Safari on iPhones lays the
 * keyboard over the page; everywhere else the page gets smaller by itself (viewport in nuxt.config.ts).
 */
export function useKeyboard() {
  const view = window.visualViewport;
  if (!view) return;
  const root = document.documentElement.style;
  let height = view.height;
  const put = () => {
    root.setProperty("--seen", `${view.height}px`);
    root.setProperty("--seen-top", `${view.offsetTop}px`);
    // the keyboard has come: the field that is written in stays above it
    if (view.height < height) {
      requestAnimationFrame(() => document.activeElement?.scrollIntoView?.({ block: "nearest" }));
    }
    height = view.height;
  };
  put();
  view.addEventListener("resize", put);
  view.addEventListener("scroll", put);
  onScopeDispose(() => {
    view.removeEventListener("resize", put);
    view.removeEventListener("scroll", put);
    root.removeProperty("--seen");
    root.removeProperty("--seen-top");
  });
}
