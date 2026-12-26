#!/usr/bin/env python3
"""Allocate package workers across local unit gates, respecting older lock owners."""
import calendar
from contextlib import contextmanager
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import signal
import stat
import subprocess
import sys
import tempfile
import time

LOCK = 'ori-ci-local-unit-tests'
cancelled = 0


def cancel(signum, _frame):
    global cancelled
    cancelled = 128 + signum


def git(*args):
    return subprocess.check_output(['git', *args])


def tip():
    return hashlib.sha256(git('rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD')).hexdigest()


def snapshot():
    """Detect branch switches even at the same commit and edits to dirty files."""
    digest = hashlib.sha256()
    initial = tip()
    digest.update(git('diff', '--cached', '--raw', '--no-abbrev', '--no-renames'))
    status = git('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all')
    digest.update(status)
    for record in status.split(b'\0'):
        if not record:
            continue
        path = record[3:]
        try:
            mode = os.lstat(path).st_mode
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(mode):
            digest.update(os.readlink(path))
        elif stat.S_ISREG(mode):
            with open(path, 'rb') as changed:
                for chunk in iter(lambda: changed.read(1024 * 1024), b''):
                    digest.update(chunk)
    return initial + ':' + digest.hexdigest()


def process_start(pid, utc=False):
    # Legacy readers expect the system's local display. Never use a caller's
    # test TZ to decide that a live process has been replaced.
    env = dict(os.environ, LC_ALL='C')
    env.pop('TZ', None)
    if utc:
        env['TZ'] = 'UTC'
    result = subprocess.run(['ps', '-o', 'lstart=', '-p', str(pid)], env=env,
                            capture_output=True, text=True)
    if result.returncode or not result.stdout.strip():
        # A restricted ps is not evidence that a live owner died.
        os.kill(pid, 0)
        raise ValueError(f'cannot inspect live unit owner {pid}')
    return result.stdout.strip()


def owner_alive(pid, started, acquired):
    if pid <= 0 or not started:
        raise ValueError('invalid unit owner')
    try:
        if process_start(pid) == started:
            return True
        actual = process_start(pid, utc=True)
    except ProcessLookupError:
        return False
    # A legacy stamp can be in an arbitrary zone. Reclaim a reused PID only
    # when this process actually started after the recorded acquisition.
    epoch = calendar.timegm(time.strptime(actual, '%a %b %d %H:%M:%S %Y'))
    return epoch <= acquired + 1


def describe(record):
    pid, _, _, clock, branch, tree = record.split('|', 5)
    return f'{Path(tree).name} ({branch}), running since {clock} (pid {pid})'


def claim(link, mine):
    try:
        os.symlink(mine, link)
        return None
    except FileExistsError:
        pass
    try:
        record = os.readlink(link)
        pid, started, acquired, _, branch, tree = record.split('|', 5)
        if owner_alive(int(pid), started, int(acquired)):
            return describe(record)
        if os.readlink(link) == record:
            link.unlink()
            print(f'ci-local: cleared a unit-test lock left by {Path(tree).name} ({branch})')
    except FileNotFoundError:
        pass  # A legacy owner released between operations.
    return 'lock handoff'


@contextmanager
def admission(directory):
    # Only hold this mutex while updating tickets or claiming the suite.
    # Never unlink a flock inode: another process may already have it open.
    with (directory / 'admission').open('a') as mutex:
        fcntl.flock(mutex, fcntl.LOCK_EX)
        yield


