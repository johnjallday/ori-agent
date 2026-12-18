"""Concurrency tests with real processes, private locks and no application suite."""
import fcntl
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


SHARED = '''
import os, pathlib, sys, time
root = pathlib.Path(os.environ['ORI_CI_LOCAL_LOCK_DIR'])
name = sys.argv[1]
with (root / ('allocated-' + name)).open('w') as out:
    print(os.environ['ORI_UNIT_TEST_PARALLEL'], os.environ['ORI_TEST_RUN_DIR'], os.getpid(), file=out)
with (root / 'order').open('a') as out:
    print(name, file=out)
until = time.monotonic() + 20
while not (root / ('release-' + name)).exists():
    if time.monotonic() > until:
        sys.exit(2)
    time.sleep(0.02)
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
        self.env.pop('ORI_UNIT_TEST_PARALLEL', None)
        self.env['ORI_CI_LOCAL_ADAPTIVE'] = '0'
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

    def shared(self, name, kind='full', budget=6, override=None, tree=None):
        work = self.root / (tree or name)
        work.mkdir(exist_ok=True)
        env = dict(self.env, ORI_CI_LOCAL_ADAPTIVE='1', ORI_CI_LOCAL_BUDGET=str(budget),
                   TMPDIR=str(self.root), ORI_SKIP_CACHE_PRUNE='1', ORI_CI_LOCAL_UNIT_SANDBOX='1')
        if override:
            env['ORI_UNIT_TEST_PARALLEL'] = str(override)
        log = (self.root / f'{len(self.jobs)}.log').open('w')
        job = subprocess.Popen([sys.executable, '-Bu', QUEUE, kind, '', '--workers', str(override or 5),
                                QUEUE.with_name('run-test-command.sh'), sys.executable, '-c', SHARED, name],
                               cwd=work, env=env, stdout=log, stderr=subprocess.STDOUT)
        self.jobs.append((name, job, log))
        return job

    def allocation(self, name):
        self.until(lambda: name in self.order())
        workers, sandbox, pid = (self.root / ('allocated-' + name)).read_text().split()
        return int(workers), Path(sandbox), int(pid)

    def queued(self):
        path = Path(self.jobs[-1][2].name)
        self.until(lambda: 'queued behind' in path.read_text())

    def order(self):
        path = self.root / 'order'
        return path.read_text().splitlines() if path.exists() else []

    def release(self, name):
        (self.root / ('release-' + name)).touch()

    def test_mixed_shared_budget_and_private_sandboxes(self):
        first = self.shared('large')
        a, one, _ = self.allocation('large')
        second = self.shared('small', 'short', budget=5)
        b, two, _ = self.allocation('small')
        self.assertEqual((a, b), (3, 2))
        self.assertNotEqual(one, two)
        self.assertTrue(one.exists() and two.exists())
        third = self.shared('another', 'short')
        self.queued()
        self.assertEqual(self.order(), ['large', 'small'])
        record = os.readlink(self.link)
        self.release('large')
        self.assertEqual(first.wait(timeout=10), 0)
        self.assertEqual(self.allocation('another')[0], 2)
        self.assertEqual(os.readlink(self.link), record)
        os.kill(int(record.split('|')[0]), 0)
        self.assertTrue(two.exists())
        self.release('small')
        self.release('another')
        for job in (second, third):
            self.assertEqual(job.wait(timeout=10), 0)
        self.assertFalse(self.link.is_symlink())
        self.assertFalse(list(self.root.glob('ori-test-ci.*')))

    def test_limits_and_explicit_override(self):
        for i in range(3):
            name = str(i)
            self.shared(name, 'short')
            self.assertEqual(self.allocation(name)[0], 2)
        large = self.shared('large', override=7)
        self.queued()
        for name in ('0', '1'):
            self.release(name)
        for _, job, _ in self.jobs[:2]:
            self.assertEqual(job.wait(timeout=10), 0)
        self.assertEqual(self.order(), ['0', '1', '2'])
        self.release('2')
        self.assertEqual(self.allocation('large')[0], 7)
        self.release('large')
        self.assertEqual(large.wait(timeout=10), 0)

    def test_old_exclusive_flock_blocks_even_without_symlink(self):
        directory = self.root / 'ori-ci-local-unit-tests.queue'
        directory.mkdir(mode=0o700)
        with (directory / 'suite').open('a') as older:
            fcntl.flock(older, fcntl.LOCK_EX)
            job = self.shared('new')
            self.queued()
            self.assertEqual(self.order(), [])
        self.release('new')
        self.assertEqual(job.wait(timeout=10), 0)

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
