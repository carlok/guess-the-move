# SPDX-License-Identifier: AGPL-3.0-or-later
"""Entry point: `uvicorn --factory api.main:build_app`. Everything is configured by environment variables so the same
image runs anywhere:

  GTM_API_ENGINE        UCI engine command (default /usr/local/bin/stockfish)
  GTM_API_ENGINES       size of the engine pool, one process each (default 2)
  GTM_API_MAIA          maia3 | none (default maia3)   GTM_API_MAIA_MODEL maia3-5m | maia3-23m | maia3-79m
  MAIA2_HOME            directory for the downloaded weights (the name is old; deployments set it)
  GTM_API_TRUST_PROXY   1 when behind our nginx (client address from X-Forwarded-For)
  VALKEY_URL            optional shared cache, e.g. redis://valkey:6379 (absent: in-process LRU only)
"""

from __future__ import annotations

import logging
import os
import shlex

from .app import Settings, create_app
from .backends import EnginePool, MaiaRunner
from .cache import LRUCache, ValkeyCache


def build_app():
    from pipeline.backends import Maia3Backend, StockfishBackend

    logging.basicConfig(level=os.environ.get("GTM_API_LOG", "INFO"), format="%(asctime)s %(name)s %(message)s")
    settings = Settings(trust_proxy=os.environ.get("GTM_API_TRUST_PROXY") == "1")
    which = os.environ.get("GTM_API_MAIA", "maia3") or "none"
    if which not in ("maia3", "none"):  # checked before any engine starts
        raise ValueError(f"GTM_API_MAIA must be maia3 or none, not {which!r} (Maia-2 was removed)")
    command = shlex.split(os.environ.get("GTM_API_ENGINE", "/usr/local/bin/stockfish"))
    backends = [StockfishBackend(command, nodes=settings.nodes_default) for _ in range(int(os.environ.get("GTM_API_ENGINES", "2")))]
    maia = None
    if which == "maia3":
        home = os.environ.get("MAIA2_HOME", "./maia2_models")
        maia = MaiaRunner(Maia3Backend(model=os.environ.get("GTM_API_MAIA_MODEL", "maia3-23m"), cache_dir=home))
    cache = LRUCache(settings.cache_size)
    if os.environ.get("VALKEY_URL"):
        import valkey.asyncio as valkey

        cache = ValkeyCache(valkey.from_url(os.environ["VALKEY_URL"]), fallback=cache)
    pool = EnginePool(backends)
    return create_app(pool, maia, settings=settings, cache=cache, on_close=pool.close)
