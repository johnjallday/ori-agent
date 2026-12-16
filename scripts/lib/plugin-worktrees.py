"""Plan, prepare, scope, list and remove the plugin worktrees a feature's plan names.

The header parser, the paths, the identity check and the pairing check are the
grant's (feature-claude-profile.py); this adds only the Git steps around them. Each
action prints one "<state>\\t<plugin id>\\t<worktree path>\\t<note>" line per
named plugin and exits 0 or 1, never 2: the companion reads 2 as an adapter
that does not know the action. The contract is in docs/devtools.md.
"""
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

# wt start runs this from the shared dev checkout: leave no bytecode there.
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location(
    "feature_claude_profile", Path(__file__).with_name("feature-claude-profile.py"))
grant = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(grant)

READABLE = False


def run(*args, env=None):
    """Run without a terminal; return (ok, stdout, the first error line)."""
    result = subprocess.run([str(arg) for arg in args], capture_output=True, text=True,
                            stdin=subprocess.DEVNULL, env=env)
    errors = [line.strip() for line in result.stderr.splitlines() if line.strip()]
    # Git ends a failed fetch with advice; its first fatal/error line says why.
    first = next((line for line in errors if line.startswith(("fatal:", "error:"))),
                 errors[0] if errors else f"exit {result.returncode}")
    return result.returncode == 0, result.stdout.strip(), first.removeprefix("fatal: ").removeprefix("error: ")


def git(root, *args, env=None):
    return run("git", "-C", root, *args, env=env)


def emit(state, name, tree, note):
    if READABLE:
        print(f"Plugin {name} {state}: {tree} ({note})", flush=True)
    else:
        print(f"{state}\t{name}\t{tree}\t{note}", flush=True)


def branch_ref(feature):
    return "refs/heads/feature/" + feature


def verified(root, feature):
    try:
        return grant.prepared(root, feature)
    except (OSError, subprocess.CalledProcessError):
        return False


def checkout_problem(root):
    """Why the plugin's main checkout cannot be used, or None."""
    if not root.exists() and not root.is_symlink():
        return f"no plugin checkout at {root}"
    if root.resolve() != root:
        return f"the plugin checkout {root} is a symlink or inside one"
    if not (root / ".git").is_dir() or (root / ".git").is_symlink():
        return f"{root} is not a plugin's main Git checkout"
    ok, origin, _ = git(root, "remote", "get-url", "origin")
    if not ok:
        return f"{root} has no origin remote"
    if origin not in grant.expected_origins(root):
        return f"the origin of {root} is {origin}, not github.com/johnjallday/{root.name}"
    return None


def occupant(tree):
    """What is at the worktree path instead of this feature's verified worktree."""
    if tree.is_symlink():
        return f"a symlink is at {tree}"
    if tree.resolve() != tree:
        return f"{tree.parent} is a symlink or inside one"
    if (tree / ".git").is_file():
        ok, branch, _ = git(tree, "symbolic-ref", "--quiet", "--short", "HEAD")
        held = f"on {branch}" if ok else "with a detached HEAD"
        return f"a worktree {held} that is not this feature's verified worktree is at {tree}"
    if (tree / ".git").exists():
        return f"a separate Git checkout is at {tree}"
    return f"something that is not a worktree is at {tree}"


def pairing(ori_root, feature, root, tree):
    """The grant's pairing check for a verified worktree, failing closed."""
    try:
        return grant.pairing_problem(ori_root, feature, root, tree)
    except (OSError, subprocess.CalledProcessError):
        return "blocked", "the grants of the Ori checkouts could not be read"


def conflict(ori_root, feature, root, tree):
    try:
        return grant.grant_conflict(ori_root, feature, root, tree)
    except (OSError, subprocess.CalledProcessError):
        return "the grants of the Ori checkouts could not be read"


