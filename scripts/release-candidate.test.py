#!/usr/bin/env python3
"""Offline lifecycle regressions: real temporary Git remotes, mocked GitHub reads."""

import contextlib
import importlib.util
import io
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse


ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("release_candidate", ROOT / "scripts/release-candidate.py")
rc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rc)


class GitFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="ori-rc-test-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        # Isolate before even init/clone: GIT_CONFIG can redirect config writes,
        # and inherited repository paths, hooks or URL rewrites escape the fixture.
        env = patch.dict(os.environ, {
            "PATH": os.environ["PATH"], "HOME": str(self.root), "TMPDIR": str(self.root),
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull, "GIT_ALLOW_PROTOCOL": "file",
            "GITHUB_OUTPUT": str(self.root / "output"), "RELEASE_MIN_PRS": "10",
        }, clear=True)
        env.start()
        self.addCleanup(env.stop)
        self.original_cwd = Path.cwd()
        self.addCleanup(os.chdir, self.original_cwd)
        self.repo = self.root / "checkout"
        self.remote = self.root / "origin.git"
        subprocess.run(["git", "init", "--bare", "--quiet", str(self.remote)], check=True)
        subprocess.run(["git", "clone", "--quiet", str(self.remote), str(self.repo)], check=True,
                       capture_output=True)
        os.chdir(self.repo)
        for key, value in {"user.name": "Test", "user.email": "test@example.invalid",
                           "commit.gpgsign": "false", "tag.gpgsign": "false",
                           "core.hooksPath": str(self.root / "no-hooks")}.items():
            rc.git("config", key, value)
        rc.git("checkout", "-b", "main")
        Path("VERSION").write_text("v1.2.3\n")
        Path("product").write_text("stable\n")
        rc.git("add", "VERSION", "product")
        rc.git("commit", "-qm", "Initial stable")
        rc.git("tag", "v1.2.3")
        rc.git("push", "--quiet", "origin", "main", "v1.2.3")
        rc.git("checkout", "-qb", "dev")
        for number in range(1, 11):
            self.commit(f"feat: change (#{number})")
        rc.git("push", "--quiet", "origin", "dev")
        self.source = rc.git("rev-parse", "HEAD")
        self.releases = {"v1.2.3": {"isDraft": False, "isPrerelease": False}}
        self.runs = {}
        self.jobs = {}
        self.annotations = {}
        self.prs = [{"number": 1, "url": "https://example.invalid/merge-back",
                     "headRefName": "release/v1.2.4", "headRefOid": "0" * 40}]
        self.promote_runs = []
        self.variables = []
        self.gh_patch = patch.object(rc, "gh", side_effect=self.github)
        self.gh_patch.start()
        self.addCleanup(self.gh_patch.stop)
        self.stdout = contextlib.redirect_stdout(io.StringIO())
        self.stdout.__enter__()
        self.addCleanup(self.stdout.__exit__, None, None, None)

    def github(self, *args):
        if args[:2] == ("release", "view"):
            tag = args[2]
            if tag not in self.releases:
                raise rc.Refusal(f"Release {tag} not found")
            return dict(self.releases[tag], tagName=tag, url=f"https://example.invalid/{tag}", body="")
        if args[0] == "api":
            url = args[-1]
            if "/releases?" in url:
                return [[{"tag_name": tag, "draft": release["isDraft"]} for tag, release in self.releases.items()]]
            if "/attempts/1/jobs" in url:
                return [{"jobs": self.jobs[int(url.split("/actions/runs/")[1].split("/")[0])]}]
            if url.endswith("/annotations"):
                return self.annotations[int(url.split("/check-runs/")[1].split("/")[0])]
            workflow = url.split("/workflows/")[1].split("/")[0]
            sha = parse_qs(urlparse(url).query)["head_sha"][0]
            if (workflow, sha) in self.runs:
                return [{"workflow_runs": self.runs[workflow, sha]}]
            refs = rc.Repository()
            branches = [branch for branch, target in refs.branches.items() if target == sha]
            tags = [tag for tag, target in refs.tags.items() if target == sha]
            return [{"workflow_runs": [self.workflow_run(sha, branch) for branch in branches + tags]}]
        if args[:2] == ("pr", "list"):
            return self.prs
        if args[:2] == ("run", "list"):
            return self.promote_runs
        if args[:2] == ("variable", "list"):
            if self.variables is None:
                raise rc.Refusal("HTTP 403: Resource not accessible by personal access token")
            return self.variables
        raise AssertionError(args)

    @staticmethod
    def workflow_run(sha, branch, conclusion="success", status="completed", number=1, event="push", attempt=1):
        return {"id": number, "head_sha": sha, "head_branch": branch, "status": status, "run_attempt": attempt,
                "conclusion": conclusion, "event": event, "html_url": "https://example.invalid/run"}

    def lose_the_mac(self, run, mac=70):
        """Give a run the jobs of one whose hosted Mac GitHub never assigned, as run 51721807611 had them."""
        def guard(name, step):
            return {"id": mac + len(jobs), "name": name, "conclusion": "failure", "runner_id": 1000048727,
                    "runner_name": "GitHub Actions 1000048727",
                    "steps": [{"name": "Set up job", "conclusion": "success"}, {"name": step, "conclusion": "failure"},
                              {"name": "Complete job", "conclusion": "success"}]}

        jobs = [{"id": 60, "name": "Lint", "conclusion": "success", "runner_id": 7, "runner_name": "r", "steps": []},
                {"id": 61, "name": "E2E Tests", "conclusion": "skipped", "runner_id": 0, "runner_name": "", "steps": []},
                {"id": mac, "name": rc.MAC_EXECUTOR, "conclusion": "cancelled", "runner_id": 0, "runner_name": "",
                 "steps": []}]
        for name, step in rc.MAC_GUARDS.items():
            jobs.append(guard(name, step))
        self.jobs[run] = jobs
        self.annotations[mac] = [
            {"path": ".github", "annotation_level": "failure", "message": rc.NOT_ACQUIRED},
            {"path": ".github", "annotation_level": "notice",
             "message": "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times."}]
        return jobs

    def commit(self, subject, file="product"):
        with Path(file).open("a") as target:
            target.write(subject + "\n")
        rc.git("add", file)
        rc.git("commit", "-qm", subject)
        return rc.git("rev-parse", "HEAD")

    def refs(self):
        return rc.git("ls-remote", "origin")

    def outputs(self):
        return dict(line.split("=", 1) for line in (self.root / "output").read_text().splitlines())

    def clear_outputs(self):
        """Outputs accumulate across calls; clear them to assert what one call did not write."""
        (self.root / "output").write_text("")

    def prepare(self):
        rc.prepare(rc.Repository(), "v1.2.4", self.source)
        self.tag = "v1.2.4-rc.1"
        self.releases[self.tag] = {"isDraft": False, "isPrerelease": True}
        self.candidate_sha = rc.Repository().tags[self.tag]
        for pr in self.prs:
            if pr.get("headRefName") == "release/v1.2.4":
                pr["headRefOid"] = self.candidate_sha
        return self.candidate_sha

    def ship(self):
        """Prepare, promote and publish v1.2.4 without merging it back. Returns the stable commit."""
        sha = self.prepare()
        rc.promote(rc.Repository(), self.tag, sha)
        self.releases["v1.2.4"] = {"isDraft": False, "isPrerelease": False}
        return sha

    def squash_merge_back(self, sha):
        """What the Squash button does to a merge-back: the content lands on dev, the ancestry does not."""
        rc.git("merge", "-q", "--squash", sha)
        rc.git("commit", "-qm", "chore: prepare v1.2.4 release candidate (#99)")
        rc.git("push", "-q", "origin", "dev")
        return rc.git("rev-parse", "HEAD")

    @contextlib.contextmanager
    def gh_writes(self, refuse=()):
        """Run git for real; record gh mutations instead of executing them, refusing the listed ones."""
        calls, real = [], rc.run

        def side_effect(*args, **kwargs):
            if args[0] == "gh":
                calls.append(args)
                if args in refuse:
                    raise rc.Refusal(f"{' '.join(args)} failed:\nGraphQL: refused by the test")
                return ""
            return real(*args, **kwargs)

        with patch.object(rc, "run", side_effect=side_effect):
            yield calls

    def react(self, workflow, branch, sha, event="push", conclusion="success"):
        rc.react(rc.Repository(), workflow, event, branch, sha, conclusion)

    def status(self):
        return rc.status(rc.Repository())


