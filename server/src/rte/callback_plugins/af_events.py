# AnsibleForms : a playbook's structured events, one JSON line each in the file AF_EVENTS_FILE
# names, next to the usual text output : a play starts, a task starts, a host's result (ok,
# changed, failed, skipped, unreachable), and the recap. The RTE reads the file as the playbook
# runs and the controller stores the events (job_events) : the job page draws its host-by-task grid,
# its timeline and its recap from them.
#
# Loaded without being enabled (CALLBACK_NEEDS_ENABLED False), as af_artifacts : the RTE puts its
# folder first in the callback plugins path, and it writes nothing when AF_EVENTS_FILE is not set.
# A result carries its message and a few fields (its summary), and the module's whole return (a
# task's details, what a click on a host's line of the output opens), whatever the job's verbosity,
# as on AWX. Its invocation (the module's arguments, as the task passed them) and Ansible's own keys
# (_ansible_*) are left out, the values of keys that look like a secret (password, secret, token,
# key...) are masked, and it is cut when it is too large. A task with no_log has its result censored
# by Ansible before it comes here, and the controller masks the job's own secret values when it stores it.
#
# It also holds the playbook between two tasks while the job is paused (7.10.0) : the RTE creates the
# file AF_PAUSE_FILE names when the controller asks for a pause, and removes it on a resume. The task
# running then finishes ; before the next one starts, the playbook waits here, its process alive (never
# a SIGSTOP : ssh and remote commands would time out underneath), says so in the output and in a
# "paused" event, and goes on once the file is gone. An abort stops it while it waits, as any time.
#
# A resumable playbook (a form with resumable: true) gets more : when AF_CHECKPOINT_FILE is set, it
# writes there, as JSON lines, per host the variables a resume needs (registered results, set_fact,
# include_vars) and, before each task, the playbook's progress : that task is its first unfinished
# one, and what would keep a resume from starting there (a pending handler, an add_host, a dynamic
# include before it, a duplicate or unnamed task, a block with rescue, serial batches, run_once,
# vars_prompt). The RTE sends them to the controller, which keeps them encrypted. When the playbook
# starts again after its runner restarted (--start-at-task, AF_RESUME_FILE), it sets the variables
# back at the first play's start, at the precedence they had (set_fact, register) ; the facts come
# back through the af_facts cache plugin.
from __future__ import annotations

import fnmatch
import json
import os
import re
import sys
import time

from ansible.plugins.callback import CallbackBase

DOCUMENTATION = """
name: af_events
type: aggregate
short_description: writes the playbook's events as JSON lines, for AnsibleForms
description:
  - Writes one JSON line per play start, task start, host result and the recap to the file the
    AF_EVENTS_FILE environment variable names.
"""

# the fields of a result kept on its event : enough to say what happened, never the whole return
RESULT_FIELDS = ("msg", "rc", "stderr", "changed", "skip_reason", "failed_when_result", "attempts")
# a text field cut at this length : the full text is in the output
MAX_TEXT = 2000
# the whole result, as a task's details show it (the job page, a click on a host's line) : at most
# this many characters of JSON ; past it, its long texts and lists are cut
MAX_RESULT = 65536
MAX_RESULT_TEXT = 8000
MAX_RESULT_ITEMS = 200
# the keys a result never keeps, at any depth : the module's arguments as the task passed them
# (a password, a token, a request's body and headers)
DROPPED_KEYS = ("invocation",)
# how often a paused playbook looks whether it may go on, in seconds
PAUSE_POLL = 0.5
# the task ansible adds to a play to gather its facts : a pause holds before the task after it
GATHER_ACTIONS = ("gather_facts", "ansible.builtin.gather_facts")
# what a resume cannot restore once it ran before the resume point (a resumable playbook)
DYNAMIC_INCLUDES = ("include_tasks", "include_role", "include", "ansible.builtin.include_tasks", "ansible.builtin.include_role", "ansible.builtin.include")
INVENTORY_CHANGES = ("add_host", "group_by", "ansible.builtin.add_host", "ansible.builtin.group_by")
SET_FACT_ACTIONS = ("set_fact", "ansible.builtin.set_fact", "ansible.legacy.set_fact")
INCLUDE_VARS_ACTIONS = ("include_vars", "ansible.builtin.include_vars", "ansible.legacy.include_vars")
# the keys whose values are masked, at any depth : those that look like a secret, as the controller's
# MASK_EXTRAVARS_REGEX (password|secret|token by default), with a request's own (authorization,
# cookie) and keys ; the controller's own pattern added when the RTE passes it (AF_EVENTS_MASK_REGEX)
SECRET_KEYS = "password|passwd|secret|token|key|authorization|cookie|credential"
MASK = "********"