def assess(name, feature, ori_root):
    """(state, note, root, tree) for one named plugin, changing nothing. The
    state is create, ready, in-use (verified, but another process works in it
    or that cannot be told) or blocked."""
    root = grant.plugin_root(name)
    tree = grant.plugin_tree(root, feature)
    problem = checkout_problem(root)
    if problem:
        return "blocked", problem, root, tree
    if verified(root, feature):
        problem = pairing(ori_root, feature, root, tree)
        if problem:
            return (*problem, root, tree)
        return "ready", f"already there on feature/{feature}; kept as it is", root, tree
    if tree.exists() or tree.is_symlink() or tree.resolve() != tree:
        return "blocked", occupant(tree), root, tree
    if tree.parent.exists() and not tree.parent.is_dir():
        return "blocked", f"{tree.parent} is not a folder", root, tree
    if git(root, "show-ref", "--verify", "--quiet", branch_ref(feature))[0]:
        return ("blocked", f"branch feature/{feature} already exists in {root.name}, "
                "with no worktree at the path", root, tree)
    problem = conflict(ori_root, feature, root, tree)
    if problem:
        return "blocked", problem, root, tree
    return ("create", f"new branch feature/{feature} from origin/main, fetched when it is created",
            root, tree)


def start_state(state):
    """A start never pairs a worktree another process may be writing in."""
    return "blocked" if state == "in-use" else state


def plan(plan_root, feature):
    for name in grant.header_names(plan_root, feature):
        state, note, _, tree = assess(name, feature, plan_root)
        emit(start_state(state), name, tree, note)
    return 0


SCOPE_STATES = {"ready": "verified", "create": "create", "in-use": "in-use", "blocked": "blocked"}


def scope(plan_root, feature):
    """The one list a builder's preview, launch and resume read, whatever the
    builder: verified paths may be granted (Claude), passed as --add-dir (Codex)
    or named in instructions (Pi); nothing else may."""
    for name in grant.header_names(plan_root, feature):
        state, note, _, tree = assess(name, feature, plan_root)
        if state == "ready":
            note = f"registered on feature/{feature} at its canonical path; no other grant or process"
        emit(SCOPE_STATES[state], name, tree, note)
    return 0


def drop_left_branch(root, feature, commit):
    """Delete the branch a failed `worktree add -b` left, if it is still that one."""
    ok, current, _ = git(root, "rev-parse", "--verify", "--quiet", branch_ref(feature))
    if not ok or current != commit:
        return
    ok, worktrees, _ = git(root, "worktree", "list", "--porcelain")
    if ok and "branch " + branch_ref(feature) not in worktrees.splitlines():
        git(root, "update-ref", "-d", branch_ref(feature), commit)


