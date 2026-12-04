#!/usr/bin/env python3
"""SideTap MCP with explicit ownership shared by run_sidetap.py."""
import functools
import os
from pathlib import Path
import sys
import uuid
from control_owner import ControlOwner

ROOT = Path(__file__).resolve().parents[1]
os.environ.update(SIDETAP_STATE_DIR=str(ROOT / '.spike/sidetap-state'), WDA_PORT='8100', DO_NOT_TRACK='1', NO_PROXY='127.0.0.1,localhost')
sys.path.insert(0, str(ROOT / '.spike/sidetap/src'))
from phone_harness.mcp_server import server
from phone_harness import config

control = ControlOwner(config.STATE_DIR)
token = uuid.uuid4().hex

# Pin MCP SDK 1.30.0: preserve upstream schemas and result conversion, while
# wrapping the actual registered functions. All upstream tools are synchronous.
def guarded(fn):
    @functools.wraps(fn)
    def call(*args, **kwargs):
        with control.command(token):
            return fn(*args, **kwargs)
    return call

for tool in server._tool_manager.list_tools():
    assert not tool.is_async, 'Review ownership wrapper before using async tools'
    tool.fn = guarded(tool.fn)

@server.tool()
def acquire_control() -> dict:
    """Acquire the phone for this MCP session. Locks human input until release.
    Call before all phone tools. Do not reacquire after a human takeover unless
    the user asks you to resume. Video and the human STOP button stay available.
    """
    return control.acquire(token)

@server.tool()
def release_control() -> dict:
    """Release phone control at the end of the task so humans can interact."""
    return control.release(token)

@server.tool()
def control_status() -> dict:
    """Whether an agent currently owns control of this phone."""
    return control.status()

server._mcp_server.instructions = (server.instructions or '') + '\nCall acquire_control before any phone tool; release_control when finished. Human takeover revokes ownership. Never reacquire after takeover without a new user request.'
if __name__ == '__main__':
    try:
        server.run()
    finally:
        control.release(token)
