import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('scope', Path(__file__).with_name('pr-unit-scope.py'))
scope = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scope)
ROOT = Path('/repo')


def pkg(name, **fields):
    return dict(Dir=str(ROOT / 'internal' / name), ImportPath=name, GoFiles=['prod.go'],
                TestGoFiles=['unit_test.go'], **fields)


class PRScope(unittest.TestCase):
    def test_path_policy(self):
        for path in ['go.sum', 'Makefile', 'internal/web/assets.go.bak', 'scripts/run.sh',
                     '.github/workflows/ci.yml', 'internal/skills/SKILL.md', 'docs/config.json',
                     'docs/architecture/contract.md']:
            self.assertEqual(scope.path_mode(['README.md', path]), 'full', path)
        self.assertEqual(scope.path_mode([]), 'full')
        self.assertEqual(scope.path_mode(['README.md', 'docs/runbook.md']), 'docs')
        self.assertEqual(scope.path_mode(['README.md', 'internal/a/prod.go']), 'candidate')
        self.assertEqual(scope.path_mode(['internal/web/static/site.css']), 'candidate')

    def test_devtools_profile_scope(self):
        scripts = ['scripts/lib/feature-claude-profile.py', 'scripts/devtools-project.test.py']
        for changes in [[scripts[0]], [scripts[1]], scripts, ['docs/devtools.md', *scripts]]:
            self.assertEqual(scope.path_mode(changes), 'devtools', changes)
            self.assertTrue(scope.needs_macos_adapter(changes), changes)
        self.assertEqual(scope.path_mode(['docs/devtools.md']), 'docs')
        for other in ['internal/a/prod.go', 'internal/web/templates/base.tmpl', 'go.mod',
                      '.github/workflows/ci.yml', 'scripts/pr-unit-scope.py', 'scripts/unreviewed.py',
                      'docs/architecture/contract.md', 'docs/other.md']:
            self.assertEqual(scope.path_mode([*scripts, other]), 'full', other)

    def test_only_reviewed_browser_inputs_are_independent(self):
        independent = ['tests/workspace-chat-restore.spec.ts', 'tests/agents-roster.a11y.spec.js',
                       'tests/helpers/notes-setup.ts', 'playwright.config.ts', 'playwright.files-map.config.ts',
                       'eslint.config.js', 'tests/fixtures/workspace-command-map.snapshot.html']
        for path in independent:
            self.assertEqual(scope.path_mode([path, 'docs/testing/guide.md']), 'frontend', path)
        for path in ['tests/fixtures/resource-studio/view.js', 'tests/fixtures/chat-setup-plugin/notebook.cjs',
                     'tests/fixtures/new.snapshot.html', 'tests/fixtures/untrusted.spec.ts', 'tests/helpers/model_helper.go',
                     'tests/integration/api_test.go', 'package.json', 'scripts/check-user-facing-task-copy.mjs',
                     'docs/architecture/assistant-program-contract.md', 'internal/x/testdata/input.go',
                     'internal/web/static/input/testdata/example.js']:
            self.assertEqual(scope.path_mode([*independent, path]), 'full', path)
        embedded = 'internal/web/static/js/modules/session-restore.test.js'
        for changes in [independent + [embedded], [embedded] + independent]:
            self.assertEqual(scope.path_mode(changes), 'candidate')
            self.assertEqual(scope.affected(changes, [pkg('web'), pkg('app', TestImports=['web'])], ROOT),
                             ['app', 'web'])

    def test_embedded_assets_keep_source_audits_and_importers(self):
        packages = [pkg('web'), pkg('server', Imports=['web']), pkg('app', XTestImports=['server']),
                    pkg('agent'), pkg('projecttemplates'), pkg('personalassistant'), pkg('other', Imports=['app'])]
        for path, reader in [('static/js/modules/personal-hq-knowledge.js', 'personalassistant'),
                             ('templates/pages/workspace-assistant.tmpl', 'projecttemplates')]:
            names = scope.affected(['internal/web/' + path], packages, ROOT)
            self.assertEqual(names, sorted(['web', 'server', 'app', 'agent', reader]))

    def test_both_platform_graphs_must_support_the_union(self):
        paths = ['internal/web/static/site.css']
        both = {'web', 'server', 'menubar'}
        linux = both, ['web', 'server']
        darwin = both, ['web', 'menubar']
        with patch.object(scope, 'target_packages', side_effect=[linux, darwin]):
            self.assertEqual(scope.affected_packages(paths), sorted(both))
        for second in [({'web'}, ['web']), (both, None), ValueError('incomplete listing'),
                       subprocess.CalledProcessError(2, 'go list')]:
            with patch.object(scope, 'target_packages', side_effect=[linux, second]):
                self.assertIsNone(scope.affected_packages(paths))
        names = [str(i) for i in range(scope.MAX_PACKAGES + 1)]
        with patch.object(scope, 'target_packages', side_effect=[(set(names), names[1:]), (set(names), names[:-1])]):
            self.assertIsNone(scope.affected_packages(paths))

    def test_macos_adapter_scope(self):
        product = ['README.md', 'docs/guide.md', 'internal/web/static/page.js', 'cmd/server/main.go']
        self.assertFalse(scope.needs_macos_adapter(product))
        self.assertTrue(scope.needs_macos_adapter([]))
        for path in ['scripts/lib/devtools-project.zsh', 'scripts/branch-server.test.sh',
                     '.github/workflows/ci.yml', '.agents/skills/setup-herdr/SKILL.md',
                     'internal/workspaceplan/testdata/devtools-approved-tasks.md', 'cmd/folder-picker/main.go',
                     'Makefile', 'go.mod', 'package-lock.json', 'new-adapter/input']:
            self.assertTrue(scope.needs_macos_adapter(product + [path]), path)

    def test_reverse_imports(self):
        packages = [pkg('c', XTestImports=['b']), pkg('b', Imports=['a']), pkg('a'), pkg('other')]
        self.assertEqual(scope.affected(['internal/a/prod.go'], packages, ROOT), ['a', 'b', 'c'])
        self.assertEqual(scope.affected(['internal/a/unit_test.go'], packages, ROOT), ['a'])

    def test_uncertain_or_wide_falls_back(self):
        for packages in [[], [pkg('a', IgnoredGoFiles=['a_darwin.go'])], [pkg('a', CgoFiles=['c.go'])],
                         [pkg('a')] + [pkg(str(i), Imports=['a']) for i in range(scope.MAX_PACKAGES)]]:
            self.assertIsNone(scope.affected(['internal/a/prod.go'], packages, ROOT))
        self.assertIsNone(scope.affected(['internal/a/deleted.go'], [pkg('a')], ROOT))

    def test_after_the_local_gate_only_what_github_alone_runs_keeps_the_hosted_jobs(self):
        # Product code and its fixtures, wherever Go lists them, prose, the
        # agents' own settings, browser specs and the scripts a person starts:
        # the Mac built, linted and tested all of it.
        answered = ['internal/a/prod.go', 'internal/a/testdata/deep/input.json', 'internal/a/removed/old.go',
                    'internal/unlisted/prod.go', 'internal/web/templates/page.tmpl', 'cmd/server/main.go',
                    'examples/plugin/main.go', 'extensions/downloads/bridge.js', 'assets/icon.png',
                    'tests/integration/api_test.go', 'tests/fixtures/double/standin/chats.go',
                    'test/smoke/env-report/main.go', 'workspace_templates/music.json',
                    'docs/architecture/contract.md', 'docs/config.json', 'README.md', 'AGENTS.md',
                    '.agents/skills/x/SKILL.md', '.claude/skills/x/SKILL.md', '.claude/settings.json',
                    'tests/journey.spec.ts', 'playwright.config.ts', 'eslint.config.js',
                    'scripts/README.md', 'scripts/testtiming/README.md',
                    'scripts/demo-beeper.sh', 'scripts/music-home-first-demo.sh', 'scripts/e2e-away-review.sh',
                    'scripts/branch-server.test.sh', 'scripts/devtools-project.test.py', 'scripts/e2e-fresh.test.mjs',
                    'scripts/readme/propose.mjs', 'scripts/readme/propose.test.mjs']
        self.assertEqual(scope.github_inputs(answered), [])
        # However many packages: no runner is asked to take them.
        self.assertEqual(scope.github_inputs([f'internal/{i}/prod.go' for i in range(scope.MAX_PACKAGES + 1)]), [])
        # The workflows, the scripts their jobs run and the top-level files that
        # pin the tools. Near misses of the hand-run names stay with them.
        github = ['go.mod', 'go.sum', 'Makefile', 'package.json', 'package-lock.json', '.golangci-lint-version',
                  '.gitattributes', 'scripts/run-unit-tests.sh', 'scripts/pr-unit-scope.py', 'scripts/ci-local.sh',
                  'scripts/ci/unit_workflow_test.go', 'scripts/testtiming/main.go', 'scripts/unit-shard-weights.json',
                  'scripts/lib/devtools-project.zsh', 'scripts/lib/wrapper.test.sh', 'scripts/demo-shot.mjs',
                  'scripts/demo-supervised-reader.zsh', 'scripts/e2e-fresh/run.sh', 'scripts/nested/a-demo.sh',
                  'scripts/readme-refresh.sh', 'scripts/readme/settings.json', 'scripts/readme/deep/tool.mjs',
                  '.github/workflows/ci.yml', '.github/dependabot.yml', 'new-top-level/input']
        for path in github:
            self.assertEqual(scope.github_inputs([*answered, path]), [path], path)
        # Every one of them is named, in the diff's order.
        self.assertEqual(scope.github_inputs([github[0], *answered, github[-1]]), [github[0], github[-1]])
        self.assertEqual(scope.github_inputs([]), [])

    def test_real_diff_and_scoped_execution(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script = Path(__file__).resolve().with_name('pr-unit-scope.py')
            (root / 'scripts').mkdir()
            shutil.copy2(script.with_name('list-unit-packages.sh'), root / 'scripts')
            shutil.copy2(script, root / 'scripts')
            for name, body in [('run-unit-tests.sh', 'echo FULL'),
                               ('run-test-command.sh', 'test -L "$ORI_CI_LOCAL_LOCK_DIR/ori-ci-local-unit-tests.lock" || exit 99\n'
                                'echo "SCOPED $*"; exec "$@"')]:
                stub = root / 'scripts' / name
                stub.write_text('#!/bin/sh\n' + body + '\n')
                stub.chmod(0o700)
            package = root / 'internal' / 'example'
            package.mkdir(parents=True)
            (package / 'example.go').write_text('package example\n')
            (root / 'go.mod').write_text('module example.org/prscope\n\ngo 1.22\n')
            output = root / '.git' / 'output'
            env = dict(os.environ, GITHUB_OUTPUT=str(output), GOWORK='off', GOPROXY='off')

            def run(*argv, check=True):
                return subprocess.run(argv, cwd=root, env=env, check=check, text=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

            run('git', 'init', '-q', '-b', 'feature/example')
            env.update(ORI_CI_LOCAL_LOCK_DIR=str(root / '.git'), ORI_CI_LOCAL_LOCK='1',
                       ORI_UNIT_TEST_PARALLEL='2', ORI_UNIT_TEST_CACHE='0', ORI_UNIT_RACE_SQLITE='0',
                       ORI_UNIT_TRIMPATH='1')

            def local_gate(status=0):
                result = run('bash', '-c', 'source "$1"; ci_local_run_gate pr-unit-tests origin/dev',
                             'test', script.with_name('ci-local.sh'), check=False)
                self.assertEqual(result.returncode, status, result.stdout)
                self.assertFalse((root / '.git/ori-ci-local-unit-tests.lock').is_symlink())
                return result.stdout

            def commit():
                run('git', 'add', '.')
                run('git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')

            commit()
            base = run('git', 'rev-parse', 'HEAD').stdout.strip()
            run('git', 'update-ref', 'refs/remotes/origin/dev', base)
            (root / 'tests').mkdir()
            (root / 'tests' / 'journey.spec.ts').write_text('// browser only\n')
            commit()
            run(sys.executable, script, 'paths', base)
            self.assertIn('mode=frontend', output.read_text().splitlines())
            # After the local gate: a browser spec is nothing only GitHub can
            # run, and a diff without a path is no evidence of that.
            for against, hosted, said in [(base, 'false', 'Hosted tests: not needed'),
                                          ('HEAD', 'true', 'Hosted tests: needed, the diff is empty')]:
                result = run(sys.executable, script, 'hosted', against)
                self.assertEqual(output.read_text().splitlines()[-1], 'hosted=' + hosted, result.stdout)
                self.assertIn(said, result.stdout)
            log = local_gate()
            self.assertIn('unit scope frontend', log)
            self.assertNotIn('FULL', log)
            self.assertNotIn('SCOPED', log)
            test = package / 'example_test.go'
            test.write_text('package example\nimport "testing"\nfunc TestGate(t *testing.T) {}\n')
            commit()
            for stage, mode in [('paths', 'candidate'), ('test', 'affected')]:
                result = run(sys.executable, script, stage, base, check=False)
                self.assertEqual(result.returncode, 0, result.stdout)
                self.assertEqual(output.read_text().splitlines()[-1], 'mode=' + mode)
                if stage == 'paths':
                    self.assertIn('macos_adapter=false', output.read_text().splitlines())
            log = local_gate()
            self.assertIn('unit scope affected', log)
            # SQLite's own code is left out of race instrumentation, after
            # -race, and paths are trimmed so worktrees share compiled
            # packages. On request the affected run uses CI's flags exactly.
            scoped = 'SCOPED go test -short -race -timeout 30m -p 2 -count=1 '
            self.assertIn(scoped + '-gcflags=modernc.org/sqlite/lib=-race=false -gcflags=modernc.org/libc/...=-race=false'
                          ' -gcflags=modernc.org/memory=-race=false -trimpath example.org/prscope/internal/example', log)
            env.update(ORI_UNIT_RACE_SQLITE='1', ORI_UNIT_TRIMPATH='0')
            self.assertIn(scoped + 'example.org/prscope/internal/example', local_gate())
            env.update(ORI_UNIT_RACE_SQLITE='0', ORI_UNIT_TRIMPATH='1')
            self.assertNotIn('FULL', log)
            # After the local gate: product code is the Mac's to answer for,
            # and this stage publishes one word and runs nothing.
            output.unlink()
            result = run(sys.executable, script, 'hosted', base)
            self.assertEqual(output.read_text().splitlines(), ['hosted=false'], result.stdout)
            self.assertNotIn('ok ', result.stdout)
            test.write_text(test.read_text().replace('{}', '{ t.Fatal("must fail") }'))
            commit()
            output.unlink()
            self.assertNotEqual(run(sys.executable, script, 'test', base, check=False).returncode, 0)
            self.assertFalse(output.exists(), 'failed unit tests cannot publish a successful mode')
            self.assertNotIn('FULL', local_gate(1), 'a failing scoped test must not fall through to a full run')

            # A docs-only PR never invokes either runner. Uncommitted inputs,
            # release/detached tips and a diverged base restore the full gate.
            previous = run('git', 'rev-parse', 'HEAD').stdout.strip()
            run('git', 'update-ref', 'refs/remotes/origin/dev', previous)
            (root / 'README.md').write_text('fixture docs\n')
            commit()
            log = local_gate()
            self.assertIn('unit scope docs', log)
            self.assertNotIn('FULL', log)
            self.assertNotIn('SCOPED', log)
            run(sys.executable, script, 'hosted', previous)
            self.assertEqual(output.read_text().splitlines()[-1], 'hosted=false')
            (root / 'new.go').touch()
            self.assertIn('FULL', local_gate())
            (root / 'new.go').unlink()
            for switch in [('switch', '-qc', 'release/fixture'), ('checkout', '--detach', '-q')]:
                run('git', *switch)
                self.assertIn('FULL', local_gate())
            run('git', 'switch', '-q', 'feature/example')
            run('git', 'switch', '-qc', 'dev', previous)
            (root / 'upstream').touch()
            commit()
            run('git', 'update-ref', 'refs/remotes/origin/dev', 'HEAD')
            run('git', 'switch', '-q', 'feature/example')
            self.assertIn('FULL', local_gate())
            run('git', 'update-ref', 'refs/remotes/origin/dev', previous)

            # A base without a usable policy is not grounds for skipping units.
            run('git', 'update-ref', '-d', 'refs/remotes/origin/dev')
            self.assertIn('FULL', local_gate())
            run('git', 'update-ref', 'refs/remotes/origin/dev', previous)

            # A classifier edit cannot grant its own PR the docs exemption.
            (root / 'scripts/pr-unit-scope.py').write_text('print("docs")\n')
            commit()
            self.assertIn('FULL', local_gate())
            # Nor, after the local gate, a pull request without hosted jobs:
            # the workflow asks the base's selector, and that one names the
            # script. A path is printed quoted and never published.
            result = run('sh', '-c', 'git show "$1:scripts/pr-unit-scope.py" | "$2" - hosted "$1"', 'sh', 'HEAD^1',
                         sys.executable)
            self.assertEqual(output.read_text().splitlines()[-1], 'hosted=true', result.stdout)
            self.assertIn("needed. These change how GitHub builds and tests:\n'scripts/pr-unit-scope.py'",
                          result.stdout)
            self.assertNotIn('pr-unit-scope.py', output.read_text())

            # Moving a script out of scope still changes an adapter input.
            run('git', 'mv', 'scripts/list-unit-packages.sh', 'internal/old-script.sh')
            commit()
            run(sys.executable, script, 'paths', 'HEAD^1')
            self.assertIn('macos_adapter=true', output.read_text().splitlines())

            # Both sides of a rename count: even a reviewed destination cannot
            # disguise removal of an unreviewed input.
            run('git', 'mv', 'internal/old-script.sh', 'scripts/devtools-project.test.py')
            commit()
            run(sys.executable, script, 'paths', 'HEAD^1')
            self.assertEqual(output.read_text().splitlines()[-1], 'mode=full')

    def test_embedded_asset(self):
        packages = [pkg('web'), pkg('app', Imports=['web'])]
        self.assertEqual(scope.affected(['internal/web/templates/page.html'], packages, ROOT), ['app', 'web'])


if __name__ == '__main__':
    unittest.main()
