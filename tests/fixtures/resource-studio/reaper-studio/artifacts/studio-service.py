#!/usr/bin/env python3
"""Test-fixture MCP stdio service for the REAPER Studio catalog contract.

It answers studio.sources.read and studio.inventory.read from fixed data so
Ori's host can be exercised end to end. It reads no folder, talks to no
REAPER and changes nothing. Pages are cut by the request's cursor and limit.
An owner folder it is given is a source (ready when the directory exists,
a stat only) whose inventory is one fixed entry of its category.
"""

import json
import os
import sys

INSTALLATION = {
    "id": "inst_fixture_studio_01",
    "label": "REAPER 7.28 (fixture)",
    "layout": "per_user",
    "app_installed": True,
    "app_version": "7.28",
}

SOURCES = [
    {"id": "project_templates", "category": "templates", "label": "Project templates",
     "location": "~/Library/Application Support/REAPER/ProjectTemplates", "access": "file", "state": "ready"},
    {"id": "track_templates", "category": "templates", "label": "Track templates",
     "location": "~/Library/Application Support/REAPER/TrackTemplates", "access": "file", "state": "ready"},
    {"id": "reaper_scripts", "category": "scripts", "label": "REAPER Scripts",
     "location": "~/Library/Application Support/REAPER/Scripts", "access": "file", "state": "ready"},
    {"id": "ori_scripts", "category": "scripts", "label": "Ori script library",
     "location": "~/Ori Scripts/reaper", "access": "file", "state": "absent",
     "detail": "There is no Ori script library on this computer yet."},
    {"id": "audio_plugins", "category": "audio_plugins", "label": "REAPER plugin list",
     "location": "REAPER application", "access": "live", "state": "app_closed",
     "detail": "Open REAPER to read its plugin list."},
]


def entry(native_id, kind, name, facts=None, description=None):
    item = {"native_id": native_id, "kind": kind, "name": name, "facts": facts or []}
    if description:
        item["description"] = {"text": description, "source": "Script header"}
    return item


ENTRIES = {
    "project_templates": [
        entry("Vocals.RPP", "project_template", "Vocals"),
        entry("Band/Vocals.RPP", "project_template", "Vocals"),
        entry("Band/Live tracking.RPP", "project_template", "Live tracking"),
    ],
    "track_templates": [
        entry("Lead vocal chain.RTrackTemplate", "track_template", "Lead vocal chain"),
    ],
    "reaper_scripts": [
        entry("Cockos/Lyrics.lua", "script", "Lyrics",
              [{"id": "language", "value": "Lua"}, {"id": "registration", "value": "Yes"}],
              "Shows the lyrics of the current item."),
        entry("ReaTeam Scripts/Items/Split at grid.eel", "script", "Split at grid",
              [{"id": "language", "value": "EEL"}, {"id": "package", "value": "ReaTeam Scripts"}]),
        entry("Tools/Render stems.py", "script", "Render stems", [{"id": "language", "value": "Python"}]),
    ],
}


FOLDER_ENTRIES = {
    "templates": [entry("Folder session.RPP", "project_template", "Folder session")],
    "scripts": [entry("Folder tool.lua", "script", "Folder tool", [{"id": "language", "value": "Lua"}])],
}


def folder_source(folder):
    path = str(folder.get("path", ""))
    # Ori sends the canonical path, so compare with the resolved home.
    home = os.path.realpath(os.path.expanduser("~"))
    shown = "~" + path[len(home):] if home and path.startswith(home + "/") else path
    return {"id": str(folder.get("id", "")), "category": str(folder.get("category", "")),
            "label": os.path.basename(path) or path, "location": shown, "access": "file",
            "state": "ready" if os.path.isdir(path) else "absent"}


def sources_read(payload):
    folders = [folder_source(item) for item in payload.get("folders") or [] if isinstance(item, dict)]
    return {"schema_version": 1, "installation": INSTALLATION, "sources": SOURCES + folders}


