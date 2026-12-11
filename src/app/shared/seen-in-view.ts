/**
 * Calls `onSeen` once `element` has been (almost) fully on screen, then stops
 * watching. The root is the viewport, and scroll containers clip the element,
 * so text cut off at the bottom of a dialog's scroll area does not count.
 * Without IntersectionObserver it counts as seen right away. Returns a
 * function that stops watching.
 */
export function watchSeenInView(element: Element, onSeen: () => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onSeen();
    return () => undefined;
  }
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      onSeen();
    },
    { threshold: 0.95 },
  );
  observer.observe(element);
  return () => observer.disconnect();
}
