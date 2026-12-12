#!/usr/bin/env python3
"""Serialize local unit suites across worktrees, including older symlink owners."""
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


def try_lock(file):
    try:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False


def waiting(directory):
    entries = []
    for path in directory.glob('job-*'):
        with path.open() as ticket:
            if try_lock(ticket):
                path.unlink()  # Kernel released this ticket when its owner died.
                continue
            entries.append(json.load(ticket))
    return sorted(entries, key=lambda job: job['arrival'])


def next_job(entries, last):
    # FIFO within each class. With both classes waiting, alternate grants.
    return next((job for job in entries if job['kind'] != last), entries[0])


def execute(command, suite, parent):
    # A surviving runner retains the execution lock even after SIGKILL of
    # this wrapper. The runner manages its own nested Go process group.
    child = subprocess.Popen(command, start_new_session=True, pass_fds=(suite.fileno(),))
    while child.poll() is None:
        if cancelled or os.getppid() != parent:
            try:
                os.killpg(child.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            child.wait()
            return cancelled or 143
        time.sleep(0.1)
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
    poll = float(os.environ.get('ORI_CI_LOCAL_LOCK_POLL', '2'))
    if not math.isfinite(poll) or poll <= 0 or kind not in ('short', 'full') or not command:
        raise ValueError('invalid unit queue arguments or polling interval')
    link = root / (LOCK + '.lock')
    last = directory / 'last'
    pid = os.getpid()
    started = process_start(pid)
    branch = git('rev-parse', '--abbrev-ref', 'HEAD').decode().strip() if expected else 'unknown'
    key = hashlib.sha256(os.fsencode(repr((os.getcwd(), expected, command)))).hexdigest()
    job = dict(pid=pid, kind=kind, key=key, arrival=time.monotonic_ns())
    ticket = None
    mine = None
    began = None
    previous = None
    with (directory / 'suite').open('a') as suite:
        try:
            with admission(directory):
                for other in waiting(directory):
                    if other['key'] == key:
                        raise ValueError(f'duplicate request for this checkout (pid {other["pid"]}), no result reused')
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
                    entries = waiting(directory)
                    first = next_job(entries, last.read_text() if last.exists() else 'full')
                    if first['pid'] != pid or not try_lock(suite):
                        try:
                            owner = describe(os.readlink(link))
                        except FileNotFoundError:
                            owner = f'earlier {first["kind"]} request (pid {first["pid"]})'
                    else:
                        stamp = time.strftime('%H:%M', time.localtime())
                        record = f'{pid}|{started}|{int(time.time())}|{stamp}|{branch}|{Path.cwd()}'
                        owner = claim(link, record)
                        if owner is None:
                            mine = record
                            last.write_text(kind)
                            break
                        fcntl.flock(suite, fcntl.LOCK_UN)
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
            status = execute(command, suite, parent)
            if expected and not status and snapshot() != expected:
                raise ValueError('stale unit result: branch or files changed during execution')
            return cancelled or status
        finally:
            with admission(directory):
                if mine and link.is_symlink() and os.readlink(link) == mine:
                    link.unlink()
                if ticket:
                    Path(ticket.name).unlink(missing_ok=True)
                    ticket.close()
            end = time.monotonic()
            print(f'ci-local: unit queue {(began or end)-start:.2f}s · execution {end-(began or end):.2f}s · total {end-start:.2f}s')


if __name__ == '__main__':
    try:
        if sys.argv[1:] == ['snapshot']:
            print(snapshot())
        else:
            for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
                signal.signal(sig, cancel)
            sys.exit(run(sys.argv[1], sys.argv[2], sys.argv[3:]))
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f'ci-local: unit queue refused: {error}')
