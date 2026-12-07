import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CALENDAR_LOOK_INTERVAL_MS,
  CALENDAR_LOOK_LIMIT,
  createCalendarLooker
} from './calendar-station-looking.js';

// A fake clock: timers run only when the test advances it.
function fakeClock() {
  let now = 0;
  let next = 1;
  const timers = new Map();
  return {
    setTimer(fn, ms) {
      const id = next++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    pending() {
      return timers.size;
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
    }
  };
}

// look() hands out promises the test answers one by one.
function controlledLooks() {
  const out = [];
  return {
    look() {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      out.push({ resolve, reject });
      return promise;
    },
    get count() {
      return out.length;
    },
    answer(i, value) {
      out[i].resolve(value);
    },
    fail(i, err = new Error('helper gone')) {
      out[i].reject(err);
    }
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

test('looks at once, then every interval, one at a time', async () => {
  const clock = fakeClock();
  const looks = controlledLooks();
  const answers = [];
  const looker = createCalendarLooker({
    look: looks.look,
    onAnswer: value => {
      answers.push(value);
      return true;
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start();
  assert.equal(looks.count, 1, 'the first look is immediate');
  clock.advance(CALENDAR_LOOK_INTERVAL_MS * 3);
  assert.equal(looks.count, 1, 'no second look before the first answers');
  assert.equal(clock.pending(), 0, 'nothing is scheduled while a look is out');

  looks.answer(0, 'a');
  await flush();
  assert.deepEqual(answers, ['a']);
  assert.equal(looks.count, 1);
  clock.advance(CALENDAR_LOOK_INTERVAL_MS - 1);
  assert.equal(looks.count, 1, 'the next look waits the whole interval after the answer');
  clock.advance(1);
  assert.equal(looks.count, 2);
});

test('start({ afterInterval }) waits one interval before the first look', async () => {
  const clock = fakeClock();
  let calls = 0;
  const looker = createCalendarLooker({
    look: async () => {
      calls += 1;
    },
    onAnswer: () => true,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start({ afterInterval: true });
  assert.equal(calls, 0, 'the caller has just read the list');
  assert.equal(looker.running, true);
  clock.advance(CALENDAR_LOOK_INTERVAL_MS - 1);
  assert.equal(calls, 0);
  clock.advance(1);
  assert.equal(calls, 1);
  await flush();
  looker.stop();
  looker.start({ afterInterval: true });
  looker.stop();
  clock.advance(CALENDAR_LOOK_INTERVAL_MS * 2);
  assert.equal(calls, 1, 'stop() cancels the waiting first look');
});

test('stops at the limit and says it gave up; start() begins a new run', async () => {
  const clock = fakeClock();
  let calls = 0;
  let gaveUp = 0;
  const looker = createCalendarLooker({
    look: async () => {
      calls += 1;
      return { calendars: [] };
    },
    onAnswer: () => true,
    onGiveUp: () => {
      gaveUp += 1;
    },
    limit: 3,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start();
  for (let i = 0; i < 10; i++) {
    await flush();
    clock.advance(CALENDAR_LOOK_INTERVAL_MS);
  }
  assert.equal(calls, 3, 'a run makes at most limit looks');
  assert.equal(gaveUp, 1);
  assert.equal(looker.running, false);
  assert.equal(looker.gaveUp, true);
  assert.equal(clock.pending(), 0, 'nothing is left scheduled');

  looker.start();
  await flush();
  assert.equal(calls, 4, 'Look again looks at once');
  assert.equal(looker.gaveUp, false);
  assert.equal(looker.running, true);
});

test('the default run is bounded: a panel left open stops looking on its own', async () => {
  const clock = fakeClock();
  let calls = 0;
  const looker = createCalendarLooker({
    look: async () => {
      calls += 1;
    },
    onAnswer: () => true,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start();
  for (let i = 0; i < CALENDAR_LOOK_LIMIT * 3; i++) {
    await flush();
    clock.advance(CALENDAR_LOOK_INTERVAL_MS);
  }
  assert.equal(calls, CALENDAR_LOOK_LIMIT);
  assert.ok(CALENDAR_LOOK_LIMIT * CALENDAR_LOOK_INTERVAL_MS <= 10 * 60 * 1000);
  assert.equal(looker.running, false);
});

test('stop() drops a late answer and schedules nothing', async () => {
  const clock = fakeClock();
  const looks = controlledLooks();
  const answers = [];
  const looker = createCalendarLooker({
    look: looks.look,
    onAnswer: value => {
      answers.push(value);
      return true;
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start();
  looker.stop();
  looks.answer(0, 'late');
  await flush();
  assert.deepEqual(answers, [], 'a closed panel never changes because of a late answer');
  clock.advance(CALENDAR_LOOK_INTERVAL_MS * 5);
  assert.equal(looks.count, 1, 'nothing looks after stop()');
  assert.equal(looker.running, false);
});

test('stop() while waiting between looks cancels the next one', async () => {
  const clock = fakeClock();
  let calls = 0;
  const looker = createCalendarLooker({
    look: async () => {
      calls += 1;
    },
    onAnswer: () => true,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start();
  await flush();
  assert.equal(clock.pending(), 1);
  looker.stop();
  assert.equal(clock.pending(), 0);
  clock.advance(CALENDAR_LOOK_INTERVAL_MS * 5);
  assert.equal(calls, 1);
});

test('a run started while an older look is out waits for it before looking', async () => {
  const clock = fakeClock();
  const looks = controlledLooks();
  const answers = [];
  const looker = createCalendarLooker({
    look: looks.look,
    onAnswer: value => {
      answers.push(value);
      return true;
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start();
  looker.stop();
  looker.start();
  assert.equal(looks.count, 1, 'never a second look before the first has answered');
  looks.answer(0, 'old');
  await flush();
  assert.deepEqual(answers, [], 'the old run’s answer is dropped');
  assert.equal(looks.count, 2, 'the new run looks as soon as the old look is back');
  looks.answer(1, 'new');
  await flush();
  assert.deepEqual(answers, ['new']);
});

test('nothing looks while the page is hidden; showing it again looks at once', async () => {
  const clock = fakeClock();
  let hidden = false;
  let calls = 0;
  const looker = createCalendarLooker({
    look: async () => {
      calls += 1;
    },
    onAnswer: () => true,
    hidden: () => hidden,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start();
  await flush();
  assert.equal(calls, 1);
  hidden = true;
  for (let i = 0; i < 10; i++) {
    clock.advance(CALENDAR_LOOK_INTERVAL_MS);
    await flush();
  }
  assert.equal(calls, 1, 'a hidden tab does not look');
  assert.equal(clock.pending(), 0, 'and keeps no timer going');
  looker.resume();
  assert.equal(calls, 1, 'resume() does nothing while still hidden');
  hidden = false;
  looker.resume();
  await flush();
  assert.equal(calls, 2, 'shown again, it looks at once');
  assert.equal(looker.looks, 2, 'hidden time costs no looks from the allowance');
});

test('started while hidden, the first look waits for the page to show', async () => {
  let calls = 0;
  let hidden = true;
  const looker = createCalendarLooker({
    look: async () => {
      calls += 1;
    },
    onAnswer: () => true,
    hidden: () => hidden,
    setTimer: () => 1,
    clearTimer: () => {}
  });
  looker.start();
  assert.equal(calls, 0);
  hidden = false;
  looker.resume();
  assert.equal(calls, 1);
});

test('an answer that says stop, or a failure, ends the run without a give-up', async () => {
  const clock = fakeClock();
  let gaveUp = 0;
  let calls = 0;
  const looker = createCalendarLooker({
    look: async () => {
      calls += 1;
      return 'found';
    },
    onAnswer: () => false,
    onGiveUp: () => {
      gaveUp += 1;
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start();
  await flush();
  clock.advance(CALENDAR_LOOK_INTERVAL_MS * 3);
  assert.equal(calls, 1);
  assert.equal(looker.running, false);
  assert.equal(gaveUp, 0);

  const failures = [];
  const failing = createCalendarLooker({
    look: async () => {
      throw new Error('helper gone');
    },
    onAnswer: () => true,
    onFailure: err => {
      failures.push(err.message);
      return false;
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  failing.start();
  await flush();
  assert.deepEqual(failures, ['helper gone']);
  assert.equal(failing.running, false);
  assert.equal(clock.pending(), 0);
});

test('a look that throws synchronously is a failure, not a crash', async () => {
  let failed = 0;
  const looker = createCalendarLooker({
    look: () => {
      throw new Error('no fetch');
    },
    onAnswer: () => true,
    onFailure: () => {
      failed += 1;
      return false;
    },
    setTimer: () => 1,
    clearTimer: () => {}
  });
  looker.start();
  await flush();
  assert.equal(failed, 1);
  assert.equal(looker.running, false);
});

test('onAnswer may stop the looking itself', async () => {
  const clock = fakeClock();
  let calls = 0;
  let looker = null;
  looker = createCalendarLooker({
    look: async () => {
      calls += 1;
    },
    onAnswer: () => {
      looker.stop();
      return true;
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });
  looker.start();
  await flush();
  clock.advance(CALENDAR_LOOK_INTERVAL_MS * 3);
  assert.equal(calls, 1);
  assert.equal(clock.pending(), 0);
});
