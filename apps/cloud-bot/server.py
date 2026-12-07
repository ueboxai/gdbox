"""Workstation server entry point.

    python server.py --state DIR api --host 127.0.0.1 --port 18660
    python server.py --state DIR proxy --port 18661
    python server.py --state DIR scheduler --server-url URL --model-url URL
    python server.py --state DIR add-user NAME        # prints a one-time invite code
    python server.py --state DIR invite ACCOUNT_ID    # another invite for an existing account

Each of api / proxy / scheduler runs as its own process. Only the proxy reads models.json; only
the scheduler starts runners.
"""
import argparse
import json
from pathlib import Path

import api
import model_proxy
import scheduler
import store


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--state", type=Path, required=True)
    sub = parser.add_subparsers(dest="command", required=True)
    serve_api = sub.add_parser("api")
    serve_api.add_argument("--host", default="127.0.0.1")
    serve_api.add_argument("--port", type=int, default=18660)
    proxy = sub.add_parser("proxy")
    proxy.add_argument("--host", default="127.0.0.1")
    proxy.add_argument("--port", type=int, default=18661)
    sched = sub.add_parser("scheduler")
    sched.add_argument("--server-url", required=True)
    sched.add_argument("--model-url", required=True)
    user = sub.add_parser("add-user")
    user.add_argument("name")
    invite = sub.add_parser("invite")
    invite.add_argument("account")
    args = parser.parse_args()

    state = args.state.resolve()
    data = store.Store(state / "server.sqlite3")
    if args.command == "api":
        api.serve(data, args.host, args.port)
    elif args.command == "proxy":
        model_proxy.serve(data, args.host, args.port, state / "models.json")
    elif args.command == "scheduler":
        command, env = scheduler.load_command(state / "runner.json")
        scheduler.Scheduler(data, command, args.server_url, args.model_url, env).run()
    elif args.command == "add-user":
        account, code = data.add_account(args.name)
        print(json.dumps({"account": account, "invite": code}))
    else:
        print(json.dumps({"invite": data.new_invite(args.account)}))


if __name__ == "__main__":
    main()
