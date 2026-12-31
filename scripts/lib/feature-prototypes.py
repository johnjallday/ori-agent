"""Copy the planning references for one feature before wt moves its Markdown."""
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tempfile


def plan_text(path):
    if path.is_symlink() or not path.is_file():
        return ""
    try:
        return path.read_text(encoding="utf-8")
    except (OSError, UnicodeError) as exc:
        print(f"Warning: could not check {path} for prototype links: {exc}", file=sys.stderr)
        return ""


def map_text(tasks, checklist, feature):
    # Read references from the map introduction and this feature's section.
    # PR numbers can change. The map itself stays in dev.
    match = re.search(r"^PR map: `tasks/(map-[A-Za-z0-9][A-Za-z0-9._-]*\.md)`$", checklist, re.M)
    if match:
        intro, *sections = re.split(r"^## ", plan_text(tasks / match[1]), flags=re.M)
        for section in sections:
            if f"Feature: `{feature}`" in section.splitlines():
                return intro + section
    return ""


def references(dev, feature):
    tasks = dev / "tasks"
    checklist = plan_text(tasks / f"tasks-{feature}.md")
    prd = plan_text(tasks / f"prd-{feature}.md")
    if not (checklist or prd) or "ori-devflow: planning-starter" in checklist:
        return set()
    text = "\n".join((checklist, prd, map_text(tasks, checklist, feature)))

    # Accept task-relative Markdown links, repository paths and old references
    # to the planning checkout. Never use a path from prose as a source. Only
    # the first name below tasks/prototypes selects a self-contained bundle.
    prefix = rf"(?:\./(?:tasks/)?|tasks/|(?:{re.escape(str(dev))}|(?:\.\./\.\./)?ori-agent-dev)/tasks/)?"
    matches = re.findall(
        rf"(?<![\w./:-]){prefix}prototypes/([A-Za-z0-9][A-Za-z0-9._-]*)(?=[/\s`?#,)\]>\"']|$)", text)
    names = {match.rstrip(".") for match in matches}
    if not names:
        for name in (feature, feature + ".html"):
            if (tasks / "prototypes" / name).is_symlink() or (tasks / "prototypes" / name).exists():
                names.add(name)
    return names


def copy_entry(source, dest, parent=None):
    # Open each child relative to the directory we checked. A link swapped
    # in during a copy must never lead outside the selected prototype.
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
    source = dev / "tasks/prototypes"
    dest = target / "tasks/prototypes"
    for directory in (source.parent, source, dest.parent, dest):
        if directory.is_symlink():
            sys.exit(f"Refusing symlinked planning directory {directory}")

    for name in sorted(references(dev, target.name)):
        local = dest / name
        if local.is_symlink() or local.exists():
            print(f"Keeping existing {local}", file=sys.stderr)
            continue
        try:
            dest.parent.mkdir(mode=0o750, exist_ok=True)
            dest.mkdir(mode=0o750, exist_ok=True)
            # A failed copy must not leave a partial prototype for the builder.
            with tempfile.TemporaryDirectory(dir=dest) as scratch:
                staged = Path(scratch) / name
                copy_entry(source / name, staged)
                if staged.is_dir():
                    staged.rename(local)
                else:
                    # Publish a standalone file without replacing a local edit.
                    os.link(staged, local)
        except (OSError, ValueError) as exc:
            print(f"Warning: could not copy prototype {name} from dev: {exc}", file=sys.stderr)
            continue
        print(f"Copied prototype to tasks/prototypes/{name} (original kept in dev).")


if __name__ == "__main__":
    provision(Path(sys.argv[1]), Path(sys.argv[2]))
