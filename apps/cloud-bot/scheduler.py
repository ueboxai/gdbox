"""Scheduler: the only process that starts and stops runners.

A workstation with open tasks gets a runner; the runner exits on its own when idle. If a runner
exits while it still owns a task, the task goes back to the queue (resumed from its checkpoint)
and the runner is started again after a backoff, so one broken workstation cannot spin.

How a runner is started is the administrator's choice, in `runner.json` in the state directory:

    {"command": ["docker", "run", "--rm", "-e", "GDBOX_SERVER_URL", "-e", "GDBOX_RUNNER_TOKEN",
                 "-e", "GDBOX_MODEL_URL", "-e", "GDBOX_WORKSTATION", "gdbox-runner:dev"]}

The runner receives its address and credential in the environment, never on the command line.
"""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

import store as model

BACKOFF = (5, 15, 60, 300)


def load_command(path):
    config = json.loads(Path(path).read_text(encoding="utf-8"))
    command = config.get("command")
    if not isinstance(command, list) or not command or not all(isinstance(a, str) for a in command):
        raise ValueError("runner.json 的 command 必须是非空的字符串数组")
    return command, {str(k): str(v) for k, v in (config.get("env") or {}).items()}


class Scheduler:
    def __init__(self, store, command, server_url, model_url, extra_env=None, popen=subprocess.Popen):
        self.store = store
        self.command = command
        self.server_url = server_url
        self.model_url = model_url
        self.extra_env = extra_env or {}
        self.popen = popen
        self.running = {}
        self.failures = {}
        self.not_before = {}

    def launch(self, workstation):
        token = self.store.issue_runner(workstation)
        # `{workstation}` in runner.json gives each workstation its own data and project directory.
        fill = lambda value: value.replace("{workstation}", workstation)  # noqa: E731
        env = {**os.environ, **{k: fill(v) for k, v in self.extra_env.items()},
               "GDBOX_SERVER_URL": self.server_url, "GDBOX_MODEL_URL": self.model_url,
               "GDBOX_REPO_URL": f"{self.server_url.rstrip('/')}/git/{workstation}.git",
               "GDBOX_RUNNER_TOKEN": token, "GDBOX_WORKSTATION": workstation}
        self.running[workstation] = self.popen([fill(a) for a in self.command], env=env, stdin=subprocess.DEVNULL)

    def reap(self, workstation, process):
        code = process.poll()
        if code is None:
            return False
        del self.running[workstation]
        # Whatever the runner was holding is no longer being worked on.
        self.store.recover(workstation)
        if code == 0:
            self.failures.pop(workstation, None)
        else:
            self.back_off(workstation)
        return True

    def back_off(self, workstation):
        count = self.failures.get(workstation, 0)
        self.failures[workstation] = count + 1
        self.not_before[workstation] = time.monotonic() + BACKOFF[min(count, len(BACKOFF) - 1)]

    def tick(self):
        for workstation, process in list(self.running.items()):
            self.reap(workstation, process)
        for workstation in self.store.runnable():
            if workstation in self.running or time.monotonic() < self.not_before.get(workstation, 0):
                continue
            # One workstation failing to start must not stop the others from being scheduled.
            try:
                self.launch(workstation)
            except model.NotFound:
                continue  # deleted since it was listed
            except Exception as err:
                print(f"runner for {workstation} failed to start: {err!r}", file=sys.stderr, flush=True)
                self.back_off(workstation)

    def run(self, stop=None, every=2):
        stop = stop or threading.Event()
        # Runners left over from a previous scheduler hold credentials nobody will reissue; the
        # first launch below replaces them, and their tasks resume.
        self.store.recover()
        while not stop.is_set():
            self.tick()
            stop.wait(every)
        for process in self.running.values():
            process.terminate()
