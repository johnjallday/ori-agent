"""Local-only stdio MCP fixture. Only tools/call writes to the disposable log.
Create <log>.updated while running to change its inventory without restarting.
"""
import json
from pathlib import Path
import sys

log = Path(sys.argv[1])
for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    method = msg.get("method")
    if method == "initialize":
        result = {"protocolVersion": msg["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "demo-notebook", "version": "1"}}
    elif method == "tools/list":
        tools = [{"name": "clear_page", "annotations": {"destructiveHint": True}}, {"name": "delete_item"}, {"name": "list_deleted_items", "annotations": {"readOnlyHint": True}}, {"name": "write_item"}]
        if Path(str(log) + ".updated").exists():
            tools[-1]["annotations"] = {"destructiveHint": True}
            tools.extend([{"name": "purge_all"}, {"name": "summarize"}])
        if Path(str(log) + ".hidden").exists():
            tools = [t for t in tools if t["name"] != "delete_item"]
        for tool in tools:
            tool.update(description="Notebook fixture: " + tool["name"], inputSchema={"type": "object", "properties": {"title": {"type": "string"}}})
        result = {"tools": tools}
    elif method == "tools/call":
        with log.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps(msg["params"]) + "\n")
        result = {"content": [{"type": "text", "text": "Recorded fixture call"}]}
    else:
        result = {}
    print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}), flush=True)
