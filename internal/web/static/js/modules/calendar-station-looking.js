// calendar-station-looking.js — how often and for how long the HQ Calendar
// station looks again for calendars while its guidance is open (PRD FR45).
//
// The rules a look obeys, whoever drives it:
//
//   - One look at a time. The next look is scheduled only after the previous
//     one has answered, so a slow helper slows the looking down instead of
//     piling requests up. A run started while an older look is still out
//     waits for that look to come back first.
//   - Bounded. A run makes at most `limit` looks, `interval` apart, then stops
//     and says so (onGiveUp); only start() begins another run.
//   - Nothing looks while the page is hidden. A look that comes due then is
//     owed, and resume() makes it as soon as the page shows again.
//   - stop() ends a run. An answer that arrives after stop() or a newer start()
//     is dropped, so a closed panel never changes because of a late answer.
//
// DOM-free and timer-injected: the caller supplies look() (a promise of the
// server's answer), what each answer means (onAnswer, onFailure: true to keep
// looking), hidden(), and the timers. calendar-station-looking.test.js drives
// it with a fake clock.

// A look every five seconds, at most sixty in a run: five minutes of looking
// with the page showing. The server reuses one list of calendars for fifteen
// seconds (internal/calendarhttp/cache.go), so a run asks the helper for a
// fresh list about twenty times at most, whatever the number of tabs.
export const CALENDAR_LOOK_INTERVAL_MS = 5000;
export const CALENDAR_LOOK_LIMIT = 60;

export function createCalendarLooker({
  look,
  onAnswer,
  onFailure = () => false,
  onGiveUp = () => {},
  interval = CALENDAR_LOOK_INTERVAL_MS,
  limit = CALENDAR_LOOK_LIMIT,
  hidden = () => false,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = id => clearTimeout(id)
} = {}) {
  if (typeof look !== 'function' || typeof onAnswer !== 'function') {
    throw new TypeError('createCalendarLooker needs look and onAnswer');
  }
  let run = 0; // bumped by start() and stop(); an answer from an older run is dropped
  let running = false;
  let inFlight = false;
  let owed = false; // a look is due as soon as nothing is out and the page shows
  let timer = null;
  let looks = 0;
  let gaveUp = false;

  function clearTimerIfAny() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
  }

  function lookNow() {
    if (!running) return;
    if (inFlight || hidden()) {
      owed = true;
      return;
    }
    owed = false;
    looks += 1;
    inFlight = true;
    const mine = run;
    let answer;
    try {
      answer = Promise.resolve(look());
    } catch (err) {
      answer = Promise.reject(err);
    }
    answer.then(
      value => settle(mine, () => onAnswer(value)),
      error => settle(mine, () => onFailure(error))
    );
  }

  function settle(mine, decide) {
    inFlight = false;
    if (mine !== run) {
      // A newer run waited for this look to come back before its first.
      if (running && owed) lookNow();
      return;
    }
    let keep = false;
    try {
      keep = !!decide();
    } catch {
      keep = false;
    }
    // decide() may have stopped or restarted the looking itself.
    if (mine !== run || !running) return;
    if (!keep) {
      running = false;
      return;
    }
    if (looks >= limit) {
      running = false;
      gaveUp = true;
      onGiveUp();
      return;
    }
    timer = setTimer(() => {
      timer = null;
      lookNow();
    }, interval);
  }

  return {
    // start begins a new run with a full allowance and looks at once (or as
    // soon as the page shows, or an older look has answered). afterInterval:
    // the caller has just read the list itself, so the first look waits one
    // interval instead of asking again for what it already has.
    start({ afterInterval = false } = {}) {
      run += 1;
      clearTimerIfAny();
      running = true;
      gaveUp = false;
      looks = 0;
      owed = false;
      if (afterInterval) {
        timer = setTimer(() => {
          timer = null;
          lookNow();
        }, interval);
        return;
      }
      lookNow();
    },
    // stop ends the run; nothing more is looked for until start().
    stop() {
      run += 1;
      clearTimerIfAny();
      running = false;
      owed = false;
    },
    // resume makes the look that came due while the page was hidden.
    resume() {
      if (running && owed) lookNow();
    },
    get running() {
      return running;
    },
    get gaveUp() {
      return gaveUp;
    },
    get looks() {
      return looks;
    },
    get inFlight() {
      return inFlight;
    }
  };
}
