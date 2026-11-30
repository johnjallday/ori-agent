import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceForecastPoint } from './home-heading-out.js';

const now = 1_800_000_000_000;
const fix = {
  timestamp: now,
  coords: { latitude: 35.678912, longitude: -139.693112, accuracy: 180 }
};

test('only the approximate forecast point leaves the location callback', () => {
  assert.deepEqual(deviceForecastPoint(fix, now), { latitude: 35.68, longitude: -139.69 });
});

test('an absent, stale, future, imprecise or invalid fix cannot become a weather request', () => {
  for (const position of [
    undefined,
    {},
    { ...fix, timestamp: now - 120001 },
    { ...fix, timestamp: NaN },
    { ...fix, timestamp: now + 1 },
    ...[
      { latitude: 91 },
      { longitude: -181 },
      { latitude: null },
      { accuracy: 10001 },
      { accuracy: -1 },
      { accuracy: undefined }
    ].map(change => ({ ...fix, coords: { ...fix.coords, ...change } }))
  ]) {
    assert.equal(deviceForecastPoint(position, now), null);
  }
});
