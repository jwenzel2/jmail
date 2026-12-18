/**
 * Elects one browser tab to play notification sounds and show OS
 * notifications, so having jmail open in several tabs doesn't make every
 * new message chime several times. Uses the Web Locks API: a tab requests the
 * lock and holds it until it closes, then the next tab takes over.
 *
 * Browsers only let a tab play audio once the user has interacted with it, so
 * a tab joins the election only after its first click or key press. Otherwise
 * a tab that was restored but never touched could win and stay silent.
 * Browsers without Web Locks treat every tab as the leader.
 */
let leader = false;
let requested = false;

function hasUserActivation(): boolean {
  return (
    (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation
      ?.hasBeenActive === true
  );
}

export function startTabLeaderElection(): void {
  if (requested || typeof navigator === 'undefined' || !('locks' in navigator)) return;
  requested = true;
  const request = () => {
    void navigator.locks.request('jmail-notify-leader', () => {
      leader = true;
      // Never resolves: the lock is released when the tab goes away.
      return new Promise<void>(() => undefined);
    });
  };
  if (hasUserActivation()) {
    request();
    return;
  }
  const onGesture = () => {
    window.removeEventListener('pointerdown', onGesture, true);
    window.removeEventListener('keydown', onGesture, true);
    request();
  };
  window.addEventListener('pointerdown', onGesture, true);
  window.addEventListener('keydown', onGesture, true);
}

export function isTabLeader(): boolean {
  if (typeof navigator === 'undefined' || !('locks' in navigator)) return true;
  return leader;
}
