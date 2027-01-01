/**
 * Calls `onSeen` once `end`, an empty element right after a text, has been on
 * screen, then stops watching. Watching the text itself would fail with large
 * text or on a sideways phone: a text taller than its scroll area never shows
 * completely. The root is the viewport, and scroll containers clip the element,
 * so text cut off at the bottom of a dialog's scroll area does not count.
 * Without IntersectionObserver it counts as seen right away. Returns a
 * function that stops watching.
 */
export function watchSeenInView(end: Element, onSeen: () => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onSeen();
    return () => undefined;
  }
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    onSeen();
  });
  observer.observe(end);
  return () => observer.disconnect();
}
