"""Bound Ori's local Go cache without deleting from Go's user-wide cache."""
import fcntl
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import time

GIB = 1024 ** 3
HIGH, TARGET = 120 * GIB, 80 * GIB
WARN, STOP = 50 * GIB, 20 * GIB
# Go refreshes last-use mtimes at most once an hour. Protect the last 12h
# plus that margin, even if it means we cannot reach the target in one pass.
PROTECT = 13 * 3600
INTERVAL = 30 * 60
SCRATCH = re.compile(r'ori-(?:(?:demo|e2e)\.[a-zA-Z0-9]{6}|goal-e2e-\d{8}-\d{6}-\d+|rev-v2-[a-f0-9]{12})')
MARK = '.ori-expire-v1'
EXPIRE = 72 * 3600
ENTRY = re.compile(r'[0-9a-f]{64}-[ad]')


def managed_cache():
    parent = os.environ.get('XDG_CACHE_HOME')
    if not parent or not os.path.isabs(parent):
        parent = Path.home() / ('Library/Caches' if sys.platform == 'darwin' else '.cache')
    return Path(parent).resolve() / 'ori-agent-go-v1'


def opted_out():
    return os.getenv('ORI_SKIP_CACHE_PRUNE', '').lower() in ('1', 'true', 'yes')


def hosted():
    return os.getenv('CI') == 'true' or os.getenv('GITHUB_ACTIONS') == 'true'