def try_lock(file, mode=fcntl.LOCK_EX):
    try:
        fcntl.flock(file, mode | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False


def tickets(directory, prefix):
    # glob can hide a failed directory scan. Missing an allocation is unsafe.
    entries = []
    for path in directory.iterdir():
        if not path.name.startswith(prefix):
            continue
        with path.open() as ticket:
            if try_lock(ticket):
                path.unlink()  # Kernel released this ticket when its owner died.
                continue
            entries.append(json.load(ticket))
    return sorted(entries, key=lambda job: job['arrival'])


def next_job(entries, last):
    # A rerun of a failed turn has already waited through the line once.
    for job in entries:
        if job.get('front'):
            return job
    # FIFO within each class. With both classes waiting, alternate grants.
    return next((job for job in entries if job['kind'] != last), entries[0])


def rerun_window():
    raw = os.environ.get('ORI_CI_LOCAL_RERUN_WINDOW', '3600')
    if not raw.isdigit():
        raise ValueError('ORI_CI_LOCAL_RERUN_WINDOW must be a whole number of seconds')
    return int(raw)


def rerun_pass(directory, tree):
    # Not a ticket: the name must never start with job- or run-.
    return directory / ('rerun-' + hashlib.sha256(os.fsencode(tree)).hexdigest())


def spend_rerun(directory, tree):
    try:
        rerun_pass(directory, tree).unlink(missing_ok=True)
    except OSError:
        pass


# The pass is a courtesy. Reading, writing or removing it never refuses a
# request or changes a result: a pass that cannot be used is no pass.
def earned_rerun(directory, tree, window):
    """Seconds since this checkout's failed turn, or None without a usable pass."""
    try:
        record = json.loads(rerun_pass(directory, tree).read_text())
        age = time.time() - record['failed']
        if record['tree'] == tree and 0 <= age <= window:
            return age
    except FileNotFoundError:
        return None
    except (OSError, ValueError, KeyError, TypeError):
        pass  # Unreadable is the same as expired.
    spend_rerun(directory, tree)
    return None


def earn_rerun(directory, tree):
    try:
        # Rename, so a reader never sees half a record.
        with tempfile.NamedTemporaryFile(mode='w', dir=directory, prefix='pass-', delete=False) as record:
            json.dump(dict(tree=tree, failed=time.time()), record)
        os.replace(record.name, rerun_pass(directory, tree))
    except OSError:
        pass


def allocation(job, running):
    """Never backfill around a head that needs more than the free budget."""
    budget = min([job['budget']] + [r['budget'] for r in running])
    if not budget:
        if running:
            return None, 'serialized unit gate'
        return job['limit'], 'serialized (adaptive off) · 0 workers free'
    if any(r['tree'] == job['tree'] for r in running):
        return None, 'active validation in this checkout'
    full = job['kind'] == 'full'
    cap = 2 if full or any(r['kind'] == 'full' for r in running) else 3
    if len(running) >= cap:
        return None, f'{cap}-suite limit'
    free = max(0, budget - sum(r['workers'] for r in running))
    workers = job['limit']
    if not job['fixed']:
        workers = min(workers, 3 if full else 2, max(1, free))
    if running and workers > free:
        return None, f'worker budget ({free} free, {workers} requested)'
    if workers > budget:
        return workers, 'oversize override runs alone · 0 workers free'
    return workers, f'{free-workers}/{budget} workers free'


def schedule(job, running, headroom):
    workers, reason = allocation(job, running)
    if not headroom or workers is None:
        return workers, reason
    mode, message = headroom.check(tuple(r['arrival'] for r in running))
    if mode == 'wait' or (mode == 'serial' and running):
        return None, message
    if mode == 'serial':
        # Do not allow another process to join this fallback after recovery.
        job['budget'] = 0
        return job['limit'], f'serialized: {message} · 0 workers free'
    return workers, f'{reason} · {message}'


def legacy_guard(suite):
    # Symlink-only gates need one live PID even when the first launcher dies
    # or finishes before the others. This tiny waiter exits in the kernel's
    # last-shared-lock handoff. A separate open description is essential.
    with open(suite.name, 'a+') as independent:
        return subprocess.Popen([sys.executable, '-IS', '-c', 'import fcntl; fcntl.flock(0, fcntl.LOCK_EX)'],
                                stdin=independent, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                start_new_session=True, cwd='/')


def verify_guard(link, record):
    # An older caller relies only on the symlink and its live owner. Neither
    # an inherited flock nor a successful test suffices if that witness dies.
    pid, started, _ = record.split('|', 2)
    if os.readlink(link) != record or process_start(int(pid)) != started:
        raise ValueError('lost legacy lock owner')


def grant(job, running, suite, link, branch):
    # The older queue takes LOCK_EX on this same inode. Never infer that
    # the absence of a symlink (or of our own tickets) implies exclusivity.
    if not try_lock(suite, fcntl.LOCK_SH if running else fcntl.LOCK_EX):
        return 'exclusive unit lock'
    if running:
        record = running[0]['record']
        if any(r['record'] != record for r in running):
            raise ValueError('inconsistent unit lock owners')
        verify_guard(link, record)
    else:
        # A new cohort must first prove all older leases drained. Admission
        # remains locked across the downgrade, even on non-atomic platforms.
        fcntl.flock(suite, fcntl.LOCK_SH)
        guard = legacy_guard(suite)
        stamp = time.strftime('%H:%M', time.localtime())
        record = f'{guard.pid}|{process_start(guard.pid)}|{int(time.time())}|{stamp}|{branch}|{Path.cwd()}'
        owner = claim(link, record)
        if owner:
            fcntl.flock(suite, fcntl.LOCK_UN)
            guard.wait()
            return owner
    job['record'] = record
    return None


def execute(command, suite, ticket, parent, job, link):
    # A surviving runner retains BOTH its allocation and the shared lock.
    # The runner manages its own nested Go process group.
    env = os.environ.copy()
    if job['workers']:
        env['ORI_UNIT_TEST_PARALLEL'] = str(job['workers'])
    verify_guard(link, job['record'])
    child = subprocess.Popen(command, env=env, start_new_session=True,
                             pass_fds=(suite.fileno(), ticket.fileno()))
    guard = int(job['record'].split('|', 1)[0])
    try:
        while child.poll() is None:
            if cancelled or os.getppid() != parent:
                return cancelled or 143
            if os.readlink(link) != job['record']:
                raise ValueError('legacy lock replaced during execution')
            # Reap our own waiter if it crashed; a zombie still answers kill(0).
            try:
                if os.waitpid(guard, os.WNOHANG)[0]:
                    raise ValueError('legacy lock owner exited during execution')
            except ChildProcessError:  # The group was started by another gate.
                os.kill(guard, 0)
            time.sleep(0.1)
    finally:
        if child.poll() is None:
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            child.wait()
    return child.returncode if child.returncode >= 0 else 128 - child.returncode


def run(kind, expected, command):
    parent = os.getppid()
    start = time.monotonic()
    root = Path(os.environ.get('ORI_CI_LOCAL_LOCK_DIR') or os.environ.get('TMPDIR') or '/tmp')
    directory = root / (LOCK + '.queue')
    directory.mkdir(mode=0o700, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError(f'unsafe queue directory {directory}')
    poll = float(os.environ.get('ORI_CI_LOCAL_LOCK_POLL', '1'))
    if not math.isfinite(poll) or poll <= 0 or kind not in ('short', 'full') or not command:
        raise ValueError('invalid unit queue arguments or polling interval')
    # Only ci-local's managed commands promise to consume the assigned -p.
    # Ad hoc commands using ci_local_with_unit_lock must stay exclusive.
    limit = 0
    if command[0] == '--workers':
        if len(command) < 3 or not command[1].isdigit() or int(command[1]) <= 0:
            raise ValueError('invalid package worker limit')
        limit, command = int(command[1]), command[2:]
    adaptive = os.environ.get('ORI_CI_LOCAL_ADAPTIVE', '0')
    if adaptive not in ('0', '1'):
        raise ValueError('ORI_CI_LOCAL_ADAPTIVE must be 0 or 1')
    budget = 0
    headroom = None
    if limit and adaptive == '1':
        from ci_host import Headroom
        headroom = Headroom()
        budget = int(os.environ.get('ORI_CI_LOCAL_BUDGET', '6'))
        if budget not in (5, 6):
            raise ValueError('ORI_CI_LOCAL_BUDGET must be 5 or 6')
    window = rerun_window()
    link = root / (LOCK + '.lock')
    last = directory / 'last'
    pid = os.getpid()
    branch = git('rev-parse', '--abbrev-ref', 'HEAD').decode().strip() if expected else 'unknown'
    key = hashlib.sha256(os.fsencode(repr((os.getcwd(), expected, command)))).hexdigest()
    job = dict(pid=pid, kind=kind, key=key, arrival=time.monotonic_ns(), tree=os.getcwd(),
               limit=limit, budget=budget, fixed=bool(os.environ.get('ORI_UNIT_TEST_PARALLEL')))
    ticket = None
    began = None
    previous = None
    failed_turn = False
    with (directory / 'suite').open('a') as suite:
        try:
            with admission(directory):
                for other in tickets(directory, 'job-') + tickets(directory, 'run-'):
                    # Some macOS Python versions measure monotonic time from
                    # each process's own start. Under the admission lock, every
                    # existing ticket necessarily predates this new ticket.
                    job['arrival'] = max(job['arrival'], other['arrival'] + 1)
                    if other['key'] == key:
                        raise ValueError(f'duplicate request for this checkout (pid {other["pid"]}), no result reused')
                # The run that failed here took its turn in order. Its rerun
                # does not wait behind everyone who arrived meanwhile.
                age = earned_rerun(directory, job['tree'], window)
                if age is not None:
                    job['front'] = True
                    when = f'{round(age/60)} min ago' if age >= 60 else 'just now'
                    print(f'ci-local: this checkout\'s unit tests failed {when}; '
                          'the rerun keeps its place and goes next')
                ticket = tempfile.NamedTemporaryFile(mode='w', dir=directory, prefix='job-', delete=False)
                fcntl.flock(ticket, fcntl.LOCK_EX)
                json.dump(job, ticket)
                ticket.flush()
            while not cancelled and os.getppid() == parent:
                # Do not rehash a large, dirty tree on every poll. Check the
                # complete snapshot on admission and again after the suite.
                if expected and tip() != expected.split(':')[0]:
                    raise ValueError('superseded unit request: branch or files changed before execution')
                with admission(directory):
                    entries = tickets(directory, 'job-')
                    first = next_job(entries, last.read_text() if last.exists() else 'full')
                    owner = f'earlier {first["kind"]} request (pid {first["pid"]})'
                    if first.get('front'):
                        owner = f'the rerun of a failed {first["kind"]} run (pid {first["pid"]})'
                    if first['pid'] == pid:
                        running = tickets(directory, 'run-')
                        # Pressure/fallback is a decision for this attempt only.
                        # Publish it to peers only if the lock was acquired.
                        candidate = job.copy()
                        workers, reason = schedule(candidate, running, headroom)
                        if workers is None:
                            used = sum(r['workers'] for r in running)
                            owner = f'admission policy: {reason} · {used} workers allocated'
                        else:
                            owner = grant(candidate, running, suite, link, branch)
                        if owner is None:
                            job = candidate
                            job['workers'] = workers
                            ticket.seek(0)
                            json.dump(job, ticket)
                            ticket.flush()
                            # A killed launcher can leave a live child past PID reuse.
                            path = Path(ticket.name)
                            path.rename(directory / ('run-' + path.name))
                            last.write_text(kind)
                            # Spent only now: a rerun cancelled while it
                            # waited can still be asked for again.
                            if job.get('front'):
                                spend_rerun(directory, job['tree'])
                            break
                if owner != previous:
                    print(f'ci-local: unit tests queued behind {owner}')
                    previous = owner
                until = time.monotonic() + poll
                while not cancelled and time.monotonic() < until:
                    time.sleep(min(0.1, max(0, until - time.monotonic())))
            if expected and snapshot() != expected:
                raise ValueError('superseded unit request: checkout changed during admission')
            if cancelled or os.getppid() != parent:
                return cancelled or 143
            began = time.monotonic()
            print(f'ci-local: waited {began-start:.2f}s for the unit-test lock ({kind})')
            if workers:
                print(f'ci-local: allocated {workers} package workers · {reason}')
            status = execute(command, suite, ticket, parent, job, link)
            if expected and not status and snapshot() != expected:
                raise ValueError('stale unit result: branch or files changed during execution')
            if os.getppid() != parent:
                return 143
            if not status:
                verify_guard(link, job['record'])
            # The command itself failed: not a cancellation, a lost launcher or
            # a refused request. One rerun per turn taken in order, so a
            # checkout that keeps failing cannot hold the front of the line.
            failed_turn = bool(status) and not cancelled and not job.get('front') and window > 0
            return cancelled or status
        finally:
            with admission(directory):
                if ticket:
                    ticket.close()
                    Path(ticket.name).unlink(missing_ok=True)
                if ('record' in job and not tickets(directory, 'run-')
                        and link.is_symlink() and os.readlink(link) == job['record']):
                    link.unlink()
                if failed_turn and not cancelled:
                    earn_rerun(directory, job['tree'])
            end = time.monotonic()
            print(f'ci-local: unit queue {(began or end)-start:.2f}s · execution {end-(began or end):.2f}s · total {end-start:.2f}s')


if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['snapshot']:
            print(snapshot())
        else:
            for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
                signal.signal(sig, cancel)
            status = run(sys.argv[1], sys.argv[2], sys.argv[3:])
            # Include signals received during the final lease handoff.
            sys.exit(cancelled or status)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f'ci-local: unit queue refused: {error}')
