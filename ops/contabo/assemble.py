"""Transport the exact Docker export, reusing identical OCI blobs from the previous archive."""
import hashlib
import json
from pathlib import Path
import tarfile


def digest(path):
    with path.open("rb") as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
        return h.hexdigest()


def copy(src, dst, size, hasher):
    if size < 0:
        raise ValueError("Overlapping image ranges")
    while size:
        block = src.read(min(size, 1024 * 1024))
        if not block:
            raise EOFError("Truncated image")
        if dst:
            dst.write(block)
        hasher.update(block)
        size -= len(block)


def prepare(image, previous, dest):
    offsets = {}
    if previous.is_file():
        with tarfile.open(previous, "r:") as old:
            offsets = {(m.name, m.size): m.offset_data for m in old
                       if m.isfile() and m.name.startswith("blobs/sha256/") and m.size >= 1024}
    with tarfile.open(image, "r:") as archive:
        shared = [(m.offset_data, offsets[m.name, m.size], m.size) for m in archive
                  if m.isfile() and (m.name, m.size) in offsets]
    h = hashlib.sha256()
    with image.open("rb") as src, (dest / "literal.bin").open("wb") as out:
        for start, _, size in shared:
            copy(src, out, start - src.tell(), h)
            copy(src, None, size, h)
        copy(src, out, image.stat().st_size - src.tell(), h)
    (dest / "plan.json").write_text(json.dumps(
        {"shared": shared, "size": image.stat().st_size, "sha": h.hexdigest()}))


def assemble(dest, previous):
    plan = json.loads((dest / "plan.json").read_text())
    partial = dest / "verified-images.tar.part"
    h = hashlib.sha256()
    with (dest / "literal.bin").open("rb") as src, partial.open("wb") as out:
        if plan["shared"]:
            with previous.open("rb") as old:
                for start, offset, size in plan["shared"]:
                    copy(src, out, start - out.tell(), h)
                    old.seek(offset)
                    copy(old, out, size, h)
        copy(src, out, plan["size"] - out.tell(), h)
        if src.read(1) or h.hexdigest() != plan["sha"]:
            raise ValueError("Image checksum mismatch")
    partial.replace(dest / "verified-images.tar")
    print("Full laptop image export verified", h.hexdigest())


if __name__ == "__main__":
    import os
    assemble(Path.cwd(), Path.cwd().parent / os.environ["PREVIOUS"] / "verified-images.tar")
