"""Which provider serves a call, and the per-request bookkeeping around it (plan 3.2-3.4).

- The backend picks the provider for a whole job (GET /llm/status, then X-LLM-Provider on every call of that job)
  so one job never mixes providers. The service honours the header unless that provider is hard-down (no key,
  daily budget used up, or cooling down longer than LLM_MAX_WAIT_SECONDS); then it uses the next one and the
  request is marked mixed_models.
- Without the header (eval runs, older callers) the preferred provider is used unless its estimated wait is over
  LLM_FAILOVER_WAIT_SECONDS.
- A call larger than a provider's per-request budget (e.g. Groq free tier, 6000 tokens) goes to a provider it fits,
  header or not, and a call that fails on its provider (after that provider's retries) is tried once more on the
  next live provider that fits. Either way the request is marked mixed_models. An explicit single-provider
  LLM_PROVIDERS list still never fails over.
- Every call's metadata (never content) is collected per request and returned to the backend in the X-LLM-Usage
  response header, which feeds its llm_calls table.
"""
from __future__ import annotations

import contextvars
import itertools
import json
from functools import lru_cache

from app.config import get_settings
from app.llm.limiter import AIBusy, Limiter
from app.llm.providers import ProviderSpec, load_providers

requested_provider: contextvars.ContextVar[str | None] = contextvars.ContextVar("requested_provider", default=None)
call_log: contextvars.ContextVar[list | None] = contextvars.ContextVar("call_log", default=None)


class Gateway:
    def __init__(self, settings=None, clock=None):
        self.settings = settings or get_settings()
        self.providers: dict[str, ProviderSpec] = load_providers(self.settings)
        kw = {"clock": clock} if clock else {}
        self.limiters = {name: Limiter(name, spec.limits, **kw) for name, spec in self.providers.items()}
        self._turn = itertools.count()

    def _order(self) -> list[str]:
        """Providers in preference order, with the Groq keys (groq, groq_2..groq_5) taking turns: each call starts at
        the next key, so the per-minute limits of all keys are used, not just the first one's."""
        names = list(self.providers)
        keys = [n for n in names if n.startswith("groq")]
        if len(keys) > 1:
            i = next(self._turn) % len(keys)
            turn = iter(keys[i:] + keys[:i])
            names = [next(turn) if n.startswith("groq") else n for n in names]
        return names

    def hard_down(self, name: str) -> bool:
        spec = self.providers.get(name)
        if not spec or not spec.available:
            return True
        st = self.limiters[name].status()
        return (st["tokens_left_today"] is not None and st["tokens_left_today"] <= 0) or \
               (st["requests_left_today"] is not None and st["requests_left_today"] <= 0) or \
               st["cooldown_seconds"] > self.settings.LLM_MAX_WAIT_SECONDS

    def fits(self, name: str, est_tokens: int) -> bool:
        """Whether one call of est_tokens is within this provider's per-request budget."""
        return est_tokens <= self.providers[name].max_request_tokens

    def choose(self, est_tokens: int, exclude: frozenset[str] | set[str] = frozenset()) -> str:
        """The provider for this call; see the module docstring. A provider whose per-request budget the call
        exceeds is skipped (even when requested) in favour of one it fits; if it fits none, the live provider with
        the largest budget is returned and the caller raises RequestTooLarge (the input must be chunked).
        `exclude` drops providers that already failed this call (runtime failover)."""
        names = [n for n in self._order() if n not in exclude]
        wanted = requested_provider.get()
        if wanted and wanted.startswith("groq"):  # the backend pins Groq for the job; which key serves it is ours to pick
            keys = [n for n in names if n.startswith("groq") and not self.hard_down(n) and self.fits(n, est_tokens)]
            if keys:  # stay on Groq (one model per job): the key with the shortest wait, ties in turn order
                return min(keys, key=lambda n: self.limiters[n].estimate_wait(est_tokens))
        if wanted in names and not self.hard_down(wanted) and self.fits(wanted, est_tokens):
            return wanted
        live = [n for n in names if not self.hard_down(n)]
        if not live:
            first = names[0] if names else next(iter(self.providers))
            raise AIBusy(first, self.limiters[first].estimate_wait(est_tokens) or 60.0)
        fitting = [n for n in live if self.fits(n, est_tokens)]
        if not fitting:
            return max(live, key=lambda n: self.providers[n].max_request_tokens)
        if wanted is None:
            for name in fitting:
                if self.limiters[name].estimate_wait(est_tokens) <= self.settings.LLM_FAILOVER_WAIT_SECONDS:
                    return name
        return fitting[0]

    def fallback(self, est_tokens: int, exclude: set[str]) -> str | None:
        """Another live provider this call fits, after the ones in `exclude` failed it; None if there is none."""
        for name in self.providers:
            if name not in exclude and not self.hard_down(name) and self.fits(name, est_tokens):
                return name
        return None

    def status(self, tokens: int) -> dict:
        """For GET /llm/status: per provider, in preference order."""
        out = []
        for name, spec in self.providers.items():
            st = self.limiters[name].status()
            out.append({"provider": name, "model": spec.model, "available": spec.available, "hard_down": self.hard_down(name),
                        "estimated_wait_seconds": round(self.limiters[name].estimate_wait(tokens), 1) if spec.available else None,
                        **st})
        return {"providers": out, "failover_wait_seconds": self.settings.LLM_FAILOVER_WAIT_SECONDS}


@lru_cache
def get_gateway() -> Gateway:
    return Gateway()


def record_call(meta: dict) -> None:
    log = call_log.get()
    if log is not None:
        log.append(meta)


def usage_header(calls: list[dict]) -> str:
    """Compact JSON for X-LLM-Usage: metadata only (node, provider, model, tokens, timings, attempts, status)."""
    keep = ("node", "provider", "model", "input_tokens", "output_tokens", "wait_ms", "duration_ms", "attempts",
            "rate_limited", "status")
    rows = [{k: c.get(k) for k in keep} for c in calls]
    # groq_2..groq_5 are more keys for the same Groq model, so they do not make a request mixed
    providers = {c["provider"].split("_")[0] for c in calls if c.get("provider")}
    return json.dumps({"calls": rows, "mixed_models": len(providers) > 1}, separators=(",", ":"))
