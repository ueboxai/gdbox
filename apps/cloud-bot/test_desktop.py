"""Real guest acceptance. Both desktops and all test volumes are disposable."""
import uuid
import unittest

import desktop_host as desktop


class DesktopTest(unittest.TestCase):
    def guest(self):
        bot = str(uuid.uuid4())
        name = desktop.machine(bot)
        def cleanup():
            desktop.docker("rm", "-f", name, check=False)
            desktop.docker("volume", "rm", name + "-home", "gdbox-project-" + bot, check=False)
            desktop.docker("network", "rm", name + "-net", check=False)
        self.addCleanup(cleanup)
        return bot

    def test_real_install_files_and_restart(self):
        a, b = self.guest(), self.guest()
        first = desktop.connection(a)
        second = desktop.connection(b)
        self.assertNotEqual(first["url"], second["url"])
        na, nb = desktop.machine(a), desktop.machine(b)
        self.assertNotEqual(desktop.docker("exec", nb, "dpkg-query", "-s", "mousepad", check=False).returncode, 0)
        output = desktop.execute(a, [
            {"tool": "install", "package": "mousepad"},
            {"tool": "open", "package": "mousepad"},
            {"tool": "note", "filename": "acceptance.txt", "text": "Only in A"},
            {"tool": "screen"},
        ])
        self.assertIn("已安装 mousepad", output["reply"])
        self.assertIn("桌面已打开", output["reply"])
        self.assertTrue(output["image"].startswith("iVBOR"))
        self.assertNotEqual(desktop.docker("exec", nb, "test", "-e", "/home/bot/Desktop/acceptance.txt", check=False).returncode, 0)
        desktop.docker("restart", na)
        again = desktop.connection(a)
        self.assertNotEqual(first["url"].split("#")[1], again["url"].split("#")[1])
        self.assertEqual(desktop.docker("exec", na, "cat", "/home/bot/Desktop/acceptance.txt").stdout, b"Only in A")
        self.assertIn(b"Status: install ok installed", desktop.docker("exec", na, "dpkg-query", "-s", "mousepad").stdout)
        self.assertNotEqual(desktop.docker("exec", nb, "dpkg-query", "-s", "mousepad", check=False).returncode, 0)

    def test_apt_arguments(self):
        for value in ("--allow-unauthenticated", "foo/bar", "a b", ";ls", "", None):
            with self.assertRaises(ValueError):
                desktop.package_name(value)

    def test_observation_does_not_repeat_previous_browser_or_install_job(self):
        self.assertEqual(desktop.inspection_steps("列出当前桌面窗口并截图。"),
                         [{"tool": "windows"}, {"tool": "screen"}])
        self.assertEqual(desktop.inspection_steps("查看这台电脑的系统和当前窗口，然后截取桌面画面。"),
                         [{"tool": "system"}, {"tool": "windows"}, {"tool": "screen"}])
        self.assertIsNone(desktop.inspection_steps("安装并打开 Mousepad，然后截图。"))


if __name__ == "__main__":
    unittest.main()
