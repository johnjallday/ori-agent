#!/usr/bin/env python3
"""Development feedback only. Delivery always uses the fetched PR policy."""
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import subprocess
import sys


def git_paths(*args):
    data = subprocess.check_output(['git', *args])
    return {os.fsdecode(p) for p in data.split(b'\0') if p}


def changes(base):
    # Compare each layer separately. A working edit can undo a staged or
    # committed change. --no-renames includes both endpoints, including moves
    # across packages. Git's default path quoting is lossy for this purpose.
    diff = ['diff', '--no-renames', '--name-only', '-z']
    paths = git_paths(*diff, base + '...HEAD', '--')
    paths.update(git_paths(*diff, '--cached', 'HEAD', '--'))
    paths.update(git_paths(*diff, '--'))
    paths.update(git_paths('ls-files', '--others', '--exclude-standard', '-z'))
    return sorted(paths)


def quick(paths):
    if not paths:
        raise ValueError('empty selection: no committed, staged, working or new paths')
    # Use the checked-out policy only for advisory feedback. Changes to the
    # selector, test data or the module graph require the canonical list.
    try:
        scope = runpy.run_path(str(Path(__file__).with_name('pr-unit-scope.py')))
        mode = scope['path_mode'](paths)
        if mode in ('docs', 'devtools', 'frontend'):
            return mode, []
        if mode == 'candidate' and not any('/testdata/' in p for p in paths):
            affected = scope['affected_packages'](paths)
            if affected:
                return 'affected', affected
    except (OSError, ValueError, KeyError, SyntaxError, subprocess.CalledProcessError) as exc:
        print(f'ci-local: impact analysis failed ({exc})', file=sys.stderr)
    # A failed or empty full listing must fail, never run "go test" with no
    # package arguments and accidentally test the current directory.
    packages = subprocess.check_output(['./scripts/list-unit-packages.sh'], text=True).splitlines()
    if not packages or not all(packages) or len(set(packages)) != len(packages):
        raise ValueError('empty or duplicate canonical unit package selection')
    return 'full', packages


def focus(target, pattern):
    if not target:
        raise ValueError('set FOCUS to one Go package/file or JS module/test file')
    path = Path(target).resolve(strict=True).relative_to(Path.cwd())
    if not path.parts or path.parts[0] in ('tests', 'test', 'node_modules'):
        raise ValueError('choose a unit package or a frontend module')
    if path.suffix in ('.js', '.mjs'):
        if pattern:
            raise ValueError('RUN filters Go tests only')
        if not path.name.endswith(('.test.js', '.test.mjs')):
            path = path.with_suffix('.test' + path.suffix)
        if not path.is_file() or path.is_symlink():
            raise ValueError(f'no matching test {path}, set FOCUS to a test file')
        return ['node', '--test', '--test-reporter=tap', './' + str(path)]
    if path.suffix == '.go':
        path = path.parent
    if not path.is_dir() or not path.parts or '...' in str(path):
        raise ValueError('expected a single Go unit package or source file')
    package = './' + str(path)
    name = subprocess.check_output(['go', 'list', package], text=True).strip()
    units = subprocess.check_output(['./scripts/list-unit-packages.sh'], text=True).splitlines()
    if name not in units:
        raise ValueError(f'{package} is outside the canonical unit list')
    args = ['go', 'test', '-short', '-json']
    if pattern:
        args.extend(['-run', pattern])
    if os.getenv('ORI_UNIT_TEST_CACHE') == '0':
        args.append('-count=1')
    return [*args, package]


def run_focus(command):
    print('ci-local: focused unit feedback only ·', shlex.join(command), flush=True)
    # Keep runner cleanup chatter outside structured test output.
    result = subprocess.run(['./scripts/run-test-command.sh', *command],
                            stdout=subprocess.PIPE, text=True)
    if result.returncode:
        print(result.stdout, end='')
        sys.exit(result.returncode)
    if command[0] == 'node':
        print(result.stdout, end='')
        if not re.search(r'^# pass [1-9]', result.stdout, re.MULTILINE):
            raise ValueError('no passing frontend tests selected')
        return
    passed = skipped = 0
    for line in result.stdout.splitlines():
        if not line.startswith('{'):
            continue
        event = json.loads(line)
        if event.get('Test'):
            passed += event['Action'] == 'pass'
            skipped += event['Action'] == 'skip'
        elif event['Action'] == 'output':
            print(event['Output'], end='')
    print(f'ci-local: {passed} passing test/subtest results, {skipped} skipped')
    if not passed:
        raise ValueError('no passing Go tests selected, check FOCUS and RUN')


if __name__ == '__main__':
    try:
        if sys.argv[1] == 'focus':
            run_focus(focus(os.getenv('FOCUS', ''), os.getenv('RUN', '')))
        elif sys.argv[1] == 'changes':
            for path in changes(sys.argv[2]):
                sys.stdout.buffer.write(os.fsencode(path) + b'\0')
        elif sys.argv[1] == 'quick':
            paths = [os.fsdecode(p) for p in sys.stdin.buffer.read().split(b'\0') if p]
            mode, packages = quick(paths)
            print(mode, *packages, sep='\n')
        else:
            raise ValueError('expected focus, changes or quick')
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f'ci-local: {error}')
