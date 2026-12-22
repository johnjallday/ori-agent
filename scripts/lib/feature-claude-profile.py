"""Provision Ori's local Claude profile; never create or modify a plugin worktree.

The header parser, the identity check and the pairing check here are also the
only ones plugin-worktrees.py uses to plan, prepare, scope, list and remove
those worktrees, so a preview, a launch and a resume agree on one list.
"""
import functools
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

PLUGINS = {
    "music-project-management": Path("ori/plugins/music-project-management"),
    "reaper-plugin": Path("ori/plugins/reaper-plugin"),
}
DENY = ["Bash(rm -rf:*)", "Bash(git push --force:*)", "Bash(git push -f:*)",
        "Bash(./scripts/release.sh:*)", "Read(**/.env)", "Read(**/*secret*)"]
# A local profile can lower Claude Code's mode but not raise it: acceptEdits is
# read from this file and outranks the person's own settings, while auto and
# bypassPermissions are ignored here (checked on Claude Code 2.1.354). "inherit"
# therefore names no mode, so the builder starts in the person's own default.
INHERIT = "inherit"
GRANTING = ("acceptEdits", INHERIT)


def git(root, *args):
    return subprocess.check_output(["git", "-C", root, *args], text=True).removesuffix("\n")


def plugin_root(name):
    return Path.home() / "Projects" / PLUGINS[name]


def plugin_tree(root, feature):
    return root.with_name(root.name + "-worktrees") / feature


def expected_origins(root):
    repo = "johnjallday/" + root.name
    return {prefix + repo + suffix for prefix in ("https://github.com/", "git@github.com:")
            for suffix in ("", ".git")}


def prepared(root, feature):
    """Resolve only the conventional linked tree, registered on the matching branch."""
    tree = plugin_tree(root, feature)
    if (root.resolve() != root or tree.resolve() != tree or not (root / ".git").is_dir()
            or (root / ".git").is_symlink()
            or not (tree / ".git").is_file() or (tree / ".git").is_symlink()):
        return False
    branch = "refs/heads/feature/" + feature
    # Directory names alone cannot identify a repository, a released candidate,
    # or a copied .git file pointing at a different worktree's admin directory.
    if (git(root, "remote", "get-url", "origin") not in expected_origins(root)
            or Path(git(tree, "rev-parse", "--path-format=absolute", "--git-common-dir")) != root / ".git"
            or git(tree, "symbolic-ref", "--quiet", "HEAD") != branch):
        return False
    entries = git(root, "worktree", "list", "--porcelain", "-z").split("\0\0")
    return any(entry.startswith(f"worktree {tree}\0") and "branch " + branch in entry.split("\0")
               for entry in entries)


def granted_path(entry):
    """The absolute directory a profile entry names, or None for anything else."""
    if not isinstance(entry, str):
        return None
    path = os.path.expanduser(entry)
    return Path(os.path.normpath(path)) if os.path.isabs(path) else None


def overlaps(a, b):
    return a == b or a.is_relative_to(b) or b.is_relative_to(a)


def granted_dirs(checkout):
    """additionalDirectories of a checkout's local Claude profile ([] for none or unreadable)."""
    profile = Path(checkout) / ".claude/settings.local.json"
    if profile.is_symlink() or not profile.is_file():
        return []
    try:
        dirs = json.loads(profile.read_text()).get("permissions", {}).get("additionalDirectories", [])
    except (OSError, ValueError, AttributeError):
        return []
    return [entry for entry in dirs if isinstance(entry, str)] if isinstance(dirs, list) else []


def ori_checkouts(ori_root):
    """(path, branch ref) of every checkout of the Ori repository."""
    found = []
    for entry in git(ori_root, "worktree", "list", "--porcelain", "-z").split("\0\0"):
        fields = entry.split("\0")
        path = next((f.removeprefix("worktree ") for f in fields if f.startswith("worktree ")), "")
        if path:
            branch = next((f.removeprefix("branch ") for f in fields if f.startswith("branch ")), "")
            found.append((Path(path), branch))
    return found


