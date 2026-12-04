#!/usr/bin/env python3
"""The candidate harnesses default to a feature's paired plugin worktrees.

Fake-only: disposable Ori and plugin repositories under a fake HOME, the real
project adapter resolving the paths, and a `go` shim that stops before any
server build. Nothing is fetched, installed or started.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
STAGED = ("reaper-demo.sh", "music-home-demo.sh", "devtools-project.sh", "lib/devtools-selector.sh",
          "lib/devtools-project.zsh", "lib/feature-claude-profile.py", "lib/plugin-worktrees.py",
          "lib/paired-plugin-source.sh")
REAPER, MUSIC = "reaper-plugin", "music-project-management"
PAIRED = "paired worktree from tasks/tasks-demo.md"


class PairedCandidateSource(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="ori-paired-source-test.")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.home = self.root / "home"
        shims = self.root / "shims"
        for folder in (self.home, shims, self.root / "tmp"):
            folder.mkdir()
        self.barrier = self.root / "build-barrier"
        self.script(shims / "go", '#!/bin/sh\nprintf reached > "$FIXTURE_BUILD_BARRIER"\nexit 73\n')
        self.script(shims / "curl", "#!/bin/sh\nexit 7\n")
        self.env = dict(os.environ, HOME=str(self.home), TMPDIR=str(self.root / "tmp"),
                        PATH=str(shims) + os.pathsep + os.environ["PATH"],
                        FIXTURE_BUILD_BARRIER=str(self.barrier),
                        GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_AUTHOR_NAME="Fixture", GIT_AUTHOR_EMAIL="fixture@example.invalid",
                        GIT_COMMITTER_NAME="Fixture", GIT_COMMITTER_EMAIL="fixture@example.invalid")
        for key in list(self.env):
            if key.startswith(("ORI_", "HERDR_DEVFLOW_")) or key in ("GIT_DIR", "GIT_WORK_TREE"):
                self.env.pop(key)

        # The shared dev checkout and a feature worktree cut from it.
        self.dev = self.root / "ori-agent-dev"
        self.git("init", "-q", "-b", "dev", self.dev)
        (self.dev / "go.mod").write_text("module github.com/johnjallday/ori-agent\n")
        (self.dev / ".gitignore").write_text("/tasks/\n/reaper-plugin-darwin-arm64\n")
        for name in STAGED:
            (self.dev / "scripts" / name).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(ROOT / "scripts" / name, self.dev / "scripts" / name)
        self.git("-C", self.dev, "add", ".")
        self.git("-C", self.dev, "commit", "-qm", "fixture")
        self.feature = self.root / "demo"
        self.git("-C", self.dev, "worktree", "add", "-qb", "feature/demo", self.feature)
        self.plan(f"Paired plugins: `{REAPER}, {MUSIC}`")

        self.reaper = self.plugin(REAPER, {
            ".ori-plugin/plugin.json": json.dumps({"services": [{"artifacts": [{}]}]}),
            "scripts/with-local-artifact.sh": '''#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
[ "$root" != "$FIXTURE_REAPER_SOURCE" ] || exit 91
mkdir -p "$root/artifacts"
printf '#!/bin/sh\\nprintf "fixture-version\\\\n"\\n' > "$root/artifacts/reaper-plugin-darwin-arm64"
chmod 0755 "$root/artifacts/reaper-plugin-darwin-arm64"
"$@"
''',
            "scripts/verify-artifact.sh": "#!/bin/sh\nexit 0\n"})
        self.music = self.plugin(MUSIC, {
            ".ori-plugin/plugin.json": json.dumps({"version": "0.3.0"}),
            "skills/music-project-management/SKILL.md": "fixture skill\n",
            "scripts/validate-package.py": '''#!/usr/bin/env python3
import os, sys
from pathlib import Path
assert Path(sys.argv[1]).resolve() != Path(os.environ["FIXTURE_MUSIC_SOURCE"]).resolve()
print("Validated disposable fixture")
'''})

    def script(self, path, content):
        path.write_text(content)
        path.chmod(0o755)

    def git(self, *args):
        return subprocess.run(["git", *map(str, args)], env=self.env, check=True, text=True,
                              capture_output=True).stdout.strip()

    def plan(self, header):
        (self.feature / "tasks").mkdir(exist_ok=True)
        (self.feature / "tasks/tasks-demo.md").write_text(f"# Demo\n\n{header}\n\n## Tasks\n")

    def plugin(self, name, files):
        """A plugin checkout whose origin passes the identity check, and its
        prepared feature/demo worktree, which is returned."""
        root = self.home / "Projects/ori/plugins" / name
        root.mkdir(parents=True)
        for path, content in files.items():
            (root / path).parent.mkdir(parents=True, exist_ok=True)
            (root / path).write_text(content)
            if path.startswith("scripts/"):
                (root / path).chmod(0o755)
        self.git("init", "-q", "-b", "main", root)
        self.git("-C", root, "remote", "add", "origin", f"https://github.com/johnjallday/{name}.git")
        self.git("-C", root, "add", ".")
        self.git("-C", root, "commit", "-qm", "fixture")
        tree = root.with_name(name + "-worktrees") / "demo"
        self.git("-C", root, "worktree", "add", "-qb", "feature/demo", tree)
        return tree

    def run_harness(self, checkout, *args, env=None):
        merged = dict(self.env, FIXTURE_REAPER_SOURCE=str(self.reaper), FIXTURE_MUSIC_SOURCE=str(self.music))
        merged.update(env or {})
        return subprocess.run(["bash", str(checkout / "scripts" / args[0]), *map(str, args[1:])],
                              env=merged, text=True, capture_output=True, timeout=60)

    def test_reaper_demo_uses_both_paired_worktrees_and_says_so(self):
        result = self.run_harness(self.feature, "reaper-demo.sh", "artifact")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(f"REAPER source: {self.reaper} ({PAIRED})", result.stdout)
        self.assertIn(f"Music source: {self.music} ({PAIRED})", result.stdout)
        self.assertTrue((self.feature / "reaper-plugin-darwin-arm64").is_file())
        # reaper-only takes no Music candidate, paired or not.
        result = self.run_harness(self.feature, "reaper-demo.sh", "artifact", "--install-order", "reaper-only")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertNotIn("Music source:", result.stdout)

    def test_a_flag_or_environment_variable_always_wins(self):
        other = self.root / "other reaper"
        self.git("clone", "-q", self.home / "Projects/ori/plugins" / REAPER, other)
        env = {"FIXTURE_REAPER_SOURCE": str(other)}
        result = self.run_harness(self.feature, "reaper-demo.sh", "artifact", "--reaper-source", other, env=env)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(f"REAPER source: {other} (--reaper-source)", result.stdout)
        result = self.run_harness(self.feature, "reaper-demo.sh", "artifact",
                                  env=dict(env, ORI_REAPER_PLUGIN_SOURCE=str(other)))
        self.assertIn(f"REAPER source: {other} (ORI_REAPER_PLUGIN_SOURCE)", result.stdout)
        other_music = self.root / "other music"
        self.git("clone", "-q", self.home / "Projects/ori/plugins" / MUSIC, other_music)
        result = self.run_harness(self.feature, "music-home-demo.sh", "serve", "--source", other_music,
                                  "--sandbox", self.root / "sandbox",
                                  env={"FIXTURE_MUSIC_SOURCE": str(other_music)})
        self.assertEqual(result.returncode, 73, result.stdout + result.stderr)
        self.assertIn(f"Music source: {other_music} (--source)", result.stdout)

    def test_music_home_demo_uses_the_paired_music_worktree(self):
        result = self.run_harness(self.feature, "music-home-demo.sh", "serve", "--sandbox", self.root / "sandbox")
        self.assertEqual(result.returncode, 73, result.stdout + result.stderr)
        self.assertTrue(self.barrier.is_file())
        self.assertIn(f"Music source: {self.music} ({PAIRED})", result.stdout)

    def test_an_unprepared_or_dirty_paired_worktree_is_refused_by_name(self):
        (self.reaper / "draft.txt").write_text("not committed\n")
        result = self.run_harness(self.feature, "reaper-demo.sh", "artifact")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn("REAPER source must be clean", result.stderr)
        (self.reaper / "draft.txt").unlink()
        self.git("-C", self.home / "Projects/ori/plugins" / REAPER, "worktree", "remove", self.reaper)
        result = self.run_harness(self.feature, "reaper-demo.sh", "artifact")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn(f"tasks/tasks-demo.md pairs {REAPER}, but its worktree {self.reaper} is not prepared",
                      result.stderr)
        self.assertIn("REAPER source does not exist; set --reaper-source", result.stderr)
        self.git("-C", self.home / "Projects/ori/plugins" / MUSIC, "worktree", "remove", self.music)
        result = self.run_harness(self.feature, "music-home-demo.sh", "serve")
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertIn(f"pairs {MUSIC}, but its worktree {self.music} is not prepared", result.stderr)
        self.assertIn("--source or ORI_MUSIC_PLUGIN_SOURCE is required", result.stderr)
        self.assertFalse(self.barrier.exists())

    def test_no_paired_line_and_the_shared_dev_checkout_behave_as_before(self):
        self.plan("Nothing paired here.")
        for checkout in (self.feature, self.dev):
            with self.subTest(checkout=checkout.name):
                result = self.run_harness(checkout, "reaper-demo.sh", "artifact")
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertEqual(result.stderr, "reaper-demo: REAPER source does not exist; "
                                 "set --reaper-source to the clean candidate worktree\n")
                result = self.run_harness(checkout, "music-home-demo.sh", "serve")
                self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
                self.assertNotIn("pairs", result.stderr)
                self.assertIn("--source or ORI_MUSIC_PLUGIN_SOURCE is required", result.stderr)
        # dev never pairs, even holding a plan that would.
        (self.dev / "tasks").mkdir()
        (self.dev / "tasks/tasks-ori-agent-dev.md").write_text(f"# Dev\n\nPaired plugins: `{REAPER}`\n")
        result = self.run_harness(self.dev, "reaper-demo.sh", "artifact")
        self.assertNotIn("pairs", result.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
