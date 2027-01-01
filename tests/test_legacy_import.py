"""A raw copy of an old installation becomes a recovery package, or is refused. Made archives and a made history only."""
from __future__ import annotations

import contextlib
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from repo_paths import LABS  # noqa: E402

sys.path.insert(0, str(LABS / "tutorial10"))

import deploy_nf  # noqa: E402
import edge_release as er  # noqa: E402
import legacy_import as li  # noqa: E402

sha = lambda b: hashlib.sha256(b).hexdigest()
CORE = "'use strict';\nmodule.exports = { made: 1 };\n"
SOURCE = f"'use strict';\n{deploy_nf.CONTROLLER_BEGIN}\nconst cdl = require('../controller/thermostat_core.js');\n{deploy_nf.CONTROLLER_END}\nmodule.exports = async () => 1;\n"


def tar_of(entries) -> bytes:
    """entries: (name, content) or a TarInfo with its content."""
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w") as tar:
        for name, body in entries:
            info = name if isinstance(name, tarfile.TarInfo) else tarfile.TarInfo(name)
            if body is None:
                tar.addfile(info)
            else:
                info.size = len(body)
                tar.addfile(info, io.BytesIO(body))
    return out.getvalue()


def special(name: str, kind: bytes, link: str = "") -> tuple:
    info = tarfile.TarInfo(name)
    info.type, info.linkname = kind, link
    return info, None


def made_old(manifest: dict) -> dict:
    """The manifest of a time before the edge service."""
    doc = json.loads(json.dumps(manifest))
    doc["hooks"] = [h for h in doc["hooks"] if h["id"] == deploy_nf.TWIN_HOOK]
    doc["files"] = {"/hooks/eplus_twin.js": "hooks/eplus_twin.js"}
    return doc


class Made:
    """A made history with one commit of the old app, and a copy of a device that has it."""

    def __init__(self, root: Path, url: str = "http://made:1"):
        self.core = root / "core"
        self.manifest = json.dumps(made_old(json.loads((deploy_nf.APP_DIR / "app.json").read_text(encoding="utf-8"))), indent=1).encode()
        for rel, body in {li.LESSON + "app.json": self.manifest, li.LESSON + li.HOOK: SOURCE.encode(), "energyplus-twin/controller/thermostat_core.js": CORE.encode()}.items():
            (self.core / rel).parent.mkdir(parents=True, exist_ok=True)
            (self.core / rel).write_bytes(body)
        git = lambda *a: subprocess.run(["git", "-C", str(self.core), "-c", "user.name=made", "-c", "user.email=made@example.com", "-c", "core.autocrlf=false", *a], check=True, capture_output=True, text=True).stdout.strip()
        git("init", "-q")
        git("add", "-A")
        git("commit", "-q", "-m", "made")
        self.commit = git("rev-parse", "HEAD")
        self.registration = li.registration(self.core, self.commit)
        self.files = {"hooks/eplus_twin.js": self.registration[1], "static/index.html": b"<p>old</p>\n", "static/twin_config.json": b'{"twin": "http://made:1"}\n'}
        doc = json.loads(self.manifest)
        self.thin = {"app.json": json.dumps({"id": doc["id"], "name": doc["name"]}).encode(), "app/app.json": json.dumps({"name": doc["name"]}).encode()}
        digests = {rel: sha(b) for rel, b in self.files.items()}
        self.before = {"format": er.LOOK, "at": 0, "device": url, "installed": True, "other_apps": [], "files": digests, "held": digests, "keys": {},
                       "settings": json.loads(self.files["static/twin_config.json"]), "kept": None, "kept_sha": None, "receipt": None,
                       "app": {"runtime": doc["runtime"], "auth": {"apiKey": {"scopes": doc["auth"]["apiKey"]["scopes"]}}, "hooks": [er.hook_view(h) for h in doc["hooks"]], "paths": None}}

    def entries(self, **changes) -> dict:
        body = {**self.thin, **{f"app/{rel}": b for rel, b in self.files.items()}, li.INVENTORY: json.dumps(self.before["files"]).encode(), **changes}
        return {k: v for k, v in body.items() if v is not None}

    def raw(self, *more, **changes) -> bytes:
        return tar_of([*self.entries(**changes).items(), *more])

    def read(self, raw: bytes | None = None, before: dict | None = None, digest: str | None = None, registration=None):
        raw = self.raw() if raw is None else raw
        return li.read(raw, digest or sha(raw), before or self.before, *(registration or self.registration), self.commit)


class ImportTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        cls.made = Made(cls.root)

    def test_nothing_hides_behind_the_end_of_the_copy(self):
        good = self.made.raw(("app/zz-extra.txt", b"extra"))
        with self.assertRaises(SystemExit):
            self.made.read(good)
        at = good.rindex(b"app/zz-extra.txt")
        for raw in (good[:at] + b"X" + good[at + 1:], self.made.raw() + b"more" * 128, self.made.raw() + self.made.raw(), self.made.raw().rstrip(b"\0")):
            raw += b"\0" * (-len(raw) % 512)
            self.refused("does not end where its last file ends", raw)
        self.made.read(self.made.raw() + b"\0" * 10240)  # only padding

    def refused(self, why: str, *args, **kwargs):
        with self.assertRaisesRegex(SystemExit, "REFUSED, nothing was written: .*" + why):
            self.made.read(*args, **kwargs)

    def test_a_good_copy_becomes_a_package_with_a_receipt(self):
        raw = self.made.raw()
        copy, before, out = self.root / "raw.tar", self.root / "before", self.root / "legacy"
        copy.write_bytes(raw)
        before.mkdir()
        (before / "before.json").write_text(json.dumps(self.made.before), encoding="utf-8")
        args = ["--capture", str(copy), "--sha256", sha(raw), "--before", str(before), "--core", str(self.made.core), "--commit", self.made.commit, "--out", str(out)]
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(li.main(args), 0)
        self.assertEqual(copy.read_bytes(), raw, "the copy is evidence and stays as it is")
        self.assertEqual((out / "app.json").read_bytes(), self.made.manifest)
        self.assertFalse((out / deploy_nf.MANIFEST).exists())
        receipt = json.loads(er.receipt_of(out).read_text(encoding="utf-8"))
        self.assertEqual((receipt["raw_sha256"], receipt["registration_sha256"], receipt["package"]), (sha(raw), sha(self.made.manifest), er.list_sha(out)))
        self.assertEqual(receipt["not_shown_by_device"], [])
        look = dict(self.made.before)
        self.assertEqual(er.keep(look, out), [])
        self.assertEqual(look["receipt"], receipt)
        with self.assertRaisesRegex(SystemExit, "already there"):
            li.main(args)
        # The same folder without its receipt, or with the receipt of another device, is no way back.
        self.assertIn("receipt", " ".join(er.keep({**look, "device": "http://other"}, out)))
        er.receipt_of(out).unlink()
        self.assertIn("receipt", " ".join(er.keep(dict(look), out)))

    def test_what_the_device_does_not_show_is_named_and_not_assumed(self):
        before = json.loads(json.dumps(self.made.before))
        before["app"]["auth"] = None
        del before["app"]["hooks"][0]["invokeTimeout"]
        self.assertEqual(self.made.read(before=before)[1]["not_shown_by_device"], ["auth", "eplus-twin.invokeTimeout"])
        del before["app"]["hooks"][0]["mode"]
        self.refused("does not show how hook eplus-twin is started", before=before)
        before["app"]["hooks"] = None
        self.refused("does not show which hooks", before=before)

    def test_unsafe_entries(self):
        cases = {"unsafe path": [("../x", b"1"), ("/abs", b"1"), ("app/../../x", b"1"), ("app\\static\\x", b"1"), ("C:/x", b"1"), ("app//x", b"1"), ("./app/x", b"1"), ("app/x ", b"1"), ("app/x.", b"1"), ("app/a:b", b"1")],
                 "neither a plain file": [special("app/l", tarfile.SYMTYPE, "/etc/passwd"), special("app/h", tarfile.LNKTYPE, "app.json"), special("app/f", tarfile.FIFOTYPE), special("app/c", tarfile.CHRTYPE), special("app/b", tarfile.BLKTYPE)],
                 "more than once": [("app/static/index.html", b"other"), ("app/static/INDEX.html", b"other")]}
        for why, entries in cases.items():
            for entry in entries:
                with self.subTest(why, entry=str(entry[0])):
                    self.refused(why, self.made.raw(entry))
        self.refused("can not be read", b"no tar at all")
        self.refused("(can not be read|cut off|lacks|does not end)", self.made.raw()[:1500])

    def test_extra_missing_and_changed_files(self):
        self.refused("does not name app/static/extra.js", self.made.raw(("app/static/extra.js", b"1")))
        self.refused("does not name keys.txt", self.made.raw(("keys.txt", b"1")))
        self.refused("which the copy lacks", self.made.raw(**{"app/static/index.html": None}))
        self.refused("the copy lacks app/static/deployed_files.json", self.made.raw(**{li.INVENTORY: None}))
        self.refused("other content than the inventory", self.made.raw(**{"app/static/index.html": b"<p>oLd</p>\n"}))
        self.refused("not the one with that digest", digest="0" * 64)
        short = {k: v for k, v in self.made.before["files"].items() if k != "static/index.html"}
        self.refused("does not name app/static/index.html", self.made.raw(**{li.INVENTORY: json.dumps(short).encode()}))
        self.refused("names something twice", self.made.raw(**{li.INVENTORY: b'{"static/index.html": "1", "static/index.html": "2"}'}))

    def test_another_device_state_settings_or_look(self):
        b = self.made.before
        self.refused("inventory of the device is another one", before={**b, "files": {**b["files"], "static/index.html": "0" * 64}})
        self.refused("settings of the device are other ones", before={**b, "settings": {"twin": "http://made:2"}})
        self.refused("another version", before={k: v for k, v in b.items() if k != "format"})
        self.refused("shows no installed app", before={**b, "installed": False})

    def test_hooks_that_are_not_expected(self):
        for rel in ("hooks/edge_twin.js", "hooks/own.js", "notes.txt"):
            files = {**self.made.files, rel: b"1"}
            listed = {k: sha(v) for k, v in files.items()}
            self.refused("unexpected files", self.made.raw((f"app/{rel}", b"1"), **{li.INVENTORY: json.dumps(listed).encode()}), before={**self.made.before, "files": listed})
        hooks = self.made.before["app"]["hooks"]
        for change, why in (([*hooks, {"id": "own", "mode": "MODE_SCHEDULED", "entryPoint": "/x.js"}], "registered hooks are"), ([], "registered hooks are"),
                            ([{**hooks[0], "mode": "MODE_SCHEDULED"}], "another mode"), ([{**hooks[0], "schedule": {"rrule": "FREQ=MINUTELY"}}], "another schedule"),
                            ([{**hooks[0], "entryPoint": "/hooks/own.js"}], "another entryPoint")):
            self.refused(why, before={**self.made.before, "app": {**self.made.before["app"], "hooks": change}})

    def test_a_registration_that_can_not_be_proven(self):
        manifest, hook = self.made.registration
        self.refused("not the one of that commit", registration=(manifest, hook + b"\n"))
        for name in ("app.json", "app/app.json"):
            self.refused("belongs to another app", self.made.raw(**{name: b'{"name": "other"}'}))
            self.refused("belongs to another app, or says more", self.made.raw(**{name: json.dumps({"name": "energyplus-twin", "hooks": []}).encode()}))
        for commit in ("HEAD", self.made.commit[:12], "0" * 40):
            with self.subTest(commit), self.assertRaisesRegex(SystemExit, "REFUSED"):
                li.registration(self.made.core, commit)


if __name__ == "__main__":
    unittest.main()
