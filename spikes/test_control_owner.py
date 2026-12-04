import multiprocessing
import tempfile
import unittest
from control_owner import ControlOwner, ControlBusy

def hold(directory, ready, finish):
    with ControlOwner(directory).command('agent'):
        ready.set()
        finish.wait(5)

class OwnershipTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.control = ControlOwner(self.tmp.name)

    def test_ownership_and_revocation(self):
        with self.control.command(): pass
        self.control.acquire('agent')
        with self.assertRaises(ControlBusy):
            with self.control.command(): pass
        with self.assertRaises(ControlBusy): self.control.acquire('other')
        self.control.release('other')
        self.assertTrue(self.control.status()['agent_controls'])
        self.control.takeover()
        with self.assertRaises(ControlBusy):
            with self.control.command('agent'): pass
        with self.control.command(): pass

    def test_inflight_blocks_takeover_across_processes(self):
        self.control.acquire('agent')
        ready, finish = multiprocessing.Event(), multiprocessing.Event()
        proc = multiprocessing.Process(target=hold, args=(self.tmp.name, ready, finish))
        proc.start()
        try:
            self.assertTrue(ready.wait(3))
            with self.assertRaises(ControlBusy): self.control.takeover()
            with self.assertRaises(ControlBusy): self.control.release('agent')
        finally:
            finish.set(); proc.join(5)
        self.assertEqual(proc.exitcode, 0)
        self.control.takeover()

    def test_corrupt_state_fails_closed(self):
        self.control.state.write_text('broken')
        with self.assertRaises(ControlBusy):
            with self.control.command(): pass

if __name__ == '__main__': unittest.main()
