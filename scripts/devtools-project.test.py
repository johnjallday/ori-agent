#!/usr/bin/env python3
"""Ori adapter behavior without a tool clone, real builds, agents or secrets."""
import importlib.util
import json
import os
from pathlib import Path
import shlex
import shutil
import stat
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent


class ProjectTests(unittest.TestCase):
    maxDiff = None

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="ori-project-adapter-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve()
        self.dev = self.root / "ori-agent-dev"
        self.feature = self.root / "feature with spaces"
        self.home = self.root / "home"
        self.home.mkdir()
        self.env = dict(os.environ, HOME=str(self.home), TMPDIR=str(self.root),
                        GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_AUTHOR_NAME="Fixture", GIT_AUTHOR_EMAIL="fixture@example.invalid",
                        GIT_COMMITTER_NAME="Fixture", GIT_COMMITTER_EMAIL="fixture@example.invalid",
                        ADAPTER_RECORD=str(self.root / "server.json"), ADAPTER_EVENTS=str(self.root / "events"))
        for key in list(self.env):
            if key.startswith(("HERDR_DEVFLOW_", "ORI_DEVTOOLS_", "ORI_DEMO_", "ORI_KEEP_DEMO_")):
                self.env.pop(key)
        for key in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "CODEX_HOME", "NO_BROWSER",
                    "CI_LOCAL_ARGS", "ORI_CI_LOCAL_PR_UNITS", "ORI_CI_LOCAL_DELIVERY"):
            self.env.pop(key, None)
        self.command(["git", "init", "-q", "-b", "dev", self.dev])
        (self.dev / "go.mod").write_text("module github.com/johnjallday/ori-agent\n")
        (self.dev / ".gitignore").write_text("/.env\n/.claude/\n/bin/\n/tasks/\n")
        (self.dev / "scripts/lib").mkdir(parents=True)
        for name in ("devtools-project.sh", "lib/devtools-selector.sh", "lib/devtools-project.zsh",
                     "lib/feature-claude-profile.py", "lib/feature-prototypes.py", "lib/plugin-worktrees.py",
                     "demo-server.sh", "local_cache.py", "lib/local-scratch.sh"):
            shutil.copy(ROOT / "scripts" / name, self.dev / "scripts" / name)
        (self.dev / "scripts/ci-local.sh").write_text("# fixture target CI marker\n")
        (self.dev / "Makefile").write_text("ci-local:\n\t@bash scripts/ci-local.sh\n")
        (self.dev / "scripts/build-folder-picker.sh").write_text(
            'printf "picker:%s\\n" "$PWD" >> "$ADAPTER_EVENTS"\nexit 33\n')
        (self.dev / "package.json").write_text('{}\n')
        self.command(["git", "add", "."], self.dev)
        self.command(["git", "commit", "-qm", "fixture"], self.dev)
        self.command(["git", "worktree", "add", "-qb", "feature/demo", self.feature], self.dev)
        fake = self.root / "fake bin"
        fake.mkdir()
        self.executable(fake / "npm", '#!/bin/sh\nprintf "npm:%s:%s\\n" "$PWD" "$*" >> "$ADAPTER_EVENTS"\nexit 31\n')
        self.executable(fake / "make", '''#!/bin/sh
printf "make:%s:%s:pr_units=%s\\n" "$PWD" "$*" "$ORI_CI_LOCAL_PR_UNITS" >> "$ADAPTER_EVENTS"
if [ "$*" = ci-local ]; then
  [ "$ORI_CI_LOCAL_DELIVERY" = 1 ] && [ -z "$MAKEFLAGS$MFLAGS$GNUMAKEFLAGS$MAKEFILES" ] || exit 15
  case "$MAKE_CHANGE" in
    head) git commit --allow-empty -qm newer ;;
    branch) git switch -qc feature/other ;;
    dirty) touch new-file ;;
  esac
fi
exit "${MAKE_EXIT:-0}"
''')
        # Working directories of "every process": one unrelated, plus FAKE_LSOF_CWD
        # held by FAKE_LSOF_PID (default: a pid that is never this test's ancestor).
        self.executable(fake / "lsof", '''#!/bin/sh
[ "${FAKE_LSOF_SILENT:-0}" = 1 ] && exit 1
printf 'p1\\nfcwd\\nn/\\n'
[ -z "${FAKE_LSOF_CWD:-}" ] || printf 'p%s\\ncfake-agent\\nfcwd\\nn%s\\n' "${FAKE_LSOF_PID:-999999}" "$FAKE_LSOF_CWD"
''')
        self.executable(fake / "go", '''#!/bin/sh
printf 'go:%s:%s\\n' "$PWD" "$*" >> "$ADAPTER_EVENTS"
[ "${BUILD_FAIL:-0}" = 0 ] || exit 12
mkdir -p bin
cp "$FAKE_SERVER" bin/ori-agent
''')
        # Plugin origins are git@github.com:johnjallday/<id>.git, so they pass the
        # identity check; this ssh serves them from local bare repositories under
        # FAKE_GITHUB and never connects anywhere. Pushes are refused.
        self.github = self.root / "github"
        self.executable(fake / "ssh", '''#!/bin/sh
printf 'ssh:%s\\n' "$*" >> "$ADAPTER_EVENTS"
[ "$1" = -G ] && exit 0
for last; do :; done
case "$last" in
  "git-upload-pack '"*"'") repo=${last#"git-upload-pack '"}; repo=${repo%"'"} ;;
  *) echo "fake ssh: refusing $last" >&2; exit 97 ;;
esac
[ "${FAKE_OFFLINE:-0}" = 0 ] || { echo "ssh: Could not resolve hostname github.com" >&2; exit 255; }
exec git-upload-pack "$FAKE_GITHUB/$repo"
''')
        # The host the local gate believes it runs on: FAKE_UNAME names the
        # system, on an arm64 machine. Without it the real answer stands.
        self.executable(fake / "uname", '''#!/bin/sh
if [ -n "${FAKE_UNAME:-}" ]; then
  case "$1" in
    -s) printf '%s\\n' "$FAKE_UNAME"; exit 0 ;;
    -m) printf 'arm64\\n'; exit 0 ;;
  esac
fi
exec /usr/bin/uname "$@"
''')
        # Pull requests by repository, from FAKE_GH_PRS (JSON); FAKE_GH_FAIL fails.
        # An api call is accepted and prints nothing.
        self.executable(fake / "gh", '''#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ["ADAPTER_EVENTS"], "a") as events:
    events.write("gh:" + " ".join(args) + "\\n")
if args[:1] == ["api"] and not os.environ.get("FAKE_GH_FAIL"):
    sys.exit(0)
if os.environ.get("FAKE_GH_FAIL") or args[:2] != ["pr", "list"]:
    sys.exit("gh: could not resolve to a Repository")
print(json.dumps(json.loads(os.environ.get("FAKE_GH_PRS", "{}")).get(args[args.index("--repo") + 1], [])))
''')
        server = self.root / "fake-server"
        self.executable(server, '''#!/usr/bin/env python3
import json, os
from pathlib import Path
Path(os.environ['ADAPTER_RECORD']).write_text(json.dumps(dict(cwd=os.getcwd(),
    HOME=os.environ['HOME'], XDG_CONFIG_HOME=os.environ.get('XDG_CONFIG_HOME'),
    ORI_DATA_DIR=os.environ['ORI_DATA_DIR'], PORT=os.environ['PORT'],
    NO_BROWSER=os.environ.get('NO_BROWSER'), ORI_NO_DESKTOP_OPEN=os.environ.get('ORI_NO_DESKTOP_OPEN'),
    CODEX_HOME=os.environ.get('CODEX_HOME'))))
raise SystemExit(int(os.environ.get('SERVER_EXIT', '0')))
''')
        self.env.update(PATH=str(fake) + os.pathsep + self.env["PATH"], FAKE_SERVER=str(server),
                        GIT_SSH_COMMAND=shlex.quote(str(fake / "ssh")), FAKE_GITHUB=str(self.github))
        for key in ("GIT_SSH", "GIT_SSH_VARIANT", "FAKE_OFFLINE", "FAKE_GH_PRS", "FAKE_GH_FAIL",
                    "FAKE_LSOF_CWD", "FAKE_LSOF_PID", "FAKE_LSOF_SILENT", "FAKE_UNAME"):
            self.env.pop(key, None)

    def executable(self, path, contents):
        path.write_text(contents)
        path.chmod(0o700)

    def command(self, args, cwd=None, env=None, status=0):
        result = subprocess.run([str(arg) for arg in args], cwd=cwd or self.root,
                                env=dict(self.env, **(env or {})), input="", text=True,
                                capture_output=True, timeout=30)
        self.assertEqual(result.returncode, status, f"{args}\n{result.stdout}\n{result.stderr}")
        return result

    def adapter(self, *args, env=None, status=0):
        return self.command(["zsh", "-f", self.feature / "scripts/devtools-project.sh", "v1", *args],
                            env=env, status=status)

    def test_provision_preserves_modes_deny_floor_nonoverwrite_and_best_effort(self):
        secret = self.dev / ".env"
        secret.write_text("INVENTED_TEST_SECRET=not-real\n")
        secret.chmod(0o600)
        self.adapter("provision", self.dev, "acceptEdits")
        target_secret = self.feature / ".env"
        self.assertEqual(target_secret.read_bytes(), secret.read_bytes())
        self.assertEqual(stat.S_IMODE(target_secret.stat().st_mode), 0o600)
        profile = self.feature / ".claude/settings.local.json"
        settings = json.loads(profile.read_text())["permissions"]
        self.assertEqual(settings["defaultMode"], "acceptEdits")
        self.assertEqual(settings["deny"], self.DENY_FLOOR)
        original_profile = profile.read_bytes()
        target_secret.write_text("keep-existing\n")
        self.adapter("provision", self.dev, "bypassPermissions")
        self.assertEqual(profile.read_bytes(), original_profile)
        self.assertEqual(target_secret.read_text(), "keep-existing\n")
        events = (self.root / "events").read_text()
        self.assertIn("picker:" + str(self.feature), events)
        self.assertIn("npm:" + str(self.feature) + ":install", events)
        # Both helpers failed; legacy provisioning is still best-effort.
        self.assertNotIn("go:", events)

    DENY_FLOOR = ["Bash(rm -rf:*)", "Bash(git push --force:*)", "Bash(git push -f:*)",
                  "Bash(./scripts/release.sh:*)", "Read(**/.env)", "Read(**/*secret*)"]

    def test_inherit_names_no_mode_and_keeps_the_deny_floor_and_the_grant(self):
        # A local profile can only lower Claude Code's mode, so the mode that
        # follows the person's own default is the one that writes none.
        self.paired_fixture(self.MUSIC)
        _, tree = self.plugin_fixture(self.MUSIC)
        self.adapter("provision", self.dev, "inherit")
        profile = self.feature / ".claude/settings.local.json"
        self.assertEqual(json.loads(profile.read_text()),
                         {"permissions": {"deny": self.DENY_FLOOR, "additionalDirectories": [str(tree)]}})
        # An existing profile keeps what it says, in either direction.
        unnamed = profile.read_bytes()
        self.adapter("provision", self.dev, "acceptEdits")
        self.assertEqual(profile.read_bytes(), unnamed)
        profile.write_text(json.dumps({"permissions": {"defaultMode": "acceptEdits"}}))
        self.adapter("provision", self.dev, "inherit")
        self.assertEqual(json.loads(profile.read_text())["permissions"],
                         {"defaultMode": "acceptEdits", "additionalDirectories": [str(tree)]})

    def planned_feature(self):
        self.command(["git", "worktree", "move", self.feature, self.root / "demo"], self.dev)
        self.feature = self.root / "demo"  # branch feature/demo, just as wt start creates it
        (self.dev / "tasks").mkdir()
        return self.dev / "tasks"

    def test_provision_copies_linked_prototypes_with_assets_and_keeps_shared_originals(self):
        tasks = self.planned_feature()
        prototypes = tasks / "prototypes"
        design = prototypes / "reviewed"
        (design / "screens").mkdir(parents=True)
        (design / "later.html").write_text('<img src="screens/Home view.png">')
        (design / "screens/Home view.png").write_bytes(b"\x00\xff")
        (design / "walkthrough.mp4").write_bytes(b"movie")
        (design / ".env").write_text("private")
        (prototypes / "single.html").write_text("single")
        (prototypes / "unrelated").mkdir()
        (tasks / "tasks-demo.md").write_text(
            "[reviewed](prototypes/reviewed/later.html?step=2#done) and "
            "[video](./prototypes/reviewed/walkthrough.mp4)")
        (tasks / "prd-demo.md").write_text("See `tasks/prototypes/single.html`.")
        (tasks / "issue-demo.md").write_text("See `tasks/prototypes/unrelated/`.")
        result = self.adapter("provision", self.dev, "inherit")
        copied = self.feature / "tasks/prototypes"
        self.assertEqual(result.stdout.count("tasks/prototypes/reviewed"), 1)
        self.assertNotIn("missing prototype", result.stderr)
        self.assertEqual({p.name for p in copied.iterdir()}, {"reviewed", "single.html"})
        self.assertFalse((copied / "reviewed/.env").exists())
        for name in ("reviewed/later.html", "reviewed/screens/Home view.png",
                     "reviewed/walkthrough.mp4", "single.html"):
            self.assertEqual((copied / name).read_bytes(), (prototypes / name).read_bytes())
        self.assertEqual(self.command(["git", "status", "--porcelain"], self.feature).stdout, "")
        (copied / "reviewed/later.html").write_text("local")
        self.adapter("provision", self.dev, "inherit")
        self.assertEqual((copied / "reviewed/later.html").read_text(), "local")
        self.assertIn("Home view", (design / "later.html").read_text())

    def test_provision_reads_only_the_named_maps_intro_and_matching_feature(self):
        tasks = self.planned_feature()
        for name in ("shared", "mine", "sibling"):
            (tasks / "prototypes" / name).mkdir(parents=True)
        (tasks / "tasks-demo.md").write_text("PR map: `tasks/map-library.md`\nPR: 1\n")
        (tasks / "prototypes/shared/index.html").write_text("demo")
        (tasks / "map-library.md").write_text(
            "See [overview](prototypes/shared/index.html)\n"
            "## PR 1. Other\nFeature: `demo-extra`\n`tasks/prototypes/sibling/`\n"
            "## PR 2. Mine\nFeature: `demo`\n`ori-agent-dev/tasks/prototypes/mine/`\n")
        self.adapter("provision", self.dev, "acceptEdits")
        copied = self.feature / "tasks/prototypes"
        self.assertEqual({p.name for p in copied.iterdir()}, {"shared", "mine"})

    def test_provision_requires_a_plan_and_falls_back_to_the_feature_name_with_a_prd(self):
        tasks = self.planned_feature()
        (tasks / "prototypes/demo").mkdir(parents=True)
        (tasks / "prototypes/demo/index.html").write_text("demo")
        (tasks / "issue-demo.md").write_text("prototypes/demo/index.html")
        self.adapter("provision", self.dev, "inherit")
        self.assertFalse((self.feature / "tasks").exists())
        (tasks / "prd-demo.md").write_text("Follow the prototype.")
        self.adapter("provision", self.dev, "bypassPermissions")
        self.assertEqual((self.feature / "tasks/prototypes/demo/index.html").read_text(), "demo")

    def test_provision_reports_a_missing_prototype_root_or_reviewed_screen(self):
        tasks = self.planned_feature()
        (tasks / "tasks-demo.md").write_text("[reviewed](prototypes/library/later.html#done)")
        missing = self.adapter("provision", self.dev, "inherit")
        self.assertIn("prototypes is missing", missing.stderr)
        self.assertIn("library", missing.stderr)
        prototypes = tasks / "prototypes"
        prototypes.symlink_to(self.root / "dangling")
        self.adapter("provision", self.dev, "inherit", status=1)
        prototypes.unlink()
        (prototypes / "library").mkdir(parents=True)
        (prototypes / "library/index.html").write_text("still usable")
        partial = self.adapter("provision", self.dev, "inherit")
        self.assertIn("missing prototype reference tasks/prototypes/library/later.html", partial.stderr)
        self.assertEqual((self.feature / "tasks/prototypes/library/index.html").read_text(), "still usable")

    def test_replacing_planning_directories_cannot_redirect_a_copy_in_progress(self):
        tasks = self.planned_feature()
        (tasks / "tasks-demo.md").write_text("prototypes/a.html prototypes/b.html")
        source = tasks / "prototypes"
        target = self.feature / "tasks/prototypes"
        source.mkdir()
        (source / "a.html").write_text("first")
        (source / "b.html").write_text("second")
        other = self.root / "other"
        other.mkdir()
        (other / "b.html").write_text("unrelated")
        spec = importlib.util.spec_from_file_location("prototypes", ROOT / "scripts/lib/feature-prototypes.py")
        helper = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(helper)
        original = helper.copy_entry

        def swap_after_first(name, staged, parent):
            original(name, staged, parent)
            if name == "a.html":
                for folder in (source, target):
                    folder.rename(folder.with_name("original"))
                    folder.symlink_to(other)

        helper.copy_entry = swap_after_first
        helper.provision(self.feature, self.dev)
        self.assertEqual(list(other.iterdir()), [other / "b.html"])
        self.assertEqual((other / "b.html").read_text(), "unrelated")
        self.assertEqual((target.parent / "original/a.html").read_text(), "first")
        self.assertEqual((target.parent / "original/b.html").read_text(), "second")

    def test_provision_does_not_follow_links_or_read_arbitrary_paths(self):
        tasks = self.planned_feature()
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "private").write_text("keep out")
        (tasks / "prototypes/nested").mkdir(parents=True)
        (tasks / "prototypes/linked").symlink_to(outside)
        (tasks / "prototypes/nested/data").symlink_to(outside / "private")
        (tasks / "prototypes/unrelated").mkdir()
        (tasks / "tasks-demo.md").write_text(
            "prototypes/linked/ prototypes/nested/ prototypes/../../outside/ "
            "https://example.invalid/prototypes/unrelated/index.html prototypes/missing/")
        result = self.adapter("provision", self.dev, "inherit")
        self.assertIn("missing", result.stderr)
        self.assertIn("linked", result.stderr)
        self.assertIn("nested", result.stderr)
        self.assertFalse((self.feature / "tasks/prototypes/nested").exists())
        self.assertFalse((self.feature / "tasks/prototypes/unrelated").exists())
        self.assertEqual(list((self.feature / "tasks/prototypes").iterdir()), [])
        (tasks / "tasks-demo.md").write_text("prototypes/unrelated/")
        dest = self.feature / "tasks/prototypes"
        dest.rmdir()
        dest.symlink_to(outside)
        self.adapter("provision", self.dev, "inherit", status=1)
        self.assertEqual(list(outside.iterdir()), [outside / "private"])

    def paired_fixture(self, names):
        plan = self.planned_feature() / "tasks-demo.md"
        plan.write_text(f"# Demo\n\nPaired plugins: `{names}`\n\n## Tasks\n")
        return plan

    def plugin_fixture(self, name):
        root = self.home / "Projects/ori/plugins" / name
        tree = root.with_name(name + "-worktrees") / "demo"
        self.command(["git", "init", "-qb", "main", root])
        self.command(["git", "remote", "add", "origin", f"https://github.com/johnjallday/{name}.git"], root)
        self.command(["git", "commit", "-qm", "base", "--allow-empty"], root)
        self.command(["git", "worktree", "add", "-qb", "feature/demo", tree], root)
        return root, tree

    def test_prepared_plugins_only_and_late_local_refresh_preserves_other_settings(self):
        music = "music-project-management"
        plan = self.paired_fixture(music)
        _, music_tree = self.plugin_fixture(music)
        _, reaper_tree = self.plugin_fixture("reaper-plugin")
        self.adapter("provision", self.dev, "acceptEdits")
        profile = self.feature / ".claude/settings.local.json"
        settings = json.loads(profile.read_text())
        self.assertEqual(settings["permissions"]["additionalDirectories"], [str(music_tree)])
        settings["custom"] = {"preserve": True}
        settings["permissions"]["allow"] = ["Bash(make test)"]
        settings["permissions"]["additionalDirectories"].append("/my-own-dir")
        profile.write_text(json.dumps(settings))
        (self.feature / "tasks").mkdir()
        (self.feature / "tasks" / plan.name).write_text(plan.read_text().replace(music, music + ", reaper-plugin"))
        self.adapter("plugin-permissions")
        settings["permissions"]["additionalDirectories"].append(str(reaper_tree))
        self.assertEqual(json.loads(profile.read_text()), settings)
        before = profile.read_bytes()
        self.adapter("plugin-permissions")
        self.assertEqual(profile.read_bytes(), before)
        (self.feature / "tasks" / plan.name).unlink()
        self.adapter("plugin-permissions")
        settings["permissions"]["additionalDirectories"] = ["/my-own-dir"]
        self.assertEqual(json.loads(profile.read_text()), settings)

    def test_rejects_unprepared_wrong_branch_foreign_and_symlinked_trees(self):
        self.paired_fixture("reaper-plugin")
        root, tree = self.plugin_fixture("reaper-plugin")
        profile = self.feature / ".claude/settings.local.json"
        def check():
            result = self.adapter("provision", self.dev, "acceptEdits")
            self.assertIn("No Claude grant", result.stderr)
            self.assertFalse(json.loads(profile.read_text())["permissions"].get("additionalDirectories"))

        self.adapter("provision", self.dev, "acceptEdits")
        self.assertEqual(json.loads(profile.read_text())["permissions"]["additionalDirectories"], [str(tree)])
        self.command(["git", "switch", "--detach"], tree)
        check()
        self.command(["git", "switch", "-c", "feature/other"], tree)
        check()
        self.command(["git", "worktree", "move", tree, tree.parent / "other"], root)
        check()
        tree.symlink_to(tree.parent / "other", target_is_directory=True)
        check()
        tree.unlink()
        self.command(["git", "clone", "-q", root, tree])
        self.command(["git", "switch", "-c", "feature/demo"], tree)
        check()

    def test_paths_examples_and_issue_text_are_not_permission_sources(self):
        plan = self.paired_fixture("../../outside")
        self.plugin_fixture("reaper-plugin")
        self.adapter("provision", self.dev, "acceptEdits", status=2)
        profile = self.feature / ".claude/settings.local.json"
        self.assertFalse(profile.exists())
        (plan.parent / "issue-demo.md").write_text("Paired plugins: `reaper-plugin`\n")
        plan.write_text("# Demo\n## Tasks\nPaired plugins: `reaper-plugin`\n")
        self.adapter("provision", self.dev, "acceptEdits")
        self.assertNotIn("additionalDirectories", json.loads(profile.read_text())["permissions"])

    MUSIC = "music-project-management"
    REAPER = "reaper-plugin"

    def github_fixture(self, name):
        """A plugin's main checkout that fetches through the fake ssh; its remote
        main holds a commit the checkout has not fetched. Returns (root, that commit)."""
        remote = self.github / "johnjallday" / f"{name}.git"
        seed = self.root / f"seed {name}"
        self.command(["git", "init", "-q", "--bare", remote])
        self.command(["git", "init", "-qb", "main", seed])
        self.command(["git", "commit", "-qm", "base", "--allow-empty"], seed)
        self.command(["git", "push", "-q", remote, "main"], seed)
        root = self.home / "Projects/ori/plugins" / name
        self.command(["git", "clone", "-q", "--branch", "main", remote, root])
        self.command(["git", "remote", "set-url", "origin", f"git@github.com:johnjallday/{name}.git"], root)
        self.command(["git", "commit", "-qm", "not fetched yet", "--allow-empty"], seed)
        self.command(["git", "push", "-q", remote, "main"], seed)
        return root, self.rev(seed)

    def rev(self, repo, ref="HEAD"):
        return self.command(["git", "-C", repo, "rev-parse", ref]).stdout.strip()

    def refs(self, repo):
        return self.command(["git", "-C", repo, "for-each-ref", "--format=%(refname) %(objectname)"]).stdout

    def tree(self, name):
        return self.home / "Projects/ori/plugins" / f"{name}-worktrees" / "demo"

    def events(self):
        path = self.root / "events"
        return path.read_text() if path.exists() else ""

    def dev_adapter(self, *args, env=None, status=0):
        """The dev checkout's adapter, the one wt start asks before a feature exists."""
        return self.command(["zsh", "-f", self.dev / "scripts/devtools-project.sh", "v1", *args],
                            env=env, status=status)

    @staticmethod
    def lines(result):
        return [line.split("\t") for line in result.stdout.splitlines()]

    def test_plan_names_each_plugin_and_changes_nothing(self):
        self.paired_fixture(f"{self.MUSIC}, {self.REAPER}")
        music, _ = self.github_fixture(self.MUSIC)
        reaper, _ = self.github_fixture(self.REAPER)
        self.command(["git", "worktree", "add", "-qb", "feature/demo", self.tree(self.REAPER)], reaper)
        before = self.refs(music) + self.refs(reaper)
        result = self.dev_adapter("plugin-worktrees", "plan", self.dev, "demo")
        self.assertEqual(self.lines(result), [
            ["create", self.MUSIC, str(self.tree(self.MUSIC)),
             "new branch feature/demo from origin/main, fetched when it is created"],
            ["ready", self.REAPER, str(self.tree(self.REAPER)), "already there on feature/demo; kept as it is"]])
        self.assertEqual(self.refs(music) + self.refs(reaper), before)
        self.assertFalse(self.tree(self.MUSIC).parent.exists())
        self.assertNotIn("ssh:", self.events())
        # provision, all the remote Start runs, grants the ready one and creates nothing.
        granted = self.adapter("provision", self.dev, "acceptEdits")
        self.assertIn(f"No Claude grant for {self.MUSIC}", granted.stderr)
        self.assertFalse(self.tree(self.MUSIC).parent.exists())

    def test_plan_blocks_an_occupied_path_an_existing_branch_or_an_unusable_checkout(self):
        plan = self.paired_fixture(self.MUSIC)
        tree = self.tree(self.MUSIC)

        def blocked(reason):
            result = self.dev_adapter("plugin-worktrees", "plan", self.dev, "demo")
            [[state, name, path, note]] = self.lines(result)
            self.assertEqual([state, name, path], ["blocked", self.MUSIC, str(tree)])
            self.assertIn(reason, note)

        blocked("no plugin checkout at")
        root, _ = self.github_fixture(self.MUSIC)
        tree.mkdir(parents=True)
        (tree / "notes.txt").write_text("mine\n")
        blocked("something that is not a worktree is at")
        shutil.rmtree(tree)
        # A kept candidate is another branch's worktree at the path.
        self.command(["git", "worktree", "add", "-qb", "chore/release-v0.1.1", tree], root)
        blocked("a worktree on chore/release-v0.1.1 that is not this feature's verified worktree")
        self.command(["git", "worktree", "remove", tree], root)
        self.command(["git", "branch", "feature/demo"], root)
        blocked("branch feature/demo already exists in music-project-management")
        self.command(["git", "branch", "-D", "feature/demo"], root)
        self.command(["git", "remote", "set-url", "origin", "https://github.com/someone/elsewhere.git"], root)
        blocked("not github.com/johnjallday/music-project-management")
        self.assertFalse(tree.exists())

        # A malformed header is refused with 1, never the 2 an older adapter gives.
        plan.write_text("# Demo\n\nPaired plugins: `../../outside`\n")
        refused = self.dev_adapter("plugin-worktrees", "plan", self.dev, "demo", status=1)
        self.assertIn("invalid Paired plugins header", refused.stderr)
        self.assertEqual(refused.stdout, "")
        self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo", status=1)
        # Text below the title names nothing, and neither does another feature.
        plan.write_text(f"# Demo\n## Tasks\nPaired plugins: `{self.MUSIC}`\n")
        self.assertEqual(self.dev_adapter("plugin-worktrees", "plan", self.dev, "demo").stdout, "")
        self.assertEqual(self.dev_adapter("plugin-worktrees", "plan", self.dev, "other").stdout, "")
        for args in (("plan", self.dev), ("plan", "relative", "demo"), ("plan", root, "demo"), ("bogus",), ()):
            self.dev_adapter("plugin-worktrees", *args, status=1)

    def test_prepare_creates_from_the_fetched_origin_main_and_keeps_a_ready_one(self):
        self.paired_fixture(f"{self.MUSIC}, {self.REAPER}")
        music, upstream = self.github_fixture(self.MUSIC)
        reaper, _ = self.github_fixture(self.REAPER)
        hand = self.tree(self.REAPER)
        self.command(["git", "worktree", "add", "-qb", "feature/demo", hand, "origin/main"], reaper)
        self.command(["git", "commit", "-qm", "work in progress", "--allow-empty"], hand)
        hand_head = self.rev(hand)
        music_main = self.rev(music, "main")

        result = self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo")
        made = self.tree(self.MUSIC)
        self.assertEqual(self.lines(result), [
            ["created", self.MUSIC, str(made), f"feature/demo at {upstream[:7]} from origin/main"],
            ["ready", self.REAPER, str(hand), "already there on feature/demo; kept as it is"]])
        self.assertEqual(self.rev(made), upstream)
        self.assertEqual(self.command(["git", "-C", made, "branch", "--show-current"]).stdout, "feature/demo\n")
        self.command(["git", "-C", made, "rev-parse", "--abbrev-ref", "@{upstream}"], status=128)
        # The hand-made one keeps its own commits and upstream; main is untouched.
        self.assertEqual(self.rev(hand), hand_head)
        self.assertEqual(self.rev(music, "main"), music_main)
        self.assertEqual(self.command(["git", "-C", music, "status", "--porcelain"]).stdout, "")

        self.adapter("provision", self.dev, "acceptEdits")
        profile = json.loads((self.feature / ".claude/settings.local.json").read_text())
        self.assertEqual(profile["permissions"]["additionalDirectories"], [str(made), str(hand)])

        before = self.refs(music) + self.refs(reaper)
        again = self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo")
        self.assertEqual([line[0] for line in self.lines(again)], ["ready", "ready"])
        self.assertEqual(self.refs(music) + self.refs(reaper), before)
        self.assertNotIn("receive-pack", self.events())

    def test_prepare_offline_bases_on_the_last_fetched_origin_main(self):
        self.paired_fixture(self.MUSIC)
        root, _ = self.github_fixture(self.MUSIC)
        last = self.rev(root, "origin/main")
        result = self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo", env={"FAKE_OFFLINE": "1"})
        [[state, _, path, note]] = self.lines(result)
        self.assertEqual(state, "created")
        self.assertIn(f"feature/demo at {last[:7]} from origin/main; the fetch failed", note)
        self.assertIn("last fetched origin/main", note)
        self.assertEqual(self.rev(path), last)

    def test_prepare_creates_nothing_while_any_named_plugin_is_blocked(self):
        self.paired_fixture(f"{self.MUSIC}, {self.REAPER}")
        self.github_fixture(self.MUSIC)
        result = self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo", status=1)
        [[state, name, _, note]] = self.lines(result)
        self.assertEqual([state, name], ["blocked", self.REAPER])
        self.assertIn("no plugin checkout at", note)
        self.assertFalse(self.tree(self.MUSIC).parent.exists())
        self.assertNotIn("ssh:", self.events())
        # A checkout that never fetched origin/main, while offline: still nothing.
        reaper = self.home / "Projects/ori/plugins" / self.REAPER
        self.command(["git", "init", "-qb", "main", reaper])
        self.command(["git", "remote", "add", "origin", f"git@github.com:johnjallday/{self.REAPER}.git"], reaper)
        self.command(["git", "commit", "-qm", "local only", "--allow-empty"], reaper)
        result = self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo",
                                  env={"FAKE_OFFLINE": "1"}, status=1)
        [[state, name, _, note]] = self.lines(result)
        self.assertEqual([state, name], ["blocked", self.REAPER])
        self.assertIn("none was fetched before", note)
        self.assertFalse(self.tree(self.MUSIC).parent.exists())

    def test_a_failed_worktree_add_leaves_no_branch_and_can_run_again(self):
        self.paired_fixture(self.MUSIC)
        root, _ = self.github_fixture(self.MUSIC)
        parent = self.tree(self.MUSIC).parent
        parent.mkdir()
        parent.chmod(0o500)
        self.addCleanup(parent.chmod, 0o700)
        result = self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo", status=1)
        [[state, _, _, note]] = self.lines(result)
        self.assertEqual(state, "blocked")
        self.assertIn("git worktree add failed", note)
        self.command(["git", "-C", root, "show-ref", "--verify", "--quiet", "refs/heads/feature/demo"], status=1)
        parent.chmod(0o700)
        again = self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo")
        self.assertEqual(self.lines(again)[0][0], "created")

    def test_plugin_permissions_prepares_then_grants_what_verifies(self):
        self.paired_fixture(self.MUSIC)
        self.github_fixture(self.MUSIC)
        (self.feature / "tasks").mkdir()
        plan = self.feature / "tasks/tasks-demo.md"
        plan.write_text(f"# Demo\n\nPaired plugins: `{self.MUSIC}`\n")
        profile = self.feature / ".claude/settings.local.json"
        result = self.adapter("plugin-permissions")
        self.assertIn(f"Plugin {self.MUSIC} created: {self.tree(self.MUSIC)}", result.stdout)
        # The profile it had to create names no mode, so it cannot lower the builder's.
        self.assertEqual(json.loads(profile.read_text()),
                         {"permissions": {"deny": self.DENY_FLOOR,
                                          "additionalDirectories": [str(self.tree(self.MUSIC))]}})
        # A plugin that cannot be prepared creates nothing, keeps the verified grant, and exits 1.
        plan.write_text(f"# Demo\n\nPaired plugins: `{self.MUSIC}, {self.REAPER}`\n")
        result = self.adapter("plugin-permissions", status=1)
        self.assertIn(f"Plugin {self.MUSIC} ready: {self.tree(self.MUSIC)}", result.stdout)
        self.assertIn(f"Plugin {self.REAPER} blocked: {self.tree(self.REAPER)}", result.stdout)
        self.assertIn(f"No Claude grant for {self.REAPER}", result.stderr)
        self.assertEqual(json.loads(profile.read_text())["permissions"]["additionalDirectories"],
                         [str(self.tree(self.MUSIC))])

    def grants(self):
        profile = self.feature / ".claude/settings.local.json"
        return json.loads(profile.read_text())["permissions"].get("additionalDirectories")

    def test_builder_scope_is_one_list_for_preview_launch_and_resume(self):
        plan = self.paired_fixture(f"{self.MUSIC}, {self.REAPER}")
        music, _ = self.github_fixture(self.MUSIC)
        reaper, _ = self.github_fixture(self.REAPER)
        self.command(["git", "worktree", "add", "-qb", "feature/demo", self.tree(self.REAPER)], reaper)
        before = self.refs(music) + self.refs(reaper)
        # Preview, from dev before the feature has its plan: what a start would do.
        preview = self.dev_adapter("builder-scope", self.dev, "demo")
        self.assertEqual([line[:3] for line in self.lines(preview)], [
            ["create", self.MUSIC, str(self.tree(self.MUSIC))],
            ["verified", self.REAPER, str(self.tree(self.REAPER))]])
        self.assertEqual(self.refs(music) + self.refs(reaper), before)
        self.assertNotIn("ssh:", self.events())
        # Launch and resume read the feature's own copy and print the same list.
        self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo")
        (self.feature / "tasks").mkdir()
        (self.feature / "tasks" / plan.name).write_text(plan.read_text())
        for adapter, plan_root in ((self.dev_adapter, self.dev), (self.adapter, self.feature)):
            listed = self.lines(adapter("builder-scope", plan_root, "demo"))
            self.assertEqual([line[:3] for line in listed], [
                ["verified", self.MUSIC, str(self.tree(self.MUSIC))],
                ["verified", self.REAPER, str(self.tree(self.REAPER))]])
            self.assertIn("no other grant or process", listed[0][3])
        # Refusals are 1, never the 2 that tells the companion the action is unknown.
        (self.feature / "tasks" / plan.name).write_text("# Demo\n\nPaired plugins: `../outside`\n")
        refused = self.adapter("builder-scope", self.feature, "demo", status=1)
        self.assertEqual(refused.stdout, "")
        self.assertIn("invalid Paired plugins header", refused.stderr)
        for args in ((), (self.feature,), ("relative", "demo"), (music, "demo")):
            self.adapter("builder-scope", *args, status=1)
        self.adapter("plugin-worktrees", "scope", self.feature, "demo", status=1)
        # A plan without the header names nothing, for every builder.
        (self.feature / "tasks" / plan.name).write_text("# Demo\n\n## Tasks\n")
        self.assertEqual(self.adapter("builder-scope", self.feature, "demo").stdout, "")
        # An older adapter, one without the action, answers 2: the companion's
        # signal to keep the existing single-worktree scope.
        older = (ROOT / "scripts/devtools-project.sh").read_text()
        start = older.index("  builder-scope)\n")
        end = older.index("    ;;\n", start) + len("    ;;\n")
        (self.feature / "scripts/devtools-project.sh").write_text(older[:start] + older[end:])
        result = self.adapter("builder-scope", self.feature, "demo", status=2)
        self.assertIn("Unknown project adapter action: builder-scope", result.stderr)

    def test_another_process_in_a_plugin_worktree_blocks_a_new_pairing(self):
        self.paired_fixture(self.MUSIC)
        _, tree = self.plugin_fixture(self.MUSIC)
        busy = {"FAKE_LSOF_CWD": str(tree / "src")}

        def refused(env, reason):
            [[state, _, _, note]] = self.lines(self.dev_adapter("plugin-worktrees", "plan", self.dev, "demo", env=env))
            self.assertEqual(state, "blocked")
            self.assertIn(reason, note)
            [[state, _, _, note]] = self.lines(self.dev_adapter("builder-scope", self.dev, "demo", env=env))
            self.assertEqual(state, "in-use")
            self.assertIn(reason, note)
            self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo", env=env, status=1)
            granted = self.adapter("provision", self.dev, "acceptEdits", env=env)
            self.assertIn(f"No Claude grant for {self.MUSIC}: {reason}", granted.stderr)
            self.assertFalse(self.grants())

        refused(busy, "in use by fake-agent (pid 999999)")
        refused({"FAKE_LSOF_SILENT": "1"}, "lsof could not tell whether another process works in it")
        # A sibling folder that only shares the name's prefix is not inside it,
        # and the process asking (here this test, an ancestor) is not competing.
        for env in ({"FAKE_LSOF_CWD": f"{tree}-old"}, dict(busy, FAKE_LSOF_PID=str(os.getpid()))):
            [[state, *_]] = self.lines(self.dev_adapter("builder-scope", self.dev, "demo", env=env))
            self.assertEqual(state, "verified")
        self.adapter("provision", self.dev, "acceptEdits")
        self.assertEqual(self.grants(), [str(tree)])
        # The builder it was granted to now works in it: the grant stays.
        kept = self.adapter("provision", self.dev, "acceptEdits", env=busy)
        self.assertNotIn("No Claude grant", kept.stderr)
        self.assertEqual(self.grants(), [str(tree)])

    def test_a_grant_elsewhere_or_a_stray_grant_here_conflicts_with_pairing(self):
        self.paired_fixture(f"{self.MUSIC}, {self.REAPER}")
        music_root, tree = self.plugin_fixture(self.MUSIC)
        self.github_fixture(self.REAPER)
        other = self.dev / ".claude/settings.local.json"
        other.parent.mkdir()
        other.write_text(json.dumps({"permissions": {"additionalDirectories": [
            str(tree), str(self.tree(self.REAPER)) + "/"]}}))
        result = self.lines(self.dev_adapter("plugin-worktrees", "plan", self.dev, "demo"))
        # A stale grant blocks even a worktree that is still to be created.
        self.assertEqual([line[0] for line in result], ["blocked", "blocked"])
        for line in result:
            self.assertIn(f"the Claude profile of {self.dev} already grants it", line[3])
        self.assertEqual([line[0] for line in self.lines(self.dev_adapter("builder-scope", self.dev, "demo"))],
                         ["blocked", "blocked"])
        self.adapter("provision", self.dev, "acceptEdits")
        self.assertFalse(self.grants())
        other.unlink()

        profile = self.feature / ".claude/settings.local.json"
        for stray in (str(music_root.parent), str(music_root),
                      str(music_root.with_name(self.MUSIC + "-worktrees") / "release-v0.1.1"), "~/Projects/ori"):
            settings = {"permissions": {"defaultMode": "acceptEdits", "additionalDirectories": ["/my-own-dir", stray]}}
            profile.write_text(json.dumps(settings))
            result = self.adapter("provision", self.dev, "acceptEdits")
            self.assertIn(f"No Claude grant for {self.MUSIC}: this feature's Claude profile also grants {stray}",
                          result.stderr)
            self.assertIn("remove that entry by hand", result.stderr)
            # Nothing of the person's is removed or rewritten.
            self.assertEqual(json.loads(profile.read_text()), settings)
        # Unrelated directories, including the other plugin's checkout, do not conflict.
        profile.write_text(json.dumps({"permissions": {"defaultMode": "acceptEdits", "additionalDirectories": [
            "/my-own-dir", str(self.home / "Projects/ori/plugins" / self.REAPER)]}}))
        self.adapter("provision", self.dev, "acceptEdits")
        self.assertIn(str(tree), self.grants())

    def finished_fixture(self, names):
        """Prepared plugin worktrees and the plan inside the feature, as after a start."""
        plan = self.paired_fixture(names)
        for name in names.split(", "):
            self.github_fixture(name)
        self.dev_adapter("plugin-worktrees", "prepare", self.dev, "demo")
        (self.feature / "tasks").mkdir()
        plan.rename(self.feature / "tasks" / plan.name)

    def prs(self, **by_plugin):
        return {"FAKE_GH_PRS": json.dumps({f"johnjallday/{name.replace('_', '-')}": found
                                           for name, found in by_plugin.items()})}

    def test_remove_takes_only_a_clean_worktree_at_its_merged_head(self):
        self.finished_fixture(f"{self.MUSIC}, {self.REAPER}")
        music, reaper = self.tree(self.MUSIC), self.tree(self.REAPER)
        self.command(["git", "commit", "-qm", "plugin work", "--allow-empty"], music)
        head = self.rev(music)
        (reaper / "draft.txt").write_text("not committed\n")
        env = self.prs(music_project_management=[{"number": 7, "state": "MERGED", "headRefOid": head}],
                       reaper_plugin=[{"number": 8, "state": "MERGED", "headRefOid": self.rev(reaper)}])
        listed = self.adapter("plugin-worktrees", "list", env=env)
        self.assertEqual(self.lines(listed), [
            ["merged", self.MUSIC, str(music), f"pull request #7 was merged at this head ({head[:7]})"],
            ["dirty", self.REAPER, str(reaper), "1 uncommitted or untracked paths"]])
        removed = self.adapter("plugin-worktrees", "remove", env=env)
        self.assertEqual(self.lines(removed), [
            ["removed", self.MUSIC, str(music), "with its local branch feature/demo; the remote branch is kept"]])
        root = self.home / "Projects/ori/plugins" / self.MUSIC
        self.assertFalse(music.exists())
        self.command(["git", "-C", root, "show-ref", "--verify", "--quiet", "refs/heads/feature/demo"], status=1)
        self.assertEqual((reaper / "draft.txt").read_text(), "not committed\n")
        self.assertNotIn("receive-pack", self.events())
        self.assertEqual(self.adapter("plugin-worktrees", "list", env=env).stdout.splitlines()[0].split("\t")[0],
                         "dirty")

    def test_list_keeps_open_unmerged_unknown_and_unverified_worktrees(self):
        self.finished_fixture(self.MUSIC)
        tree = self.tree(self.MUSIC)
        first = self.rev(tree)

        def state(found=(), **env):
            result = self.adapter("plugin-worktrees", "list",
                                  env=dict(self.prs(music_project_management=list(found)), **env))
            [[state, name, path, note]] = self.lines(result)
            self.assertEqual([name, path], [self.MUSIC, str(tree)])
            return state, note

        self.assertEqual(state(), ("unmerged", "no pull request was opened from feature/demo"))
        self.assertEqual(state([{"number": 3, "state": "OPEN", "headRefOid": first},
                                {"number": 2, "state": "MERGED", "headRefOid": first}]),
                         ("open", "pull request #3 is still open"))
        self.assertEqual(state([{"number": 4, "state": "CLOSED", "headRefOid": first}]),
                         ("unmerged", "pull request #4 was closed without merging"))
        self.command(["git", "commit", "-qm", "after the merge", "--allow-empty"], tree)
        after = self.rev(tree)
        merged_earlier = [{"number": 5, "state": "MERGED", "headRefOid": first}]
        self.assertEqual(state(merged_earlier),
                         ("unmerged", f"pull request #5 was merged at {first[:7]}, but the branch is at {after[:7]}"))
        failed, note = state(merged_earlier, FAKE_GH_FAIL="1")
        self.assertEqual(failed, "unknown")
        self.assertIn("gh could not read its pull requests", note)
        # No gh at all: the real one may be installed, so build a PATH without it.
        tools = self.root / "tools without gh"
        tools.mkdir()
        for tool in ("git", "python3", "zsh", "grep"):
            (tools / tool).symlink_to(shutil.which(tool, path=self.env["PATH"]))
        self.assertEqual(state(merged_earlier, PATH=str(tools)),
                         ("unknown", "gh is not installed, so its pull request is unknown"))
        removed = self.adapter("plugin-worktrees", "remove", env=self.prs(music_project_management=merged_earlier))
        self.assertEqual(removed.stdout, "")
        self.assertTrue(tree.is_dir())
        # A worktree failing the identity check is never removed, merged or not.
        self.command(["git", "switch", "-qc", "feature/other"], tree)
        merged_now = [{"number": 6, "state": "MERGED", "headRefOid": self.rev(tree)}]
        self.assertEqual(state(merged_now)[0], "unverified")
        self.assertEqual(self.adapter("plugin-worktrees", "remove",
                                      env=self.prs(music_project_management=merged_now)).stdout, "")
        self.assertTrue(tree.is_dir())
        # Only a feature/<name> worktree has paired plugins to list.
        self.assertEqual(self.dev_adapter("plugin-worktrees", "list").stdout, "")

    def test_provision_copy_failure_warns_without_overwriting_and_foreign_repo_refuses(self):
        (self.dev / ".env").write_text("INVENTED_ONLY=1\n")
        self.executable(self.root / "fake bin/cp", "#!/bin/sh\nexit 9\n")
        result = self.adapter("provision", self.dev, "acceptEdits")
        self.assertIn("Warning: could not copy .env", result.stdout)
        self.assertFalse((self.feature / ".env").exists())
        foreign = self.root / "foreign"
        self.command(["git", "init", "-q", foreign])
        before = (self.root / "events").read_bytes()
        self.adapter("provision", foreign, "acceptEdits", status=2)
        self.adapter("provision", self.dev, 'bad"mode', status=2)
        self.assertEqual((self.root / "events").read_bytes(), before)

    def test_demo_default_browser_opt_in_codex_opt_out_and_exit_cleanup(self):
        codex = self.home / ".codex"
        codex.mkdir()
        for extra, port in (({}, "8931"), ({"ORI_DEMO_OPEN": "1", "NO_BROWSER": "1"}, "9111"),
                            ({"ORI_DEMO_NO_CODEX": "1", "CODEX_HOME": str(codex)}, "9112")):
            self.adapter("demo", port, env=dict(extra, SERVER_EXIT="23", XDG_CONFIG_HOME=str(self.home / ".config")), status=23)
            record = json.loads((self.root / "server.json").read_text())
            sandbox = Path(record["HOME"])
            self.assertEqual(record["cwd"], str(sandbox))
            self.assertEqual(record["ORI_DATA_DIR"], str(sandbox))
            self.assertEqual(record["XDG_CONFIG_HOME"], str(sandbox / ".config"))
            self.assertEqual(record["PORT"], port)
            self.assertEqual(record["ORI_NO_DESKTOP_OPEN"], "1")
            self.assertEqual(record["NO_BROWSER"], None if extra.get("ORI_DEMO_OPEN") else "1")
            self.assertEqual(record["CODEX_HOME"], None if extra.get("ORI_DEMO_NO_CODEX") else str(codex))
            self.assertFalse(sandbox.exists(), "demo did not clean its own sandbox")
        self.assertTrue(codex.is_dir())
        self.assertIn(f"go:{self.feature}:build -trimpath -o bin/ori-agent ./cmd/server", (self.root / "events").read_text())

    def test_demo_search_profile_separates_app_records_from_documents(self):
        self.adapter("demo", env={"ORI_DEMO_SPLIT_PROFILE": "1", "WORKSPACE_DIR": str(self.home)}, status=2)
        self.adapter("demo", env={"ORI_DEMO_SPLIT_PROFILE": "1", "ORI_KEEP_DEMO_SANDBOX": "1"})
        server = json.loads((self.root / "server.json").read_text())
        root = Path(server["cwd"])
        self.assertEqual(server["HOME"], str(root / "home"))
        self.assertEqual(server["XDG_CONFIG_HOME"], str(root / "home/.config"))
        self.assertEqual(server["ORI_DATA_DIR"], str(root / "data"))

    def test_demo_build_failure_and_keep_sandbox(self):
        self.adapter("demo", env={"BUILD_FAIL": "1"}, status=1)
        self.assertFalse((self.root / "server.json").exists())
        self.assertEqual(list(self.root.glob("ori-demo.*")), [])
        self.adapter("demo", env={"ORI_KEEP_DEMO_SANDBOX": "1"})
        record = json.loads((self.root / "server.json").read_text())
        self.assertTrue(Path(record["HOME"]).is_dir())
        self.assertEqual(record["PORT"], "8931")

    def sandbox(self, name, owner=None):
        path = self.root / name
        path.mkdir()
        if owner is not None:
            (path / ".ori-demo-owner").write_text(f"worktree={owner}\n")
        return path

    def test_demo_records_its_worktree_in_the_sandbox(self):
        self.adapter("demo", env={"ORI_KEEP_DEMO_SANDBOX": "1"})
        sandbox = Path(json.loads((self.root / "server.json").read_text())["HOME"])
        self.assertEqual((sandbox / ".ori-demo-owner").read_text(), f"worktree={self.feature}\n")

    def test_demo_server_records_its_worktree_and_keeps_an_existing_record(self):
        result = self.command(["bash", self.feature / "scripts/demo-server.sh", "9300"], self.feature)
        sandbox = Path(result.stdout.splitlines()[0].removeprefix("SANDBOX="))
        self.assertTrue(sandbox.name.startswith("ori-demo."))
        self.assertEqual((sandbox / ".ori-demo-owner").read_text(), f"worktree={self.feature}\n")
        record = json.loads((self.root / "server.json").read_text())
        self.assertEqual(record["XDG_CONFIG_HOME"], str(sandbox / ".config"))
        reused = self.sandbox("ori-demo.reused", "/elsewhere")
        self.command(["bash", self.feature / "scripts/demo-server.sh", "9301", reused], self.feature)
        self.assertEqual((reused / ".ori-demo-owner").read_text(), "worktree=/elsewhere\n")

    def test_demo_sandboxes_lists_and_removes_only_this_worktrees_idle_sandboxes(self):
        mine = self.sandbox("ori-demo.mine", self.feature)
        (mine / "sessions.db").write_text("data")
        busy = self.sandbox("ori-demo.busy", self.feature)
        (busy / "Desktop").mkdir()
        other = self.sandbox("ori-demo.other", self.dev)
        legacy = self.sandbox("ori-demo.legacy")
        relative = self.sandbox("ori-demo.relative", "feature with spaces")
        linked = self.sandbox("ori-demo.linked")
        (linked / ".ori-demo-owner").symlink_to(mine / ".ori-demo-owner")
        elsewhere = self.root / "not-a-sandbox"
        elsewhere.mkdir()
        (elsewhere / ".ori-demo-owner").write_text(f"worktree={self.feature}\n")
        (self.root / "ori-demo.symlink").symlink_to(elsewhere)
        (self.root / "ori-demo.file").write_text(f"worktree={self.feature}\n")
        env = {"FAKE_LSOF_CWD": str(busy / "Desktop")}

        listed = self.adapter("demo-sandboxes", "list", env=env).stdout
        self.assertEqual(listed.splitlines(), [f"in-use\t{busy}", f"unmarked\t{legacy}", f"owned\t{mine}"])

        removed = self.adapter("demo-sandboxes", "remove", env=env).stdout
        self.assertEqual(removed.splitlines(), [f"removed\t{mine}"])
        self.assertFalse(mine.exists())
        for kept in (busy, other, legacy, relative, linked, elsewhere, self.root / "ori-demo.file"):
            self.assertTrue(kept.exists(), kept)

        # Once its server stops, the busy sandbox is removable too.
        self.assertEqual(self.adapter("demo-sandboxes", "remove").stdout.splitlines(), [f"removed\t{busy}"])
        self.assertTrue(legacy.is_dir() and other.is_dir())

    def test_demo_sandboxes_keeps_everything_when_lsof_cannot_answer(self):
        mine = self.sandbox("ori-demo.mine", self.feature)
        env = {"FAKE_LSOF_SILENT": "1"}
        self.assertEqual(self.adapter("demo-sandboxes", "list", env=env).stdout.splitlines(),
                         [f"in-use\t{mine}"])
        self.assertEqual(self.adapter("demo-sandboxes", "remove", env=env).stdout, "")
        self.assertTrue(mine.is_dir())

    def test_demo_sandboxes_requires_list_or_remove(self):
        mine = self.sandbox("ori-demo.mine", self.feature)
        for args in ((), ("purge",), ("remove", "extra")):
            self.adapter("demo-sandboxes", *args, status=2)
        self.assertTrue(mine.is_dir())

    def test_pre_pr_uses_target_and_propagates_failure_or_missing_gate(self):
        self.env.pop("ORI_CI_LOCAL_PR_UNITS", None)
        self.adapter("pre-pr", env={"MAKE_EXIT": "17"}, status=17)
        self.adapter("pre-pr", env={"ORI_CI_LOCAL_PR_UNITS": "0"})
        events = (self.root / "events").read_bytes()
        self.assertEqual(events.splitlines(), [f"make:{self.feature}:ci-local:pr_units={n}".encode() for n in (1, 0)])
        (self.feature / "scripts/ci-local.sh").unlink()
        self.adapter("pre-pr", status=2)
        self.assertEqual((self.root / "events").read_bytes(), events)
        self.adapter("pre-pr", "unexpected", status=2)

    def test_pre_pr_accepts_only_additive_options_and_one_real_invocation(self):
        for option in ("--quick", "--help", "--dry-run", "--no-readme", "--no-fetch",
                       "--base=HEAD", "--readme --quick", "--readme\n--dry-run"):
            self.adapter("pre-pr", env={"CI_LOCAL_ARGS": option}, status=2)
        self.adapter("pre-pr", env={"CI_LOCAL_ARGS": "--keep-going --readme",
                                    "MAKEFLAGS": "ni", "MFLAGS": "-n", "GNUMAKEFLAGS": "-i",
                                    "MAKEFILES": "other.mk"})
        self.assertEqual(len((self.root / "events").read_text().splitlines()), 1)

    def test_pre_pr_refuses_interruption_or_a_stale_checkout(self):
        self.adapter("pre-pr", env={"MAKE_EXIT": "130"}, status=130)
        for change in ("head", "branch", "dirty"):
            result = self.adapter("pre-pr", env={"MAKE_CHANGE": change}, status=1)
            self.assertIn("Stale pre-push", result.stderr)
        self.adapter("pre-pr", status=1)  # remains dirty, no new make
        self.assertEqual(len((self.root / "events").read_text().splitlines()), 4)

    MAC = {"FAKE_UNAME": "Darwin"}

    def gate_record(self):
        git_dir = self.command(["git", "rev-parse", "--absolute-git-dir"], self.feature).stdout.strip()
        return Path(git_dir) / "ori-local-gate"

    def github_calls(self):
        events = self.root / "events"
        return [line for line in events.read_text().splitlines() if line.startswith("gh:")] if events.exists() else []

    def test_a_gate_passed_on_a_mac_is_reported_once_after_the_push(self):
        head = self.command(["git", "rev-parse", "HEAD"], self.feature).stdout.strip()
        self.adapter("post-push", env=self.MAC)  # no gate ran here
        self.assertEqual(self.github_calls(), [])
        self.adapter("pre-pr", env=self.MAC)
        self.assertEqual(self.gate_record().read_text(), f"v1 {head} darwin/arm64\n")
        self.assertEqual(self.command(["git", "status", "--porcelain"], self.feature).stdout, "")
        result = self.adapter("post-push", env=self.MAC)
        self.assertIn(f"Recorded the local macOS gate on {head[:9]}", result.stdout)
        self.assertFalse(self.gate_record().exists())
        self.adapter("post-push", env=self.MAC)
        self.assertEqual(self.github_calls(), [
            f"gh:api --silent --method POST repos/{{owner}}/{{repo}}/statuses/{head} -f state=success "
            "-f context=ci-local/macos -f description=make ci-local passed on this commit (darwin/arm64, wt pr)"])
        self.adapter("post-push", "unexpected", env=self.MAC, status=1)

    def test_only_a_mac_and_only_a_gate_that_passed_on_this_commit_is_reported(self):
        self.adapter("pre-pr", env={"FAKE_UNAME": "Linux"})
        self.assertFalse(self.gate_record().exists())
        # A gate that fails, is interrupted or finds the checkout changed forgets the last pass.
        for refused in ({"MAKE_EXIT": "17"}, {"MAKE_EXIT": "130"}, {"MAKE_CHANGE": "head"}):
            self.adapter("pre-pr", env=self.MAC)
            self.assertTrue(self.gate_record().exists())
            status = int(refused.get("MAKE_EXIT", 1))
            self.adapter("pre-pr", env=dict(self.MAC, **refused), status=status)
            self.assertFalse(self.gate_record().exists(), refused)
        # The record names the commit the gate read, not whatever is checked out later.
        self.adapter("pre-pr", env=self.MAC)
        self.command(["git", "commit", "--allow-empty", "-qm", "after the gate"], self.feature)
        self.adapter("post-push", env=self.MAC)
        self.assertFalse(self.gate_record().exists())
        self.assertEqual(self.github_calls(), [])

    def test_a_report_github_refuses_is_kept_for_another_try(self):
        self.adapter("pre-pr", env=self.MAC)
        result = self.adapter("post-push", env=dict(self.MAC, FAKE_GH_FAIL="1"), status=1)
        self.assertIn("was not recorded on GitHub, so its own macOS job runs", result.stderr)
        self.assertTrue(self.gate_record().exists())
        self.adapter("post-push", env=self.MAC)
        self.assertFalse(self.gate_record().exists())
        self.assertEqual(len(self.github_calls()), 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