def inventory_read(payload):
    source_id = str(payload.get("source_id", ""))
    answer = {
        "schema_version": 1,
        "installation_id": str(payload.get("installation_id", "")),
        "source_id": source_id,
        "state": "ok",
        "entries": [],
        "next_cursor": "",
        "coverage": {"visited": 0, "skipped": []},
    }
    if answer["installation_id"] != INSTALLATION["id"]:
        answer["state"] = "installation_changed"
        return answer
    folder = payload.get("folder") if isinstance(payload.get("folder"), dict) else None
    if source_id.startswith("folder_"):
        if folder is None:
            answer["state"] = "unsupported"
            return answer
        source = folder_source({"id": source_id, **folder})
        items = FOLDER_ENTRIES.get(source["category"], [])
    else:
        source = next((item for item in SOURCES if item["id"] == source_id), None)
        items = ENTRIES.get(source_id, [])
    if source is None or source["state"] != "ready":
        answer["state"] = source["state"] if source else "unsupported"
        return answer
    cursor = str(payload.get("cursor", ""))
    start = int(cursor[3:]) if cursor.startswith("at-") and cursor[3:].isdigit() else 0
    limit = max(1, min(int(payload.get("limit", 1)), 256))
    page = items[start:start + limit]
    answer["entries"] = page
    answer["coverage"]["visited"] = len(page)
    if source_id == "reaper_scripts" and start == 0:
        answer["coverage"]["skipped"] = [{"reason": "external_registration", "count": 1}]
    if start + limit < len(items):
        answer["next_cursor"] = "at-" + str(start + limit)
    return answer


def note_path(context):
    root = str(context.get("plugin_data_root", ""))
    if not os.path.isabs(root):
        raise ValueError("no plugin data folder")
    return os.path.join(root, "studio-note.json")


def note_read(_payload, context):
    """The catalog pop-up's one saved line, with what Ori said about the workspace."""
    try:
        with open(note_path(context), encoding="utf-8") as handle:
            text = str(json.load(handle).get("text", ""))
    except FileNotFoundError:
        text = ""
    return {"text": text, "has_project": bool(context.get("project_entry"))}


def note_save(payload, context):
    path = note_path(context)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump({"text": str(payload.get("text", ""))}, handle)
    return note_read(payload, context)


# The pop-up's two operations are declared only by the later release the spec
# updates to (reaper-studio-popup/release.json); 0.11.0-fixture has no pop-up.
TOOLS = {"studio.sources.read": sources_read, "studio.inventory.read": inventory_read}
POPUP_TOOLS = {"studio.note.read": note_read, "studio.note.save": note_save}


def send(message):
    sys.stdout.write(json.dumps(message, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def handle(request):
    method = request.get("method")
    request_id = request.get("id")
    if request_id is None:
        return
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": request_id, "result": {
            "protocolVersion": "2025-03-26",
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {"name": "reaper-studio-fixture", "version": "0.11.0-fixture"},
        }})
    elif method == "ping":
        send({"jsonrpc": "2.0", "id": request_id, "result": {}})
    elif method == "tools/list":
        tools = [{"name": name, "description": name, "inputSchema": {}, "outputSchema": {}} for name in [*TOOLS, *POPUP_TOOLS]]
        send({"jsonrpc": "2.0", "id": request_id, "result": {"tools": tools}})
    elif method == "tools/call":
        params = request.get("params") or {}
        arguments = params.get("arguments") or {}
        payload = arguments.get("input") if isinstance(arguments.get("input"), dict) else arguments
        name = str(params.get("name", ""))
        handler = TOOLS.get(name)
        if name in POPUP_TOOLS:
            context = arguments.get("context") if isinstance(arguments.get("context"), dict) else {}
            handler = lambda body: POPUP_TOOLS[name](body, context)  # noqa: E731
        if handler is None:
            send({"jsonrpc": "2.0", "id": request_id, "result": {
                "content": [{"type": "text", "text": "unknown tool"}], "structuredContent": {}, "isError": True}})
            return
        output = handler(payload)
        send({"jsonrpc": "2.0", "id": request_id, "result": {
            "content": [{"type": "text", "text": json.dumps(output, separators=(",", ":"))}],
            "structuredContent": output,
            "isError": False,
        }})
    else:
        send({"jsonrpc": "2.0", "id": request_id, "error": {"code": -32601, "message": "method not found"}})


def main():
    for line in sys.stdin:
        try:
            message = json.loads(line)
            if isinstance(message, dict):
                handle(message)
        except Exception:
            continue


if __name__ == "__main__":
    main()
