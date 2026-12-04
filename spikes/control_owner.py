"""Cross-process ownership for the local macOS/Linux spike.

Locks are held across device calls, not just the ownership check. A crashed
agent leaves ownership in place: the user must explicitly take control back.
"""
import contextlib
import fcntl
import json
import os
from pathlib import Path

class ControlBusy(RuntimeError):
    pass

class ControlOwner:
    def __init__(self, directory):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.state = self.directory / 'control-owner.json'
        self.lock = self.directory / 'control-owner.lock'

    def _read(self):
        try:
            state = json.loads(self.state.read_text())
            if not isinstance(state, dict) or 'owner' not in state or (state['owner'] is not None and not isinstance(state['owner'], str)):
                raise ValueError('Invalid ownership state')
            return state
        except FileNotFoundError:
            return {'owner': None}
        except (ValueError, OSError):
            raise ControlBusy('Control state unavailable; input is blocked')

    def status(self):
        return {'agent_controls': self._read().get('owner') is not None}

    def _write(self, owner):
        tmp = self.directory / 'control-owner.tmp'
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as f:
            json.dump({'owner': owner}, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, self.state)

    @contextlib.contextmanager
    def _exclusive(self):
        fd = os.open(self.lock, os.O_RDWR | os.O_CREAT, 0o600)
        try:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise ControlBusy('A command is in flight; wait for it to finish')
            yield
        finally:
            os.close(fd)

    def acquire(self, token):
        with self._exclusive():
            owner = self._read().get('owner')
            if owner not in (None, token):
                raise ControlBusy('Another agent owns control')
            self._write(token)
        return self.status()

    def release(self, token):
        with self._exclusive():
            if self._read().get('owner') == token:
                self._write(None)
        return self.status()

    def takeover(self):
        with self._exclusive():
            self._write(None)
        return self.status()

    @contextlib.contextmanager
    def command(self, token=None):
        with self._exclusive():
            owner = self._read().get('owner')
            if token is None and owner is not None:
                raise ControlBusy('Agent controlling: human input is locked')
            if token is not None and owner != token:
                raise ControlBusy('Acquire control before using phone tools; ownership may have been revoked')
            yield
