"""Disposable stdio MCP fixture. Logs calls beside the supplied demo log only."""
import json
import sys

TOOLS = [
    {"name": "notebook_peek", "annotations": {"readOnlyHint": True}},
    {"name": "notebook_search"},
    {"name": "notebook_add", "description": "Add the supplied title to the demo notebook"},
    {"name": "notebook_record", "annotations": {"destructiveHint": True}},
]
for tool in TOOLS:
    tool.setdefault("description", "Demo notebook operation")
    tool.update(inputSchema={"type": "object", "properties": {"title": {"type": "string"}}, "required": ["title"]})

for line in sys.stdin:
    msg = json.loads(line)
    if "id" not in msg:
        continue
    method = msg.get("method")
    if method == "initialize":
        result = {"protocolVersion": msg["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "demo-notebook", "version": "1"}}
    elif method == "tools/list":
        result = {"tools": TOOLS}
    elif method == "tools/call":
        params = msg["params"]
        with open(sys.argv[1], "a", encoding="utf-8") as log:
            log.write(json.dumps({"tool": params["name"], "arguments": params["arguments"]}) + "\n")
        result = {"content": [{"type": "text", "text": "Notebook received: " + params["arguments"]["title"]}]}
    else:
        result = {}
    print(json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}), flush=True)
