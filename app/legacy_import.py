"""Turn a raw copy of an app that is installed on an edge device into a recovery package. Offline: no device is contacted. See EDGE_RUNBOOK.md.

    python legacy_import.py --capture RAW.tar --sha256 <digest of RAW.tar> --before KEPT/before \
        --core <checkout of open-building-twin> --commit <full commit that the installed hook came from> --out KEPT/legacy

For an installation from before edge_release.py, of which nobody kept the package. Files alone are not enough: the registration of the hooks is not
among them. So the registration is taken from a commit of the public history, and only when the hook built from that same commit is the installed
hook, byte for byte. Everything that is not expected in the copy is refused. The copy is never changed. The result is a package folder and beside it
a receipt, KEPT/legacy.receipt.json, which edge_release.py needs and which an approval has to name.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import subprocess
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

import deploy_nf
import edge_release
import rehearse_deploy

FORMAT = "edge-legacy-import/v1"
THIN = ("app.json", "app/app.json")  # what the platform keeps of a manifest: names only
INVENTORY = "app/" + deploy_nf.MANIFEST
LESSON = "demystifying-modelica-boptest-cdl/labs/tutorial10/nf_app/"
HOOK = "hooks/eplus_twin.js"
MAX_FILE, MAX_ALL = 64_000_000, 256_000_000

sha = lambda data: hashlib.sha256(data).hexdigest()


def refuse(why: str):
    raise SystemExit(f"REFUSED, nothing was written: {why}")


def members(raw: bytes) -> dict[str, bytes]:
    """The regular files of the copy by path. Any other kind of entry, and any path that could leave a folder or hide another one, is refused."""
    found, folded, total = {}, set(), 0
    try:
        with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as tar:
            for m in tar:
                name = m.name.rstrip("/") if m.isdir() else m.name
                path = PurePosixPath(name)
                if (not name or name != path.as_posix() or path.is_absolute() or any(p in ("", ".", "..") or p != p.rstrip(". ") for p in name.split("/"))
                        or re.search(r'[\\:*?"<>|\x00-\x1f]', name)):
                    refuse(f"unsafe path in the copy: {name!r}")
                if not (m.isdir() or m.type in (tarfile.REGTYPE, tarfile.AREGTYPE)) or m.sparse is not None:
                    refuse(f"{name} is neither a plain file nor a folder")
                if name.casefold() in folded:
                    refuse(f"{name} is in the copy more than once")
                folded.add(name.casefold())
                if m.isdir():
                    continue
                total += m.size
                if m.size > MAX_FILE or total > MAX_ALL:
                    refuse("the copy is larger than any package of this app")
                found[name] = tar.extractfile(m).read()
                if len(found[name]) != m.size:
                    refuse(f"{name} is cut off")
            rest = raw[tar.offset:]  # the reader stops without a word at a header that it can not read, and everything behind it is not seen
            if len(rest) < 2 * tarfile.BLOCKSIZE or rest.strip(b"\0"):
                refuse("the copy does not end where its last file ends: an entry is damaged, or something was added")
    except (tarfile.TarError, EOFError) as exc:
        refuse(f"the copy can not be read as a plain tar file ({exc})")
    return found


def document(data: bytes, what: str) -> dict:
    def once(pairs):
        if len({k for k, _ in pairs}) != len(pairs):
            refuse(f"{what} names something twice")
        return dict(pairs)
    try:
        doc = json.loads(data.decode("utf-8-sig"), object_pairs_hook=once)
    except ValueError:
        refuse(f"{what} can not be read")
    if not isinstance(doc, dict):
        refuse(f"{what} is not what it should be")
    return doc


def registration(core: Path, commit: str) -> tuple[bytes, bytes]:
    """The manifest of one commit, and the hook as the deployer of that time packaged it."""
    if not re.fullmatch("[0-9a-f]{40}", commit):
        refuse("--commit must be a full commit ID")

    def git(*args) -> bytes:
        done = subprocess.run(["git", "-C", str(core), *args], capture_output=True)
        if done.returncode:
            refuse(f"commit {commit[:12]} is not part of the history of that checkout, or lacks a file of the app")
        return done.stdout
    git("merge-base", "--is-ancestor", commit, "HEAD")
    manifest = git("show", f"{commit}:{LESSON}app.json")
    with tempfile.TemporaryDirectory() as tmp:
        hook, controller = Path(tmp) / "hook.js", Path(tmp) / "core.js"
        hook.write_bytes(git("show", f"{commit}:{LESSON}{HOOK}"))
        controller.write_bytes(git("show", f"{commit}:energyplus-twin/controller/thermostat_core.js"))
        deploy_nf.bundle_controller(hook, controller)
        return manifest, hook.read_bytes()


def read(raw: bytes, digest: str, before: dict, manifest: bytes, hook: bytes, commit: str) -> tuple[dict[str, bytes], dict]:
    """The files of the recovery package and its receipt, or a refusal."""
    if sha(raw) != digest.lower():
        refuse("the copy is not the one with that digest")
    if before.get("format") != edge_release.LOOK or not before.get("installed"):
        refuse("the look at the device is of another version, or shows no installed app. Look again")
    files = members(raw)
    if missing := [n for n in (*THIN, INVENTORY) if n not in files]:
        refuse(f"the copy lacks {', '.join(missing)}")
    listed = document(files[INVENTORY], "the inventory")
    want = {f"app/{rel}" for rel in listed} | {*THIN, INVENTORY}
    if extra := sorted(set(files) - want):
        refuse(f"the inventory does not name {', '.join(extra[:5])}")
    if lost := sorted(want - set(files)):
        refuse(f"the inventory names {', '.join(lost[:5])}, which the copy lacks")
    if wrong := [rel for rel, h in listed.items() if sha(files[f"app/{rel}"]) != h]:
        refuse(f"other content than the inventory says: {', '.join(sorted(wrong)[:5])}")
    if odd := sorted(rel for rel in listed if rel != HOOK and not rel.startswith("static/")):
        refuse(f"unexpected files outside of the page: {', '.join(odd[:5])}")
    if listed != before["files"]:
        refuse("the inventory of the device is another one now")
    if document(files["app/static/twin_config.json"], "the settings") != before["settings"]:
        refuse("the settings of the device are other ones now")

    doc = document(manifest, "the registration")
    for name in THIN:
        thin = document(files[name], name)
        if set(thin) - {"id", "name", "description"} or thin.get("name") != doc.get("name") or thin.get("id", doc.get("id")) != doc.get("id"):
            refuse(f"{name} belongs to another app, or says more than names")
    if sha(files[f"app/{HOOK}"]) != sha(hook):
        refuse("the installed hook is not the one of that commit, so its registration is not known")
    package = {"app.json": manifest, **{rel: files[f"app/{rel}"] for rel in listed}}
    if bad := edge_release.registered(before, doc):
        refuse("; ".join(bad))
    return package, {"format": FORMAT, "raw_sha256": sha(raw), "raw_files": len(files), "registration_sha256": sha(manifest), "registration_commit": commit,
                     "hook_sha256": sha(hook), "device": before["device"], "look": edge_release.evidence(before),
                     "not_shown_by_device": edge_release.unseen(before, doc)}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    for name in ("capture", "before", "core", "out"):
        ap.add_argument(f"--{name}", type=Path, required=True)
    ap.add_argument("--sha256", required=True)
    ap.add_argument("--commit", required=True)
    args = ap.parse_args(argv)
    receipt_file = edge_release.receipt_of(args.out)
    if args.out.exists() or receipt_file.exists():
        refuse(f"{args.out} or its receipt is already there")
    before = json.loads((args.before / "before.json").read_text(encoding="utf-8"))
    files, receipt = read(args.capture.read_bytes(), args.sha256, before, *registration(args.core, args.commit), args.commit)
    args.out.mkdir(parents=True)
    for rel, data in files.items():
        path = args.out / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    if bad := edge_release.scope(args.out, legacy=True) or (["it was not written as read"] if rehearse_deploy.hashes(args.out) != before["files"] else []):
        raise SystemExit(f"FAIL: {args.out} is no recovery package: {'; '.join(bad)}")
    receipt["package"] = edge_release.list_sha(args.out)
    receipt_file.write_text(json.dumps(receipt, indent=1) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(receipt, indent=1))
    print("The device does not show: " + (", ".join(receipt["not_shown_by_device"]) or "nothing is missing") + ".\nFor these the package has what the history says. Neither the upgrade nor the way back sends runtime and auth. "
          "Both send the fields of the hook, so these come back as in the history. A fresh look that shows them makes this list shorter.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
