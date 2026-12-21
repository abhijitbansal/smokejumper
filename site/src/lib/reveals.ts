/**
 * Watches [data-reveal] inside root. The first time an element is seen it gets .is-in and
 * CSS does the rest. Hidden only once the `js` class is on <html> (index.html sets it).
 */
export function watchReveals(root: ParentNode = document): () => void {
  const targets = () => root.querySelectorAll<HTMLElement>('[data-reveal]:not(.is-in)');
  if (!('IntersectionObserver' in window)) {
    targets().forEach((el) => el.classList.add('is-in'));
    return () => {};
  }
  let ran = false;
  const io = new IntersectionObserver(
    (entries) => {
      ran = true;
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        e.target.classList.add('is-in');
        io.unobserve(e.target); // once; never replays on the way back up
      }
    },
    { rootMargin: '0px 0px -8% 0px' },
  );
  targets().forEach((el) => io.observe(el));
  // Safety net: if the observer never reports (it always reports once on observe), nothing stays hidden.
  const fallback = window.setTimeout(() => {
    if (!ran) targets().forEach((el) => el.classList.add('is-in'));
  }, 2000);
  return () => {
    window.clearTimeout(fallback);
    io.disconnect();
  };
}
