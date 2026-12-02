"""Scalability check for AI calls: requests beyond provider capacity are queued (first come, first served), not rejected.

Runs the AI service's real Limiter with many threads at once (the AI service runs extraction nodes in worker
threads). No LLM is called; each "call" just holds its slot for a short time.

    cd services/ai-extraction && python -m pytest -q ../../tests/nonfunctional/ai_queue
"""
import threading
import time

import pytest

from app.llm.limiter import AIBusy, Limiter, Limits

CALLERS = 12
CAPACITY = 3          # calls in flight at once
CALL_SECONDS = 0.2    # time each call holds its slot


def run_callers(limiter, callers, max_wait):
    in_flight = 0
    peak = 0
    lock = threading.Lock()
    served, busy, waits = [], [], []
    started = threading.Barrier(callers)

    def caller(i):
        nonlocal in_flight, peak
        started.wait()
        time.sleep(i * 0.005)  # arrive in index order
        try:
            lease = limiter.acquire(tokens=500, max_wait=max_wait)
            waits.append(lease.waited)
        except AIBusy as exc:
            busy.append((i, exc.retry_after))
            return
        with lock:
            in_flight += 1
            peak = max(peak, in_flight)
            served.append(i)
        time.sleep(CALL_SECONDS)
        with lock:
            in_flight -= 1
        limiter.release(lease, actual_tokens=480)

    threads = [threading.Thread(target=caller, args=(i,)) for i in range(callers)]
    t0 = time.monotonic()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    return served, busy, peak, time.monotonic() - t0, waits


def test_calls_beyond_capacity_wait_and_none_is_rejected_or_starved():
    limiter = Limiter("groq", Limits(concurrency=CAPACITY))
    served, busy, peak, elapsed, waits = run_callers(limiter, CALLERS, max_wait=30)

    assert busy == []                         # nobody rejected
    assert sorted(served) == list(range(CALLERS))
    assert peak == CAPACITY                   # never more than the capacity at once
    # no starvation: the longest wait is about the rounds ahead of the last caller (3 rounds of 0.2 s)
    assert max(waits) < (CALLERS / CAPACITY) * CALL_SECONDS + 0.5
    # 12 calls, 3 at a time, 0.2 s each: about 4 rounds
    assert CALLERS / CAPACITY * CALL_SECONDS * 0.9 <= elapsed < 3


def test_token_budget_per_minute_is_never_exceeded():
    limiter = Limiter("groq", Limits(tpm=8000))
    leases = [limiter.acquire(tokens=2000, max_wait=0) for _ in range(4)]   # 8,000 tokens: exactly the budget
    with pytest.raises(AIBusy) as exc:
        limiter.acquire(tokens=2000, max_wait=0)                           # would exceed it
    assert 0 < exc.value.retry_after <= 60                                 # told when to come back
    assert limiter.status()["tokens_last_minute"] == 8000
    for lease in leases:
        limiter.release(lease)


def test_a_caller_that_cannot_wait_is_told_when_to_retry_instead_of_failing():
    limiter = Limiter("groq", Limits(concurrency=1))
    served, busy, peak, _, _ = run_callers(limiter, 4, max_wait=0.05)

    assert len(served) >= 1 and peak == 1
    assert busy, "callers with a very short wait should get a busy answer"
    assert all(retry_after >= 0 for _, retry_after in busy)
