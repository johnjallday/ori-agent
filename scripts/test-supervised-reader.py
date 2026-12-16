"""Run only on a logged-in Apple Silicon Mac, with make reader-test."""

from datetime import datetime, timedelta, timezone
import json
import subprocess
import time
import unittest


class WebKit(unittest.TestCase):
    def start(self, scenario, plan, binary='bin/ori-reader-test'):
        child = subprocess.Popen([binary, scenario], stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.addCleanup(child.__exit__, None, None, None)
        self.addCleanup(child.kill)
        child.stdin.write(json.dumps(plan).encode() + b'\n')
        child.stdin.flush()
        return child

    def run_site(self, scenario='current', plan=None, site='card'):
        child = self.start(scenario, plan or dict(site=site, fields=[], layout=0))
        self.assertEqual(child.wait(timeout=12), 0)
        raw = child.stdout.read()
        self.assertNotRegex(raw + child.stderr.read(), b'maple-demo|314159|MOSS-81|Payment posted|send money')
        return json.loads(raw)

    def test_selection(self):
        result = self.run_site('partial')
        now = datetime.now(timezone.utc) - timedelta(hours=1)
        prior = now.replace(day=1) - timedelta(days=1)
        self.assertEqual(result['values'], {'Period': [prior.strftime('%Y-%m')], 'Balance': ['120.00']})
        later = self.run_site('later', result['plan'])
        self.assertEqual(later['values'], {'Period': [now.strftime('%Y-%m')], 'Balance': ['120.00']})
        self.assertNotIn('Balance', self.run_site('edit')['values'])

    def test_stops_and_reteach(self):
        plan = self.run_site()['plan']
        for scenario, stop in [('wrong', 'account'), ('duplicate', 'layout'), ('layout', 'layout'),
                               ('away', 'destination'), ('expired', 'expired'), ('unsupported', 'unsupported')]:
            with self.subTest(scenario=scenario):
                self.assertEqual(self.run_site(scenario, plan), {'stop': stop})
        new = self.run_site('layout')
        self.assertEqual(new['plan']['layout'], 2)
        self.assertEqual(self.run_site('layout', new['plan']), new)

    def test_library(self):
        result = self.run_site(site='library')
        self.assertEqual(result['values']['Returned'], ['false', 'false'])
        later = self.run_site('later', result['plan'])
        self.assertEqual(later['values']['Returned'], ['true', 'false'])

    def test_reject_arbitrary_plan(self):
        for plan in [dict(site='https://example.invalid', fields=[], layout=0),
                     dict(site='card', fields=['Period', 'input'], layout=1)]:
            child = self.start('current', plan, 'bin/ori-reader')
            self.assertNotEqual(child.wait(timeout=3), 0)
            self.assertEqual(child.stdout.read(), b'')

    def test_parent_loss(self):
        # Even with an argument the real program must remain at private sign-in.
        child = self.start('later', dict(site='card', fields=[], layout=0), 'bin/ori-reader')
        time.sleep(2)
        self.assertIsNone(child.poll())
        child.stdin.close()
        self.assertNotEqual(child.wait(timeout=3), 0)
        self.assertEqual(child.stdout.read(), b'')


if __name__ == '__main__':
    unittest.main()
