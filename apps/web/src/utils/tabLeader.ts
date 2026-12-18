/**
 * Elects one browser tab to play notification sounds and show OS
 * notifications, so having jmail open in several tabs doesn't make every
 * new message chime several times. Uses the Web Locks API: the first tab to
 * request the lock holds it until it closes, then the next tab takes over.
 * Browsers without Web Locks treat every tab as the leader.
 */
let leader = false;
let requested = false;

export function startTabLeaderElection(): void {
  if (requested || typeof navigator === 'undefined' || !('locks' in navigator)) return;
  requested = true;
  void navigator.locks.request('jmail-notify-leader', () => {
    leader = true;
    // Never resolves: the lock is released when the tab goes away.
    return new Promise<void>(() => undefined);
  });
}

export function isTabLeader(): boolean {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) return true;
  return leader;
}
