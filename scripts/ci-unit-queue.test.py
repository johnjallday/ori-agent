"""Concurrency tests with real processes, private locks and no application suite."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest

from ci_host import Sample

QUEUE = Path(__file__).resolve().with_name('ci-unit-queue.py')
RUNNER = '''
import os, pathlib, sys, time
name = sys.argv[1]
with open("active", "x") as fp:
    print(os.getpid(), file=fp)
with open("order", "a") as out:
    print(name, file=out)
until = time.monotonic() + 15
while not pathlib.Path("release-" + name).exists() and time.monotonic() < until:
    time.sleep(0.02)
os.unlink("active")
'''


class Host(unittest.TestCase):
    def test_idle_is_interval_not_lifetime_and_bad_counters_are_rejected(self):
        before = Sample((100, 50, 850, 0), 1, 0)
        self.assertEqual(Sample((150, 60, 880, 10), 1, 0).idle_since(before), 0.3)
        for after in (before, Sample((99, 60, 900, 0), 1, 0)):
            with self.assertRaises(ValueError):
                after.idle_since(before)


class Queue(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='ori-queue-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.link = self.root / 'ori-ci-local-unit-tests.lock'
        self.env = dict(os.environ, ORI_CI_LOCAL_LOCK_DIR=str(self.root), ORI_CI_LOCAL_LOCK_POLL='0.05')
        self.jobs = []
        self.addCleanup(self.stop)

    def stop(self):
        for name, job, _ in self.jobs:
            self.release(name)
        for _, job, log in self.jobs:
            if job.poll() is None:
                job.terminate()
                job.wait(timeout=10)
            log.close()

    def until(self, check):
        end = time.monotonic() + 10
        while not check():
            if time.monotonic() > end:
                self.fail('timed out: ' + '\n'.join(Path(log.name).read_text() for _, _, log in self.jobs))
            time.sleep(0.02)

    def start(self, name, kind='full', tz='UTC'):
        log = (self.root / f'{len(self.jobs)}.log').open('w')
        job = subprocess.Popen([sys.executable, '-u', QUEUE, kind, '', sys.executable, '-c', RUNNER, name],
                               cwd=self.root, env=dict(self.env, TZ=tz), stdout=log, stderr=subprocess.STDOUT)
        self.jobs.append((name, job, log))
        return job

    def queued(self):
        path = Path(self.jobs[-1][2].name)
        self.until(lambda: 'queued behind' in path.read_text())

    def order(self):
        path = self.root / 'order'
        return path.read_text().splitlines() if path.exists() else []

    def release(self, name):
        (self.root / ('release-' + name)).touch()

    def test_short_turns_and_bounded_full_wait(self):
        first = self.start('active')
        self.until(lambda: self.order() == ['active'])
        jobs = []
        for name, kind in [('big', 'full'), ('one', 'short'), ('two', 'short')]:
            jobs.append(self.start(name, kind))
            self.queued()
            self.release(name)
        self.assertEqual(self.order(), ['active'])
        self.release('active')
        for job in [first, *jobs]:
            self.assertEqual(job.wait(timeout=10), 0)
        self.assertEqual(self.order(), ['active', 'one', 'big', 'two'])
        for _, _, log in self.jobs:
            self.assertRegex(Path(log.name).read_text(), r'unit queue [0-9.]+s .* execution [0-9.]+s')
        self.assertFalse(self.link.is_symlink())

    def test_cancel_duplicate_and_mixed_zone_legacy_owner(self):
        pid = os.getpid()
        stamp = subprocess.check_output(['ps', '-o', 'lstart=', '-p', str(pid)],
                                        env=dict(self.env, TZ='Pacific/Honolulu'), text=True).strip()
        record = f'{pid}|{stamp}|{int(time.time())}|11:00|feature/other|/other'
        self.link.symlink_to(record)
        pending = self.start('waiting', 'short', 'Asia/Tokyo')
        self.queued()
        duplicate = self.start('waiting', 'short')
        self.assertNotEqual(duplicate.wait(timeout=10), 0)
        self.assertIn('duplicate request', Path(self.jobs[-1][2].name).read_text())
        pending.send_signal(signal.SIGINT)
        self.assertEqual(pending.wait(timeout=10), 130)
        self.assertEqual(os.readlink(self.link), record)
        self.assertEqual(self.order(), [])
        self.assertEqual(list(self.root.glob('*.queue/job-*')), [])

    def test_killed_wrapper_cannot_overlap_its_surviving_command(self):
        first = self.start('orphan')
        self.until(lambda: self.order() == ['orphan'])
        first.kill()
        first.wait(timeout=5)
        second = self.start('next')
        self.queued()
        self.assertEqual(self.order(), ['orphan'])
        self.release('next')
        self.release('orphan')
        self.assertEqual(second.wait(timeout=10), 0)
        self.assertEqual(self.order(), ['orphan', 'next'])

    def test_termination_stops_owned_child_and_releases_queue(self):
        first = self.start('cancel')
        self.until(lambda: self.order() == ['cancel'])
        child = int((self.root / 'active').read_text())
        first.terminate()
        self.assertEqual(first.wait(timeout=10), 143)
        with self.assertRaises(ProcessLookupError):
            os.kill(child, 0)
        self.assertFalse(self.link.is_symlink())


if __name__ == '__main__':
    unittest.main(verbosity=2)