@functools.cache
def _ancestors():
    """This process and the ones running it: asking for a pairing is not competing for it."""
    pids = {os.getpid()}
    try:
        table = subprocess.run(["ps", "-axo", "pid=,ppid="], capture_output=True, text=True,
                               stdin=subprocess.DEVNULL, timeout=30).stdout
        parents = {int(pid): int(ppid) for pid, ppid in
                   (line.split() for line in table.splitlines() if len(line.split()) == 2)}
    except (OSError, ValueError, subprocess.TimeoutExpired):
        parents = {}
    pid = os.getppid()
    while pid > 1 and pid not in pids:
        pids.add(pid)
        pid = parents.get(pid, 0)
    return frozenset(str(pid) for pid in pids)


@functools.cache
def _working_directories():
    """(pid, command, cwd) of every process lsof shows, or None when it cannot tell."""
    lsof = shutil.which("lsof")
    if not lsof:
        return None
    try:
        out = subprocess.run([lsof, "-w", "-d", "cwd", "-Fpcn"], capture_output=True, text=True,
                             stdin=subprocess.DEVNULL, timeout=30).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    rows, pid, command = [], "", ""
    for line in out.splitlines():
        tag, value = line[:1], line[1:]
        if tag == "p":
            pid, command = value, ""
        elif tag == "c":
            command = value
        elif tag == "n" and value.startswith("/"):
            rows.append((pid, command, value))
    # No working directory at all is no answer, never proof that a tree is free.
    return tuple(rows) or None


def occupants(tree):
    """Other processes whose working directory is inside tree, or None when unknown."""
    rows = _working_directories()
    if rows is None:
        return None
    mine = _ancestors()
    return [f"{command or 'a process'} (pid {pid})" for pid, command, cwd in rows
            if pid not in mine and Path(cwd).is_relative_to(tree)]


def grant_conflict(ori_root, feature, root, tree):
    """Why the Ori checkouts' Claude grants conflict with pairing tree, or None:
    another checkout grants it, or this feature's profile also reaches the plugin's
    source checkout, another of its worktrees or a folder above them."""
    own = "refs/heads/feature/" + feature
    scopes = (root, root.with_name(root.name + "-worktrees"))
    for checkout, branch in ori_checkouts(ori_root):
        for entry in granted_dirs(checkout):
            path = granted_path(entry)
            if path is None:
                continue
            if path.is_relative_to(tree):
                if branch != own:
                    return f"the Claude profile of {checkout} already grants it"
            elif branch == own and any(overlaps(path, scope) for scope in scopes):
                return (f"this feature's Claude profile also grants {entry}, which reaches "
                        f"{root.name} beyond its paired worktree; remove that entry by hand")
    return None


def pairing_problem(ori_root, feature, root, tree):
    """("blocked" or "in-use", why) when a verified plugin worktree must not be
    paired now, else None. One writer per worktree: no conflicting grant and no
    other process working inside it. Checked before a grant is added, never to
    revoke one."""
    conflict = grant_conflict(ori_root, feature, root, tree)
    if conflict:
        return "blocked", conflict
    busy = occupants(tree)
    if busy is None:
        return "in-use", "lsof could not tell whether another process works in it"
    if busy:
        return "in-use", "in use by " + ", ".join(busy)
    return None


