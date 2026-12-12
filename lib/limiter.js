// Rate limiter for calls to public APIs that allow roughly one request per second (Nominatim, Valhalla, ...).

/** Ensures calls are spaced at least `minIntervalMs` apart, chaining callers
 * onto a shared queue so concurrent calls don't race to read/write `lastCall`.
 * `wait(shouldAbort)` resolves true when the caller may go ahead. If `shouldAbort()` turns true while the call is still
 * queued (the user has typed something newer), it resolves false instead and takes NO slot — otherwise every abandoned
 * keystroke's request would still burn one of the ~1 per second slots a public server allows. Callers that pass no
 * argument behave exactly as before. */
export function createLimiter(minIntervalMs) {
  let lastCall = 0;
  let queue = Promise.resolve();
  function wait(shouldAbort) {
    const myTurn = queue.then(async () => {
      if (shouldAbort && shouldAbort()) return false;
      const remaining = lastCall + minIntervalMs - Date.now();
      if (remaining > 0) await new Promise((r) => setTimeout(r, remaining));
      if (shouldAbort && shouldAbort()) return false;
      lastCall = Date.now();
      return true;
    });
    queue = myTurn;
    return myTurn;
  }
  return wait;
}
