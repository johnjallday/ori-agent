"""Concurrency tests with real processes, private locks and no application suite."""
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

from ci_host import Headroom, Sample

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


# Inject only the host readings and their clock, never an admission decision.
# Production has no environment variable for forging healthy readings.
CONTROLLED = '''
import os, pathlib, runpy, sys, types
sys.argv.pop(0)
sys.path.insert(0, str(pathlib.Path(sys.argv[0]).parent))
import ci_host
class Host:
    tick = 0
    def sample(self):
        Host.tick += 1
        path = pathlib.Path(os.environ['ORI_CI_LOCAL_LOCK_DIR']) / 'pressure'
        mode = path.read_text() if path.exists() else 'normal'
        if mode == 'missing':
            raise OSError('missing counters')
        return ci_host.Sample((self.tick, 0, self.tick, 0), 2 if mode == 'memory' else 1, int(mode == 'hot'))
ci_host.MacHost = Host
ci_host.time = types.SimpleNamespace(monotonic=lambda: Host.tick)
ci_host.os = types.SimpleNamespace(cpu_count=lambda: 10)
runpy.run_path(sys.argv[0], run_name='__main__')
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

# A unit command in its own checkout that fails when told to.
CHECKOUT = '''
import os, pathlib, sys, time
root = pathlib.Path(os.environ['ORI_CI_LOCAL_LOCK_DIR'])
name = sys.argv[1]
with (root / 'order').open('a') as out:
    print(name, file=out)
until = time.monotonic() + 15
while not (root / ('release-' + name)).exists() and time.monotonic() < until:
    time.sleep(0.02)
