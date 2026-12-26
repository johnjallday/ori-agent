"""Exercise low disk, idle pruning and overlapping commands in private fixtures."""
from contextlib import redirect_stderr, redirect_stdout
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

import local_cache as cache

SCRIPT = Path(cache.__file__).resolve()
HELPER = SCRIPT.parent / 'lib/local-scratch.sh'


class LocalCache(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='ori cache test ')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.env = mock.patch.dict(os.environ, {
            'HOME': str(self.root), 'XDG_CACHE_HOME': str(self.root / 'cache home'),
            'TMPDIR': str(self.root), 'CI': '', 'GITHUB_ACTIONS': '',
            'GOCACHE': '', 'GOCACHEPROG': '', 'ORI_SKIP_CACHE_PRUNE': '0',
        })
        self.env.start()
        self.addCleanup(self.env.stop)
        self.cache = cache.managed_cache()
        self.now = time.time()

    def entry(self, number, hours, suffix='d'):
        key = f'{number:064x}'
        path = self.cache / key[:2] / (key + '-' + suffix)
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.write_bytes(os.urandom(8192))
        os.utime(path, (self.now, self.now - hours * 3600))
        return path

    def cli(self, *args, success=True, **env):
        result = subprocess.run([sys.executable, '-B', SCRIPT, *args], env=dict(os.environ, **env),
                                capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        return result

    def test_oldest_first_preview_and_low_space(self):
        first, second, fresh = self.entry(1, 48), self.entry(2, 24, 'a'), self.entry(3, 12.5)
        size = first.stat().st_blocks * 512
        with mock.patch.multiple(cache, HIGH=3 * size, TARGET=2 * size):
            self.assertEqual(cache.trim(self.cache, cache.WARN, preview=True), size)
            self.assertTrue(first.exists())
            self.assertEqual(cache.trim(self.cache, cache.WARN), size)
            self.assertFalse(first.exists())
            self.assertTrue(second.exists())
            self.assertEqual(cache.trim(self.cache, cache.WARN), 0)
            self.assertEqual(cache.trim(self.cache, cache.WARN - 1), size)
            self.assertFalse(second.exists())
            self.assertEqual(cache.trim(self.cache, 0), 0)
            self.assertTrue(fresh.exists())

    def test_executable_cache_uses_its_directory_age_and_requires_one_binary(self):
        paths = [self.cache / '00' / (f'{i:064x}' + '-d') for i in range(3)]
        for path in paths:
            path.mkdir(parents=True)
            binary = path / 'program'
            binary.write_bytes(os.urandom(8192))
            binary.chmod(0o700)
            os.utime(binary, (1, 1))
        (paths[2] / 'unexpected').touch()
        for path in paths[1:]:
            os.utime(path, (1, 1))
        cache.trim(self.cache, 0)
        self.assertTrue(paths[0].is_dir())
        self.assertFalse(paths[1].exists())
        self.assertTrue((paths[2] / 'unexpected').exists())

    def test_unrecognized_files_and_links_survive(self):
        old = self.entry(1, 96)
        other = self.root / 'personal'
        other.write_text('keep')
        os.link(old, self.root / 'alias')
        (old.parent / ('0' * 64 + '-d')).symlink_to(other)
        (old.parent / 'unknown').write_text('keep')
        (old.parent / ('b' * 64 + '-d')).write_text('wrong shard')
        self.assertEqual(cache.entries(self.cache, self.now + 10), (0, []))
        (self.cache / '01').symlink_to(self.root)
        with self.assertRaises(ValueError):
            cache.trim(self.cache, 0)
        self.assertEqual(other.read_text(), 'keep')
        self.assertTrue(old.exists())

    def test_never_follows_a_cache_or_lock_symlink(self):
        self.cache.parent.mkdir()
        self.cache.symlink_to(self.root)
        self.cli('prune', success=False)
        self.cache.unlink()
        self.cache.mkdir()
        target = self.root / 'keep'
        target.write_text('keep')
        (self.cache / '.ori-cache-lock').symlink_to(target)
        self.cli('prune', success=False)
        self.assertEqual(target.read_text(), 'keep')

    def test_client_holds_lock_through_exec_and_another_worktree_can_share(self):
        with subprocess.Popen([sys.executable, '-B', SCRIPT, 'run', sys.executable, '-c',
                               'import os;print(os.environ["GOCACHE"],flush=True);input()'],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as holder:
            try:
                self.assertEqual(holder.stdout.readline().strip(), str(self.cache))
                second = self.cli('run', sys.executable, '-c', 'import os; print(os.environ["GOCACHE"])')
                self.assertEqual(second.stdout.strip(), str(self.cache))
                self.assertIn('busy', self.cli('prune', success=False).stderr)
            finally:
                holder.communicate('\n', timeout=5)
        self.cli('prune')

    def test_other_caches_and_hosted_commands_are_untouched(self):
        external = str(self.root / 'custom')
        for env in ({'GOCACHE': external}, {'CI': 'true'}, {'GITHUB_ACTIONS': 'true'}, {'GOCACHEPROG': 'custom'}):
            run = self.cli('run', sys.executable, '-c', 'import os; print(os.getenv("GOCACHE"))', **env)
            self.assertEqual(run.stdout.strip(), env.get('GOCACHE', ''))
        self.cli('prune', ORI_SKIP_CACHE_PRUNE='yes')
        self.assertFalse(self.cache.exists())
        self.assertEqual(self.cli('run', 'sh', '-c', 'exit 17', success=False).returncode, 17)

    def test_disk_guard_catches_a_drop_after_admission_and_before_capture(self):
        # No actual build and no dependency on the drive's current free space.
        with mock.patch.object(cache, 'headroom') as free, mock.patch.object(os, 'execvp') as execute:
            os.environ['GOCACHE'] = str(self.root / 'external')
            free.return_value = (cache.WARN, '/work')
            cache.main(['gate', 'validate'])
            execute.assert_called_once()
            execute.reset_mock()
            for stage in ('units', 'readme'):
                free.return_value = (cache.STOP - 1, '/work')
                with self.assertRaisesRegex(ValueError, '20 GiB'):
                    cache.main([stage, 'validate'] if stage == 'units' else [stage])
                execute.assert_not_called()
            free.return_value = (cache.STOP, '/work')
            warning = io.StringIO()
            with redirect_stderr(warning):
                cache.main(['units', 'validate'])
            self.assertIn('warning', warning.getvalue())
            execute.assert_called_once()
        with mock.patch.object(cache, 'space', side_effect=lambda p: 1 if p == self.root else 10):
            self.assertEqual(cache.headroom(self.cache), (1, str(self.root)))

    def test_idle_pass_rechecks_free_space_and_skip_is_respected(self):
        old = self.entry(1, 100)
        with mock.patch.object(cache, 'space', return_value=0):
            with mock.patch.dict(os.environ, ORI_SKIP_CACHE_PRUNE='1'):
                os.close(cache.lease(self.cache))
                self.assertTrue(old.exists())
            os.close(cache.lease(self.cache))
            self.assertFalse(old.exists())

    def test_full_temp_volume_does_not_evict_a_separate_cache(self):
        old = self.entry(1, 100)
        with mock.patch.object(cache, 'space', side_effect=lambda p: 0 if p == self.root else cache.WARN):
            os.close(cache.lease(self.cache))
            self.assertTrue(old.exists())
            with self.assertRaisesRegex(ValueError, '20 GiB'):
                cache.check(self.cache, 'units')

    def test_preview_does_not_create_cache_or_remove_sandboxes(self):
        path = self.scratch('ori-demo.ABCDEF')
        with mock.patch.object(subprocess, 'check_output', return_value='off'), \
                redirect_stdout(io.StringIO()) as stream:
            cache.report(self.cache)
        self.assertIn(str(path), stream.getvalue())
        self.assertTrue(path.is_dir())
        self.assertFalse(self.cache.exists())

    def scratch(self, name, age=80):
        path = self.root / name
        path.mkdir(mode=0o700)
        marker = path / cache.MARK
        marker.write_text('ori-disposable-v1\n')
        os.utime(marker, (self.now, self.now - age * 3600))
        return path

    def test_only_idle_marked_old_folders_expire(self):
        old = [self.scratch(name) for name in ('ori-rev-v2-0123456789ab', 'ori-demo.123456',
                                               'ori-goal-e2e-20261224-102000-134', 'ori-e2e.ABCDEF')]
        young = self.scratch('ori-e2e.recent', 24)
        legacy = self.scratch('ori-demo.legacy')
        (legacy / cache.MARK).unlink()
        fake = self.scratch('ori-demo.forged')
        (fake / cache.MARK).unlink()
        (fake / cache.MARK).symlink_to(young / cache.MARK)
        other = self.scratch('other-demo.123456')
        symlink = self.root / 'ori-demo.linked'
        symlink.symlink_to(other)
        cache.expire_scratch()
        self.assertFalse(any(path.exists() for path in old))
        self.assertTrue(all(path.exists() for path in (young, legacy, fake, other, symlink)))

    def test_shell_lease_outlives_python_and_prevents_aged_cleanup(self):
        path = self.scratch('ori-demo.active')
        for shell in ('bash', 'zsh'):
            with subprocess.Popen([shell, '-ec', 'source "$1"; ori_hold_scratch "$2" reuse "$3"; '
                                   'echo held; read -r done', 'fixture', HELPER, path, SCRIPT],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as holder:
                try:
                    self.assertEqual(holder.stdout.readline().strip(), 'held')
                    marker = path / cache.MARK
                    self.assertGreaterEqual(marker.stat().st_mtime, self.now - 1)
                    os.utime(marker, (1, 1))
                    cache.expire_scratch()
                    self.assertTrue(path.exists())
                finally:
                    holder.communicate('done\n', timeout=5)
        cache.expire_scratch()
        self.assertFalse(path.exists())


if __name__ == '__main__':
    unittest.main(verbosity=2)
