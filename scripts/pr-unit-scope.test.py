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

    def test_after_the_local_gate_linux_runs_what_the_pull_request_changes(self):
        # agent holds the source audit that reads every package's files.
        packages = [pkg('a'), pkg('b', Imports=['a']), pkg('c', TestImports=['a']), pkg('web'),
                    pkg('agent'), pkg('personalassistant')]
        # Importers ran on the Mac; only the changed package's own Linux behaviour is asked.
        for paths in [['internal/a/prod.go'], ['internal/a/unit_test.go', 'README.md', 'docs/architecture/contract.md'],
                      ['internal/a/testdata/deep/input.json'], ['internal/a/removed/old.go'], ['internal/a/SKILL.md']]:
            self.assertEqual(scope.changed(paths, packages, ROOT), ['a', 'agent'], paths)
        self.assertEqual(scope.changed(['internal/web/static/js/modules/personal-hq-knowledge.js',
                                        'internal/web/templates/page.tmpl'], packages, ROOT),
                         ['agent', 'personalassistant', 'web'])
        # Prose, browser specs, data and hand-run sandboxes: narrowed, with
        # nothing for Linux to run.
        self.assertEqual(scope.changed(['docs/architecture/contract.md', '.agents/skills/x/SKILL.md', 'AGENTS.md',
                                        'tests/journey.spec.ts', 'playwright.config.ts',
                                        'workspace_templates/music.json', 'scripts/README.md',
                                        'scripts/testtiming/README.md', 'scripts/music-home-first-demo.sh',
                                        'scripts/e2e-away-review.sh'], packages, ROOT), [])

    def test_after_the_local_gate_the_matrix_stays_for_what_changes_how_linux_runs(self):
        packages = [pkg('a'), pkg('agent')]
        for path in ['go.mod', 'go.sum', 'Makefile', 'package.json', '.golangci-lint-version', '.gitattributes',
                     'scripts/run-unit-tests.sh', 'scripts/pr-unit-scope.py', 'scripts/ci/unit_workflow_test.go',
                     'scripts/testtiming/main.go', 'scripts/unit-shard-weights.json', 'scripts/lib/devtools-project.zsh',
                     'scripts/demo-server.sh', 'scripts/e2e-fresh/run.sh', 'scripts/nested/a-demo.sh',
                     '.github/workflows/ci.yml', 'new-top-level/input', 'internal/unlisted/prod.go',
                     'cmd/unlisted/main.go', 'tests/helpers/model_helper.go', 'examples/plugin/main.go']:
            self.assertIsNone(scope.changed(['internal/a/prod.go', path], packages, ROOT), path)
        # An empty diff is not evidence, and one runner is not the matrix.
        self.assertIsNone(scope.changed([], packages, ROOT))
        wide = [pkg(str(i)) for i in range(scope.MAX_PACKAGES + 1)]
        self.assertIsNone(scope.changed([f'internal/{i}/prod.go' for i in range(scope.MAX_PACKAGES + 1)], wide, ROOT))
        self.assertEqual(len(scope.changed([f'internal/{i}/prod.go' for i in range(scope.MAX_PACKAGES)], wide, ROOT)),
                         scope.MAX_PACKAGES)
        for failure in [ValueError('incomplete package graph'), subprocess.CalledProcessError(2, 'go list'),
                        OSError('no lister')]:
            with patch.object(scope, 'package_graph', side_effect=failure):
                self.assertIsNone(scope.changed_packages(['internal/a/prod.go']))
        with patch.object(scope, 'package_graph', return_value=({'a', 'agent'}, packages)) as graph, \
                patch.object(scope.Path, 'cwd', return_value=ROOT):
            self.assertEqual(scope.changed_packages(['internal/a/prod.go']), ['a', 'agent'])
            graph.assert_called_once_with('linux', 'amd64')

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
            # After the local gate: the changed package is named for the
            # workflow to run, and this stage runs nothing itself.
            output.unlink()
            result = run(sys.executable, script, 'changed', base)
            self.assertEqual(output.read_text().splitlines(),
                             ['packages=example.org/prscope/internal/example', 'mode=affected'], result.stdout)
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
            run(sys.executable, script, 'changed', previous)
            self.assertEqual(output.read_text().splitlines()[-2:], ['packages=', 'mode=affected'])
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
            # Nor, after the local gate, the narrowed Linux run: no mode is
            # published, so the workflow keeps the matrix.
            published = output.read_text()
            self.assertIn('Unit scope: full', run(sys.executable, script, 'changed', 'HEAD^1').stdout)
            self.assertEqual(output.read_text(), published)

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