def private_directory(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise ValueError(f'unsafe cache directory {path}')


def space(path):
    # Directory creation can itself fail on a full volume.
    while not path.exists() and path != path.parent:
        path = path.parent
    return shutil.disk_usage(path).free


def headroom(cache):
    paths = [Path.cwd(), cache, Path(os.getenv('TMPDIR') or '/tmp')]
    if os.getenv('GOTMPDIR'):
        paths.append(Path(os.environ['GOTMPDIR']))
    return min((space(p), str(p)) for p in paths)


def check(cache, stage):
    free, path = headroom(cache)
    if free < WARN:
        print(f'Ori disk warning ({stage}) · {free / GIB:.1f} GiB free at {path}', file=sys.stderr)
    if free < STOP:
        raise ValueError('less than 20 GiB free after maintenance. Run make cache-report, '
                         'free space and retry. Validation stopped.')


def temp_root():
    root = Path(os.getenv('TMPDIR') or '/tmp').resolve(strict=True)
    if root == Path('/'):
        raise ValueError('unsafe temporary root')
    return root


def validate_scratch(path, fd):
    private_directory(path)
    info = (path / MARK).lstat()
    if (not SCRATCH.fullmatch(path.name) or not stat.S_ISREG(info.st_mode) or
            info.st_uid != os.getuid() or info.st_nlink != 1 or
            not os.path.samestat(info, os.fstat(fd)) or os.pread(fd, 32, 0) != b'ori-disposable-v1\n'):
        raise ValueError(f'invalid Ori scratch marker in {path}')
    return info.st_mtime


def hold(path):
    # The caller's shell retains the same open file description via <&8
    # or <&9. The kernel releases the lease after the last child exits.
    path = path.parent.resolve(strict=True) / path.name
    if path.parent != temp_root():
        raise ValueError('scratch path outside the temporary directory')
    fcntl.flock(0, fcntl.LOCK_SH)
    validate_scratch(path, 0)
    os.utime(0)


def expire_scratch(preview=False):
    root = temp_root()
    cutoff = time.time() - EXPIRE
    count = 0
    for path in root.iterdir():
        if not SCRATCH.fullmatch(path.name):
            continue
        try:
            private_directory(path)
            mark = path / MARK
            if not stat.S_ISREG(mark.lstat().st_mode):
                continue
            with mark.open('rb') as lease_file:
                fcntl.flock(lease_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
                if validate_scratch(path, lease_file.fileno()) >= cutoff:
                    continue
                if preview:
                    print(f'Expired Ori scratch · {path}')
                else:
                    shutil.rmtree(path)
                count += 1
        except (FileNotFoundError, BlockingIOError, ValueError):
            # Legacy, kept, replaced or live. A matching name alone proves nothing.
            continue
        except OSError as error:
            print(f'Ori scratch cleanup deferred for {path} ({error})', file=sys.stderr)
    if count or preview:
        print(f'Ori scratch · {count} {"eligible" if preview else "removed"}', file=sys.stderr)


def payload(path, info):
    """Go also caches an executable as a -d directory with one file."""
    if info.st_uid != os.getuid():
        return None
    if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
        return path, info
    if not stat.S_ISDIR(info.st_mode) or not str(path).endswith('-d'):
        return None
    private_directory(Path(path))
    with os.scandir(path) as children:
        child = next(children, None)
        if child is None or next(children, None) is not None:
            return None
        detail = child.stat(follow_symlinks=False)
        if (stat.S_ISREG(detail.st_mode) and detail.st_mode & 0o111 and
                detail.st_uid == os.getuid() and detail.st_nlink == 1):
            return child.path, detail
    return None


def entries(cache, cutoff):
    """Only Go's two-level, content-addressed layout. Ignore foreign names."""
    total = 0
    candidates = []
    for i in range(256):
        shard = cache / f'{i:02x}'
        try:
            private_directory(shard)
        except FileNotFoundError:
            continue
        with os.scandir(shard) as files:
            for item in files:
                if not item.name.startswith(shard.name) or not ENTRY.fullmatch(item.name):
                    continue
                try:
                    info = item.stat(follow_symlinks=False)
                    data = payload(item.path, info)
                except FileNotFoundError:
                    continue
                if not data:
                    continue
                _, detail = data
                size = detail.st_blocks * 512
                total += size
                # Go updates the directory's timestamp on an executable hit.
                if max(info.st_mtime, detail.st_mtime) < cutoff:
                    candidates.append((info.st_mtime_ns, item.path, info.st_ino, size))
    return total, candidates


def trim(cache, free, preview=False):
    cutoff = time.time() - PROTECT
    total, old = entries(cache, cutoff)
    pressure = max(0, WARN - free)
    goal = min(TARGET, max(0, total - pressure))
    need = total - goal if total >= HIGH or pressure else 0
    removed = 0
    if need:
        for mtime, name, inode, size in sorted(old):
            if removed >= need:
                break
            if not preview:
                path = Path(name)
                private_directory(path.parent)
                try:
                    current = path.lstat()
                    if current.st_ino != inode or current.st_mtime_ns != mtime:
                        continue
                    data = payload(path, current)
                    if not data or data[1].st_mtime >= cutoff:
                        continue
                    os.unlink(data[0])
                    if stat.S_ISDIR(current.st_mode):
                        path.rmdir()
                except FileNotFoundError:
                    continue
            removed += size
    if preview or need:
        verb = 'would trim' if preview else 'trimmed'
        print(f'Ori Go cache · {total / GIB:.2f} GiB · {verb} {removed / GIB:.2f} GiB '
              f'· protected recent entries · {cache}', file=sys.stderr)
    return removed


def lease(cache, manual=False):
    """Every managed client holds a reader lock across exec, including nested runs.

    No second process can enter while trimming. A busy cache defers maintenance
    rather than holding up another worktree. Never unlink the locked inode.
    """
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    private_directory(cache)
    guard = cache / '.ori-cache-lock'
    fd = os.open(guard, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    info = os.fstat(fd)
    if (not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or
            info.st_nlink != 1 or os.pread(fd, 2, 0) not in (b'', b'1')):
        raise ValueError(f'invalid lock {guard}')
    free, _ = headroom(cache)
    due = not info.st_size or time.time() - info.st_mtime >= INTERVAL
    if not opted_out() and (manual or due or free < WARN):
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            if manual:
                raise ValueError('Ori cache is busy. Retry when local builds are idle.')
            print('Ori cache in use · maintenance deferred', file=sys.stderr)
        else:
            expire_scratch()
            # A full temporary or checkout volume may be on another disk.
            # Evicting extra Go entries there would not restore any headroom.
            removed = trim(cache, space(cache))
            if manual and not removed:
                print('Ori Go cache · no eligible entries needed removal')
            if not info.st_size:
                os.write(fd, b'1')
            os.utime(fd)
    fcntl.flock(fd, fcntl.LOCK_SH)
    os.set_inheritable(fd, True)
    return fd


def report(cache):
    free, path = headroom(cache)
    print(f'Least free space · {free / GIB:.1f} GiB at {path}', flush=True)
    print('Ori limits · trim at 120 GiB toward 80 GiB · warn below 50 GiB · stop below 20 GiB', flush=True)
    if cache.exists() or cache.is_symlink():
        private_directory(cache)
        trim(cache, space(cache), preview=True)
    else:
        print(f'Ori Go cache · not created yet · {cache}', flush=True)
    expire_scratch(preview=True)
    # Measuring the separate, sometimes enormous, default cache is only
    # appropriate in an explicit report, never on the path to every build.
    external = subprocess.check_output(['go', 'env', 'GOCACHE'], text=True).strip()
    if external and external != 'off' and Path(external) != cache and Path(external).is_dir():
        print('Other Go cache (read only)', flush=True)
        subprocess.run(['du', '-sh', external], check=True)


def main(args):
    cache = managed_cache()
    if len(args) == 2 and args[0] == 'hold':
        hold(Path(args[1]))
        return
    if args == ['report']:
        report(cache)
        return
    if args == ['prune']:
        if opted_out() or hosted():
            print('Ori cache maintenance disabled')
            return
        lease(cache, manual=True)
        return
    if not args or args[0] not in ('gate', 'units', 'run', 'readme'):
        raise ValueError('expected report, prune, gate, readme, or units/run COMMAND ...')
    stage, *command = args
    if stage in ('units', 'run') and not command:
        raise ValueError('missing command')
    if not hosted():
        selected = os.getenv('GOCACHE')
        managed = not os.getenv('GOCACHEPROG') and (not selected or selected == str(cache))
        if managed:
            lease(cache)
            os.environ['GOCACHE'] = str(cache)
        if stage in ('gate', 'units', 'readme'):
            check(Path(selected) if selected else cache, stage)
    if command:
        os.execvp(command[0], command)


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f'Ori cache: {error}')
