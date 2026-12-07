import json
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest
import uuid
from unittest.mock import Mock, patch

import desktop_host as desktop
import host


class ControlsTest(unittest.TestCase):
    def test_cpu_affinity_accounts_for_legacy_and_sparse_assignments(self):
        self.assertEqual(desktop.choose_cpu_pair((0, 1, 4, 5, 8, 9), ["", "4-5"]), "8,9")
        self.assertEqual(desktop.choose_cpu_pair((3,), ["3"]), "3")

    def test_admission_serializes_concurrent_starts(self):
        guests = {}

        def engine(*args, **kwargs):
            if args[:2] == ("container", "inspect"):
                item = guests.get(args[2])
                return Mock(returncode=int(item is None), stdout=json.dumps([item]).encode())
            if args[0] == "ps":
                return Mock(stdout="\n".join(k for k, v in guests.items() if v["State"]["Running"]).encode())
            if args[:2] == ("image", "inspect"):
                return Mock(returncode=0, stdout=b'[{"Config":{"Env":[]}}]')
            if args[:2] == ("network", "inspect"):
                return Mock(returncode=0)
            if args[0] == "create":
                name = args[args.index("--name") + 1]
                bot = args[args.index("--label") + 1].split("=")[1]
                guests[name] = {"Config": {"Labels": {"gdbox.desktop.bot": bot}, "Env": []},
                                "State": {"Running": False}}
            elif args[0] == "start":
                guests[args[1]]["State"]["Running"] = True
            else:
                self.fail(args)
            return Mock(returncode=0)

        def start(bot):
            try:
                desktop.start_or_attach(bot, desktop.machine(bot))
            except ValueError as exc:
                self.assertIn("桌面已满", str(exc))
                return False
            return True

        bots = [str(uuid.uuid4()) for _ in range(10)]
        with patch.object(desktop, "docker", side_effect=engine), patch.dict(os.environ, {"GDBOX_MAX_ACTIVE_DESKTOPS":"2"}):
            with ThreadPoolExecutor(max_workers=10) as pool:
                admitted = list(pool.map(start, bots))
            self.assertEqual(sum(admitted), 2)
            self.assertEqual(len(guests), 2)
            self.assertTrue(start(bots[admitted.index(True)]))

    def test_input_requires_exact_request_and_never_replays_uncertain_delivery(self):
        row = {"message": "在文本编辑器输入 你好", "id": "job", "bot": "bot"}
        steps = desktop.input_steps(row["message"])
        self.assertEqual(steps, [{"tool":"paste", "target":"文本编辑器", "value":"你好"}])
        with tempfile.TemporaryDirectory() as tmp, patch.object(host, "STATE", Path(tmp)), \
             patch.object(desktop, "execute", side_effect=ValueError("lost connection")) as execute:
            host.setup()
            with self.assertRaisesRegex(ValueError, "明确指定"):
                host.run_desktop_steps(row, desktop.input_steps("/按键 Godot Ctrl+S"))
            with self.assertRaisesRegex(ValueError, "lost connection"):
                host.run_desktop_steps(row, steps)
            with self.assertRaisesRegex(ValueError, "停止自动重放"):
                host.run_desktop_steps(row, steps)
            execute.assert_called_once()


if __name__ == "__main__":
    unittest.main()
