# AnsibleForms : the fact cache of a resumable playbook (a form with resumable: true, 7.10.0). Each
# host's facts - gathered, and set by set_fact or include_vars with cacheable - are kept in memory as
# ansible's own memory cache does, and each change is written as a JSON line to the checkpoints file
# AF_CHECKPOINT_FILE names : the RTE reads it as it grows and sends it to the controller, which keeps
# it in its database, encrypted (job_checkpoints). When the playbook starts again after its runner
# restarted, the facts it had come back from AF_RESUME_FILE, which the RTE writes from the controller's
# checkpoints before the playbook starts.
#
# The RTE sets it (ANSIBLE_CACHE_PLUGIN=af_facts, its folder in ANSIBLE_CACHE_PLUGINS) for a resumable
# playbook only : a fact cache the playbook's own ansible.cfg names is not used then.
from __future__ import annotations

import json
import os

from ansible.plugins.cache import BaseCacheModule

DOCUMENTATION = """
name: af_facts
short_description: AnsibleForms checkpoints of the facts of a resumable playbook
description:
  - Keeps each host's facts in memory, writes every change to the file AF_CHECKPOINT_FILE names, and
    starts with the facts AF_RESUME_FILE holds, when it names one.
"""


class CacheModule(BaseCacheModule):
    # a cache in memory, as ansible's own : no key munging, no JSON wrapping
    _persistent = False

    def __init__(self, *args, **kwargs):
        """Starts with the facts a resume restores, and opens the checkpoints file."""
        super().__init__(*args, **kwargs)
        self._cache = {}
        self._out = None
        resume = os.environ.get("AF_RESUME_FILE")
        if resume:
            try:
                with open(resume, "r", encoding="utf-8") as handle:
                    facts = (json.load(handle) or {}).get("facts") or {}
                if isinstance(facts, dict):
                    self._cache = {str(h): v for h, v in facts.items() if isinstance(v, dict)}
            except (OSError, ValueError):
                pass
        path = os.environ.get("AF_CHECKPOINT_FILE")
        if path:
            try:
                self._out = open(path, "a", encoding="utf-8")
            except OSError:
                self._out = None

    def _write(self, host, value):
        """Writes one host's facts as a checkpoint line (none : removed).

        Args:
            host: the host.
            value: its facts, or None.
        """
        if not self._out:
            return
        try:
            self._out.write(json.dumps({"type": "facts", "host": host, "value": value}, default=str, ensure_ascii=False) + "\n")
            self._out.flush()
        except (OSError, TypeError, ValueError):
            pass

    def get(self, key):
        return self._cache[key]

    def set(self, key, value):
        self._cache[key] = value
        self._write(key, value)

    def keys(self):
        return list(self._cache.keys())

    def contains(self, key):
        return key in self._cache

    def delete(self, key):
        del self._cache[key]
        self._write(key, None)

    def flush(self):
        for key in list(self._cache.keys()):
            self._write(key, None)
        self._cache = {}
