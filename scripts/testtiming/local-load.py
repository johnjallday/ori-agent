"""Time a bounded, uncached local scheduling comparison on disposable source exports."""
import argparse
import ctypes as c
import json
import math
import os
from pathlib import Path
import statistics
import subprocess
import sys
import time

SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
from ci_host import MacHost

# Merged server builders and parallel tests in each of the three heavy packages.
CASES = '^Test(DraftSave_|DraftResumeAndUpdate_|FirstBrief_RealBuilder|GmailGrantHealth_|UnlinkGmail_|ContinuityImportAndContinue|ContinuityImportLeavesSameName|Fields_MoreThan32|CollectionCatalog_)'
PACKAGES = ['./internal/' + name for name in ('server', 'sessionhttp', 'projectlibrary')]


def monitor(jobs, host):
    # Round trip to WindowServer for on-screen window IDs. No titles, contents
    # or IDs are recorded. Include timer wakeup lag in the response time.
    graphics = c.CDLL('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
    graphics.CGWindowListCreate.restype = c.c_void_p
    release = host.foundation.CFRelease
    release.argtypes = [c.c_void_p]
    release.restype = None
    samples, latency, idle = [], [], []
    unavailable = 0
    next_sample = time.monotonic()
    while any(job.poll() is None for job in jobs):
        if time.monotonic() >= next_sample:
            samples.append(host.sample())
            if len(samples) > 1:
                try:
                    idle.append(samples[-1].idle_since(samples[-2]))
                except ValueError:
                    unavailable += 1  # Never treat stale readings as idle.
            next_sample = time.monotonic() + 1
        due = time.monotonic() + 0.1
        time.sleep(0.1)
        windows = graphics.CGWindowListCreate(1, 0)
        if not windows:
            raise RuntimeError('WindowServer unavailable')
        release(windows)
        latency.append((time.monotonic() - due) * 1000)
    if not idle:
        raise RuntimeError('sample too short; inspect queue logs')
    print(f'desktop p95={sorted(latency)[math.ceil(len(latency)*0.95)-1]:.2f}ms '
          f'idle median={statistics.median(idle):.1%} min={min(idle):.1%} max={max(idle):.1%} '
          f'pressure={max(x.pressure for x in samples)} thermal={max(x.thermal for x in samples)} '
          f'unavailable={unavailable}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('out', type=Path, help='new output directory')
    parser.add_argument('trees', nargs='+', type=Path, help='distinct disposable source roots')
    parser.add_argument('--kinds', default='full,full')
    parser.add_argument('--baseline', action='store_true', help='run the exported pre-change queue')
    args = parser.parse_args()
    kinds = args.kinds.split(',')
    if (len(kinds) != len(args.trees) or len(set(t.resolve() for t in args.trees)) != len(kinds)
            or set(kinds) - {'full', 'short'}):
        parser.error('provide a distinct tree per kind')
    host = MacHost()
    out = args.out.resolve()
    out.mkdir(mode=0o700)
    env = dict(os.environ, ORI_SKIP_CACHE_PRUNE='1', ORI_CI_LOCAL_UNIT_SANDBOX='1', GOWORK='off')
    env.pop('ORI_UNIT_TEST_PARALLEL', None)
    for key in ('GOCACHE', 'GOMODCACHE', 'GOPATH'):
        env[key] = subprocess.check_output(['go', 'env', key], text=True).strip()
    jobs = []
    start = time.monotonic()
    try:
        for i, (tree, kind) in enumerate(zip(args.trees, kinds)):
            queue = ['scripts/ci-unit-queue.py' if args.baseline else SCRIPTS / 'ci-unit-queue.py', kind, '']
            if not args.baseline:
                queue.extend(['--workers', '5'])
            # Exported code supplies the workload, not sandbox reclamation policy.
            command = [sys.executable, '-Bu', *queue, 'env', 'TZ=UTC', SCRIPTS / 'run-test-command.sh',
                       'bash', '-c', 'export HOME="$ORI_TEST_RUN_DIR" ORI_DATA_DIR="$ORI_TEST_RUN_DIR/data"; '
                       'exec go test -p "${ORI_UNIT_TEST_PARALLEL:-5}" "$@" > "$0"', out / f'{i}.json',
                       '-json', '-short', '-race', '-count=1', '-timeout', '30m', '-covermode=atomic',
                       f'-coverprofile={out}/{i}.cover', '-run', CASES, *PACKAGES]
            with (out / f'{i}.log').open('w') as log:
                jobs.append(subprocess.Popen(command, cwd=tree, env=env, stdout=log, stderr=subprocess.STDOUT))
        monitor(jobs, host)
        print(f'through last exit={time.monotonic()-start:.2f}s')
        for i, job in enumerate(jobs):
            print((out / f'{i}.log').read_text(), end='')
        if any(job.returncode for job in jobs):
            raise SystemExit('failed sample')
        for i in range(len(jobs)):
            with (out / f'{i}.json').open() as stream:
                passes = [event for event in map(json.loads, stream) if event['Action'] == 'pass']
            packages = {e['Package']: e['Elapsed'] for e in passes if 'Test' not in e}
            if len(packages) != len(PACKAGES) or len(passes) == len(packages) or not all(packages.values()):
                raise SystemExit('incomplete or cached sample')
            print(f'{i}: {len(passes)-len(packages)} tests; package seconds {packages}')
    finally:
        for job in jobs:
            if job.poll() is None:
                job.terminate()
            job.wait()


if __name__ == '__main__':
    main()
