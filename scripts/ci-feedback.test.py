"""Offline journey in linked worktrees. Real Git, Go and Node, fake outward effects."""
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
import unittest

SCRIPTS = Path(__file__).resolve().parent
MODULE = 'github.com/johnjallday/ori-agent'


class Feedback(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='ori feedback ')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.repo = self.root / 'dev'
        self.repo.mkdir()
        self.effects = self.root / 'effects'
        self.effects.touch()
        self.env = dict(os.environ, GOWORK='off', GOPROXY='off', ORI_SKIP_CACHE_PRUNE='1',
                        GIT_AUTHOR_NAME='Test', GIT_AUTHOR_EMAIL='test@example.invalid',
                        GIT_COMMITTER_NAME='Test', GIT_COMMITTER_EMAIL='test@example.invalid',
                        GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM='1', TMPDIR=str(self.root),
                        ORI_CI_LOCAL_LOCK_DIR=str(self.root), ORI_CI_LOCAL_LOCK_POLL='0.05',
                        ORI_CI_LOCAL_LOCK='1', ORI_CI_LOCAL_ADAPTIVE='0', ORI_UNIT_TEST_CACHE='1',
                        ORI_TOOLS_DIR=str(self.root),
                        EFFECTS=str(self.effects), PATH=str(self.root) + os.pathsep + os.environ['PATH'])
        for key in ('GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'HERDR_DEVFLOW_REPO_ROOT',
                    'ORI_CI_LOCAL_DELIVERY', 'ORI_CI_LOCAL_PR_UNITS', 'CI_LOCAL_ARGS', 'MAKEFLAGS',
                    'MFLAGS', 'BASE_BRANCH', 'RUN', 'FOCUS'):
            self.env.pop(key, None)
        self.cmd('git', 'init', '-qb', 'dev')
        self.cmd('git', 'remote', 'add', 'origin', self.repo)
        for name in ('ci-local.sh', 'ci-feedback.py', 'ci-unit-queue.py', 'ci_host.py', 'pr-unit-scope.py', 'list-unit-packages.sh',
                     'run-test-command.sh', 'devtools-project.sh', 'lib/devtools-selector.sh',
                     'lib/devtools-project.zsh'):
            dest = self.repo / 'scripts' / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(SCRIPTS / name, dest)
        self.put('go.mod', f'module {MODULE}\n\ngo 1.23\n')
        self.put('.gitignore', 'node_modules/\n')
        self.put('internal/app/app.go', 'package app\n')
        self.put('internal/web/assets.go', 'package web\n\nimport "embed"\n\n//go:embed static/*\nvar Data embed.FS\n')
        self.put('internal/web/static/ui.js', 'export {}\n')
        # A sandbox under the worktree must not inherit Ori's ESM package type.
        self.put('package.json', '{"type":"commonjs"}\n')
        self.put('internal/web/static/ui.test.js', 'require("node:test")("UI", () => {});\n')
        self.put('internal/app/app_test.go', f'''package app

import (
	_ "{MODULE}/internal/web"
	"os"
	"testing"
)

func TestInput(t *testing.T) {{
	if data, err := os.ReadFile("input.txt"); err != nil || len(data) == 0 || os.Getenv("REAL_INPUT") == "fail" {{
		t.Fatal("missing input")
	}}
}}
''')
        self.put('internal/app/input.txt', 'first')
        # Keep heavyweight effects out of the fixture. The delivery target,
        # selector, short/affected test invocation and exit handling are real.
        recipe = (SCRIPTS.parent / 'Makefile').read_text().split('\nci-local: ', 1)[1].splitlines()[1]
        self.put('Makefile', '''ci-local:
	@echo validation >> "$$EFFECTS"
''' + recipe + '''
check-wails-modes lint-new build test-devtools test-js readme-check:
	@test "$@" != "$$FAIL_GATE"
''')
        self.put('scripts/run-unit-tests.sh', '#!/bin/sh\necho full >> "$EFFECTS"\n', True)
        self.put('scripts/go-toolchain-gofmt.sh', '#!/bin/sh\ncommand -v gofmt\n', True)
        self.put('scripts/smoke.sh', '#!/bin/sh\ntest "$1" = gosec-new\n', True)
        self.put('scripts/readme-refresh.sh', '#!/bin/sh\nexit 0\n', True)
        pin = next(line.split('"')[1] for line in (SCRIPTS / 'ci-local.sh').read_text().splitlines()
                   if line.startswith('GOSEC_VERSION='))
        for name in ('golangci-lint', 'npm', 'npx', f'gosec-{pin}/gosec'):
            self.put(self.root / name, '#!/bin/sh\nexit 0\n', True)
        self.commit()
        self.cmd('git', 'update-ref', 'refs/remotes/origin/dev', 'HEAD')
        feature = self.root / 'feature'
        self.cmd('git', 'worktree', 'add', '-qb', 'feature/test', feature)
        self.repo = feature
        (feature / 'node_modules').mkdir()
        os.utime(feature / 'internal/app/input.txt', (1000, 1000))

    def put(self, path, content, executable=False):
        path = self.repo / path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content)
        if executable:
            path.chmod(0o700)

    def cmd(self, *args, success=True, **env):
        result = subprocess.run(args, cwd=self.repo, env=dict(self.env, **env), text=True,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=90)
        self.assertEqual(result.returncode == 0, success, f'{args}: {result.stdout}')
        return result.stdout

    def commit(self):
        self.cmd('git', 'add', '.')
        self.cmd('git', 'commit', '-qm', 'fixture')

    def deliver(self, success=True, **env):
        return self.cmd('sh', '-c', 'zsh scripts/devtools-project.sh v1 pre-pr && echo push >> "$EFFECTS"',
                        success=success, **env)

    def test_small_edit_through_one_delivery(self):
        self.put('internal/app/app.go', 'package app\n\nconst Value = 1\n')
        self.assertIn('1 passing', self.cmd('python3', 'scripts/ci-feedback.py', 'focus',
                                            FOCUS='internal/app/app.go', RUN='^TestInput$'))
        self.assertIn('# pass 1', self.cmd('python3', 'scripts/ci-feedback.py', 'focus',
                                           FOCUS='internal/web/static/ui.js'))
        self.assertIn('affected short units', self.cmd('bash', 'scripts/ci-local.sh', '--quick'))
        self.assertEqual(self.effects.read_text(), '')
        self.commit()
        self.assertIn('unit scope affected', self.deliver())
        self.assertEqual(self.effects.read_text().splitlines(), ['validation', 'push'])

    def test_dirty_paths_across_layers_and_broad_change(self):
        self.assertIn('empty selection', self.cmd('bash', 'scripts/ci-local.sh', '--quick', success=False))
        self.cmd('git', 'mv', 'internal/app/app.go', 'internal/app/moved.go')
        self.put('internal/web/static/ui.js', 'changed')
        self.put('internal/app/untracked file.txt', 'new')
        paths = self.cmd('python3', 'scripts/ci-feedback.py', 'changes', 'HEAD')
        self.assertEqual(set(paths.rstrip('\0').split('\0')),
                         {'internal/app/app.go', 'internal/app/moved.go', 'internal/web/static/ui.js',
                          'internal/app/untracked file.txt'})
        self.assertIn('full short units', self.cmd('bash', 'scripts/ci-local.sh', '--quick', '--dry-run'))
        self.commit()
        self.assertIn('unit scope full', self.deliver())
        self.assertEqual(self.effects.read_text().splitlines(), ['validation', 'full', 'push'])

    def test_embed_and_test_importer(self):
        self.put('internal/web/static/ui.js', 'changed')
        result = self.cmd('bash', 'scripts/ci-local.sh', '--quick', '--dry-run')
        for package in ('app', 'web'):
            self.assertIn(MODULE + '/internal/' + package, result)
        (self.repo / 'internal/app/app.go').unlink()
        self.assertIn('full short units', self.cmd('bash', 'scripts/ci-local.sh', '--quick', '--dry-run'))

    def test_no_match_and_failures_never_deliver(self):
        for target, pattern in [('', ''), ('internal/app', 'Missing'), ('internal/web/static/no.js', '')]:
            self.cmd('python3', 'scripts/ci-feedback.py', 'focus', FOCUS=target, RUN=pattern, success=False)
        self.put('internal/app/app.go', 'package app\n\nconst Change = 2\n')
        self.cmd('bash', 'scripts/ci-local.sh', '--quick', REAL_INPUT='fail', success=False)
        self.commit()
        self.deliver(success=False, FAIL_GATE='test-js')
        self.deliver(success=False, GOFLAGS='-run=^$', REAL_INPUT='fail')
        self.assertEqual(self.effects.read_text().splitlines(), ['validation', 'validation'])

    def test_unavailable_adaptive_lock_cannot_deliver(self):
        self.put('broad-change', 'full')
        self.commit()
        result = self.deliver(success=False, ORI_CI_LOCAL_ADAPTIVE='1',
                              ORI_CI_LOCAL_LOCK_DIR=str(self.root / 'not-a-lock-root'))
        self.assertIn('unit queue refused', result)
        self.assertEqual(self.effects.read_text().splitlines(), ['validation'])

    def test_go_cache_rechecks_fixture_environment_and_source(self):
        def sample(**env):
            return self.cmd('./scripts/run-test-command.sh', 'go', 'test', '-short', './internal/app',
                            ORI_CI_LOCAL_UNIT_SANDBOX='1', **env)
        self.assertNotIn('(cached)', sample(CODEX_TOOL_CALL_ID='a'))
        self.assertIn('(cached)', sample(CODEX_TOOL_CALL_ID='b'))
        self.assertNotIn('(cached)', sample(REAL_INPUT='changed'))
        self.put('internal/app/input.txt', 'second input')
        os.utime(self.repo / 'internal/app/input.txt', (2000, 2000))
        self.assertNotIn('(cached)', sample())
        self.put('internal/app/app_test.go', (self.repo / 'internal/app/app_test.go').read_text().replace(
            'TestInput', 'TestChangedInput'))
        self.assertNotIn('(cached)', sample())

    def test_interrupt_and_switch_waiting_branch_block_push_and_leave_owner(self):
        self.put('broad-change', 'full')
        self.commit()
        pid = os.getpid()
        started = subprocess.check_output(['ps', '-o', 'lstart=', '-p', str(pid)], text=True).strip()
        record = f'{pid}|{started}|{int(time.time())}|11:00|feature/elsewhere|/other'
        link = self.root / 'ori-ci-local-unit-tests.lock'
        link.symlink_to(record)
        for trial in ('interrupt', 'switch'):
            log = self.root / trial
            with log.open('w') as output:
                proc = subprocess.Popen(['sh', '-c', 'zsh scripts/devtools-project.sh v1 pre-pr && echo push >> "$EFFECTS"'],
                                        cwd=self.repo, env=self.env, stdout=output, stderr=subprocess.STDOUT,
                                        start_new_session=True)
                try:
                    end = time.monotonic() + 15
                    while 'queued behind' not in log.read_text():
                        self.assertTrue(time.monotonic() < end and proc.poll() is None, log.read_text())
                        time.sleep(0.05)
                    if trial == 'interrupt':
                        # A second validation cannot adopt the queued one's result,
                        # even when it requests different scheduling settings.
                        duplicate = self.deliver(success=False, ORI_CI_LOCAL_ADAPTIVE='1')
                        self.assertIn('duplicate request', duplicate)
                        os.killpg(proc.pid, signal.SIGTERM)
                    else:
                        self.cmd('git', 'switch', '-qc', 'feature/same-commit')
                    self.assertNotEqual(proc.wait(timeout=10), 0)
                finally:
                    if proc.poll() is None:
                        os.killpg(proc.pid, signal.SIGTERM)
                        proc.wait(timeout=10)
            if trial == 'switch':
                self.assertIn('superseded', log.read_text())
            self.assertEqual(os.readlink(link), record)
        self.assertEqual(self.effects.read_text().splitlines(), ['validation'] * 3)

    def test_missing_entry_point_cannot_authorize_delivery(self):
        self.put('scripts/ci-local.sh', '# missing gate\n')
        self.commit()
        self.deliver(success=False)
        self.assertEqual(self.effects.read_text().splitlines(), ['validation'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
