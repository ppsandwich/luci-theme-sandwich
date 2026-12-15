#!/usr/bin/python3
"""Scheduled, bounded HTTP throughput estimates. All state lives on tmpfs."""
import concurrent.futures
import fcntl
import http.client
import json
import math
import os
from pathlib import Path
import threading
import time

STATE = Path('/tmp/sandwich-speedtest.json')
TRAFFIC = Path('/tmp/sandwich-traffic.json')
# Canonical TLS hostname advertised by Aussie Broadband Melbourne server 14670.
HOST = 'server-14670.prod.hosts.ooklaserver.net'
PORT = 8080
SERVER = 'Aussie Broadband · Melbourne'
USER_AGENT = 'Mozilla/5.0 (Sandwich capped throughput monitor)'
INTERVAL = 1800
RETENTION = 86400
PAYLOAD_LIMIT = 140_000_000  # 150 MB total allowance, reserving 10 MB for overhead/in-flight data.
WIRE_GUARD = 140_000_000     # All WAN activity, including unrelated traffic.
WORKERS = 4
PER_WORKER = PAYLOAD_LIMIT // 2 // WORKERS
CHUNK = 65536


def read_json(path):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return {}


def idle(traffic, now):
    """Require complete, fresh, low-traffic observations covering 30 seconds."""
    rows = [p for p in traffic.get('samples', []) if now - 40_000 <= p.get('time', 0) <= now]
    if len(rows) < 7 or now - rows[-1]['time'] > 10_000 or rows[-1]['time'] - rows[0]['time'] < 30_000:
        return False
    for i, row in enumerate(rows):
        if i and row['time'] - rows[i - 1]['time'] > 10_000:
            return False
        if any(not isinstance(row.get(f), (int, float)) or not math.isfinite(row[f]) or not 0 <= row[f] < 1 for f in ('rx', 'tx')):
            return False
    return True


def prune(results, now):
    return [r for r in results if now - RETENTION * 1000 < r.get('time', 0) <= now][-49:]


def save(state):
    state['results'] = prune(state.get('results', []), time.time() * 1000)
    temporary = STATE.with_suffix('.new')
    temporary.write_text(json.dumps(state, separators=(',', ':')))
    temporary.replace(STATE)


def counters(names):
    return sum(int(Path('/sys/class/net', n, 'statistics', f + '_bytes').read_text())
               for n in names for f in ('rx', 'tx'))


class Budget:
    def __init__(self, names):
        self.names = names
        self.start = counters(names)
        self.transferred = 0
        self.lock = threading.Lock()
        self.stop = threading.Event()

    def check(self, amount=0):
        with self.lock:
            if self.stop.is_set() or self.transferred + amount > PAYLOAD_LIMIT:
                raise RuntimeError('Transfer limit reached')
            if counters(self.names) - self.start >= WIRE_GUARD:
                self.stop.set()
                raise RuntimeError('WAN data guard reached')
            self.transferred += amount


def transfer(direction, budget, deadline):
    completed = 0
    payload = os.urandom(1_000_000) if direction == 'tx' else None
    while completed < PER_WORKER and time.monotonic() < deadline:
        budget.check()
        conn = http.client.HTTPSConnection(HOST, PORT, timeout=3)
        try:
            if direction == 'rx':
                conn.request('GET', '/speedtest/random1000x1000.jpg?x=' + str(time.time_ns()),
                             headers={'Host': HOST, 'User-Agent': USER_AGENT, 'Accept-Encoding': 'identity', 'Connection': 'close'})
                response = conn.getresponse()
                if response.status != 200 or response.getheader('Content-Type', '').split(';')[0] != 'image/jpeg':
                    raise RuntimeError('Download endpoint unavailable')
                while completed < PER_WORKER and time.monotonic() < deadline:
                    budget.check()
                    chunk = response.read(min(CHUNK, PER_WORKER - completed))
                    if not chunk:
                        break
                    budget.check(len(chunk))
                    completed += len(chunk)
            else:
                size = min(len(payload), PER_WORKER - completed)
                conn.putrequest('POST', '/speedtest/upload.php', skip_host=True)
                conn.putheader('Host', HOST)
                conn.putheader('User-Agent', USER_AGENT)
                conn.putheader('Content-Type', 'application/octet-stream')
                conn.putheader('Content-Length', str(size))
                conn.putheader('Connection', 'close')
                conn.endheaders()
                for offset in range(0, size, CHUNK):
                    chunk = payload[offset:min(offset + CHUNK, size)]
                    budget.check(len(chunk))
                    conn.send(chunk)
                response = conn.getresponse()
                if response.status != 200:
                    raise RuntimeError('Upload endpoint unavailable')
                acknowledgement = response.read(1024).strip()
                if acknowledgement != ('size=' + str(size)).encode():
                    raise RuntimeError('Upload was not acknowledged')
                completed += size
        finally:
            conn.close()
    return completed


def measure():
    traffic = read_json(TRAFFIC)
    if not idle(traffic, time.time() * 1000):
        return {'status': 'busy', 'rx': None, 'tx': None, 'bytes': 0}
    names = traffic.get('previous', {}).get('key', '').split('|')
    if not names or any(not name or '/' in name or name in ('.', '..') for name in names):
        return {'status': 'unavailable', 'rx': None, 'tx': None, 'bytes': 0}
    budget = Budget(names)
    result = {'status': 'ok', 'rx': None, 'tx': None}
    try:
        for direction in ('rx', 'tx'):
            start = time.monotonic()
            with concurrent.futures.ThreadPoolExecutor(max_workers=WORKERS) as pool:
                jobs = [pool.submit(transfer, direction, budget, start + 10) for _ in range(WORKERS)]
                try:
                    size = sum(job.result() for job in jobs)
                except Exception:
                    budget.stop.set()
                    raise
            elapsed = time.monotonic() - start
            if size <= 0 or elapsed <= 0:
                raise RuntimeError('No test data')
            result[direction] = size * 8 / elapsed / 1_000_000
    except Exception:
        result.update(status='error', rx=None, tx=None)
    result['bytes'] = budget.transferred
    result['wan_bytes'] = max(0, counters(names) - budget.start)
    return result


def attempt(state, now):
    # Reserve the next slot before starting: restarts never retry a partial test.
    state.update(next_due=now + INTERVAL, status='running', server=SERVER)
    save(state)
    try:
        result = measure()
    except Exception:
        result = {'status': 'error', 'rx': None, 'tx': None, 'bytes': 0}
    result['time'] = int(time.time() * 1000)
    state.setdefault('results', []).append(result)
    state['status'] = result['status']
    save(state)


def main():
    with open('/var/run/sandwich-speedtest.lock', 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        state = read_json(STATE)
        if state.get('status') == 'running':
            state['status'] = 'interrupted'
        state.setdefault('next_due', time.time() + 35)
        state.setdefault('server', SERVER)
        save(state)
        while True:
            now = time.time()
            # Recover schedule after a backward wall-clock correction.
            if state['next_due'] > now + INTERVAL:
                state['next_due'] = now + INTERVAL
                save(state)
            if now >= state['next_due']:
                attempt(state, now)
            time.sleep(5)


if __name__ == '__main__':
    main()