def prepare(plan_root, feature):
    checked = []
    for name in grant.header_names(plan_root, feature):
        state, note, root, tree = assess(name, feature, plan_root)
        checked.append((name, start_state(state), note, root, tree))

    def stop(blocked):
        # Nothing has been created: show what blocks the start and what is ready.
        for name, state, note, _, tree in checked:
            if name in blocked:
                emit("blocked", name, tree, blocked[name])
            elif state == "ready":
                emit(state, name, tree, note)
        return 1

    blocked = {name: note for name, state, note, _, _ in checked if state == "blocked"}
    if blocked:
        return stop(blocked)

    bases = {}
    quiet = dict(os.environ, GIT_TERMINAL_PROMPT="0")
    for name, state, _, root, _ in checked:
        if state != "create":
            continue
        fetched, _, error = git(root, "fetch", "--quiet", "origin", "main", env=quiet)
        ok, commit, _ = git(root, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/main^{commit}")
        if not ok:
            blocked[name] = f"could not fetch origin/main ({error}), and none was fetched before"
            continue
        bases[name] = (commit, None if fetched else error)
    if blocked:
        return stop(blocked)

    status = 0
    for name, state, note, root, tree in checked:
        if state == "ready":
            emit(state, name, tree, note)
            continue
        commit, offline = bases[name]
        try:
            tree.parent.mkdir(exist_ok=True)
        except OSError as exc:
            emit("blocked", name, tree, f"could not make {tree.parent}: {exc.strerror}")
            status = 1
            continue
        ok, _, error = git(root, "worktree", "add", "--quiet", "--no-track",
                           "-b", "feature/" + feature, tree, commit)
        if not ok:
            drop_left_branch(root, feature, commit)
            emit("blocked", name, tree, f"git worktree add failed: {error}")
            status = 1
            continue
        if not verified(root, feature):
            emit("blocked", name, tree, "created, but it does not pass the identity check")
            status = 1
            continue
        note = f"feature/{feature} at {commit[:7]} from origin/main"
        if offline:
            note += f"; the fetch failed ({offline}), so this is the last fetched origin/main"
        emit("created", name, tree, note)
    return status


def pull_requests(root, feature):
    """The plugin's pull requests from feature/<feature>, or (None, why)."""
    gh = shutil.which("gh")
    if not gh:
        return None, "gh is not installed, so its pull request is unknown"
    ok, out, error = run(gh, "pr", "list", "--repo", "johnjallday/" + root.name,
                         "--head", "feature/" + feature, "--state", "all",
                         "--json", "number,state,headRefOid", "--limit", "100",
                         env=dict(os.environ, GH_PROMPT_DISABLED="1"))
    if not ok:
        return None, f"gh could not read its pull requests ({error})"
    try:
        found = json.loads(out)
        if not isinstance(found, list) or not all(
                isinstance(pr, dict) and isinstance(pr.get("number"), int)
                and isinstance(pr.get("state"), str) and isinstance(pr.get("headRefOid"), str)
                for pr in found):
            raise ValueError
    except ValueError:
        return None, "gh gave an answer that could not be read"
    return found, None


def classify(root, tree, feature):
    """(state, note, head) for a plugin worktree that exists at its path."""
    if not verified(root, feature):
        return "unverified", occupant(tree), None
    ok, changes, error = git(tree, "status", "--porcelain")
    if not ok:
        return "dirty", f"its status could not be read ({error})", None
    if changes:
        return "dirty", f"{len(changes.splitlines())} uncommitted or untracked paths", None
    ok, head, error = git(tree, "rev-parse", "HEAD")
    if not ok:
        return "unknown", f"its head could not be read ({error})", None
    found, why = pull_requests(root, feature)
    if found is None:
        return "unknown", why, head
    opened = [pr for pr in found if pr["state"] == "OPEN"]
    if opened:
        return "open", f"pull request #{opened[0]['number']} is still open", head
    merged = [pr for pr in found if pr["state"] == "MERGED"]
    for pr in merged:
        if pr["headRefOid"] == head:
            return "merged", f"pull request #{pr['number']} was merged at this head ({head[:7]})", head
    if merged:
        pr = merged[0]
        return ("unmerged", f"pull request #{pr['number']} was merged at {pr['headRefOid'][:7]}, "
                f"but the branch is at {head[:7]}", head)
    if found:
        return "unmerged", f"pull request #{found[0]['number']} was closed without merging", head
    return "unmerged", f"no pull request was opened from feature/{feature}", head


def listing(feature_root, feature):
    found = []
    for name in grant.header_names(feature_root, feature):
        root = grant.plugin_root(name)
        tree = grant.plugin_tree(root, feature)
        if tree.exists() or tree.is_symlink():
            found.append((name, root, tree, *classify(root, tree, feature)))
    return found


def list_worktrees(feature_root, feature):
    for name, _, tree, state, note, _ in listing(feature_root, feature):
        emit(state, name, tree, note)
    return 0


def remove(feature_root, feature):
    status = 0
    for name, root, tree, state, _, head in listing(feature_root, feature):
        if state != "merged":
            continue
        ok, _, error = git(root, "worktree", "remove", tree)
        if not ok:
            emit("failed", name, tree, f"git worktree remove refused: {error}")
            status = 1
            continue
        # Delete the local branch only if it is still the merged head.
        ok, _, error = git(root, "update-ref", "-d", branch_ref(feature), head)
        if not ok:
            emit("failed", name, tree, f"the worktree was removed but its branch was kept: {error}")
            status = 1
            continue
        git(root, "config", "--remove-section", "branch.feature/" + feature)
        emit("removed", name, tree, f"with its local branch feature/{feature}; the remote branch is kept")
    return status


def main(argv):
    global READABLE
    if argv[-1:] == ["--readable"]:
        READABLE = True
        argv = argv[:-1]
    try:
        if len(argv) == 3 and argv[0] in ("plan", "prepare", "scope"):
            action = {"plan": plan, "prepare": prepare, "scope": scope}[argv[0]]
            return action(Path(argv[1]), argv[2])
        if len(argv) == 2 and argv[0] in ("list", "remove"):
            action = list_worktrees if argv[0] == "list" else remove
            return action(Path(argv[1]), Path(argv[1]).name)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"Cannot prepare paired plugin worktrees: {exc}", file=sys.stderr)
        return 1
    print("Usage: plugin-worktrees.py plan|prepare|scope <plan-root> <feature> | list|remove <feature-root>",
          file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
