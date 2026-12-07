"""Integration regression for existing project volumes and sequential undo."""
import subprocess
import unittest
import uuid
import host


class SourceHistoryTest(unittest.TestCase):
    def test_migrate_edit_check_undo_and_restore(self):
        bot = str(uuid.uuid4())
        volume = "gdbox-project-" + bot
        home = "gdbox-desktop-" + bot + "-home"
        self.addCleanup(subprocess.run, ["docker","volume","rm",volume,home], capture_output=True)
        def job(action, **params):
            ident = str(uuid.uuid4())
            return host.container(bot,dict(action=action,id=ident,**params),ident)
        def script(mount, code):
            subprocess.run(["docker","run","--rm","--network=none","--mount",mount,
                            "--workdir","/opt/gdbox","--entrypoint","python3",host.IMAGE,"-c",code],check=True)
        # Mirror the 0.4.0 layout before the first request to the new host.
        script("type=volume,src="+volume+",dst=/workspace", """
from pathlib import Path
from worker import PROJECT,SCENE
saved=Path("/workspace/versions/legacy")
saved.mkdir(parents=True)
(saved/"project.godot").write_text(PROJECT)
(saved/"main.tscn").write_text(SCENE.replace('text = "GDBox"', 'text = "Original"'))
Path("/workspace/current").symlink_to(saved)
""")
        initial = job("check")["revision"]
        self.assertIn("Original",job("context")["files"]["main.tscn"])
        live = "Path('/home/bot/.gdbox-work/project/main.tscn')"
        for old,new in [("Original","One"),("One","Two")]:
            script(host.prepare_home(bot),"from pathlib import Path\np="+live+"\np.write_text(p.read_text().replace("+repr(old)+","+repr(new)+"))")
            revision = job("check")["revision"]
            if new == "One":
                first = revision
        self.assertEqual(job("undo")["revision"],first)
        self.assertEqual(job("undo")["revision"],initial)
        self.assertEqual(job("restore",revision=revision[:12])["revision"],revision)
        self.assertIn('text = "Two"',job("context")["files"]["main.tscn"])
        self.assertIn(revision[:12],job("history")["reply"])


if __name__ == "__main__":
    unittest.main()
