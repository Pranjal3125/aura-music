/** Draw once when motion is reduced or playback pauses. Hidden tabs do no drawing. */
export function startCanvasFrames(
  draw: (now: number, deltaSeconds: number, moving: boolean) => void,
  fps: number,
  isMoving: () => boolean = () => true,
) {
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0;
  let previous = 0;
  function update(now: number) {
    frame = 0;
    if (document.hidden) return;
    const moving = !motion.matches && isMoving();
    if (moving) frame = requestAnimationFrame(update);
    if (previous && moving && now - previous < 1000 / fps - 1) return;
    const delta = previous ? Math.min(0.08, (now - previous) / 1000) : 0;
    previous = now;
    draw(now, delta, moving);
  }
  function refresh() {
    cancelAnimationFrame(frame);
    previous = 0;
    if (!document.hidden) frame = requestAnimationFrame(update);
  }
  document.addEventListener('visibilitychange', refresh);
  motion.addEventListener('change', refresh);
  window.addEventListener('resize', refresh);
  refresh();
  return {
    refresh,
    stop() {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', refresh);
      motion.removeEventListener('change', refresh);
      window.removeEventListener('resize', refresh);
    },
  };
}
