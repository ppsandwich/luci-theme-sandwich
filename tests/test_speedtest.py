import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

path = Path(__file__).resolve().parents[1] / 'root/usr/share/luci-theme-sandwich/speedtest.py'
spec = importlib.util.spec_from_file_location('speedtest', path)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class SpeedTest(unittest.TestCase):
    def traffic(self, value=0.1):
        return {'samples': [{'time': 100000 - i * 5000, 'rx': value, 'tx': value} for i in reversed(range(7))]}

    def test_idle_requires_both_directions_low_fresh_and_complete(self):
        self.assertTrue(m.idle(self.traffic(), 100000))
        self.assertFalse(m.idle(self.traffic(1), 100000))
        self.assertFalse(m.idle(self.traffic(), 120000))
        for direction in ('rx', 'tx'):
            for value in (None, 1.2, -1, float('nan')):
                data = self.traffic(); data['samples'][3][direction] = value
                self.assertFalse(m.idle(data, 100000))
        data = self.traffic(); data['samples'].pop(3)
        self.assertFalse(m.idle(data, 100000))

    def test_busy_does_not_contact_server(self):
        with patch.object(m, 'read_json', return_value=self.traffic(2)), patch.object(m.http.client, 'HTTPSConnection') as connection:
            self.assertEqual(m.measure()['status'], 'busy')
            connection.assert_not_called()

    def test_payload_and_wan_guard(self):
        with patch.object(m, 'counters', return_value=0):
            budget = m.Budget(['eth0'])
            budget.check(m.PAYLOAD_LIMIT)
            with self.assertRaises(RuntimeError): budget.check(1)
        with patch.object(m, 'counters', side_effect=[100, 100 + m.WIRE_GUARD]):
            budget = m.Budget(['eth0'])
            with self.assertRaises(RuntimeError): budget.check()

    def test_transfer_is_bounded_even_if_download_response_never_ends(self):
        class Response:
            status = 200
            def getheader(self, *args): return 'image/jpeg'
            def read(self, size): return ('size=' + str(Connection.sent) + '\n').encode() if size == 1024 else b'x' * size
        class Connection:
            sent = 0
            def __init__(self, *a, **k): Connection.sent = 0
            def request(self, *a, **k): pass
            def putrequest(self, *a, **k): pass
            def putheader(self, *a, **k): pass
            def endheaders(self): pass
            def send(self, data): Connection.sent += len(data)
            def getresponse(self): return Response()
            def close(self): pass
        with patch.object(m.http.client, 'HTTPSConnection', Connection), patch.object(m, 'counters', return_value=0):
            budget = m.Budget(['eth0'])
            for direction in ('rx', 'tx'):
                for _ in range(m.WORKERS):
                    self.assertEqual(m.transfer(direction, budget, m.time.monotonic() + 60), m.PER_WORKER)
            self.assertEqual(budget.transferred, 140_000_000)

    def test_24_hour_retention_and_next_slot_reserved_before_test(self):
        now = 100000000
        self.assertEqual(m.prune([{'time': now - 86400001}, {'time': now}, {'time': now + 1}], now), [{'time': now}])
        with tempfile.TemporaryDirectory() as directory, patch.object(m, 'STATE', Path(directory) / 'state.json'):
            def measure():
                persisted = json.loads(m.STATE.read_text())
                self.assertEqual(persisted['next_due'], 100 + 1800)
                self.assertEqual(persisted['status'], 'running')
                return {'status': 'busy', 'rx': None, 'tx': None, 'bytes': 0}
            with patch.object(m, 'measure', side_effect=measure):
                state = {}; m.attempt(state, 100)
                self.assertEqual(state['status'], 'busy')
                self.assertEqual(len(state['results']), 1)

if __name__ == '__main__': unittest.main()