def _secret_pattern():
    """The pattern a secret's key matches : the built-in one, and the controller's own when it is set and
    compiles (a JavaScript pattern the controller takes may not be one Python reads : then left out).

    Returns:
        A compiled regular expression, matched case-insensitively anywhere in a key.
    """
    extra = os.environ.get("AF_EVENTS_MASK_REGEX", "").strip()
    if extra:
        try:
            return re.compile(f"(?:{SECRET_KEYS})|(?:{extra})", re.IGNORECASE)
        except re.error:
            pass
    return re.compile(SECRET_KEYS, re.IGNORECASE)


SECRET_RE = _secret_pattern()


def _short(value):
    """Cuts a long text, leaves anything else as it is.

    Args:
        value: a field's value.

    Returns:
        The value, a text cut at MAX_TEXT characters.
    """
    if isinstance(value, str) and len(value) > MAX_TEXT:
        return value[:MAX_TEXT] + "..."
    return value


def _trim(value):
    """Cuts a result's long texts and lists, recursively, so its JSON stays readable and small.

    Args:
        value: a result or one of its values.

    Returns:
        The value, its texts at most MAX_RESULT_TEXT characters and its lists MAX_RESULT_ITEMS long.
    """
    if isinstance(value, str):
        return value if len(value) <= MAX_RESULT_TEXT else value[:MAX_RESULT_TEXT] + "..."
    if isinstance(value, list):
        cut = [_trim(v) for v in value[:MAX_RESULT_ITEMS]]
        if len(value) > MAX_RESULT_ITEMS:
            cut.append(f"... {len(value) - MAX_RESULT_ITEMS} more")
        return cut
    if isinstance(value, dict):
        return {k: _trim(v) for k, v in value.items()}
    return value


def _redact(value):
    """Leaves out what a stored result never keeps, recursively : the invocation (the module's
    arguments), and the value of every key that looks like a secret, masked.

    Args:
        value: a result or one of its values.

    Returns:
        A copy of the value, its secrets masked and its invocations left out.
    """
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            if str(k) in DROPPED_KEYS:
                continue
            # a secret's value masked whatever it is, an empty one left as it is (nothing to hide)
            if SECRET_RE.search(str(k)) and v not in (None, "", [], {}) and not isinstance(v, bool):
                out[k] = MASK
            else:
                out[k] = _redact(v)
        return out
    if isinstance(value, list):
        return [_redact(v) for v in value]
    return value


def _full(data):
    """A host's whole result, as its details show it : Ansible's own keys (_ansible_*) and its
    invocation left out, the values of its secret keys masked, cut when its JSON is longer than
    MAX_RESULT. Kept whatever the job's verbosity, as on AWX : a task with no_log has its result
    censored by Ansible before it comes here.

    Args:
        data: the result's dictionary.

    Returns:
        The result to keep, or None when there is none.
    """
    kept = _redact({k: v for k, v in (data or {}).items() if not str(k).startswith("_ansible")})
    if not kept:
        return None
    if len(json.dumps(kept, default=str, ensure_ascii=False)) > MAX_RESULT:
        kept = _trim(kept)
        if len(json.dumps(kept, default=str, ensure_ascii=False)) > MAX_RESULT:
            kept = {"msg": "The result is too large to keep", "keys": sorted(kept.keys())}
    return kept


