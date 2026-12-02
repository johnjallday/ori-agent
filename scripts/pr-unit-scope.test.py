import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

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

    def test_real_diff_and_scoped_execution(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script = Path(__file__).resolve().with_name('pr-unit-scope.py')
            (root / 'scripts').mkdir()
            shutil.copy2(script.with_name('list-unit-packages.sh'), root / 'scripts')
            package = root / 'internal' / 'example'
            package.mkdir(parents=True)
            (package / 'example.go').write_text('package example\n')
            (root / 'go.mod').write_text('module example.org/prscope\n\ngo 1.22\n')
            output = root / '.git' / 'output'
            env = dict(os.environ, GITHUB_OUTPUT=str(output), GOWORK='off', GOPROXY='off')

            def run(*argv, check=True):
                return subprocess.run(argv, cwd=root, env=env, check=check, text=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

            run('git', 'init', '-q')

            def commit():
                run('git', 'add', '.')
                run('git', '-c', 'user.name=Test', '-c', 'user.email=test@example.org',
                    '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture')

            commit()
            base = run('git', 'rev-parse', 'HEAD').stdout.strip()
            test = package / 'example_test.go'
            test.write_text('package example\nimport "testing"\nfunc TestGate(t *testing.T) {}\n')
            commit()
            for stage, mode in [('paths', 'candidate'), ('test', 'affected')]:
                result = run(sys.executable, script, stage, base, check=False)
                self.assertEqual(result.returncode, 0, result.stdout)
                self.assertEqual(output.read_text().splitlines()[-1], 'mode=' + mode)
                if stage == 'paths':
                    self.assertIn('macos_adapter=false', output.read_text().splitlines())
            test.write_text(test.read_text().replace('{}', '{ t.Fatal("must fail") }'))
            commit()
            output.unlink()
            self.assertNotEqual(run(sys.executable, script, 'test', base, check=False).returncode, 0)
            self.assertFalse(output.exists(), 'failed unit tests cannot publish a successful mode')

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