class LifecycleTests(GitFixture):
    def test_default_threshold_holds_at_14_and_is_ready_at_15_without_changing_refs(self):
        with patch.dict(os.environ):
            os.environ.pop("RELEASE_MIN_PRS", None)
            for number in range(11, 14):
                self.commit(f"feat: change (#{number})")
            for count, ready in ((14, "false"), (15, "true")):
                with self.subTest(count=count):
                    sha = self.commit(f"feat: change (#{count})")
                    rc.git("push", "--quiet", "origin", "dev")
                    before = self.refs()
                    self.clear_outputs()
                    rc.evaluate(rc.Repository())
                    self.assertEqual(self.outputs()["ready"], ready)
                    if ready == "true":
                        self.assertEqual(self.outputs()["sha"], sha)
                    report = self.status()
                    self.assertEqual((report["dev"]["unreleased_prs"], report["dev"]["minimum_prs"]), (count, 15))
                    self.assertEqual(before, self.refs())

    def wait_for_ci(self, runs_after_each_sleep, candidate=""):
        """Run await_ci; each fake sleep swaps in the next CI state. Returns the sleeps taken."""
        sleeps, states, now = [], list(runs_after_each_sleep), [0]

        def sleep(seconds):
            sleeps.append(seconds)
            now[0] += seconds
            if states:
                self.runs["ci.yml", self.source] = states.pop(0)

        rc.await_ci(rc.Repository(), candidate, sleep=sleep, clock=lambda: now[0])
        return sleeps

    def test_await_ci_waits_for_a_running_ci_then_lets_evaluate_pass(self):
        running = [self.workflow_run(self.source, "dev", conclusion=None, status="in_progress")]
        green = [self.workflow_run(self.source, "dev")]
        self.runs["ci.yml", self.source] = running
        self.assertEqual(self.wait_for_ci([running, green]), [30, 30])
        rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs()["ready"], "true")

    def test_await_ci_gives_up_after_the_timeout_and_evaluate_still_holds(self):
        running = [self.workflow_run(self.source, "dev", conclusion=None, status="queued")]
        self.runs["ci.yml", self.source] = running
        with patch.dict(os.environ, {"RELEASE_CI_WAIT_SECONDS": "90"}):
            self.assertEqual(self.wait_for_ci([]), [30, 30, 30])
        with self.assertRaises(rc.NotReady):
            rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs()["ready"], "false")

    def test_await_ci_does_not_wait_on_a_green_run_or_a_hold(self):
        self.assertEqual(self.wait_for_ci([]), [])
        running = [self.workflow_run(self.source, "dev", conclusion=None, status="in_progress")]
        self.runs["ci.yml", self.source] = running
        with patch.dict(os.environ, {"AUTO_RELEASE_HOLD": "true"}):
            self.assertEqual(self.wait_for_ci([]), [])

    START_DEV_CI = ("gh", "workflow", "run", "ci.yml", "--ref", "dev")

    def test_await_ci_starts_the_run_dev_has_not_had_and_evaluate_accepts_it(self):
        # A merge into dev need not start CI: the daily gate starts the run itself, once.
        self.runs["ci.yml", self.source] = []
        with self.assertRaisesRegex(rc.NotReady, "No ci.yml run for dev"):
            rc.evaluate(rc.Repository())
        started = self.workflow_run(self.source, "dev", None, "queued", event="workflow_dispatch")
        green = self.workflow_run(self.source, "dev", event="workflow_dispatch")
        with self.gh_writes() as calls:
            # A merge's own run may lag its push: the head gets two minutes to show it before one is started.
            self.assertEqual(len(self.wait_for_ci([[], [], [self.workflow_run(self.source, "dev")]])), 3)
            self.assertEqual(calls, [])
            self.runs["ci.yml", self.source] = []
            self.assertEqual(len(self.wait_for_ci([[], [], [], [], [], [started], [green]])), 7)
            self.assertEqual(calls, [self.START_DEV_CI])
            # A head that already has a run, whoever started it, is not started again.
            self.assertEqual(self.wait_for_ci([]), [])
            self.assertEqual(calls, [self.START_DEV_CI])
        rc.evaluate(rc.Repository())
        self.assertEqual((self.outputs()["ready"], self.outputs()["sha"]), ("true", self.source))
        # The same run authorizes the cut itself.
        rc.prepare(rc.Repository(), "v1.2.4", self.source)
        self.assertIn("v1.2.4-rc.1", rc.Repository().tags)

    def test_await_ci_waits_a_bounded_time_for_a_run_that_never_appears(self):
        self.runs["ci.yml", self.source] = []
        with self.gh_writes() as calls:
            # Two minutes for a run of its own, then five for the one that was started.
            self.assertEqual(len(self.wait_for_ci([])), 4 + 10)
            self.assertEqual(calls, [self.START_DEV_CI])

    def test_a_run_that_cannot_be_started_turns_the_wait_red(self):
        self.runs["ci.yml", self.source] = []
        with self.gh_writes(refuse=(self.START_DEV_CI,)):
            with self.assertRaisesRegex(rc.Stuck, "could not start CI on dev"):
                self.wait_for_ci([])

    def test_a_requested_run_counts_for_ci_on_dev_and_nowhere_else(self):
        sha = self.prepare()
        repo = rc.Repository()
        self.runs["ci.yml", sha] = [self.workflow_run(sha, "release/v1.2.4", event="workflow_dispatch")]
        self.assertIsNone(repo.workflow_state("ci.yml", sha, "release/v1.2.4"))
        self.runs["release.yml", sha] = [self.workflow_run(sha, self.tag, event="workflow_dispatch")]
        with self.assertRaisesRegex(rc.NotReady, "No release.yml run"):
            repo.successful_workflow("release.yml", sha, self.tag)
        self.runs["release.yml", self.source] = [self.workflow_run(self.source, "dev", event="workflow_dispatch")]
        self.assertIsNone(repo.workflow_state("release.yml", self.source, "dev"))
        # On dev the newer of the two decides, whichever kind it is.
        self.runs["ci.yml", self.source] = [self.workflow_run(self.source, "dev", number=1),
                                            self.workflow_run(self.source, "dev", "failure", number=2,
                                                              event="workflow_dispatch"),
                                            self.workflow_run(self.source, "dev", number=3, event="pull_request")]
        self.assertEqual(repo.workflow_state("ci.yml", self.source, "dev")["conclusion"], "failure")

    def test_the_gate_cuts_the_commit_ci_ran_on_when_dev_moved_on_meanwhile(self):
        self.runs["ci.yml", self.source] = [self.workflow_run(self.source, "dev", event="workflow_dispatch")]
        newer = self.commit("feat: landed while CI ran (#11)")
        rc.git("push", "-q", "origin", "dev")
        self.runs["ci.yml", newer] = []
        rc.evaluate(rc.Repository())
        self.assertEqual((self.outputs()["ready"], self.outputs()["sha"]), ("true", self.source))
        report = self.status()
        self.assertEqual((report["dev"]["sha"], report["dev"]["tested"]), (newer, self.source))
        self.assertIn(f"gate cuts v1.2.4 from dev {self.source[:7]}", report["next"])
        # The count is the tested commit's own: the newer PR is not in that candidate.
        with patch.dict(os.environ, {"RELEASE_MIN_PRS": "11"}):
            self.clear_outputs()
            rc.evaluate(rc.Repository())
            self.assertEqual(self.outputs(), {"ready": "false"})
        # A newer run that is still working is the one that decides, and a red one is somebody's to fix.
        self.runs["ci.yml", newer] = [self.workflow_run(newer, "dev", None, "in_progress", event="workflow_dispatch")]
        with self.assertRaisesRegex(rc.NotReady, "not green"):
            rc.evaluate(rc.Repository())
        self.runs["ci.yml", self.source] = [self.workflow_run(self.source, "dev", "failure")]
        self.runs["ci.yml", newer] = []
        with self.assertRaisesRegex(rc.Stuck, f"dev CI failed for dev@{self.source[:7]}"):
            rc.evaluate(rc.Repository())
        # Nothing within reach has a run: the gate holds and the daily wait starts one.
        self.runs["ci.yml", self.source] = []
        with patch.object(rc, "DEV_CI_REACH", 1):
            self.assertEqual(rc.tested_on_dev(rc.Repository(), "v1.2.3"), (None, None))
        self.assertIn("the daily gate starts it", self.status()["next"])

    def test_a_tested_commit_older_than_the_merge_back_is_not_cut(self):
        sha = self.ship()
        rc.git("checkout", "-q", "dev")
        before = self.commit("feat: landed before the merge-back (#11)")
        rc.git("merge", "-q", "--no-ff", "-m", "Merge pull request #12 from owner/release/v1.2.4", sha)
        rc.git("push", "-q", "origin", "dev")
        merged = rc.git("rev-parse", "HEAD")
        self.runs["ci.yml", merged] = []
        self.runs["ci.yml", before] = [self.workflow_run(before, "dev", event="workflow_dispatch")]
        with patch.dict(os.environ, {"RELEASE_MIN_PRS": "1"}):
            with self.assertRaisesRegex(rc.NotReady, "older than the merge-back of v1.2.4"):
                rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs()["ready"], "false")

    def test_a_red_run_on_dev_turns_the_wait_red_whatever_the_release_is_doing(self):
        red = [self.workflow_run(self.source, "dev", conclusion="failure", number=5)]
        self.runs["ci.yml", self.source] = red
        self.jobs[5] = [{"id": 60, "name": "Lint", "conclusion": "failure", "runner_id": 7, "runner_name": "r",
                         "steps": [{"name": "golangci-lint", "conclusion": "failure"}]}]
        with self.gh_writes() as calls:
            # Below the minimum the release gate holds quietly, and dev is still broken.
            with patch.dict(os.environ, {"RELEASE_MIN_PRS": "11"}):
                with self.assertRaisesRegex(rc.Stuck, "dev CI failed for dev@.* run ci-triage"):
                    self.wait_for_ci([])
            # So it is while a release is being tested.
            self.runs.pop(("ci.yml", self.source))
            candidate = self.prepare()
            self.runs["ci.yml", self.source] = red
            with self.assertRaises(rc.Stuck):
                self.wait_for_ci([])
            # A red release branch stays the watcher's: this job only waits for that one.
            self.runs["ci.yml", candidate] = [self.workflow_run(candidate, "release/v1.2.4", "failure", number=6)]
            self.assertEqual(self.wait_for_ci([], candidate="v1.2.4"), [])
            self.assertEqual(calls, [])

    def test_await_ci_reruns_once_a_dev_run_that_only_lost_its_hosted_mac(self):
        rerun = ("gh", "run", "rerun", "5", "--failed")
        lost = [self.workflow_run(self.source, "dev", "failure", number=5)]
        again = [self.workflow_run(self.source, "dev", None, "in_progress", number=5, attempt=2)]
        green = [self.workflow_run(self.source, "dev", number=5, attempt=2)]
        self.lose_the_mac(5)
        self.runs["ci.yml", self.source] = lost
        with self.gh_writes() as calls:
            # GitHub may show the failed first attempt for a moment after the request.
            self.assertEqual(self.wait_for_ci([lost, again, green]), [30, 30, 30])
            self.assertEqual(calls, [rerun])
        # Once: a second attempt that fails the same way is somebody's to read.
        self.runs["ci.yml", self.source] = [self.workflow_run(self.source, "dev", "failure", number=5, attempt=2)]
        with self.gh_writes() as calls:
            with self.assertRaises(rc.Stuck):
                self.wait_for_ci([])
            self.runs["ci.yml", self.source] = lost
            with self.assertRaises(rc.Stuck):
                self.wait_for_ci([[self.workflow_run(self.source, "dev", "failure", number=5, attempt=2)]])
            self.assertEqual(calls, [rerun])
        # A refused rerun is red too, and says so.
        self.runs["ci.yml", self.source] = lost
        with self.gh_writes(refuse=(rerun,)):
            with self.assertRaisesRegex(rc.Stuck, "lost its hosted Mac .* could not be rerun"):
                self.wait_for_ci([])

    def test_only_the_whole_lost_mac_evidence_earns_the_rerun(self):
        def spoil(change):
            jobs = self.lose_the_mac(5)
            change(jobs)
            return rc.lost_only_the_mac(5)

        mac, guard = 2, 3
        self.assertTrue(spoil(lambda jobs: None))
        # A failed test beside the lost runner is evidence, not a retry.
        self.assertFalse(spoil(lambda jobs: jobs.append({"id": 90, "name": "Unit execution (ubuntu-latest, 1)",
                                                         "conclusion": "failure", "runner_id": 7, "runner_name": "r",
                                                         "steps": [{"name": "Run unit tests", "conclusion": "failure"}]})))
        # A Mac that ran, was only cancelled, or lacks GitHub's own note proves nothing.
        self.assertFalse(spoil(lambda jobs: jobs[mac].update(runner_id=9, runner_name="GitHub Actions 9")))
        self.assertFalse(spoil(lambda jobs: jobs[mac].update(steps=[{"name": "Set up job", "conclusion": "cancelled"}])))
        self.assertFalse(spoil(lambda jobs: jobs[mac].update(conclusion="failure")))
        self.assertFalse(spoil(lambda jobs: self.annotations.update({70: self.annotations[70][1:]})))
        self.assertFalse(spoil(lambda jobs: jobs.pop(mac)))
        # A guard that failed anywhere but its one reading step is its own failure.
        self.assertFalse(spoil(lambda jobs: jobs[guard]["steps"].append({"name": "Merge coverage", "conclusion": "failure"})))
        self.assertFalse(spoil(lambda jobs: jobs[guard].update(conclusion="cancelled")))
        # What cannot be read is not proven.
        self.assertFalse(spoil(lambda jobs: self.annotations.pop(70)))
        self.assertFalse(rc.lost_only_the_mac(404))

    def test_below_threshold_and_force_only_bypasses_cadence(self):
        with patch.dict(os.environ, {"RELEASE_MIN_PRS": "11"}):
            rc.evaluate(rc.Repository())
            self.assertEqual(self.outputs()["ready"], "false")
            with patch.dict(os.environ, {"FORCE_RELEASE": "true"}):
                rc.evaluate(rc.Repository())
                self.assertEqual(self.outputs()["ready"], "true")
                self.runs["ci.yml", self.source] = []
                with self.assertRaises(rc.Refusal):
                    rc.evaluate(rc.Repository())

    def test_merge_commit_prs_count_but_the_release_merge_back_does_not(self):
        # "Create a merge commit" leaves no (#N) suffix on dev, and the merged
        # branch's own subjects are not PRs even when one cites an issue.
        for number, branch in ((11, "feature/landed"), (12, "release/v1.2.3")):
            rc.git("checkout", "-qb", branch)
            self.commit(f"fix: cite an issue (#{number + 100})")
            rc.git("checkout", "-q", "dev")
            rc.git("merge", "-q", "--no-ff", "-m", f"Merge pull request #{number} from owner/{branch}", branch)
        rc.git("push", "--quiet", "origin", "dev")
        for minimum, ready in (("11", "true"), ("12", "false")):
            with patch.dict(os.environ, {"RELEASE_MIN_PRS": minimum}):
                rc.evaluate(rc.Repository())
                self.assertEqual(self.outputs()["ready"], ready)

    def test_dev_keeps_advancing_and_promotion_excludes_new_features(self):
        main_before = rc.Repository().branches["main"]
        sha = self.prepare()
        repo = rc.Repository()
        self.assertEqual(repo.branches["dev"], self.source)
        self.assertEqual(repo.branches["main"], main_before)
        self.assertEqual(rc.git("diff", "--name-only", self.source, sha), "VERSION")
        self.assertEqual(rc.git("show", f"{sha}:VERSION"), "v1.2.4")
        self.assertEqual(rc.git("branch", "--show-current"), "dev")
        self.assertEqual(rc.git("status", "--porcelain"), "")
        dev = self.commit("feat: later feature (#11)", "later-feature")
        rc.git("push", "origin", "dev")
        rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs()["ready"], "false")
        rc.promote(rc.Repository(), self.tag, sha)
        repo = rc.Repository()
        self.assertEqual(repo.branches["main"], sha)
        self.assertEqual(repo.tags["v1.2.4"], sha)
        self.assertEqual(repo.branches["dev"], dev)
        self.assertNotIn("later-feature", rc.git("ls-tree", "--name-only", sha))

    def test_active_rc_holds_even_when_forced(self):
        self.prepare()
        before = self.refs()
        with patch.dict(os.environ, {"FORCE_RELEASE": "true"}):
            rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs()["ready"], "false")
        self.assertEqual(before, self.refs())

    def test_repeated_prepare_reuses_existing_tag(self):
        sha = self.prepare()
        before = self.refs()
        rc.prepare(rc.Repository(), "v1.2.4", self.source)
        rc.prepare(rc.Repository(), "v1.2.4", sha)
        self.assertEqual(self.outputs()["tag"], self.tag)
        self.assertEqual(before, self.refs())

    def test_fixes_get_new_rc_and_old_candidate_cannot_be_promoted(self):
        old_sha = self.prepare()
        rc.git("checkout", "-qb", "release/v1.2.4", old_sha)
        fixed = self.commit("fix: release blocker", "fix")
        rc.git("push", "origin", "release/v1.2.4")
        with self.assertRaisesRegex(rc.Refusal, "not the HEAD"):
            rc.promote(rc.Repository(), self.tag, old_sha)
        rc.evaluate(rc.Repository(), "v1.2.4")
        self.assertEqual(self.outputs()["sha"], fixed)
        rc.prepare(rc.Repository(), "v1.2.4", fixed)
        repo = rc.Repository()
        self.assertEqual(repo.tags["v1.2.4-rc.2"], fixed)
        self.assertEqual(repo.tags[self.tag], old_sha)
        self.releases["v1.2.4-rc.2"] = {"isDraft": False, "isPrerelease": True}
        rc.promote(repo, "v1.2.4-rc.2", fixed)
        self.assertEqual(rc.Repository().branches["dev"], self.source)

    def test_promotion_requires_published_candidate_and_exact_green_runs(self):
        sha = self.prepare()
        before = self.refs()
        for state in ({"isDraft": True, "isPrerelease": True},
                      {"isDraft": False, "isPrerelease": False}):
            self.releases[self.tag] = state
            with self.assertRaises(rc.Refusal):
                rc.promote(rc.Repository(), self.tag, sha)
        self.releases[self.tag] = {"isDraft": False, "isPrerelease": True}
        for workflow, branch in (("ci.yml", "release/v1.2.4"), ("release.yml", self.tag)):
            for runs in ([], [self.workflow_run(sha, "unrelated")],
                         [self.workflow_run("f" * 40, branch)],
                         [self.workflow_run(sha, branch, "failure")],
                         [self.workflow_run(sha, branch, None, "in_progress")],
                         [self.workflow_run(sha, branch), self.workflow_run(sha, branch, "cancelled", number=2)]):
                with self.subTest(workflow=workflow, runs=runs):
                    self.runs[workflow, sha] = runs
                    with self.assertRaises(rc.Refusal):
                        rc.promote(rc.Repository(), self.tag, sha)
            self.runs.pop((workflow, sha))
        self.assertEqual(before, self.refs())

    def test_changed_approval_sha_and_main_divergence_refuse(self):
        sha = self.prepare()
        with self.assertRaisesRegex(rc.Refusal, "since the approval"):
            rc.promote(rc.Repository(), self.tag, "f" * 40)
        rc.git("checkout", "main")
        self.commit("hotfix on main")
        rc.git("push", "origin", "main")
        before = self.refs()
        with self.assertRaisesRegex(rc.Refusal, "main diverged"):
            rc.promote(rc.Repository(), self.tag, sha)
        self.assertEqual(before, self.refs())

    def test_atomic_promotion_does_not_partially_advance_main(self):
        sha = self.prepare()
        hook = self.remote / "hooks/pre-receive"
        hook.write_text("#!/bin/sh\nwhile read old new ref; do\n"
                        "  [ \"$ref\" != refs/tags/v1.2.4 ] || exit 1\ndone\n")
        hook.chmod(0o700)
        before = self.refs()
        with self.assertRaises(rc.Refusal):
            rc.promote(rc.Repository(), self.tag, sha)
        self.assertEqual(before, self.refs())
        hook.unlink()
        rc.promote(rc.Repository(), self.tag, sha)
        self.assertEqual(rc.Repository().branches["main"], sha)

    def test_merge_back_preserves_new_batch_and_is_required_before_next_cut(self):
        sha = self.prepare()
        for number in range(11, 21):
            self.commit(f"feat: next batch (#{number})")
        rc.git("push", "origin", "dev")
        rc.promote(rc.Repository(), self.tag, sha)
        # A tag without a successfully published stable release is not shipped.
        self.releases["v1.2.4"] = {"isDraft": True, "isPrerelease": False}
        with self.assertRaises(rc.Refusal):
            rc.evaluate(rc.Repository())
        self.releases["v1.2.4"] = {"isDraft": False, "isPrerelease": False}
        rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs()["ready"], "false")
        rc.git("merge", "--no-ff", "-m", "Merge released v1.2.4", sha)
        rc.git("push", "origin", "dev")
        rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs()["ready"], "true")
        self.assertEqual(self.outputs()["version"], "v1.2.5")

    def test_multiple_candidates_and_unknown_release_branches_refuse(self):
        self.prepare()
        for branch in ("release/v1.2.5", "release/unknown"):
            rc.git("push", "origin", f"{self.source}:refs/heads/{branch}")
            with self.assertRaises(rc.Refusal):
                rc.evaluate(rc.Repository())
            rc.git("push", "origin", f":refs/heads/{branch}")

    def test_local_only_tag_cannot_authorize_promotion(self):
        self.prepare()
        rc.git("tag", "v1.2.4-rc.99", self.candidate_sha)
        with self.assertRaisesRegex(rc.Refusal, "existing remote"):
            rc.promote(rc.Repository(), "v1.2.4-rc.99", self.candidate_sha)

    def test_build_requires_promotion_receipt_and_exact_checkout(self):
        sha = self.prepare()
        with self.assertRaisesRegex(rc.Refusal, "checkout"):
            rc.verify_build(rc.Repository(), self.tag)
        rc.git("checkout", "--detach", sha)
        self.releases[self.tag]["isDraft"] = True
        rc.verify_build(rc.Repository(), self.tag)
        self.releases[self.tag]["isDraft"] = False
        with self.assertRaisesRegex(rc.Refusal, "already published"):
            rc.verify_build(rc.Repository(), self.tag)
        rc.promote(rc.Repository(), self.tag, sha)
        rc.verify_build(rc.Repository(), "v1.2.4")
        self.assertEqual(self.outputs()["prerelease"], "false")
        self.assertEqual(self.outputs()["previous_tag"], "v1.2.3")

    def test_build_survives_checkout_rewriting_tags_as_lightweight(self):
        # actions/checkout on a tag push re-fetches `+<sha>:refs/tags/<tag>`,
        # replacing the annotated tag with a lightweight one. Verification must
        # restore the remote tag, including the stable promotion receipt.
        def as_actions_checkout(tag):
            sha = rc.Repository().tags[tag]
            rc.git("fetch", "--quiet", "--no-tags", "origin", f"+{sha}:refs/tags/{tag}")
            self.assertEqual(rc.git("cat-file", "-t", f"refs/tags/{tag}"), "commit")
            rc.git("checkout", "--quiet", "--detach", sha)

        sha = self.prepare()
        self.releases[self.tag]["isDraft"] = True
        as_actions_checkout(self.tag)
        rc.verify_build(rc.Repository(), self.tag)
        self.releases[self.tag]["isDraft"] = False
        rc.promote(rc.Repository(), self.tag, sha)
        as_actions_checkout("v1.2.4")
        rc.verify_build(rc.Repository(), "v1.2.4")
        self.assertEqual(rc.git("cat-file", "-t", "refs/tags/v1.2.4"), "tag")

    def test_direct_stable_tag_without_receipt_is_rejected(self):
        sha = self.prepare()
        rc.git("tag", "v1.2.4", sha)
        rc.git("push", "origin", f"{sha}:refs/heads/main", "refs/tags/v1.2.4")
        rc.git("checkout", "--detach", sha)
        with self.assertRaisesRegex(rc.Refusal, "receipt"):
            rc.verify_build(rc.Repository(), "v1.2.4")

    def test_kill_switch_stops_mutations_even_with_force(self):
        sha = self.prepare()
        before = self.refs()
        with patch.dict(os.environ, {"AUTO_RELEASE_HOLD": "1", "FORCE_RELEASE": "true"}):
            for action in (lambda: rc.evaluate(rc.Repository()),
                           lambda: rc.prepare(rc.Repository(), "v1.2.4", sha),
                           lambda: rc.promote(rc.Repository(), self.tag, sha)):
                with self.assertRaisesRegex(rc.Refusal, "AUTO_RELEASE_HOLD"):
                    action()
        self.assertEqual(before, self.refs())

    def test_invalid_inputs_cannot_inject_commands(self):
        before = self.refs()
        for version in ("v1.2.4;touch owned", "../main", "v1.2.4\nready=true", "--help"):
            with self.assertRaises(rc.Refusal):
                rc.prepare(rc.Repository(), version, self.source)
            with self.assertRaises(rc.Refusal):
                rc.promote(rc.Repository(), version, self.source)
        self.assertEqual(before, self.refs())
        self.assertFalse(Path("owned").exists())

    def test_dirty_callers_index_and_worktree_are_never_packaged_or_changed(self):
        Path("VERSION").write_text("local-edit\n")
        Path("scratch").write_text("never package this\n")
        rc.git("add", "VERSION", "scratch")
        index = rc.git("write-tree")
        sha = self.prepare()
        self.assertEqual(rc.git("write-tree"), index)
        self.assertEqual(Path("VERSION").read_text(), "local-edit\n")
        self.assertNotIn("scratch", rc.git("ls-tree", "--name-only", sha))

    def test_dev_advance_between_evaluation_and_preparation_keeps_original_snapshot(self):
        later = self.commit("feat: after evaluation (#11)", "later")
        rc.git("push", "origin", "dev")
        self.runs["ci.yml", self.source] = [self.workflow_run(self.source, "dev")]
        sha = self.prepare()
        self.assertEqual(rc.git("show", "-s", "--format=%P", sha), self.source)
        self.assertEqual(rc.Repository().branches["dev"], later)
        self.assertNotIn("later", rc.git("ls-tree", "--name-only", sha))

    def test_initial_branch_and_tag_push_is_atomic_and_retryable(self):
        hook = self.remote / "hooks/pre-receive"
        hook.write_text("#!/bin/sh\nexit 1\n")
        hook.chmod(0o700)
        before = self.refs()
        with self.assertRaises(rc.Refusal):
            rc.prepare(rc.Repository(), "v1.2.4", self.source)
        self.assertEqual(before, self.refs())
        old_local_tag_sha = rc.git("rev-parse", "v1.2.4-rc.1^{commit}")
        hook.unlink()
        # A different wall clock must not cause a conflicting local-only tag.
        with patch.dict(os.environ, {"GIT_AUTHOR_DATE": "2000-01-01T00:00:00Z",
                                     "GIT_COMMITTER_DATE": "2000-01-01T00:00:00Z"}):
            self.prepare()
        self.assertEqual(self.candidate_sha, old_local_tag_sha)

    def test_main_advance_after_preview_is_rejected_atomically(self):
        sha = self.prepare()
        snapshot = rc.Repository()
        original = rc.tag_object
        def race(tag, target, message):
            ref = original(tag, target, message)
            new_main = rc.git("commit-tree", f"{snapshot.branches['main']}^{{tree}}",
                              "-p", snapshot.branches["main"], input="concurrent main update\n")
            rc.git("push", "origin", f"{new_main}:refs/heads/main")
            return ref
        with patch.object(rc, "tag_object", side_effect=race):
            with self.assertRaises(rc.Refusal):
                rc.promote(snapshot, self.tag, sha)
        self.assertNotIn("v1.2.4", rc.Repository().tags)
        self.assertNotEqual(rc.Repository().branches["main"], sha)

    def test_merge_back_pr_is_idempotent_and_not_a_dev_push(self):
        sha = self.prepare()
        rc.promote(rc.Repository(), self.tag, sha)
        self.releases["v1.2.4"] = {"isDraft": False, "isPrerelease": False}
        before = self.refs()
        repo = rc.Repository()
        with patch.object(rc, "run", wraps=rc.run) as runner:
            rc.sync_pr(repo, "v1.2.4")
            self.assertFalse(any(call.args[:3] == ("gh", "pr", "create") for call in runner.call_args_list))
        github = self.github
        def without_pr(*args):
            return [] if args[:2] == ("pr", "list") else github(*args)
        with patch.object(rc, "gh", side_effect=without_pr), patch.object(rc, "run", return_value="https://example.invalid/new") as runner:
            rc.sync_pr(repo, "v1.2.4")
            create, merge = [call.args for call in runner.call_args_list]
            self.assertEqual(create[:7], ("gh", "pr", "create", "--base", "dev", "--head", "release/v1.2.4"))
            self.assertIn("NOT squash/rebase", create[-1])
            # dev's required checks make auto-merge wait for CI; the merge commit keeps ancestry.
            self.assertEqual(merge, ("gh", "pr", "merge", "https://example.invalid/new", "--merge", "--auto"))
        self.assertEqual(before, self.refs())

    def test_react_recuts_a_fixed_release_head_and_ignores_stale_red_or_pr_runs(self):
        old_sha = self.prepare()
        rc.git("checkout", "-qb", "release/v1.2.4", old_sha)
        fixed = self.commit("fix: release blocker", "fix")
        rc.git("push", "origin", "release/v1.2.4")
        before = self.refs()
        with self.gh_writes() as calls:
            self.react("CI", "release/v1.2.4", fixed, conclusion="failure")  # the watcher's job
            self.react("CI", "release/v1.2.4", old_sha)  # a stale head
            self.react("CI", "release/v1.2.4", fixed, event="pull_request")
            self.assertEqual(before, self.refs())
            self.react("CI", "release/v1.2.4", fixed)
            self.assertEqual(calls, [])
        repo = rc.Repository()
        self.assertEqual(repo.tags["v1.2.4-rc.2"], fixed)
        self.assertEqual(repo.tags[self.tag], old_sha)
        self.assertEqual(repo.branches["dev"], self.source)

    def test_react_requests_promotion_once_when_every_check_is_green(self):
        sha = self.prepare()
        dispatch = ("gh", "workflow", "run", "promote-release.yml", "--ref", "main",
                    "-f", f"rc_tag={self.tag}", "-f", "confirm_tested=true")
        main_before = rc.Repository().branches["main"]
        with self.gh_writes() as calls:
            # Branch CI finished first; the installers are still building.
            self.runs["release.yml", sha] = [self.workflow_run(sha, self.tag, None, "in_progress")]
            self.react("CI", "release/v1.2.4", sha)
            self.assertEqual(calls, [])
            self.runs.pop(("release.yml", sha))
            self.react("Release", self.tag, sha)
            self.assertEqual(calls, [dispatch])
            # A promotion already awaiting approval is not requested twice.
            self.promote_runs = [{"status": "waiting", "displayTitle": f"Promote {self.tag} to stable"}]
            self.react("Release", self.tag, sha)
            self.react("CI", "release/v1.2.4", sha)
            self.assertEqual(calls, [dispatch])
            # An unpublished candidate is an inconsistency, not a request.
            self.promote_runs = []
            self.releases[self.tag] = {"isDraft": True, "isPrerelease": True}
            with self.assertRaises(rc.Refusal):
                self.react("Release", self.tag, sha)
            self.assertEqual(calls, [dispatch])
        self.assertEqual(rc.Repository().branches["main"], main_before)

    def test_react_merges_a_sync_pr_only_for_the_exact_green_dev_commit(self):
        with self.gh_writes() as calls:
            self.react("CI", "dev", self.source)  # no active release: nothing to land
            self.assertEqual(calls, [])
        self.prepare()
        dev = self.commit("fix: release blocker (#11)", "fix")
        rc.git("push", "-q", "origin", "dev")
        self.prs = [{"number": 7, "url": "https://example.invalid/sync",
                     "headRefName": "release-sync/v1.2.4-abc1234", "headRefOid": dev},
                    {"number": 8, "url": "https://example.invalid/feature",
                     "headRefName": "feature/not-a-sync", "headRefOid": dev}]
        with self.gh_writes() as calls:
            self.react("CI", "dev", self.source)  # an older green dev commit
            self.assertEqual(calls, [])
            with self.assertRaises(rc.Refusal):
                self.react("CI", "dev", "f" * 40)  # a commit nobody knows
            self.react("CI", "dev", dev)
            self.assertEqual(calls, [("gh", "pr", "merge", "7", "--merge")])
            # The run the daily gate starts on dev stands in for a push run, there and nowhere else.
            calls.clear()
            self.react("CI", "release/v1.2.4", dev, event="workflow_dispatch")
            self.react("Release", "dev", dev, event="workflow_dispatch")
            self.react("CI", "dev", dev, event="schedule")
            self.assertEqual(calls, [])
            self.react("CI", "dev", dev, event="workflow_dispatch")
            self.assertEqual(calls, [("gh", "pr", "merge", "7", "--merge")])

    def test_react_leaves_stable_builds_to_the_merge_back_and_respects_the_hold(self):
        sha = self.prepare()
        with self.gh_writes() as calls:
            self.react("Release", "v1.2.4", sha)
            with patch.dict(os.environ, {"AUTO_RELEASE_HOLD": "1"}):
                with self.assertRaises(rc.NotReady):
                    self.react("Release", self.tag, sha)
            self.assertEqual(calls, [])

    def test_react_lands_the_stable_merge_back_after_its_own_ci_run(self):
        sha = self.ship()
        self.prs = [{"number": 9, "url": "https://example.invalid/merge-back",
                     "headRefName": "release/v1.2.4", "headRefOid": sha}]
        before = self.refs()
        with self.gh_writes() as calls:
            self.react("CI", "release/v1.2.4", sha, event="pull_request", conclusion="failure")
            self.react("CI", "release/v1.2.4", sha)  # the branch's own push run: already stable
            self.react("CI", "feature/unrelated", sha, event="pull_request")
            self.react("CI", "release/v1.2.4", "f" * 40, event="pull_request")  # not the branch head
            self.assertEqual(calls, [])
            self.react("CI", "release/v1.2.4", sha, event="pull_request")
            self.assertEqual(calls, [("gh", "pr", "merge", "9", "--merge")])
        self.assertEqual(before, self.refs())
        # A check outside the CI run still pending: GitHub refuses the merge, so auto-merge finishes it.
        direct = ("gh", "pr", "merge", "9", "--merge")
        with self.gh_writes(refuse=[direct]) as calls:
            self.react("CI", "release/v1.2.4", sha, event="pull_request")
            self.assertEqual(calls, [direct, direct + ("--auto",)])
        rc.git("merge", "-q", "--no-ff", "-m", "Merge pull request #9 from owner/release/v1.2.4", sha)
        rc.git("push", "-q", "origin", "dev")
        with self.gh_writes() as calls:
            self.react("CI", "release/v1.2.4", sha, event="pull_request")  # landed: nothing left to do
            self.assertEqual(calls, [])
        rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs()["ready"], "false")  # the merge-back is not a landed PR

    def test_a_squashed_merge_back_is_repaired_with_a_zero_diff_merge_commit_pr(self):
        sha = self.ship()
        self.prs = []
        squashed = self.squash_merge_back(sha)
        before = self.refs()
        rc.evaluate(rc.Repository())
        self.assertEqual((self.outputs()["ready"], self.outputs()["repair"]), ("false", "v1.2.4"))
        self.assertEqual(before, self.refs())
        with self.gh_writes() as calls:
            rc.repair(rc.Repository(), "v1.2.4")
        repo = rc.Repository()
        fix = repo.branches["release-merge-back/v1.2.4"]
        self.assertEqual(rc.git("show", "-s", "--format=%P", fix).split(), [squashed, sha])
        self.assertEqual(rc.git("diff", "--name-only", squashed, fix), "")
        self.assertEqual(repo.branches["dev"], squashed)
        self.assertEqual(calls[0][:7], ("gh", "pr", "create", "--base", "dev", "--head", "release-merge-back/v1.2.4"))
        self.assertIn("NOT squash/rebase", calls[0][-1])
        self.assertEqual(calls[1][-2:], ("--merge", "--auto"))
        self.assertEqual(len(calls), 2)
        # Opening it again changes nothing, and the gate holds quietly while the PR's CI runs.
        self.prs = [{"number": 3, "url": "https://example.invalid/repair",
                     "headRefName": "release-merge-back/v1.2.4", "headRefOid": fix}]
        before = self.refs()
        with self.gh_writes() as calls:
            rc.repair(rc.Repository(), "v1.2.4")
            self.assertEqual(calls, [])
            self.clear_outputs()
            rc.evaluate(rc.Repository())
            self.assertEqual(self.outputs(), {"ready": "false"})
            self.assertIn("react lands it with a merge commit", self.status()["next"])
            # Once that run is green react lands it; a green PR still open the next day is a person's.
            self.runs["ci.yml", fix] = [self.workflow_run(fix, "release-merge-back/v1.2.4", event="pull_request")]
            with self.assertRaisesRegex(rc.Stuck, "has not landed"):
                rc.evaluate(rc.Repository())
            self.react("CI", "release-merge-back/v1.2.4", fix, event="pull_request")
            self.assertEqual(calls, [("gh", "pr", "merge", "3", "--merge")])
        self.assertEqual(before, self.refs())
        rc.git("merge", "-q", "--no-ff", "-m", "Merge pull request #3 from owner/release-merge-back/v1.2.4", fix)
        rc.git("push", "-q", "origin", "dev")
        self.prs = []
        # Only the squash commit is a landed PR; neither the repair merge nor its PR merge counts.
        for minimum, ready in (("1", "true"), ("2", "false")):
            with patch.dict(os.environ, {"RELEASE_MIN_PRS": minimum}):
                self.clear_outputs()
                rc.evaluate(rc.Repository())
                self.assertEqual(self.outputs()["ready"], ready)
                if ready == "true":
                    self.assertEqual(self.outputs()["version"], "v1.2.5")

    def test_the_gate_goes_red_only_when_a_person_must_act(self):
        old = self.prepare()
        rc.git("checkout", "-qb", "release/v1.2.4", old)
        fixed = self.commit("fix: release blocker", "fix")
        rc.git("push", "-q", "origin", "release/v1.2.4")
        rc.prepare(rc.Repository(), "v1.2.4", fixed)
        self.releases["v1.2.4-rc.2"] = {"isDraft": False, "isPrerelease": True}
        rc.promote(rc.Repository(), "v1.2.4-rc.2", fixed)
        self.releases["v1.2.4"] = {"isDraft": False, "isPrerelease": False}
        rc.git("checkout", "-q", "dev")
        self.prs = []
        before = self.refs()
        # The stabilization fix never reached dev: nothing zero-diff can repair that.
        self.clear_outputs()
        with self.assertRaisesRegex(rc.Stuck, "missing part of it"):
            rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs(), {"ready": "false"})
        with self.assertRaisesRegex(rc.Refusal, "by hand"):
            rc.repair(rc.Repository(), "v1.2.4")
        self.assertEqual(before, self.refs())
        # A merge-back PR whose CI failed is ci-triage's; one still running is nobody's yet.
        self.prs = [{"number": 9, "url": "https://example.invalid/merge-back",
                     "headRefName": "release/v1.2.4", "headRefOid": fixed}]
        rc.evaluate(rc.Repository())
        self.runs["ci.yml", fixed] = [self.workflow_run(fixed, "release/v1.2.4", "failure", event="pull_request")]
        with self.assertRaisesRegex(rc.Stuck, "red CI"):
            rc.evaluate(rc.Repository())
        self.runs.pop(("ci.yml", fixed))
        # Squashed, the content is on dev and the gate repairs it instead of asking.
        self.prs = []
        self.squash_merge_back(fixed)
        rc.evaluate(rc.Repository())
        self.assertEqual(self.outputs()["repair"], "v1.2.4")

    def test_red_dev_ci_fails_the_gate_but_pending_ci_holds_quietly(self):
        self.runs["ci.yml", self.source] = [self.workflow_run(self.source, "dev", None, "in_progress")]
        with self.assertRaises(rc.NotReady) as held:
            rc.evaluate(rc.Repository())
        self.assertNotIsInstance(held.exception, rc.Stuck)
        self.runs["ci.yml", self.source] = [self.workflow_run(self.source, "dev", "failure")]
        with self.assertRaisesRegex(rc.Stuck, "run ci-triage"):
            rc.evaluate(rc.Repository())
        # Below the minimum the count holds first, quietly: there is nothing to cut yet.
        with patch.dict(os.environ, {"RELEASE_MIN_PRS": "11"}):
            rc.evaluate(rc.Repository())
            self.assertEqual(self.outputs()["ready"], "false")

    def test_status_counts_the_gate_before_a_cut_without_touching_refs(self):
        before = self.refs()
        report = self.status()
        self.assertIsNone(report["release"])
        self.assertEqual((report["latest_stable"], report["next_version"]), ("v1.2.3", "v1.2.4"))
        self.assertEqual((report["dev"]["unreleased_prs"], report["dev"]["minimum_prs"]), (10, 10))
        self.assertEqual(report["dev"]["ci"]["conclusion"], "success")
        self.assertTrue(report["dev"]["merged_back"])
        self.assertIsNone(report["merge_back_pr"])
        self.assertIn("gate cuts v1.2.4 from dev", report["next"])
        with patch.dict(os.environ, {"RELEASE_MIN_PRS": "11"}):
            self.assertIn("10/11 PRs toward v1.2.4", self.status()["next"])
        self.runs["ci.yml", self.source] = [self.workflow_run(self.source, "dev", None, "in_progress")]
        self.assertIn("dev CI is in_progress", self.status()["next"])
        # A red dev head outranks the count: it is what someone must act on.
        self.runs["ci.yml", self.source] = [self.workflow_run(self.source, "dev", "failure")]
        with patch.dict(os.environ, {"RELEASE_MIN_PRS": "11"}):
            report = self.status()
        self.assertTrue(report["next"].startswith("dev CI failed"))
        self.assertIn("run ci-triage. 10/11 PRs", report["next"])
        self.assertEqual(before, self.refs())

    def test_status_follows_a_candidate_to_promotion(self):
        sha = self.prepare()
        report = self.status()
        release = report["release"]
        self.assertEqual((release["version"], release["branch"], release["sha"]), ("v1.2.4", "release/v1.2.4", sha))
        self.assertEqual((release["candidates"], release["latest_candidate"], release["candidate_at_head"]),
                         ([self.tag], self.tag, True))
        self.assertEqual((release["prerelease"], release["release_workflow"]["conclusion"]), ("published", "success"))
        self.assertEqual(release["promotion"], {"state": "ready"})
        self.assertIn(f"release.sh promote {self.tag}", report["next"])
        self.promote_runs = [{"status": "waiting", "displayTitle": f"Promote {self.tag} to stable",
                              "url": "https://example.invalid/promote"}]
        report = self.status()
        self.assertEqual(report["release"]["promotion"]["state"], "awaiting_approval")
        self.assertIn("https://example.invalid/promote", report["next"])
        self.promote_runs = []
        self.runs["release.yml", sha] = [self.workflow_run(sha, self.tag, None, "in_progress")]
        report = self.status()
        self.assertEqual(report["release"]["promotion"]["state"], "blocked")
        self.assertIn("release.yml is not green", report["next"])
        self.runs.pop(("release.yml", sha))
        self.releases[self.tag] = {"isDraft": True, "isPrerelease": True}
        report = self.status()
        self.assertEqual(report["release"]["prerelease"], "draft")
        self.assertIn("published GitHub prerelease", report["next"])
        # A fix lands on the branch: its head is untagged until CI is green and react tags rc.2.
        rc.git("checkout", "-qb", "release/v1.2.4", sha)
        fixed = self.commit("fix: release blocker", "fix")
        rc.git("push", "-q", "origin", "release/v1.2.4")
        report = self.status()
        self.assertFalse(report["release"]["candidate_at_head"])
        self.assertIn("release.sh candidate v1.2.4", report["next"])
        self.runs["ci.yml", fixed] = [self.workflow_run(fixed, "release/v1.2.4", None, "in_progress")]
        self.assertIn("its CI is in_progress", self.status()["next"])
        self.runs["ci.yml", fixed] = [self.workflow_run(fixed, "release/v1.2.4", "failure")]
        self.assertIn("its CI failed (https://example.invalid/run); run ci-triage", self.status()["next"])

    def test_status_reports_the_merge_back_and_the_hold(self):
        sha = self.prepare()
        rc.promote(rc.Repository(), self.tag, sha)
        self.releases["v1.2.4"] = {"isDraft": False, "isPrerelease": False}
        report = self.status()
        self.assertIsNone(report["release"])
        self.assertEqual(report["latest_stable"], "v1.2.4")
        self.assertFalse(report["dev"]["merged_back"])
        self.assertEqual(report["merge_back_pr"], "https://example.invalid/merge-back")
        self.assertIn("react lands it with a merge commit", report["next"])
        self.prs = []
        report = self.status()
        self.assertIsNone(report["merge_back_pr"])
        self.assertIn("merge commit (no PR is open); the daily gate repairs", report["next"])
        self.prs = [{"number": 1, "url": "https://example.invalid/merge-back",
                     "headRefName": "release/v1.2.4", "headRefOid": sha}]
        self.variables = [{"name": "AUTO_RELEASE_HOLD", "value": "1"}]
        report = self.status()
        self.assertTrue(report["hold"])
        self.assertTrue(report["next"].startswith("HOLD is set"))
        # A personal token without Actions scope cannot read the variable: unknown, not false.
        self.variables = None
        report = self.status()
        self.assertIsNone(report["hold"])
        self.assertTrue(report["next"].startswith("Hold unknown"))
        self.assertIn("merge commit", report["next"])

    def test_status_reports_inconsistencies_instead_of_refusing(self):
        self.prepare()
        rc.git("push", "-q", "origin", f"{self.source}:refs/heads/release/v1.2.5")
        report = self.status()
        self.assertIsNone(report["release"])
        self.assertIn("Multiple active candidates", report["problem"])
        self.assertIn("Inspect by hand", report["next"])

    def test_fetch_failure_never_uses_stale_remote_tracking_refs(self):
        repo = rc.Repository()
        self.assertIn("dev", repo.branches)
        rc.git("remote", "set-url", "origin", str(self.root / "missing.git"))
        with self.assertRaisesRegex(rc.Refusal, "fetch"):
            rc.Repository()


