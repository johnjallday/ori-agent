"""Select a conservative fast unit gate for ordinary PRs into dev only."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

# At this point prefer the parallel full suite to one overloaded runner.
MAX_PACKAGES = 12

# Exact inputs covered by make test-devtools on Linux and macOS, not a general
# scripts/ exemption. Keep docs-only PR behavior unchanged.
DEVTOOLS_PROFILE_FILES = {'scripts/lib/feature-claude-profile.py', 'scripts/devtools-project.test.py'}

# These inputs are outside the embedded trees and have no Go consumers.
# Other fixtures include executable plugins and data read by Go unit tests.
FRONTEND_FILES = {
    'eslint.config.js', '.prettierrc', '.prettierignore',
    'tests/fixtures/workspace-command-details.snapshot.html',
    'tests/fixtures/workspace-command-map.snapshot.html',
    'tests/fixtures/workspace-command-map-hq-free.snapshot.html',
}


def frontend_only(path):
    return path in FRONTEND_FILES or bool(re.fullmatch(
        r'tests/[\w-]+(?:\.[\w-]+)*\.spec\.(?:ts|js)|tests/helpers/[\w-]+\.ts|'
        r'playwright(?:\.[\w-]+)?\.config\.ts', path))


def path_mode(paths):
    changed = set(paths)
    if changed & DEVTOOLS_PROFILE_FILES and changed <= DEVTOOLS_PROFILE_FILES | {'docs/devtools.md'}:
        return 'devtools'
    mode = 'docs'
    for path in paths:
        # Architecture contracts can be inputs to Go tests that inspect prose
        # directly, e.g. TestNoReaperDomainLanguageOutsidePlugin.
        if path.startswith('docs/architecture/') or '/testdata/' in path:
            return 'full'
        if path == 'README.md' or (path.startswith('docs/') and path.endswith('.md')):
            continue
        if frontend_only(path):
            if mode == 'docs':
                mode = 'frontend'
        elif path.startswith('internal/') and path.endswith('.go'):
            mode = 'candidate'
        elif path.startswith('cmd/') and path.endswith('_test.go'):
            mode = 'candidate'
        elif path.startswith(('internal/web/templates/', 'internal/web/static/')):
            mode = 'candidate'  # Includes embedded *.test.js.
        else:
            return 'full'
    return mode if paths else 'full'


def needs_macos_adapter(paths):
    # Linux still runs the whole contract, including its repository-wide prose
    # check. Only omit duplicate native coverage for known product/docs paths;
    # new top-level inputs, workflow changes and build manifests default to Mac.
    product_dirs = ('assets/', 'cmd/', 'docs/', 'examples/', 'internal/', 'test/',
                    'tests/', 'workspace_templates/')
    for path in paths:
        if path.startswith(('cmd/folder-picker/', 'internal/workspaceplan/')):
            return True  # Worktree provisioning and the approved-task fixture.
        if path != 'README.md' and not path.startswith(product_dirs):
            return True
    return not paths  # An empty diff is not evidence for narrowing the gate.


def source_readers(path):
    """Tests that read source directly. These edges do not propagate to importers."""
    # The retired-type audit includes tests under internal/ and cmd/.
    readers = {'internal/agent'}
    if path in ('internal/web/static/js/modules/personal-hq-knowledge.js',
                'internal/web/static/js/modules/file-janitor-protection.js'):
        readers.add('internal/personalassistant')
    if (path.startswith(('internal/web/static/js/modules/assistant-program',
                         'internal/workspace/assistant_')) or path in {
            'internal/web/static/css/assistant-program.css',
            'internal/web/templates/pages/workspace-assistant.tmpl',
            'internal/sessionhttp/assistant_program.go', 'internal/server/assistant_reflection_model.go'}):
        readers.add('internal/projecttemplates')
    return readers


def affected(paths, packages, root):
    by_dir = {Path(p['Dir']).relative_to(root).as_posix(): p for p in packages}
    selected, production = set(), set()
    for path in paths:
        if path.startswith('docs/') or path == 'README.md' or frontend_only(path):
            continue
        directory, name = path.rsplit('/', 1)
        embedded = path.startswith(('internal/web/static/', 'internal/web/templates/'))
        p = by_dir.get('internal/web' if embedded else directory)
        if not p or (embedded and path.endswith('.go')):
            return None
        selected.add(p['ImportPath'])
        selected.update(by_dir[d]['ImportPath'] for d in source_readers(path) if d in by_dir)
        if not embedded:
            # Unknown (including removed, tagged-out, or native) sources and
            # packages with platform variants are not a safe Linux-only change.
            if p.get('IgnoredGoFiles') or p.get('CgoFiles'):
                return None
            if name in p.get('TestGoFiles', []) + p.get('XTestGoFiles', []):
                continue  # Changes to tests do not propagate to importers.
            if name not in p.get('GoFiles', []):
                return None
        production.add(p['ImportPath'])

    # Transitive reverse imports, including imports only used by tests. Do
    # not propagate test-only edges: their callers' binaries are unchanged.
    while True:
        before = len(production)
        for p in packages:
            if production.intersection(p.get('Imports', [])):
                production.add(p['ImportPath'])
            if production.intersection(p.get('TestImports', []) + p.get('XTestImports', [])):
                selected.add(p['ImportPath'])
        if before == len(production):
            break
    names = selected | production
    return sorted(names) if 0 < len(names) <= MAX_PACKAGES else None


def changed_paths(base):
    # Include deletions and both sides of renames in the exact tested tree.
    raw = subprocess.check_output(['git', 'diff', '--no-renames', '--name-only', '-z', base, 'HEAD', '--'])
    return list(map(os.fsdecode, raw.rstrip(b'\0').split(b'\0'))) if raw else []


def target_packages(paths, goos, arch):
    fields = 'Dir,ImportPath,Imports,TestImports,XTestImports,GoFiles,TestGoFiles,XTestGoFiles,IgnoredGoFiles,CgoFiles'
    env = dict(os.environ, GOOS=goos, GOARCH=arch, CGO_ENABLED='1')
    units = subprocess.check_output(['./scripts/list-unit-packages.sh'], text=True, env=env).splitlines()
    if not units or len(set(units)) != len(units):
        raise ValueError('empty or duplicate canonical unit package list')
    data = subprocess.check_output(['go', 'list', '-race', '-json=' + fields, *units], text=True, env=env)
    decoder, packages = json.JSONDecoder(), []
    pos = 0
    while pos < len(data):
        if data[pos].isspace():
            pos += 1
            continue
        p, pos = decoder.raw_decode(data, pos)
        packages.append(p)
    if sorted(p['ImportPath'] for p in packages) != sorted(units):
        raise ValueError('incomplete package graph')
    return set(units), affected(paths, packages, Path.cwd())


def affected_packages(paths):
    # Use the same graph on both hosts. For example cmd/menubar reaches web
    # only on Darwin. A native-only source or package needs the full matrix.
    try:
        linux, linux_names = target_packages(paths, 'linux', 'amd64')
        darwin, darwin_names = target_packages(paths, 'darwin', 'arm64')
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print(f'Cannot determine package impact: {error}', file=sys.stderr)
        return None
    if not linux_names or not darwin_names:
        return None
    names = set(linux_names) | set(darwin_names)
    return sorted(names) if names <= (linux & darwin) and len(names) <= MAX_PACKAGES else None


def local_plan(base):
    # Unlike Actions we are not testing a synthetic merge. Only narrow when
    # this clean checkout contains the fetched base and is an ordinary PR tip.
    branch = subprocess.check_output(['git', 'branch', '--show-current'], text=True).strip()
    if not branch or branch in ('dev', 'main') or branch.startswith(('release/', 'release-')):
        return ['full'], 'not an ordinary dev PR branch'
    if subprocess.run(['git', 'merge-base', '--is-ancestor', base, 'HEAD']).returncode:
        return ['full'], 'branch does not contain the fetched dev base'
    if subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=normal']):
        return ['full'], 'worktree has changes outside the committed PR diff'
    paths = changed_paths(base)
    mode = path_mode(paths)
    if mode == 'candidate':
        names = affected_packages(paths)
        if names:
            return ['affected', *names], f'{len(names)} affected package(s), including test importers'
        return ['full'], f'package impact is uncertain or exceeds {MAX_PACKAGES} packages'
    if mode == 'docs':
        return [mode], 'only documentation covered by the CI exemption changed'
    if mode == 'frontend':
        return [mode], 'only independent frontend inputs and optional documentation changed'
    if mode == 'devtools':
        return [mode], 'only inputs covered by the devtools contract changed'
    return ['full'], 'empty diff or a path outside the narrow CI policy'


def main():
    stage, base = sys.argv[1:]
    if stage == 'local-plan':
        plan, reason = local_plan(base)
        print(f'ci-local: unit scope {plan[0]} — {reason}', file=sys.stderr)
        print(*plan, sep='\n')
        return
    if stage not in ('paths', 'test'):
        sys.exit('expected paths, test or local-plan')
    paths = changed_paths(base)
    mode = path_mode(paths)
    if stage == 'test':
        if mode != 'candidate':
            sys.exit('diff no longer matches candidate scope')
        names = affected_packages(paths)
        if names:
            print('Affected unit packages:', *names, sep='\n', flush=True)
            subprocess.run(['go', 'test', '-short', '-race', '-count=1', '-timeout', '30m', *names], check=True)
            mode = 'affected'
        else:
            mode = 'full'
    print('Unit scope:', mode)
    with open(os.environ['GITHUB_OUTPUT'], 'a') as out:
        if stage == 'paths':
            native = needs_macos_adapter(paths)
            print('macOS adapter contract:', 'required' if native else 'unrelated PR')
            print('macos_adapter=' + str(native).lower(), file=out)
        print('mode=' + mode, file=out)


if __name__ == '__main__':
    main()