sys.exit(int((root / ('fail-' + name)).exists()))
'''


class Host(unittest.TestCase):
    def test_idle_is_interval_not_lifetime_and_bad_counters_are_rejected(self):
        before = Sample((100, 50, 850, 0), 1, 0)
        self.assertEqual(Sample((150, 60, 880, 10), 1, 0).idle_since(before), 0.3)
        for after in (before, Sample((99, 60, 900, 0), 1, 0)):
            with self.assertRaises(ValueError):
                after.idle_since(before)

    def test_sustained_windows_reset_on_gaps_dips_and_new_grants(self):
        policy = Headroom()
        policy.host = Mock()
        user = idle = 0

        def check(second, percent=30, group=(1,)):
            nonlocal user, idle
            user += 100 - percent
            idle += percent
            policy.host.sample.return_value = Sample((user, 0, idle, 0), 1, 0)
            with patch('ci_host.time.monotonic', return_value=second):
                return policy.check(group)[0]

        for second in (0, 0.1, 0.2, 1, 2):
            self.assertEqual(check(second), 'wait')
        self.assertEqual(check(3, 29), 'wait')
        for second in (4, 5, 11, 12, 13):
            self.assertEqual(check(second), 'wait')
        self.assertEqual(check(14), 'allow')
        self.assertEqual(check(15, group=(1, 2)), 'wait')
        policy.host.sample.side_effect = OSError('unreadable')
        self.assertEqual(policy.check((1, 2))[0], 'serial')
        policy.host.sample.side_effect = None
        self.assertEqual(check(16, group=(1, 2)), 'wait')


class Queue(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='ori-queue-')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.link = self.root / 'ori-ci-local-unit-tests.lock'
        self.env = dict(os.environ, ORI_CI_LOCAL_LOCK_DIR=str(self.root), ORI_CI_LOCAL_LOCK_POLL='0.05')
        # Running inside a hook must never redirect fixture Git commands to
        # the developer's checkout, index, object store or configuration.
        self.env = {k: v for k, v in self.env.items() if not k.startswith('GIT_')}
        self.env.update(GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)
        self.env.pop('ORI_UNIT_TEST_PARALLEL', None)
        self.env.pop('ORI_CI_LOCAL_RERUN_WINDOW', None)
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

    def start(self, name, kind='full', tz='UTC', arrival=None):
        log = (self.root / f'{len(self.jobs)}.log').open('w')
        args = [sys.executable, '-u']
        if arrival is not None:
            args.extend(['-c', 'import sys, runpy, time; sys.argv.pop(0); '
                         f'time.monotonic_ns = lambda: {arrival}; '
                         'runpy.run_path(sys.argv[0], run_name="__main__")'])
        job = subprocess.Popen([*args, QUEUE, kind, '', sys.executable, '-c', RUNNER, name],
                               cwd=self.root, env=dict(self.env, TZ=tz), stdout=log, stderr=subprocess.STDOUT)
        self.jobs.append((name, job, log))
        return job

    def shared(self, name, kind='full', budget=6, override=None, tree=None, expected=''):
        work = self.root / (tree or name)
        work.mkdir(exist_ok=True)
        env = dict(self.env, ORI_CI_LOCAL_ADAPTIVE='1', ORI_CI_LOCAL_BUDGET=str(budget),
                   TMPDIR=str(self.root), ORI_SKIP_CACHE_PRUNE='1', ORI_CI_LOCAL_UNIT_SANDBOX='1')
        if override:
            env['ORI_UNIT_TEST_PARALLEL'] = str(override)
        log = (self.root / f'{len(self.jobs)}.log').open('w')
        job = subprocess.Popen([sys.executable, '-Bu', '-c', CONTROLLED, QUEUE, kind, expected,
                                '--workers', str(override or 5),
                                QUEUE.with_name('run-test-command.sh'), sys.executable, '-c', SHARED, name],
                               cwd=work, env=env, stdout=log, stderr=subprocess.STDOUT)
        self.jobs.append((name, job, log))
        return job

    def checkout(self, name, tree, fails=False, window=None):
        work = self.root / tree
        work.mkdir(exist_ok=True)
        if fails:
            (self.root / ('fail-' + name)).touch()
        env = dict(self.env)
        if window is not None:
            env['ORI_CI_LOCAL_RERUN_WINDOW'] = str(window)
        log = (self.root / f'{len(self.jobs)}.log').open('w')
        job = subprocess.Popen([sys.executable, '-u', QUEUE, 'full', '', sys.executable, '-c', CHECKOUT, name],
                               cwd=work, env=env, stdout=log, stderr=subprocess.STDOUT)
        self.jobs.append((name, job, log))
        return job

    def output(self):
        return Path(self.jobs[-1][2].name).read_text()

    def passes(self):
        return list(self.root.glob('*.queue/rerun-*'))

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

    def test_pressure_holds_admission_until_recovery(self):
        pressure = self.root / 'pressure'
        pressure.write_text('memory')
        first = self.shared('first')
        self.queued()
        self.assertEqual(self.order(), [])
        pressure.write_text('normal')
        self.assertEqual(self.allocation('first')[0], 3)
        pressure.write_text('hot')
        second = self.shared('second')
        log = Path(self.jobs[-1][2].name)
        self.until(lambda: 'thermal pressure' in log.read_text())
        pressure.write_text('missing')
        self.until(lambda: 'unavailable' in log.read_text())
        self.assertEqual(self.order(), ['first'])
        pressure.write_text('normal')
        self.assertEqual(self.allocation('second')[0], 3)
        self.assertIsNone(first.poll())
        self.assertIn('sustained CPU headroom', log.read_text())
        for name, job in [('second', second), ('first', first)]:
            self.release(name)
            self.assertEqual(job.wait(timeout=10), 0)

    def test_missing_signals_start_only_an_exclusive_run(self):
        pressure = self.root / 'pressure'
        pressure.write_text('missing')
        self.shared('blind')
        self.assertEqual(self.allocation('blind')[0], 5)
        pressure.unlink()
        self.shared('next')
        self.queued()
        self.assertIn('serialized unit gate', Path(self.jobs[-1][2].name).read_text())
        self.assertEqual(self.order(), ['blind'])
        self.release('blind')
        self.assertEqual(self.allocation('next')[0], 3)

    def test_readings_recover_before_an_exclusive_owner_releases(self):
        directory = self.root / 'ori-ci-local-unit-tests.queue'
        directory.mkdir(mode=0o700)
        pressure = self.root / 'pressure'
        pressure.write_text('missing')
        with (directory / 'suite').open('a') as older:
            fcntl.flock(older, fcntl.LOCK_EX)
            self.shared('first')
            self.queued()
            self.assertIn('exclusive unit lock', Path(self.jobs[-1][2].name).read_text())
            pressure.unlink()
        self.assertEqual(self.allocation('first')[0], 3)
        self.shared('second')
        self.assertEqual(self.allocation('second')[0], 3)

    def test_lost_guard_invalidates_surviving_run(self):
        first = self.shared('first')
        self.allocation('first')
        peer = self.shared('peer')
        self.allocation('peer')
        self.release('first')
        self.assertEqual(first.wait(timeout=5), 0)
        os.kill(int(os.readlink(self.link).split('|')[0]), signal.SIGKILL)
        self.assertNotEqual(peer.wait(timeout=5), 0)
        self.assertIn('unit queue refused', Path(self.jobs[-1][2].name).read_text())

    def test_replaced_owner_cannot_authorize_or_remove_another_lock(self):
        job = self.shared('first')
        self.allocation('first')
        self.link.unlink()
        self.link.symlink_to('replacement')
        self.release('first')
        self.assertNotEqual(job.wait(timeout=5), 0)
        self.assertEqual(os.readlink(self.link), 'replacement')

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

    def test_waiting_large_request_is_not_starved_by_smaller_jobs(self):
        self.shared('running', 'short')
        self.allocation('running')
        self.shared('big', override=5)
        self.queued()
        for name in ('small', 'later'):
            self.shared(name, 'short', override=2)
            self.queued()
        self.assertEqual(self.order(), ['running'])
        self.release('running')
        self.assertEqual(self.allocation('big')[0], 5)
        self.assertEqual(self.order(), ['running', 'big'])
        self.release('big')
        self.allocation('later')
        self.assertEqual(self.order(), ['running', 'big', 'small', 'later'])

    def test_surviving_command_keeps_capacity_and_rejects_duplicate(self):
        launcher = self.shared('orphan', override=4)
        _, sandbox, child = self.allocation('orphan')
        record = os.readlink(self.link)
        launcher.kill()
        self.assertNotEqual(launcher.wait(timeout=5), 0)
        duplicate = self.shared('orphan')
        self.assertNotEqual(duplicate.wait(timeout=5), 0)
        self.assertIn('duplicate request', Path(self.jobs[-1][2].name).read_text())
        peer = self.shared('neighbor', override=3)
        self.queued()
        self.assertIn('2 free', Path(self.jobs[-1][2].name).read_text())
        self.assertTrue(sandbox.is_dir())
        self.assertEqual(os.readlink(self.link), record)
        os.kill(child, 0)
        os.kill(int(record.split('|')[0]), 0)
        marker = sandbox / 'orphan-data'
        marker.touch()
        self.release('orphan')
        workers, fresh, _ = self.allocation('neighbor')
        self.assertEqual(workers, 3)
        self.assertEqual(sandbox, fresh)  # stable cache path, not shared contents
        self.assertFalse(marker.exists())
        self.release('neighbor')
        self.assertEqual(peer.wait(timeout=5), 0)
        self.assertFalse(list(self.root.glob('*.queue/run-*')))

    def test_cancel_one_overlap_and_recover_abandoned_ticket(self):
        first = self.shared('cancel')
        _, _, child = self.allocation('cancel')
        other = self.shared('stay')
        _, kept, peer = self.allocation('stay')
        pending = self.shared('abandon')
        self.queued()
        pending.kill()
        pending.wait(timeout=5)
        first.terminate()
        self.assertEqual(first.wait(timeout=10), 143)
        with self.assertRaises(ProcessLookupError):
            os.kill(child, 0)
        self.shared('next')
        self.allocation('next')
        self.assertEqual(self.order(), ['cancel', 'stay', 'next'])
        self.assertTrue(kept.exists())
        os.kill(peer, 0)
        self.release('stay')
        self.assertEqual(other.wait(timeout=5), 0)
        self.assertFalse(list(self.root.glob('*.queue/job-*')))

    def test_checkout_change_during_overlap_refuses_success(self):
        path = self.root / 'edits'
        path.mkdir()
        subprocess.run(['git', 'init', '-q', path], env=self.env, check=True)
        subprocess.run(['git', '-c', 'user.name=Queue', '-c', 'user.email=test@example.invalid',
                        '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base', '--allow-empty'],
                       cwd=path, env=self.env, check=True)
        expected = subprocess.check_output([sys.executable, QUEUE, 'snapshot'], cwd=path,
                                           env=self.env, text=True).strip()
        self.shared('neighbor')
        self.allocation('neighbor')
        job = self.shared('edits', expected=expected)
        self.allocation('edits')
        (path / 'new-input').write_text('changed')
        self.release('edits')
        self.assertNotEqual(job.wait(timeout=5), 0)
        self.assertIn('stale unit result', Path(self.jobs[-1][2].name).read_text())

    def test_inaccessible_lock_and_invalid_budget_never_launch(self):
        self.assertNotEqual(self.shared('invalid', budget=7).wait(timeout=5), 0)
        directory = self.root / 'ori-ci-local-unit-tests.queue'
        (directory / 'suite').mkdir()
        self.assertNotEqual(self.shared('unsafe').wait(timeout=5), 0)
        self.assertEqual(self.order(), [])

    def test_waiters_keep_fifo_with_process_relative_clocks(self):
        first = self.start('active', arrival=100)
        self.until(lambda: self.order() == ['active'])
        earlier = self.start('earlier', arrival=200)
        self.queued()
        later = self.start('later', arrival=1)
        self.queued()
        self.release('earlier')
        self.release('later')
        self.release('active')
        for job in (first, earlier, later):
            self.assertEqual(job.wait(timeout=10), 0)
        self.assertEqual(self.order(), ['active', 'earlier', 'later'])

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

    def test_rerun_of_a_failed_turn_keeps_its_place(self):
        first = self.checkout('first', 'a', fails=True)
        self.until(lambda: self.order() == ['first'])
        waiting = self.checkout('waiting', 'b')
        self.queued()
        later = self.checkout('later', 'c')
        self.queued()
        later_log = Path(self.jobs[-1][2].name)
        self.release('first')
        self.assertEqual(first.wait(timeout=10), 1)
        self.until(lambda: self.order() == ['first', 'waiting'])
        self.assertEqual(len(self.passes()), 1)

        # Cancelled while it waits, the rerun can still be asked for again.
        cancelled = self.checkout('cancelled', 'a')
        self.queued()
        self.assertIn('keeps its place', self.output())
        cancelled.send_signal(signal.SIGINT)
        self.assertEqual(cancelled.wait(timeout=10), 130)
        self.assertEqual(len(self.passes()), 1)

        rerun = self.checkout('rerun', 'a')
        self.queued()
        self.assertIn('keeps its place', self.output())
        self.until(lambda: 'the rerun of a failed full run' in later_log.read_text())
        self.release('waiting')
        self.assertEqual(waiting.wait(timeout=10), 0)
        self.until(lambda: self.order() == ['first', 'waiting', 'rerun'])
        self.assertEqual(self.passes(), [])
        self.release('rerun')
        self.assertEqual(rerun.wait(timeout=10), 0)
        self.until(lambda: self.order() == ['first', 'waiting', 'rerun', 'later'])
        self.release('later')
        self.assertEqual(later.wait(timeout=10), 0)

    def test_a_failed_rerun_waits_in_line_again(self):
        first = self.checkout('first', 'a', fails=True)
        self.until(lambda: self.order() == ['first'])
        self.release('first')
        self.assertEqual(first.wait(timeout=10), 1)
        rerun = self.checkout('rerun', 'a', fails=True)
        self.until(lambda: self.order() == ['first', 'rerun'])
        self.assertIn('keeps its place', self.output())
        other = self.checkout('other', 'b')
        self.queued()
        self.release('rerun')
        self.assertEqual(rerun.wait(timeout=10), 1)
        self.assertEqual(self.passes(), [])
        self.until(lambda: self.order() == ['first', 'rerun', 'other'])
        third = self.checkout('third', 'a')
        self.queued()
        self.assertNotIn('keeps its place', self.output())
        self.release('other')
        self.assertEqual(other.wait(timeout=10), 0)
        self.release('third')
        self.assertEqual(third.wait(timeout=10), 0)

    def test_only_a_recent_failure_of_the_command_earns_a_rerun(self):
        cancelled = self.checkout('cancelled', 'a', fails=True)
        self.until(lambda: self.order() == ['cancelled'])
        cancelled.terminate()
        self.assertEqual(cancelled.wait(timeout=10), 143)
        self.assertEqual(self.passes(), [])

        off = self.checkout('off', 'b', fails=True, window=0)
        self.release('off')
        self.assertEqual(off.wait(timeout=10), 1)
        self.assertEqual(self.passes(), [])

        old = self.checkout('old', 'c', fails=True)
        self.release('old')
        self.assertEqual(old.wait(timeout=10), 1)
        record = self.passes()[0]
        stale = json.loads(record.read_text())
        stale['failed'] -= 3601
        record.write_text(json.dumps(stale))
        holder = self.checkout('holder', 'd')
        self.until(lambda: self.order()[-1] == 'holder')
        late = self.checkout('late', 'c')
        self.queued()
        self.assertNotIn('keeps its place', self.output())
        self.assertEqual(self.passes(), [])
        self.assertNotEqual(self.checkout('invalid', 'e', window='soon').wait(timeout=10), 0)
        self.assertEqual(self.order(), ['cancelled', 'off', 'old', 'holder'])
        self.release('holder')
        self.assertEqual(holder.wait(timeout=10), 0)
        self.release('late')
        self.assertEqual(late.wait(timeout=10), 0)

    def test_an_unusable_pass_never_refuses_a_request_or_changes_a_result(self):
        first = self.checkout('first', 'a', fails=True)
        self.release('first')
        self.assertEqual(first.wait(timeout=10), 1)
        record = self.passes()[0]
        record.write_text('not a record')
        garbled = self.checkout('garbled', 'a')
        self.release('garbled')
        self.assertEqual(garbled.wait(timeout=10), 0)
        self.assertNotIn('keeps its place', self.output())
        self.assertEqual(self.passes(), [])

        # It cannot be read, removed or replaced: requests run as without it.
        record.mkdir()
        blocked = self.checkout('blocked', 'a', fails=True)
        self.release('blocked')
        self.assertEqual(blocked.wait(timeout=10), 1)
        self.assertNotIn('refused', self.output())
        again = self.checkout('again', 'a')
        self.release('again')
        self.assertEqual(again.wait(timeout=10), 0)
        self.assertNotIn('keeps its place', self.output())
        self.assertNotIn('refused', self.output())
        self.assertEqual(self.order(), ['first', 'garbled', 'blocked', 'again'])
        self.assertFalse(self.link.is_symlink())


if __name__ == '__main__':
    unittest.main(verbosity=2)