class EntryPointTests(unittest.TestCase):
    def test_git_fixture_never_configures_the_callers_git(self):
        with tempfile.TemporaryDirectory() as temp:
            config = Path(temp) / "personal.gitconfig"
            config.write_text("[user]\n\tname = Original\n")
            with patch.dict(os.environ, {"GIT_CONFIG": str(config)}):
                fixture = GitFixture()
                try:
                    fixture.setUp()
                    self.assertEqual(rc.git("config", "--local", "user.name"), "Test")
                finally:
                    fixture.doCleanups()
            self.assertEqual(config.read_text(), "[user]\n\tname = Original\n")

    def test_evaluate_goes_red_only_for_a_hold_a_person_must_clear(self):
        for error, code, verdict in ((rc.NotReady("CI is not green"), 0, "HOLD"),
                                     (rc.Stuck("merge it by hand"), 1, "HOLD"),
                                     (rc.Refusal("inconsistent refs"), 1, "REFUSED")):
            with patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": "", "GITHUB_OUTPUT": ""}), \
                    patch.object(rc, "Repository"), patch.object(rc, "evaluate", side_effect=error), \
                    patch.object(sys, "argv", ["release-candidate.py", "evaluate"]), \
                    contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(rc.main(), code, error)
            self.assertIn(f"{verdict} — {error}", out.getvalue())

    def test_the_wait_goes_red_only_for_dev_itself(self):
        for error, code, said in ((rc.Stuck("dev CI failed for dev@abc1234"), 1, "HOLD — dev CI failed"),
                                  (rc.NotReady("AUTO_RELEASE_HOLD is set"), 0, "Not waiting for CI — AUTO_RELEASE_HOLD"),
                                  (rc.Refusal("gh api failed"), 0, "Not waiting for CI — gh api failed"),
                                  (KeyError("workflow_runs"), 0, "Not waiting for CI — 'workflow_runs'")):
            with patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": "", "GITHUB_OUTPUT": ""}), \
                    patch.object(rc, "Repository"), patch.object(rc, "await_ci", side_effect=error), \
                    patch.object(sys, "argv", ["release-candidate.py", "await-ci"]), \
                    contextlib.redirect_stdout(io.StringIO()) as out:
                self.assertEqual(rc.main(), code, error)
            self.assertIn(said, out.getvalue())

    def test_confirmation_and_dispatch_are_exact_without_local_git_mutation(self):
        with tempfile.TemporaryDirectory(prefix="ori-rc-cli-") as temp:
            root = Path(temp)
            log = root / "calls"
            gh = root / "gh"
            gh.write_text('#!/bin/sh\nprintf "%s\\n" "$@" >> "$CALL_LOG"\n')
            gh.chmod(0o700)
            # No inherited shell startup files, exported functions, credentials
            # or real gh/Python fallback, even if a mock goes missing.
            (root / "python3").symlink_to(gh)
            (root / "dirname").symlink_to("/usr/bin/dirname")
            startup = root / "bash-env"
            startup.write_text("exit 99\n")

            @patch.dict(os.environ, {"BASH_ENV": str(startup)})
            def call(*args, script="release.sh"):
                return subprocess.run(["/bin/bash", str(ROOT / "scripts" / script), *args], stdin=subprocess.DEVNULL,
                                      capture_output=True, text=True,
                                      env={"PATH": str(root), "HOME": str(root), "CALL_LOG": str(log)})
            for args in (("promote", "v1.2.4-rc.1"), ("v1.2.4", "--yes"),
                         ("promote", "v1.2.4", "--yes"), ("candidate", "--skip-checks", "--yes"),
                         ("promote", "v1.2.4-rc.1;touch owned", "--yes")):
                self.assertNotEqual(call(*args).returncode, 0, args)
                self.assertFalse(log.exists())
            self.assertEqual(call("candidate", "--yes").returncode, 0)
            self.assertEqual(log.read_text().splitlines(), ["workflow", "run", "auto-release.yml", "--ref", "main",
                                                           "-f", "force=false", "-f", "candidate="])
            log.unlink()
            result = call("v1.2.4-rc.2", "--yes", script="create-release.sh")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(log.read_text().splitlines(), ["workflow", "run", "promote-release.yml", "--ref", "main",
                                                           "-f", "rc_tag=v1.2.4-rc.2", "-f", "confirm_tested=true"])
            log.unlink()
            # status needs no confirmation and never dispatches; extra arguments are refused.
            for args in (("status", "--yes"), ("status", "v1.2.4"), ("status", "--force")):
                self.assertNotEqual(call(*args).returncode, 0, args)
                self.assertFalse(log.exists())
            result = call("status")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(log.read_text().splitlines(), [str(ROOT / "scripts/release-candidate.py"), "status"])

    def test_workflow_contracts(self):
        auto = (ROOT / ".github/workflows/auto-release.yml").read_text()
        promote = (ROOT / ".github/workflows/promote-release.yml").read_text()
        release = (ROOT / ".github/workflows/release.yml").read_text()
        smoke = (ROOT / ".github/workflows/smoke-tests.yml").read_text()
        self.assertNotIn("HEAD:main", auto)
        self.assertNotIn("environment: release", auto)
        self.assertNotIn("schedule:", promote)
        self.assertIn("inputs.confirm_tested", promote)
        self.assertIn("environment: release", promote)
        self.assertIn('promote --rc "$RC_TAG" --sha "$SHA"', promote)
        self.assertIn("workflow_run:", auto)
        self.assertIn('react --workflow "$WORKFLOW"', auto)
        self.assertNotIn("workflow_run:", promote)
        # The lifecycle lock is per job: a skipped react job must not cancel a queued evaluation.
        self.assertNotIn("\nconcurrency:\n  group: release-lifecycle", auto)
        self.assertEqual(auto.count("group: release-lifecycle"), 4)
        # A squashed merge-back is repaired by a job holding the PAT: its PR needs a CI run and arms auto-merge.
        repair_job = auto.split("\n  repair:", 1)[1].split("\n  react:", 1)[0]
        self.assertIn("GH_TOKEN: ${{ secrets.RELEASE_PAT }}", repair_job)
        self.assertIn('repair --version "$VERSION"', repair_job)
        self.assertIn("needs.evaluate.outputs.repair != ''", repair_job)
        self.assertIn("group: release-lifecycle", repair_job)
        self.assertIn("repair: ${{ steps.gate.outputs.repair }}", auto)
        # The merge-back PR's own CI run is the one pull_request run that authorizes a step, and only from this repo.
        react_job = auto.split("\n  react:", 1)[1]
        self.assertIn("github.event.workflow_run.event == 'pull_request'", react_job)
        self.assertIn("head_repository.full_name == github.repository", react_job)
        for prefix in ("release/", "release-merge-back/"):
            self.assertIn(f"startsWith(github.event.workflow_run.head_branch, '{prefix}')", react_job)
        # The run the wait starts on dev counts like a push run there, and nowhere else.
        self.assertIn("|| (github.event.workflow_run.event == 'workflow_dispatch'\n"
                      "              && github.event.workflow_run.name == 'CI'\n"
                      "              && github.event.workflow_run.head_branch == 'dev')", react_job)
        self.assertEqual(react_job.count("workflow_dispatch"), 1)
        # The CI wait must not hold that lock, or it queues react and promotion behind it.
        wait_job = auto.split("  await-ci:", 1)[1].split("\n  evaluate:", 1)[0]
        self.assertNotIn("concurrency:", wait_job)
        self.assertIn("await-ci --candidate", wait_job)
        self.assertIn("needs: await-ci", auto)
        # It starts and reruns CI on dev with the run's own token, which can do that
        # and cannot push; a full run and one more round of its Mac jobs fit its time.
        self.assertIn("permissions:\n      contents: read\n      actions: write\n", wait_job)
        self.assertIn("GH_TOKEN: ${{ github.token }}", wait_job)
        self.assertNotIn("RELEASE_PAT", wait_job)
        self.assertIn("timeout-minutes: 120\n", wait_job)
        # A red wait must not stop the gate, which reads CI itself.
        evaluate_job = auto.split("\n  evaluate:", 1)[1].split("\n  candidate:", 1)[0]
        self.assertIn("if: ${{ !cancelled() && ", evaluate_job)
        ci = (ROOT / ".github/workflows/ci.yml").read_text()
        self.assertIn("\n  workflow_dispatch:\n\n", ci.split("\njobs:", 1)[0])
        self.assertIn("needs: [verify, smoke]", release)
        self.assertIn('gh release create "$TAG" --verify-tag --draft', release)
        self.assertIn('--notes-start-tag "$PREVIOUS_TAG"', release)
        self.assertIn('gh release upload "$TAG" "$dmg" checksums.txt', release)
        config = (ROOT / ".goreleaser.yaml").read_text()
        # The server, the menu bar app, and the calendar and contacts helpers.
        self.assertEqual(config.count('goos: [darwin]'), 4)
        self.assertEqual(config.count('goarch: [arm64]'), 4)
        for retired in ('amd64', 'linux', 'windows', 'nfpms:'):
            self.assertNotIn(retired, config)
        self.assertNotIn('build-msi', release)
        self.assertNotIn('goreleaser release', release)
        self.assertNotIn("softprops/action-gh-release", release)
        self.assertNotIn("continue-on-error", smoke)
        self.assertNotIn("--snapshot", smoke)
        self.assertIn("gh release download", smoke)
        # Draft releases are invisible to read-only tokens. Only the fetch job may
        # hold contents: write; the jobs that run the installers stay read-only.
        self.assertIn("permissions:\n      contents: write", release.split("  smoke:", 1)[1].split("\n  publish:", 1)[0])
        grant = "permissions:\n      contents: write"
        self.assertEqual(smoke.count(grant), 1)
        self.assertEqual(smoke.count("gh release download"), 1)
        fetch, platforms = smoke.split("\n  test-macos:", 1)
        self.assertIn(grant, fetch)
        self.assertNotIn("github.token", platforms)
        self.assertEqual(platforms.count("actions/download-artifact"), 1)
        self.assertNotIn('amd64', smoke)
        self.assertIn('runs-on: macos-15\n', smoke)
        self.assertIn('OriAgent-${RELEASE_TAG#v}-arm64.dmg', smoke)
        self.assertIn("head_branch", (ROOT / "scripts/release-candidate.py").read_text())

    def test_macos_signing_workflow_contracts(self):
        workflows = ROOT / ".github/workflows"
        release = (workflows / "release.yml").read_text()
        check = (workflows / "macos-build-check.yml").read_text()
        smoke = (workflows / "smoke-tests.yml").read_text()
        # The stored certificate is read only by the tag-triggered release, in its
        # Mac job, whose environment only release tags may use. No other workflow
        # names it in any spelling, and none passes every secret along.
        signing_secret = re.compile(r"secrets\s*(\.\s*|\[\s*['\"])MACOS_SIGNING")
        every_secret = re.compile(r"toJSON\(\s*secrets\s*\)|secrets:\s*inherit")
        for path in (*workflows.glob("*.yml"), *workflows.glob("*.yaml")):
            text = path.read_text()
            self.assertIsNone(every_secret.search(text), path.name)
            if path.name != "release.yml":
                self.assertIsNone(signing_secret.search(text), path.name)
        triggers = release.split("\njobs:", 1)[0]
        self.assertIn("on:\n  push:\n    tags:\n", triggers)
        self.assertNotIn("pull_request", triggers)
        self.assertNotIn("workflow_dispatch", triggers)
        dmg_job = release.split("\n  build-dmg:", 1)[1].split("\n  smoke:", 1)[0]
        self.assertIn("\n    environment: macos-signing\n", dmg_job)
        self.assertGreater(len(signing_secret.findall(dmg_job)), 0)
        self.assertEqual(len(signing_secret.findall(release)), len(signing_secret.findall(dmg_job)))
        self.assertIn("^[0-9A-Fa-f]{40}$", dmg_job)
        # The certificate reaches the step only when signing is switched on.
        for secret in ("MACOS_SIGNING_P12_BASE64", "MACOS_SIGNING_P12_PASSWORD"):
            self.assertIn(f"vars.MACOS_SIGNING_IDENTITY != '' && secrets.{secret} || ''", dmg_job)
        # A failed DMG fails the job; nothing turns it into a warning. The upload
        # comes after the build, cleanup, exact filename and checksum checks.
        self.assertNotIn("|| echo", dmg_job)
        self.assertNotIn("continue-on-error", dmg_job)
        order = [dmg_job.index(s) for s in ("./build/macos/create-dmgs.sh", "signing.sh cleanup",
                                            'test -s "$dmg"', 'shasum -a 256', 'gh release upload')]
        self.assertEqual(order, sorted(order))
        cleanup = dmg_job.split("- name: Remove the signing certificate", 1)[1].split("- name:", 1)[0]
        self.assertIn("if: always()", cleanup)
        upload = dmg_job.split('- name: Checksum and upload', 1)[1]
        self.assertNotIn('if:', upload)
        # The pull-request build check signs the DMG with a throwaway certificate
        # through the same entry point, and never sees a stored value.
        self.assertNotIn("secrets.", check)
        self.assertIn("build/macos/**", check)
        for needle in ("make test-macos-signing", "make-signing-certificate.sh", "./build/macos/create-dmgs.sh"):
            self.assertIn(needle, check)
        cleanup = check.split("- name: Remove the signing certificate", 1)[1].split("- name:", 1)[0]
        self.assertIn("if: always()", cleanup)
        # The DMGs users download are checked against the same certificate.
        self.assertIn('bash scripts/smoke-macos-dmg.sh', smoke)
        probe = (ROOT / 'scripts/smoke-macos-dmg.sh').read_text()
        self.assertIn('signing.sh check "$app" "$SIGNING_IDENTITY"', probe)
        self.assertIn("SIGNING_IDENTITY: ${{ vars.MACOS_SIGNING_IDENTITY }}", smoke)
        # The DMG script no longer hides a failed codesign.
        dmg_script = (ROOT / "build/macos/create-dmg.sh").read_text()
        self.assertNotIn("continuing anyway", dmg_script)
        self.assertIn('signing.sh" sign', dmg_script)
        self.assertIn('signing.sh" check', dmg_script)


if __name__ == "__main__":
    unittest.main()