class CallbackModule(CallbackBase):
    CALLBACK_VERSION = 2.0
    CALLBACK_TYPE = "aggregate"
    CALLBACK_NAME = "af_events"
    CALLBACK_NEEDS_ENABLED = False

    def __init__(self, *args, **kwargs):
        """Opens the events file, when one is named."""
        super().__init__(*args, **kwargs)
        self._path = os.environ.get("AF_EVENTS_FILE")
        self._handle = None
        self._play = ""
        self._task = ""
        self._task_uuid = ""
        # when each host started the current task : a result's duration
        self._started = {}
        # the file whose presence holds the playbook before its next task (a pause), and the last
        # task that started : the one it paused after
        self._pause_path = os.environ.get("AF_PAUSE_FILE")
        self._last_task = ""
        # a resumable playbook : its checkpoints, and the variables a resume restores
        self._ck = None
        self._ck_path = os.environ.get("AF_CHECKPOINT_FILE")
        self._resume_path = os.environ.get("AF_RESUME_FILE")
        self._restored = False
        # the task names started so far (a resume point's name must be its own), what keeps a resume
        # from any later point (blocked), what keeps it within the current play (play_blockers), the
        # handlers notified and not run, the hosts failed (a resume leaves them out)
        self._names = []
        self._blocked = []
        self._play_blockers = []
        self._pending_handlers = set()
        self._failed_hosts = set()
        if self._ck_path:
            try:
                self._ck = open(self._ck_path, "a", encoding="utf-8")
            except OSError as error:
                self._display.warning(f"AnsibleForms could not write the playbook's checkpoints : {error}")
        if self._path:
            try:
                self._handle = open(self._path, "a", encoding="utf-8")
            except OSError as error:
                self._display.warning(f"AnsibleForms could not write the playbook's events : {error}")

    def _emit(self, kind, **fields):
        """Writes one event as a JSON line, at once (the RTE reads the file as it grows).

        Args:
            kind: the event's type (play, task, ok, changed, failed, skipped, unreachable, stats).
            fields: its fields.
        """
        if not self._handle:
            return
        event = {"type": kind, "time": round(time.time(), 3), "play": self._play, "task": self._task}
        event.update({k: v for k, v in fields.items() if v is not None})
        try:
            # non-ASCII kept as it is (ensure_ascii False) : escaped as \uXXXX, a secret with an
            # accent would no longer match its value when the controller masks the output
            line = json.dumps(event, default=str, ensure_ascii=False)
            try:
                line.encode("utf-8")
            except UnicodeEncodeError:
                # a text ansible could not decode (a lone surrogate) : that one event escaped, as before
                line = json.dumps(event, default=str)
            self._handle.write(line + "\n")
            self._handle.flush()
        except OSError:
            self._handle = None

    def v2_playbook_on_play_start(self, play):
        """A play starts : a resumed playbook gets its variables back at the first one ; a resumable
        one notes what of this play a resume could not restore.

        Args:
            play: the play.
        """
        self._play = play.get_name().strip()
        self._task = ""
        self._emit("play")
        if self._resume_path and not self._restored:
            self._restored = True
            self._restore(play)
        if self._ck:
            self._play_blockers = self._blockers_of_play(play)
            self._pending_handlers = set()

    # ─── a resumable playbook's checkpoints ──────────────────────────────────

    def _ck_write(self, kind, **fields):
        """Writes one checkpoint as a JSON line, at once (the RTE reads the file as it grows).

        Args:
            kind: facts, vars or progress.
            fields: its fields (host, value).
        """
        if not self._ck:
            return
        try:
            self._ck.write(json.dumps({"type": kind, **fields}, default=str, ensure_ascii=False) + "\n")
            self._ck.flush()
        except (OSError, TypeError, ValueError):
            pass

    @staticmethod
    def _blockers_of_play(play):
        """What of a play a resume cannot restore : its serial batches, its vars_prompt, a strategy
        other than linear (its tasks do not end together).

        Args:
            play: the play.

        Returns:
            The reasons, as texts.
        """
        out = []
        serial = getattr(play, "serial", None) or []
        if serial and [str(s) for s in serial] not in (["0"], ["100%"]):
            out.append("its play runs in serial batches")
        if getattr(play, "vars_prompt", None):
            out.append("its play has vars_prompt")
        strategy = getattr(play, "strategy", None)
        if strategy and strategy not in ("linear", "ansible.builtin.linear"):
            out.append(f"its play's strategy is {strategy}")
        return out

    @staticmethod
    def _in_rescue_block(task):
        """Whether a task is in a block with rescue or always : its state cannot be restored.

        Args:
            task: the task.

        Returns:
            True when one of its blocks has a rescue or an always.
        """
        parent = getattr(task, "_parent", None)
        seen = 0
        while parent is not None and seen < 50:
            if getattr(parent, "rescue", None) or getattr(parent, "always", None):
                return True
            parent = getattr(parent, "_parent", None)
            seen += 1
        return False

    def _progress(self, task):
        """Writes the playbook's progress before a task : it is the first unfinished one, a resume
        starts there (--start-at-task) unless something before it cannot be restored.

        Args:
            task: the task about to start.
        """
        name = getattr(task, "name", "") or ""
        reasons = list(self._blocked) + list(self._play_blockers)
        restart = False
        if self._pending_handlers:
            reasons.append("a handler was notified and has not run yet")
        if getattr(task, "action", "") in GATHER_ACTIONS and name == "Gathering Facts":
            # a play gathers its facts : a resume can only start the playbook again from its start
            if self._names:
                reasons.append("it stopped while a play gathered its facts")
            else:
                restart = True
            name = ""
        elif not name:
            reasons.append(f"its next task ({task.get_name()}) has no name")
        elif "{{" in name or "{%" in name:
            reasons.append(f"the name of its next task ({name}) is templated")
        elif any(n == name or fnmatch.fnmatch(n, name) for n in self._names):
            reasons.append(f"the name of its next task ({name}) is used twice")
        if name and self._in_rescue_block(task):
            reasons.append(f"its next task ({name}) is in a block with rescue or always")
        self._ck_write(
            "progress",
            value={"next": name, "play": self._play, "blockers": reasons, "failed": sorted(self._failed_hosts), "restart": restart},
        )

    def _note_task(self, task):
        """Notes what a task that starts means for a later resume point : its name, and what of it
        could not be restored (an add_host or group_by, a dynamic include, a run_once).

        Args:
            task: the task.
        """
        name = getattr(task, "name", "") or ""
        if name:
            self._names.append(name)
        action = getattr(task, "action", "")
        label = name or task.get_name()
        if action in INVENTORY_CHANGES:
            self._blocked.append(f"task {label} changes the inventory ({action})")
        elif action in DYNAMIC_INCLUDES:
            self._blocked.append(f"task {label} includes tasks dynamically ({action})")
        if getattr(task, "run_once", False):
            self._blocked.append(f"task {label} runs once (run_once)")

    @staticmethod
    def _layers(result):
        """The variables a result sets on its host, as ansible applies them : registered values,
        set_fact and include_vars (not the cacheable facts : the af_facts cache plugin keeps those).

        Args:
            result: a host's result.

        Returns:
            A dictionary of the variables, empty when it sets none.
        """
        out = {}
        utr = getattr(result, "_CallbackTaskResult__utr", None)
        if utr is not None:
            # ansible-core 2.19 and later : what the task registers, layer by layer
            pending = getattr(getattr(utr, "pending_changes", None), "register_host_variables", None) or {}
            for layer, values in sorted(pending.items()):
                if getattr(layer, "name", "") in ("INCLUDE_VARS", "EPHEMERAL_FACT", "REGISTER_VARS") and values:
                    out.update(dict(values))
            out.update(dict(getattr(utr, "registered_values", None) or {}))
            return out
        # before : the result's own facts for set_fact and include_vars, and its register
        task = getattr(result, "_task", None)
        data = getattr(result, "_result", None) or {}
        if getattr(task, "action", "") in SET_FACT_ACTIONS + INCLUDE_VARS_ACTIONS and isinstance(data.get("ansible_facts"), dict):
            out.update(data["ansible_facts"])
        register = getattr(task, "register", None)
        if isinstance(register, str) and register:
            out[register] = {k: v for k, v in data.items() if not str(k).startswith("_ansible")}
        return out

    def _record(self, result, failed=False):
        """Records what a host's result sets on it (a resumable playbook), and a host that failed.

        Args:
            result: the host's result.
            failed: it failed, and the play goes on without it.
        """
        if not self._ck:
            return
        host = result._host.get_name()
        if failed:
            self._failed_hosts.add(host)
            return
        # a host that goes on (a rescue, a retry) is no longer one a resume leaves out
        self._failed_hosts.discard(host)
        # a change notifies its handlers : pending until they ran (ansible says nothing of it to a
        # callback outside the handlers' own run)
        task = getattr(result, "_task", None)
        if (getattr(result, "_result", None) or {}).get("changed") and getattr(task, "notify", None):
            notify = task.notify if isinstance(task.notify, list) else [task.notify]
            self._pending_handlers.update(str(n) for n in notify if n)
        try:
            values = self._layers(result)
        except Exception:  # noqa: BLE001 - a checkpoint is never a reason to stop the playbook
            values = {}
        if values:
            self._ck_write("vars", host=host, value=values)

    def _restore(self, play):
        """Sets back the variables of a resumed playbook (AF_RESUME_FILE), per host, at the precedence
        they had : what set_fact and register set.

        Args:
            play: the first play.
        """
        try:
            with open(self._resume_path, "r", encoding="utf-8") as handle:
                saved = (json.load(handle) or {}).get("vars") or {}
        except (OSError, ValueError):
            return
        manager = play.get_variable_manager() if hasattr(play, "get_variable_manager") else None
        if manager is None or not isinstance(saved, dict):
            return
        restored = 0
        for host, values in saved.items():
            if isinstance(values, dict) and values:
                manager.set_nonpersistent_facts(str(host), values)
                restored += 1
        self._display.display(f"changed: [Restored the variables of {restored} host(s) from the checkpoints]")

    def _pause_wanted(self):
        """Whether the job is paused : the RTE created the pause file.

        Returns:
            The pause file's content (who paused it, as JSON) when it is there, else None.
        """
        if not self._pause_path:
            return None
        try:
            with open(self._pause_path, "r", encoding="utf-8") as handle:
                return handle.read()
        except OSError:
            return None

    @staticmethod
    def _who(text):
        """Who a pause file names (its by field), when it names someone.

        Args:
            text: the file's content, JSON.

        Returns:
            The name, or an empty text.
        """
        try:
            return str((json.loads(text or "{}") or {}).get("by") or "")
        except (ValueError, AttributeError):
            return ""

    @staticmethod
    def _flush_output():
        """Flushes the playbook's stdout and stderr : a pipe holds what was written until a block
        is full, and a paused playbook writes nothing more for a while."""
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.flush()
            except (OSError, ValueError):
                pass

    def _hold(self, task):
        """Waits before a task while the job is paused : says it once, in the output and as a paused
        event, then looks every PAUSE_POLL seconds whether the pause file is gone, and says it goes on.

        Args:
            task: the task that waits to start.
        """
        text = self._pause_wanted()
        if text is None:
            return
        # the implicit fact gathering of a play : it runs, the pause holds before the task after it
        if getattr(task, "action", "") in GATHER_ACTIONS and getattr(task, "name", "") == "Gathering Facts":
            return
        by = self._who(text)
        # who paused it, as Resumed by says who resumed it ; the event below carries where too
        self._display.display(f"changed: [Paused{' by ' + by if by else ''}]")
        self._emit("paused", data={"after": self._last_task, "next": (task.get_name() or "").strip(), "by": by or None})
        # what the playbook wrote so far reaches the job's output now, not when it goes on (its
        # stdout is a pipe, written in blocks)
        self._flush_output()
        while self._pause_wanted() is not None:
            time.sleep(PAUSE_POLL)
        # who resumed it, when the RTE said (a file beside the pause file)
        resumed = ""
        try:
            with open(self._pause_path + ".resumed", "r", encoding="utf-8") as handle:
                resumed = self._who(handle.read())
            os.unlink(self._pause_path + ".resumed")
        except OSError:
            pass
        self._display.display(f"changed: [Resumed{' by ' + resumed if resumed else ''}]")
        self._flush_output()
        self._emit("resumed", data={"by": resumed or None})

    def _pause_wanted(self):
        """Whether the job is paused : the RTE created the pause file.

        Returns:
            The pause file's content (who paused it, as JSON) when it is there, else None.
        """
        if not self._pause_path:
            return None
        try:
            with open(self._pause_path, "r", encoding="utf-8") as handle:
                return handle.read()
        except OSError:
            return None

    @staticmethod
    def _who(text):
        """Who a pause file names (its by field), when it names someone.

        Args:
            text: the file's content, JSON.

        Returns:
            The name, or an empty text.
        """
        try:
            return str((json.loads(text or "{}") or {}).get("by") or "")
        except (ValueError, AttributeError):
            return ""

    @staticmethod
    def _flush_output():
        """Flushes the playbook's stdout and stderr : a pipe holds what was written until a block
        is full, and a paused playbook writes nothing more for a while."""
        for stream in (sys.stdout, sys.stderr):
            try:
                stream.flush()
            except (OSError, ValueError):
                pass

    def _hold(self, task):
        """Waits before a task while the job is paused : says it once, in the output and as a paused
        event, then looks every PAUSE_POLL seconds whether the pause file is gone, and says it goes on.

        Args:
            task: the task that waits to start.
        """
        text = self._pause_wanted()
        if text is None:
            return
        # the implicit fact gathering of a play : it runs, the pause holds before the task after it
        if getattr(task, "action", "") in GATHER_ACTIONS and getattr(task, "name", "") == "Gathering Facts":
            return
        by = self._who(text)
        # who paused it, as Resumed by says who resumed it ; the event below carries where too
        self._display.display(f"changed: [Paused{' by ' + by if by else ''}]")
        self._emit("paused", data={"after": self._last_task, "next": (task.get_name() or "").strip(), "by": by or None})
        # what the playbook wrote so far reaches the job's output now, not when it goes on (its
        # stdout is a pipe, written in blocks)
        self._flush_output()
        while self._pause_wanted() is not None:
            time.sleep(PAUSE_POLL)
        # who resumed it, when the RTE said (a file beside the pause file)
        resumed = ""
        try:
            with open(self._pause_path + ".resumed", "r", encoding="utf-8") as handle:
                resumed = self._who(handle.read())
            os.unlink(self._pause_path + ".resumed")
        except OSError:
            pass
        self._display.display(f"changed: [Resumed{' by ' + resumed if resumed else ''}]")
        self._flush_output()
        self._emit("resumed", data={"by": resumed or None})

    def v2_playbook_on_task_start(self, task, is_conditional):
        """A task starts on the play's hosts : first held there while the job is paused.

        Args:
            task: the task.
            is_conditional: whether it runs only on some hosts.
        """
        if self._ck:
            self._progress(task)
        self._hold(task)
        if self._ck:
            self._note_task(task)
        self._last_task = task.get_name().strip()
        self._task = task.get_name().strip()
        self._task_uuid = task._uuid
        self._started = {}
        self._emit("task", action=task.action)

    def v2_playbook_on_handler_task_start(self, task):
        """A handler starts : a task like the others ; no resume point while it runs.

        Args:
            task: the handler.
        """
        self._hold(task)
        if self._ck:
            # the handler, by its name or a topic it listens to
            listen = getattr(task, "listen", None) or []
            for name in [task.get_name(), getattr(task, "name", ""), *(listen if isinstance(listen, list) else [listen])]:
                self._pending_handlers.discard(str(name))
            self._ck_write("progress", value={"next": "", "play": self._play, "blockers": ["it stopped while a handler ran"], "failed": sorted(self._failed_hosts), "restart": False})
        self._last_task = task.get_name().strip()
        self._task = task.get_name().strip()
        self._task_uuid = task._uuid
        self._started = {}
        self._emit("task", action=task.action)

    def v2_playbook_on_notify(self, handler, host):
        """A handler is notified : a resume point before it runs would lose it.

        Args:
            handler: the handler.
            host: the host that notified it.
        """
        if self._ck:
            self._pending_handlers.add(handler.get_name())

    def v2_playbook_on_include(self, included_file):
        """Tasks included dynamically : a resume point after them cannot find them.

        Args:
            included_file: the included file.
        """
        if self._ck:
            self._blocked.append(f"tasks were included dynamically ({os.path.basename(str(getattr(included_file, '_filename', '')))})")

    def v2_runner_on_start(self, host, task):
        """A host starts the task : its duration counts from here.

        Args:
            host: the host.
            task: the task.
        """
        self._started[host.get_name()] = time.time()

    def _result(self, kind, result):
        """A host's result.

        Args:
            kind: ok, changed, failed, skipped or unreachable.
            result: the task's result for that host.
        """
        host = result._host.get_name()
        data = result._result or {}
        began = self._started.pop(host, None)
        self._emit(kind, host=host, duration=round(time.time() - began, 3) if began else None, start=round(began, 3) if began else None, **self._fields(result, data))

    def _fields(self, result, data):
        """What a host's result or loop item says : its summary, its item, its module and its whole
        result (its details).

        Args:
            result: the task's result for that host.
            data: its dictionary.

        Returns:
            The event's fields.
        """
        fields = {k: _short(data[k]) for k in RESULT_FIELDS if k in data}
        item = data.get("item") if "item" in data else None
        task = getattr(result, "_task", None)
        # a loop's item that is a dictionary or a list : as JSON, its secret keys masked, non-ASCII
        # kept as it is so the controller's mask still finds a secret's value in it
        if item is not None and not isinstance(item, (str, int, float, bool)):
            item = json.dumps(_redact(item), default=str, ensure_ascii=False)
        return {
            "item": _short(item) if item is not None else None,
            "data": fields or None,
            "action": getattr(task, "action", None),
            "result": _full(data),
        }

    def _item(self, status, result):
        """One item of a loop : a line of the output of its own, with its details.

        Args:
            status: ok, changed, failed or skipped.
            result: the item's result.
        """
        data = result._result or {}
        self._emit("item", host=result._host.get_name(), status=status, **self._fields(result, data))

    def v2_runner_item_on_ok(self, result):
        """A loop's item was ok, or changed something.

        Args:
            result: the item's result.
        """
        self._item("changed" if (result._result or {}).get("changed") else "ok", result)

    def v2_runner_item_on_failed(self, result):
        """A loop's item failed.

        Args:
            result: the item's result.
        """
        self._item("failed", result)

    def v2_runner_item_on_skipped(self, result):
        """A loop's item was skipped.

        Args:
            result: the item's result.
        """
        self._item("skipped", result)

    def v2_runner_on_ok(self, result):
        """A host's result was ok, or changed something.

        Args:
            result: the result.
        """
        self._result("changed" if (result._result or {}).get("changed") else "ok", result)
        self._record(result)

    def v2_runner_on_failed(self, result, ignore_errors=False):
        """A host's task failed.

        Args:
            result: the result.
            ignore_errors: the task ignores errors : the play goes on.
        """
        self._result("failed", result)
        if ignore_errors:
            self._emit("ignored", host=result._host.get_name())
        self._record(result, failed=not ignore_errors)

    def v2_runner_on_skipped(self, result):
        """A host skipped the task.

        Args:
            result: the result.
        """
        self._result("skipped", result)
        self._record(result)

    def v2_runner_on_unreachable(self, result):
        """A host could not be reached.

        Args:
            result: the result.
        """
        self._result("unreachable", result)
        self._record(result, failed=True)

    def v2_playbook_on_stats(self, stats):
        """The recap : per host, how many tasks were ok, changed, failed...

        Args:
            stats: the playbook's stats.
        """
        hosts = {}
        for host in sorted(stats.processed.keys()):
            summary = stats.summarize(host)
            hosts[host] = {k: summary.get(k, 0) for k in ("ok", "changed", "unreachable", "failures", "skipped", "rescued", "ignored")}
        self._task = ""
        self._emit("stats", data=hosts)
        if self._handle:
            try:
                self._handle.close()
            except OSError:
                pass
            self._handle = None
