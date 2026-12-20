import test from 'node:test';
import assert from 'node:assert/strict';
import { sinceReview } from './downloads-request.js';

test('asking again says what is different since the review the person saw', () => {
  const before = { lead: 'Avery', provider: 'claude', model: 'small' };
  assert.equal(
    sinceReview(before, { ...before, lead: 'Casey', model: 'big' }),
    'Casey now helps with Downloads.'
  );
  assert.equal(
    sinceReview(before, { ...before, model: 'big' }, 'This file changed.'),
    'This file changed. Avery now uses claude · big.'
  );
  assert.equal(
    sinceReview(before, { ...before, app_default: true }),
    'Avery now uses claude · small · App default.'
  );
  assert.match(sinceReview(before, { ...before }), /expired/);
});