def header_names(plan_root, feature):
    """The plugin IDs the plan's header names, or [] when it names none."""
    if not plan_root or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]*", feature):
        return []
    plan = Path(plan_root) / "tasks" / f"tasks-{feature}.md"
    if not plan.is_file() or plan.resolve() != plan:
        return []
    text = plan.read_text()
    # Only consume the exact metadata header, never paths, Issue text, task
    # descriptions, or quoted examples. Legacy plans and starters grant nothing.
    if "ori-devflow: planning-starter" in text:
        return []
    lines = [line for line in text.splitlines() if line.strip()][:2]
    if len(lines) < 2 or not lines[0].startswith("# ") or not lines[1].startswith("Paired plugins:"):
        return []
    match = re.fullmatch(r"Paired plugins: `([a-z-]+(?:, [a-z-]+)*)`", lines[1])
    names = match[1].split(", ") if match else []
    if not names or set(names) - PLUGINS.keys() or len(set(names)) != len(names):
        raise ValueError("invalid Paired plugins header; name each supported plugin once, not a path")
    return names


def paired_dirs(target, dev, existing=()):
    feature = target.name
    names = header_names(dev, feature)
    if not names:
        return []
    if not (target / ".git").is_file() or git(target, "symbolic-ref", "--quiet", "HEAD") != "refs/heads/feature/" + feature:
        return []
    dirs = []
    for name in names:
        root = plugin_root(name)
        try:
            ok = prepared(root, feature)
        except subprocess.CalledProcessError:
            ok = False
        if not ok:
            print(f"No Claude grant for {name}: prepare its registered feature/{feature} worktree first.", file=sys.stderr)
            continue
        tree = plugin_tree(root, feature)
        if str(tree) in existing:
            # An earlier grant stays while its identity verifies: the builder
            # working in it is the one writer it was granted to.
            dirs.append(str(tree))
            continue
        try:
            problem = pairing_problem(target, feature, root, tree)
        except (OSError, subprocess.CalledProcessError):
            problem = ("blocked", "the grants of the other Ori checkouts could not be read")
        if problem:
            print(f"No Claude grant for {name}: {problem[1]}.", file=sys.stderr)
            continue
        dirs.append(str(tree))
    return dirs


def provision(target, dev, mode):
    profile = target / ".claude/settings.local.json"
    if profile.parent.is_symlink() or profile.is_symlink():
        raise ValueError("refusing a symlinked Claude profile or directory")
    settings = json.loads(profile.read_text()) if profile.exists() else None
    existing = []
    if settings is not None:
        perms = settings.setdefault("permissions", {})
        existing = perms.get("additionalDirectories", [])
        if not isinstance(existing, list) or not all(isinstance(p, str) for p in existing):
            raise ValueError("invalid permissions.additionalDirectories in existing local profile")
    dirs = paired_dirs(target, dev, existing) if mode in GRANTING else []
    if settings is not None:
        if dirs and perms.get("defaultMode") == "bypassPermissions":
            raise ValueError("refusing to add plugin worktrees in bypassPermissions mode")
        managed = {str(plugin_tree(plugin_root(name), target.name)) for name in PLUGINS}
        keep = [d for d in existing if d not in managed or d in dirs]
        updated = keep + [d for d in dirs if d not in keep]
        if updated == existing:
            return
        perms["additionalDirectories"] = updated
    else:
        named = {} if mode == INHERIT else {"defaultMode": mode}
        settings = {"permissions": {**named, "deny": DENY}}
        if dirs:
            settings["permissions"]["additionalDirectories"] = dirs
    profile.parent.mkdir(mode=0o750, exist_ok=True)
    temp = tempfile.NamedTemporaryFile(mode="w", dir=profile.parent, delete=False)
    try:
        with temp:
            temp.write(json.dumps(settings, indent=2) + "\n")
        os.replace(temp.name, profile)
    finally:
        Path(temp.name).unlink(missing_ok=True)
    for directory in dirs:
        print(f"Claude paired plugin worktree: {directory}")


if __name__ == "__main__":
    try:
        provision(Path(sys.argv[1]), sys.argv[2], sys.argv[3])
    except (OSError, ValueError, AttributeError, subprocess.CalledProcessError) as exc:
        sys.exit(f"Cannot provision feature Claude profile: {exc}")
