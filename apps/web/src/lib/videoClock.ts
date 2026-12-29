// Zero-re-render pub/sub for the current video timestamp so ChatPanel's timestamp pill
// updates every second WITHOUT re-rendering App, RoomSidebar, VideoCallPanel, or SyncedPlayer!

type Listener = (wholeSec: number) => void;

let currentWholeSec = 0;
const listeners = new Set<Listener>();

export function publishVideoTime(sec: number): void {
  if (!Number.isFinite(sec)) return;
  const whole = Math.max(0, Math.floor(sec));
  if (whole === currentWholeSec) return;
  currentWholeSec = whole;
  for (const fn of listeners) {
    fn(whole);
  }
}

export function getCurrentVideoTime(): number {
  return currentWholeSec;
}

export function subscribeVideoTime(fn: Listener): () => void {
  listeners.add(fn);
  fn(currentWholeSec);
  return () => {
    listeners.delete(fn);
  };
}
