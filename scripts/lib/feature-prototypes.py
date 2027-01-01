"""Copy the planning references for one feature before wt moves its Markdown."""
from contextlib import ExitStack
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile
from urllib.parse import unquote


def directory(stack, name, parent=None, create=False):
    # Pin both sides for the entire handoff, including across multiple designs.
    if create:
        try:
            os.mkdir(name, 0o750, dir_fd=parent)
        except FileExistsError:
            pass
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    stack.callback(os.close, fd)
    return fd


def exists(parent, name):
    try:
        os.stat(name, dir_fd=parent, follow_symlinks=False)
        return True
    except FileNotFoundError:
        return False


def plan_text(tasks, name):
    try:
        fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=tasks)
        with os.fdopen(fd, encoding="utf-8") as plan:
            return plan.read() if stat.S_ISREG(os.fstat(fd).st_mode) else ""
    except FileNotFoundError:
        return ""
    except (OSError, UnicodeError) as exc:
        print(f"Warning: could not check {name} for prototype links: {exc}", file=sys.stderr)
        return ""


def map_text(tasks, checklist, feature):
    # PR numbers can change. Read only the introduction and matching section.
    match = re.search(r"^PR map: `tasks/(map-[A-Za-z0-9][A-Za-z0-9._-]*\.md)`$", checklist, re.M)
    if match:
        intro, *sections = re.split(r"^## ", plan_text(tasks, match[1]), flags=re.M)
        for section in sections:
            if f"Feature: `{feature}`" in section.splitlines():
                return intro + section
    return ""


def references(dev, feature, tasks, source):
    checklist = plan_text(tasks, f"tasks-{feature}.md")
    prd = plan_text(tasks, f"prd-{feature}.md")
    if not (checklist or prd) or "ori-devflow: planning-starter" in checklist:
        return {}
    text = "\n".join((checklist, prd, map_text(tasks, checklist, feature)))

    # Accept task-relative Markdown links, repository paths and old references
    # to the planning checkout. Only the first name selects a source. Check
    # individual linked screens against the private copy before publishing it.
    prefix = rf"(?:\./(?:tasks/)?|tasks/|(?:{re.escape(str(dev))}|(?:\.\./\.\./)?ori-agent-dev)/tasks/)?"
    matches = re.findall(
        rf"(?<![\w./:-]){prefix}prototypes/([A-Za-z0-9][A-Za-z0-9._-]*)"
        r"(/[^\s`?#,)\]>\"']*)?(?=[\s`?#,)\]>\"']|$)", text)
    names = {}
    for name, path in matches:
        screen = unquote(path[1:].rstrip("."))
        if screen.startswith("/") or ".." in screen.split("/") or "\0" in screen:
            continue
        names.setdefault(name.rstrip("."), set()).add(screen)
    if not names and source is not None:
        for name in (feature, feature + ".html"):
            if exists(source, name):
                names[name] = set()
    return names


def copy_entry(source, dest, parent):
    # Never follow a link, even one buried among a prototype's assets.
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
    try:
        mode = os.fstat(fd).st_mode
        if stat.S_ISDIR(mode):
            dest.mkdir(mode=0o750)
            for child in os.listdir(fd):
                if not child.startswith("."):
                    copy_entry(child, dest / child, fd)
        elif stat.S_ISREG(mode):
            with os.fdopen(fd, "rb", closefd=False) as src, dest.open("xb") as out:
                shutil.copyfileobj(src, out)
            dest.chmod(0o600)
        else:
            raise ValueError(f"refusing special file {source}")
    finally:
        os.close(fd)


def provision(target, dev):
    with ExitStack() as stack:
        tasks = directory(stack, dev / "tasks")
        source = directory(stack, "prototypes", tasks) if exists(tasks, "prototypes") else None
        names = references(dev, target.name, tasks, source)
        if not names:
            return
        if source is None:
            print("Warning: dev/tasks/prototypes is missing. Could not copy " + ", ".join(sorted(names)),
                  file=sys.stderr)
            return
        out = directory(stack, target / "tasks", create=True)
        dest = directory(stack, "prototypes", out, create=True)
        for name, screens in sorted(names.items()):
            try:
                if exists(dest, name):
                    print(f"Keeping existing tasks/prototypes/{name}", file=sys.stderr)
                    continue
                # Stage under the trusted checkout root, outside either planning
                # path. A failed copy must not leave a partial design.
                with tempfile.TemporaryDirectory(dir=target, prefix="tmp-prototype-") as scratch:
                    staged = Path(scratch) / name
                    copy_entry(name, staged, source)
                    for screen in sorted(screens):
                        if screen and not (staged / screen).exists():
                            print(f"Warning: missing prototype reference tasks/prototypes/{name}/{screen}",
                                  file=sys.stderr)
                    if staged.is_dir():
                        os.rename(staged, name, dst_dir_fd=dest)
                    else:
                        # Publish a standalone file without replacing a local edit.
                        os.link(staged, name, dst_dir_fd=dest)
            except (OSError, ValueError) as exc:
                print(f"Warning: could not copy prototype {name} from dev: {exc}", file=sys.stderr)
                continue
            print(f"Copied prototype to tasks/prototypes/{name} (original kept in dev).")


if __name__ == "__main__":
    try:
        provision(Path(sys.argv[1]), Path(sys.argv[2]))
    except OSError as exc:
        sys.exit(f"Cannot open planning directories for prototype handoff: {exc}")
