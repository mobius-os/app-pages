#!/usr/bin/env python3
"""The one owner of "publish a page version" and "delete a page".

Agents (through ``mapi``) and the Pages screen both call this service instead
of writing the storage tree themselves, so the two operations share one
serialization owner: an exclusive ``flock`` on ``operations/lock``. The
platform also runs one private request at a time per app, but that is not
relied on here; other lanes and killed requests exist.

A lock orders live writers. It does not make "write the version file" and
"update the record" one durable step, so each operation first writes a durable
intent and every later request finishes or settles what it finds:

  publish   copy the staged page to ``operations/blobs`` (fsync), then write
            ``operations/intents/<id>.json`` (fsync). That is the commit
            point. Applying it hard-links the blob to ``versions/<id>/v<N>.html``
            (exclusive, whole-file), replaces the record, writes
            ``operations/receipts/<id>/<key>.json`` and removes the intent.
  delete    write the intent, then ``operations/tombstones/<id>.json``, then
            remove the record and the page's folders, then the intent.

Every step is idempotent, so a request killed anywhere is completed by the
next request (any operation settles every pending intent first). A request
repeated with the same key after a lost reply returns its receipt. A tombstone
is permanent: a deleted id is never published again.

A key belongs to exactly one attempt: the page bytes (sha256) and the request
details (base and metadata) that were journaled with it. Once an attempt is
accepted, the same key with different bytes or details is refused as
``key_reused`` and its staged file is left alone; it is never answered with
the earlier attempt's success. An accepted attempt is still finished as it was
journaled, whatever a later request under its key asks for.

Version files are immutable and are never overwritten. A ``v<N>.html`` that
exists without a pending intent of this service is of unknown origin: the
publish is refused and the file is neither adopted nor removed.

Everything under the storage tree, the journal in ``operations/`` included, can
be written by other holders of the app's storage access. The journal is
therefore input, never instruction: an intent, receipt or blob is applied only
after it passes the same checks a request does (``parse_intent``,
``read_receipt``, ``verified_blob``); a file that does not is left exactly where
it is and never acted on. Every path is built by ``inside`` from single checked
name segments under the storage root, refuses a symlinked folder on the way,
and files are opened without following a link.

Writers that bypass this service (an older recipe writing the files directly)
are not serialized by it. An intent that meets such a change when it is applied
is settled as ``aborted`` without touching the other writer's files.
"""

from __future__ import annotations

from datetime import UTC, datetime
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import time

PAGE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
PUBLISH_KEY = re.compile(r"^[a-z0-9][a-z0-9-]{7,63}$")
CONTENT_SHA256 = re.compile(r"^[0-9a-f]{64}$")
TIMESTAMP = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
# One path segment: never empty, ".", ".." or hidden, and never a separator.
SEGMENT = re.compile(r"^(?!\.)[A-Za-z0-9_.-]{1,200}$")
INTENT_FILE = re.compile(r"^([A-Za-z0-9_-]{1,64})\.json$")
BLOB_FILE = re.compile(r"^([A-Za-z0-9_-]{1,64})\.[a-z0-9][a-z0-9-]{7,63}\.html$")
# A page record grows with its version history. A journal file does not: the
# largest intent or receipt this service writes is under 140 KiB (two 64 KiB
# metadata values plus short fields), so a larger one is not this service's.
MAX_RECORD_BYTES = 16 * 1024 * 1024
MAX_JOURNAL_BYTES = 1024 * 1024
STAGED_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.html$")
MAX_PAGE_BYTES = 50 * 1024 * 1024
MAX_VERSION = 1_000_000
MAX_TITLE_CHARS = 200
MAX_TEXT_CHARS = 2000
MAX_METADATA_BYTES = 64 * 1024
LOCK_WAIT_SECONDS = 8
# Folders the Pages screen has always removed with a page. `sources/<id>` is
# deliberately absent: an editable source tree can be managed by Projects.
PAGE_FOLDERS = ("versions", "projects", "artifact-data")
# The request details an attempt is bound to, besides its base and page bytes.
INTENDED = ("chat_id", "note", "title", "description", "related_apps", "project_import")
DELETE_FIELDS = frozenset({"op", "id", "at"})
PUBLISH_FIELDS = frozenset(
  {"op", "id", "at", "key", "base", "version", "sha256", "bytes", "binding", *INTENDED}
)
RECEIPT_FIELDS = (
  "id", "key", "base", "version", "bytes", "sha256", "at", "status", "reason",
  "current_version", "detail",
)


class Refusal(Exception):
  """A request this service answers without changing anything further."""

  def __init__(self, http_status: int, status: str, detail: str, **fields):
    super().__init__(detail)
    self.http_status = http_status
    self.body = {"status": status, "detail": detail, **fields}


def checkpoint(name: str) -> None:
  """A named point between durable steps. Tests replace it to stop there."""


def storage_root() -> Path:
  return Path(os.environ["APP_STORAGE_DIR"])


def now_text() -> str:
  return datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


# --- durable file primitives -------------------------------------------------

def fsync_dir(path: Path) -> None:
  fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
  try:
    os.fsync(fd)
  finally:
    os.close(fd)


def make_dirs(path: Path) -> None:
  """Create a folder chain and make each new directory entry durable."""
  missing = []
  current = path
  while not current.is_dir():
    missing.append(current)
    current = current.parent
  for folder in reversed(missing):
    with contextlib.suppress(FileExistsError):
      folder.mkdir()
    fsync_dir(folder.parent)


def inside(root: Path, *segments: str) -> Path:
  """The only way a path under the storage root is built.

  Each segment is one checked name, so no value read from a request or from a
  stored file can add a separator or step upwards. A folder on the way that is
  a symlink is refused; the last name is left to the caller, which never
  follows a link there (O_NOFOLLOW opens, rename, link, unlink, lstat).
  """
  path = root
  for index, segment in enumerate(segments):
    if not isinstance(segment, str) or not SEGMENT.fullmatch(segment):
      raise Refusal(409, "unsafe_storage", "A storage name is not a plain file name; nothing was changed.")
    path = path / segment
    if index < len(segments) - 1 and path.is_symlink():
      raise Refusal(
        409, "unsafe_storage",
        f"{'/'.join(segments[:index + 1])} is a symlink. Pages never writes through "
        "a link; nothing was changed.",
      )
  return path


def open_regular(path: Path) -> int:
  """Open an existing regular file for reading, never through a link."""
  fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
  if not stat.S_ISREG(os.fstat(fd).st_mode):
    os.close(fd)
    raise ValueError(f"{path.name} is not a regular file")
  return fd


def write_durable(path: Path, data: bytes) -> None:
  """Replace ``path`` atomically; the new content survives a crash on return."""
  make_dirs(path.parent)
  staged = path.with_name(f".{path.name}.{os.getpid()}.tmp")
  fd = os.open(staged, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o644)
  try:
    with os.fdopen(fd, "wb") as handle:
      handle.write(data)
      handle.flush()
      os.fsync(handle.fileno())
    os.replace(staged, path)
  except BaseException:
    with contextlib.suppress(OSError):
      os.unlink(staged)
    raise
  fsync_dir(path.parent)


def write_json(path: Path, value: dict) -> None:
  write_durable(path, json.dumps(value, ensure_ascii=False).encode("utf-8"))


def read_json(path: Path, limit: int = MAX_JOURNAL_BYTES) -> dict | None:
  """The JSON object at ``path``; None when absent, ValueError when not one."""
  try:
    fd = open_regular(path)
  except FileNotFoundError:
    return None
  except OSError as exc:  # a symlink at this name, among others
    raise ValueError(f"{path.name} cannot be read as a file") from exc
  with os.fdopen(fd, "rb") as handle:
    raw = handle.read(limit + 1)
  if len(raw) > limit:
    raise ValueError(f"{path.name} is too large")
  try:
    value = json.loads(raw.decode("utf-8"))
  except RecursionError as exc:  # absurd nesting is malformed, not fatal
    raise ValueError(f"{path.name} is nested too deeply") from exc
  if not isinstance(value, dict):
    raise ValueError(f"{path.name} is not a JSON object")
  return value


def remove_file(path: Path) -> None:
  try:
    os.unlink(path)
  except FileNotFoundError:
    return
  fsync_dir(path.parent)


def remove_tree(path: Path) -> None:
  """Remove a folder without following a link placed at its name."""
  try:
    mode = os.lstat(path).st_mode
  except FileNotFoundError:
    return
  if stat.S_ISDIR(mode):
    shutil.rmtree(path)
  else:
    os.unlink(path)
  fsync_dir(path.parent)


def fd_sha256(fd: int) -> str:
  """Digest of an open file; closes it."""
  digest = hashlib.sha256()
  with os.fdopen(fd, "rb") as handle:
    for chunk in iter(lambda: handle.read(1024 * 1024), b""):
      digest.update(chunk)
  return digest.hexdigest()


# --- layout -------------------------------------------------------------------

def intent_path(root: Path, page_id: str) -> Path:
  return inside(root, "operations", "intents", f"{page_id}.json")


def blob_path(root: Path, page_id: str, key: str) -> Path:
  # A page id has no dot, so `<id>.` is an unambiguous prefix.
  return inside(root, "operations", "blobs", f"{page_id}.{key}.html")


def receipt_path(root: Path, page_id: str, key: str) -> Path:
  return inside(root, "operations", "receipts", page_id, f"{key}.json")


def tombstone_path(root: Path, page_id: str) -> Path:
  return inside(root, "operations", "tombstones", f"{page_id}.json")


def is_deleted(root: Path, page_id: str) -> bool:
  return os.path.lexists(tombstone_path(root, page_id))


def record_path(root: Path, page_id: str) -> Path:
  return inside(root, "artifacts", f"{page_id}.json")


def version_path(root: Path, page_id: str, version: int) -> Path:
  return inside(root, "versions", page_id, f"v{version}.html")


def staging_path(root: Path, name: str) -> Path:
  return inside(root, "staging", name)


@contextlib.contextmanager
def operation_lock(root: Path):
  """The single serialization owner for publish and delete."""
  lock = inside(root, "operations", "lock")
  make_dirs(lock.parent)
  fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o644)
  try:
    deadline = time.monotonic() + LOCK_WAIT_SECONDS
    while True:
      try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        break
      except BlockingIOError:
        if time.monotonic() >= deadline:
          raise Refusal(
            503, "busy",
            "Another Pages operation is still running. Nothing was changed; "
            "repeat the same request.",
          ) from None
        time.sleep(0.05)
    yield
  finally:
    os.close(fd)  # closing the descriptor releases the lock, also when killed


# --- records ------------------------------------------------------------------

def load_record(root: Path, page_id: str) -> dict | None:
  try:
    return read_json(record_path(root, page_id), MAX_RECORD_BYTES)
  except (ValueError, UnicodeDecodeError) as exc:
    raise Refusal(
      409, "invalid_record",
      f"The record of {page_id} is not readable JSON, so nothing was published.",
    ) from exc


def recorded_versions(record: dict) -> list[int]:
  versions = record.get("versions")
  if not isinstance(versions, list):
    return []
  return [
    entry["v"] for entry in versions
    if isinstance(entry, dict) and type(entry.get("v")) is int
  ]


def committed_entry(record: dict | None, key: str, version: int) -> bool:
  if record is None or not isinstance(record.get("versions"), list):
    return False
  return any(
    isinstance(entry, dict) and entry.get("publish_key") == key
    and entry.get("v") == version
    for entry in record["versions"]
  )


# --- publish ------------------------------------------------------------------

def _text(body: dict, name: str, limit: int, *, required: bool = False) -> str | None:
  value = body.get(name)
  if value is None and not required:
    return None
  if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
    raise Refusal(422, "invalid_request", f"`{name}` must be text of at most {limit} characters.")
  return value


def _metadata(body: dict, name: str, kind: type) -> object | None:
  value = body.get(name)
  if value is None:
    return None
  if not isinstance(value, kind) or len(json.dumps(value)) > MAX_METADATA_BYTES:
    raise Refusal(422, "invalid_request", f"`{name}` is not valid.")
  return value


def publish_request(body: dict) -> dict:
  page_id, key, base = body.get("id"), body.get("key"), body.get("base")
  if not isinstance(page_id, str) or not PAGE_ID.fullmatch(page_id):
    raise Refusal(422, "invalid_request", "`id` must be a page id.")
  if not isinstance(key, str) or not PUBLISH_KEY.fullmatch(key):
    raise Refusal(
      422, "invalid_request",
      "`key` must be 8-64 characters of [a-z0-9-]; mint one per publish attempt "
      "and repeat it unchanged when retrying.",
    )
  if type(base) is not int or not 0 <= base < MAX_VERSION:
    raise Refusal(
      422, "invalid_request",
      "`base` must be the version the edits were built on (0 for a new page).",
    )
  staged = body.get("staged")
  if not isinstance(staged, str) or not STAGED_NAME.fullmatch(staged):
    raise Refusal(422, "invalid_request", "`staged` must name an .html file in staging/.")
  sha256 = body.get("sha256")
  if sha256 is not None and (not isinstance(sha256, str) or not CONTENT_SHA256.fullmatch(sha256)):
    raise Refusal(422, "invalid_request", "`sha256` must be the page's lowercase hex SHA-256.")
  intended = intended_fields(body, base)
  intended["chat_id"] = intended["chat_id"] or ""
  intended["note"] = intended["note"] or ("first version" if base == 0 else "")
  return {
    "id": page_id, "key": key, "base": base, "staged": staged, "sha256": sha256,
    **intended, "binding": binding_of(base, intended),
  }


def intended_fields(source: dict, base: int) -> dict:
  """The metadata of an attempt, checked the same way for a request and a stored intent."""
  return {
    "chat_id": _text(source, "chat_id", 200),
    "note": _text(source, "note", MAX_TEXT_CHARS),
    "title": _text(source, "title", MAX_TITLE_CHARS, required=base == 0),
    "description": _text(source, "description", MAX_TEXT_CHARS),
    "related_apps": _metadata(source, "related_apps", list),
    "project_import": _metadata(source, "project_import", dict),
  }


def binding_of(base: int, intended: dict) -> str:
  """Everything an attempt intends besides the page bytes, as one digest."""
  return hashlib.sha256(json.dumps(
    {"base": base, **{name: intended[name] for name in INTENDED}},
    sort_keys=True, ensure_ascii=False,
  ).encode("utf-8")).hexdigest()


def staged_sha256(root: Path, name: str) -> str | None:
  """The digest of a staged file; None when none is presented."""
  try:
    return fd_sha256(open_regular(staging_path(root, name)))
  except ValueError:
    return ""  # presented, and never equal to a page digest
  except OSError:
    return None


def replay_mismatch(root: Path, request: dict, receipt: dict) -> str | None:
  """How a repeated key differs from the attempt that owns it, if it does.

  A repeat need not present the page again (its staged file is consumed on
  success), but whatever it does present must be the original bytes.
  """
  if receipt.get("binding") != request["binding"]:
    return "request"
  for presented in (request["sha256"], staged_sha256(root, request["staged"])):
    if presented is not None and presented != receipt.get("sha256"):
      return "content"
  return None


def stage_blob(root: Path, request: dict) -> tuple[str, int]:
  """Copy the caller's staged page into this service's own durable blob."""
  source = staging_path(root, request["staged"])
  try:
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
  except OSError as exc:
    raise Refusal(
      422, "staged_missing",
      f"staging/{request['staged']} is missing. Nothing was published; stage the "
      "page again and repeat the request with the same key.",
    ) from exc
  blob = blob_path(root, request["id"], request["key"])
  make_dirs(blob.parent)
  # Never write through an existing name: a stale blob can share its inode
  # with a published, immutable version file.
  remove_file(blob)
  digest, size = hashlib.sha256(), 0
  with os.fdopen(fd, "rb") as reader:
    info = os.fstat(reader.fileno())
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= MAX_PAGE_BYTES:
      raise Refusal(
        422, "invalid_page",
        "The staged page must be a non-empty file of at most 50 MB.",
      )
    with open(blob, "xb") as writer:
      for chunk in iter(lambda: reader.read(1024 * 1024), b""):
        size += len(chunk)
        if size > MAX_PAGE_BYTES:
          break
        digest.update(chunk)
        writer.write(chunk)
      writer.flush()
      os.fsync(writer.fileno())
  if not 0 < size <= MAX_PAGE_BYTES:
    remove_file(blob)
    raise Refusal(422, "invalid_page", "The staged page must be a non-empty file of at most 50 MB.")
  fsync_dir(blob.parent)
  return digest.hexdigest(), size


def publish(root: Path, body: dict) -> dict:
  request = publish_request(body)
  page_id, key, base = request["id"], request["key"], request["base"]
  with operation_lock(root):
    unsettled = settle_all(root)
    if is_deleted(root, page_id):
      raise Refusal(410, "deleted", f"{page_id} was deleted. A deleted page is never republished.")
    receipt = read_receipt(root, page_id, key)
    if receipt is not None:
      mismatch = replay_mismatch(root, request, receipt)
      if mismatch is not None:
        raise Refusal(
          409, "key_reused",
          f"This key already belongs to an attempt with a different {mismatch} "
          f"(outcome: {receipt.get('status')}). Nothing from this request was "
          "published and its staged file was left in place. Read the page's "
          "current version, then publish with a new key.",
          mismatch=mismatch, outcome=receipt.get("status"),
          version=receipt.get("version"), current_version=receipt.get("current_version"),
        )
      with contextlib.suppress(OSError):
        os.unlink(staging_path(root, request["staged"]))
      return receipt_response(receipt, replayed=True)
    if page_id in unsettled:
      raise Refusal(
        409, "pending_operation",
        f"An earlier operation on {page_id} could not be finished: {unsettled[page_id]}",
      )
    record = load_record(root, page_id)
    versions_dir = inside(root, "versions", page_id)
    if base == 0:
      if record is not None:
        raise Refusal(
          409, "exists", f"{page_id} already exists. Mint a new id for a new page.",
          current_version=record.get("current_version"),
        )
      leftovers = []
      if os.path.lexists(versions_dir):
        # Anything at this name that is not an empty folder is unknown content.
        leftovers = sorted(os.listdir(versions_dir)) if (
          versions_dir.is_dir() and not versions_dir.is_symlink()
        ) else [versions_dir.name]
      if leftovers:
        raise Refusal(
          409, "unknown_orphan",
          f"versions/{page_id}/ already holds files of unknown origin and no record. "
          "They were left untouched; mint a new id.",
          files=leftovers[:20],
        )
    else:
      if record is None:
        raise Refusal(
          410, "deleted",
          f"{page_id} has no record: it was deleted or never existed. Nothing was published.",
        )
      current = record.get("current_version")
      if type(current) is not int or max(recorded_versions(record), default=0) > current:
        raise Refusal(
          409, "invalid_record",
          f"The record of {page_id} has an inconsistent version index, so nothing was published.",
        )
      if current != base:
        raise Refusal(
          409, "advanced",
          f"{page_id} is at v{current}, not v{base}. Read v{current}, merge it into "
          "your edits, then publish from that base with a new key.",
          current_version=current,
        )
    version = base + 1
    if os.path.lexists(version_path(root, page_id, version)):
      raise Refusal(
        409, "unknown_orphan",
        f"versions/{page_id}/v{version}.html exists but no record entry or pending "
        "publish names it, so its origin is unknown. It was neither adopted nor "
        "removed, and nothing was published. Tell the partner; removing it is "
        "their explicit decision.",
        version=version,
      )
    sha256, size = stage_blob(root, request)
    if request["sha256"] not in (None, sha256):
      remove_file(blob_path(root, page_id, key))
      raise Refusal(
        422, "invalid_page",
        "The staged file is not the page named by `sha256`. Nothing was published; "
        "stage the page again.",
      )
    checkpoint("blob-durable")
    intent = {
      "op": "publish", "id": page_id, "key": key, "base": base, "version": version,
      "sha256": sha256, "bytes": size, "at": now_text(), "binding": request["binding"],
      **{name: request[name] for name in INTENDED},
    }
    write_json(intent_path(root, page_id), intent)
    checkpoint("intent-durable")
    receipt = apply_publish(root, intent)
    with contextlib.suppress(OSError):
      os.unlink(staging_path(root, request["staged"]))
    return receipt_response(receipt, replayed=False)


def read_receipt(root: Path, page_id: str, key: str) -> dict | None:
  """A stored receipt, checked as input: it decides what a repeat is told."""
  try:
    receipt = read_json(receipt_path(root, page_id, key))
    if receipt is None:
      return None
    if not (
      receipt.get("id") == page_id and receipt.get("key") == key
      and receipt.get("status") in ("published", "aborted")
      and type(receipt.get("base")) is int and type(receipt.get("version")) is int
      and all(
        isinstance(receipt.get(name), str) and CONTENT_SHA256.fullmatch(receipt[name])
        for name in ("sha256", "binding")
      )
    ):
      raise ValueError("not a receipt this service wrote")
  except ValueError as exc:
    raise Refusal(
      409, "invalid_receipt",
      f"The stored outcome for this key is not readable ({exc}). It was left as it "
      "is and nothing was published or replayed. Publish with a new key.",
    ) from exc
  return receipt


def receipt_response(receipt: dict, *, replayed: bool) -> dict:
  body = {
    name: receipt[name] for name in RECEIPT_FIELDS
    if type(receipt.get(name)) in (str, int)
  }
  body["replayed"] = replayed
  if receipt.get("status") == "published":
    return {"status": 200, "body": body}
  return {"status": 409, "body": body}


def apply_publish(root: Path, intent: dict) -> dict:
  """Finish one durable publish intent. Safe to run any number of times."""
  page_id, key = intent["id"], intent["key"]
  base, version = intent["base"], intent["version"]
  blob = blob_path(root, page_id, key)
  destination = version_path(root, page_id, version)
  record = load_record(root, page_id)

  def settle(receipt: dict) -> dict:
    receipt = {
      "id": page_id, "key": key, "base": base, "version": version,
      "bytes": intent["bytes"], "sha256": intent["sha256"], "at": intent["at"],
      "binding": intent["binding"],
      **receipt,
    }
    write_json(receipt_path(root, page_id, key), receipt)
    checkpoint("receipt-durable")
    remove_file(intent_path(root, page_id))
    remove_file(blob)
    return receipt

  if committed_entry(record, key, version):
    return settle({"status": "published", "current_version": version})

  # Only a writer outside this service can have changed the page since the
  # intent was accepted. Its files are never touched.
  if is_deleted(root, page_id) or (record is None and base > 0):
    # The journaled bytes are hashed only where they decide something: here,
    # before withdrawing a file, and below, before linking one.
    if record is None and os.path.lexists(destination) and _is_own_version(
      verified_blob(blob, intent), destination, intent,
    ):
      # This attempt's own journaled, never-recorded file for a page that no
      # longer exists: remove it so no content outlives the deletion.
      remove_file(destination)
      with contextlib.suppress(OSError):
        os.rmdir(destination.parent)
    return settle({
      "status": "aborted", "reason": "deleted",
      "detail": f"{page_id} was deleted while this publish was in flight.",
    })
  if record is not None and record.get("current_version") != base:
    return settle({
      "status": "aborted", "reason": "advanced",
      "current_version": record.get("current_version"),
      "detail": f"{page_id} advanced past v{base} outside the Pages service while "
                "this publish was in flight. Merge onto the current version.",
    })

  blob_info = verified_blob(blob, intent)
  if not os.path.lexists(destination):
    if blob_info is None:
      # Without the exact journaled bytes there is nothing safe to publish.
      raise Refusal(
        409, "invalid_intent",
        f"The journaled page for {page_id} v{version} is missing or is not the "
        "bytes that were accepted; it was not published.",
      )
    make_dirs(destination.parent)
    # A hard link is an exclusive create of the complete file: a reader never
    # sees a partial version and an existing file is never replaced.
    with contextlib.suppress(FileExistsError):
      os.link(blob, destination, follow_symlinks=False)
    checkpoint("version-link-created")
  # Always, not only when this call made the link: an earlier request may have
  # been killed after linking and before this, and the record written below
  # must never certify a version whose directory entry is not yet durable.
  fsync_dir(destination.parent)
  if not _is_own_version(blob_info, destination, intent):
    return settle({
      "status": "aborted", "reason": "version_taken",
      "detail": f"versions/{page_id}/v{version}.html was written outside the Pages "
                "service while this publish was in flight. It was left untouched.",
    })
  checkpoint("version-linked")

  entry = {
    "v": version, "created_at": intent["at"], "chat_id": intent["chat_id"],
    "note": intent["note"], "bytes": intent["bytes"], "publish_key": key,
  }
  if record is None:
    record = {
      "id": page_id, "title": intent["title"],
      "description": intent.get("description") or "",
      "chat_id": intent["chat_id"], "created_at": intent["at"], "versions": [],
    }
  else:
    for name in ("title", "description"):
      if intent.get(name) is not None:
        record[name] = intent[name]
    if not isinstance(record.get("versions"), list):
      record["versions"] = []
  for name in ("related_apps", "project_import"):
    if intent.get(name):
      record[name] = intent[name]
  record["versions"].append(entry)
  record["current_version"] = version
  record["updated_at"] = intent["at"]
  write_json(record_path(root, page_id), record)
  checkpoint("record-durable")
  return settle({"status": "published", "current_version": version})


def verified_blob(blob: Path, intent: dict) -> os.stat_result | None:
  """The journaled page file, only if it is exactly the accepted bytes.

  A blob is stored input like the intent that names it: it must be a regular
  file of the journaled size and digest. Returns its identity, else None.
  """
  try:
    fd = open_regular(blob)
  except (OSError, ValueError):
    return None
  info = os.fstat(fd)
  if info.st_size != intent["bytes"]:
    os.close(fd)
    return None
  return info if fd_sha256(fd) == intent["sha256"] else None


def _is_own_version(blob_info: os.stat_result | None, destination: Path, intent: dict) -> bool:
  """Whether the version file is the one this intent journaled."""
  try:
    fd = open_regular(destination)
  except (OSError, ValueError):
    return False
  info = os.fstat(fd)
  if blob_info is not None and os.path.samestat(info, blob_info):
    os.close(fd)
    return True
  if info.st_size != intent["bytes"]:
    os.close(fd)
    return False
  return fd_sha256(fd) == intent["sha256"]


def parse_intent(page_id: str, value: object) -> dict:
  """Check one journal file as untrusted input and return only known fields.

  ``page_id`` comes from the file name and has already matched the page-id
  pattern. Anything this service would not itself have written is refused.
  """
  def refuse(why: str) -> Refusal:
    return Refusal(
      409, "invalid_intent",
      f"The pending operation stored for {page_id} is not one this service wrote "
      f"({why}). It was not applied and was left as it is.",
    )

  if not isinstance(value, dict) or value.get("id") != page_id:
    raise refuse("id")
  at = value.get("at")
  if not isinstance(at, str) or not TIMESTAMP.fullmatch(at):
    raise refuse("at")
  if value.get("op") == "delete":
    if set(value) != DELETE_FIELDS:
      raise refuse("fields")
    return {"op": "delete", "id": page_id, "at": at}
  if value.get("op") != "publish":
    raise refuse("op")
  if set(value) != PUBLISH_FIELDS:
    raise refuse("fields")
  key, base, version, size = value["key"], value["base"], value["version"], value["bytes"]
  if not isinstance(key, str) or not PUBLISH_KEY.fullmatch(key):
    raise refuse("key")
  if (
    type(base) is not int or not 0 <= base < MAX_VERSION
    or type(version) is not int or version != base + 1
  ):
    raise refuse("version")
  if type(size) is not int or not 0 < size <= MAX_PAGE_BYTES:
    raise refuse("bytes")
  for name in ("sha256", "binding"):
    if not isinstance(value[name], str) or not CONTENT_SHA256.fullmatch(value[name]):
      raise refuse(name)
  try:
    intended = intended_fields(value, base)
  except Refusal:
    raise refuse("metadata") from None
  if value["chat_id"] is None or value["note"] is None or binding_of(base, intended) != value["binding"]:
    raise refuse("metadata")
  return {
    "op": "publish", "id": page_id, "at": at, "key": key, "base": base,
    "version": version, "bytes": size, "sha256": value["sha256"],
    "binding": value["binding"], **intended,
  }


# --- delete -------------------------------------------------------------------

def delete(root: Path, body: dict) -> dict:
  page_id = body.get("id")
  if not isinstance(page_id, str) or not PAGE_ID.fullmatch(page_id):
    raise Refusal(422, "invalid_request", "`id` must be a page id.")
  with operation_lock(root):
    # A publish that was already accepted is finished first, then deleted with
    # everything else. One that cannot be finished is dropped by the deletion.
    settle_all(root)
    refuse_while_shared(root, page_id)
    already = is_deleted(root, page_id)
    intent = {"op": "delete", "id": page_id, "at": now_text()}
    write_json(intent_path(root, page_id), intent)
    checkpoint("delete-intent-durable")
    leftovers = apply_delete(root, intent)
    return {"status": 200, "body": {
      "status": "deleted", "id": page_id, "replayed": already,
      "leftovers": leftovers,
    }}


def refuse_while_shared(root: Path, page_id: str) -> None:
  """Deleting never takes a public link down, so it must already be down.

  The public snapshot is the platform's and stays served until the owner stops
  sharing. Deleting the page first would remove the app's only pointers to it
  (the platform's token hint and the app's share record) and leave it public
  with no way to revoke it from the app. The platform removes its hint only
  once the link is dead, and the screen removes the share record after that
  (a missing record is not a claim of being public).
  """
  if os.path.lexists(inside(root, "projects", page_id, "build", "publish-token.txt")):
    evidence = "publish-token"
  else:
    try:
      share = read_json(inside(root, "shares", f"{page_id}.json"))
    except ValueError:
      share = None  # unreadable is not a claim of being public
    if share is None or share.get("published") is not True:
      return
    evidence = "share-record"
  raise Refusal(
    409, "shared",
    f"{page_id} still has a public link, so nothing was deleted. The link has "
    "to be taken down first: the owner can stop sharing the page, or delete it "
    "from the Pages app, which takes the link down before deleting.",
    evidence=evidence,
  )


def apply_delete(root: Path, intent: dict) -> list[str]:
  """Finish one durable delete intent. Safe to run any number of times."""
  page_id = intent["id"]
  refuse_while_shared(root, page_id)  # also for an intent found in storage
  if not is_deleted(root, page_id):
    write_json(tombstone_path(root, page_id), {"id": page_id, "deleted_at": intent["at"]})
  checkpoint("tombstone-durable")
  # The record goes first, as before: a listed page never loses its content,
  # and a failure here keeps the intent so the next request tries again.
  remove_file(record_path(root, page_id))
  checkpoint("record-removed")
  leftovers = []
  targets = [((folder, page_id), f"{folder}/{page_id}") for folder in PAGE_FOLDERS]
  targets.append((("shares", f"{page_id}.json"), f"shares/{page_id}.json"))
  targets.append((("operations", "receipts", page_id), ""))
  for segments, label in targets:
    try:
      remove_tree(inside(root, *segments))
    except (OSError, Refusal):
      if label:
        leftovers.append(label)
  for name in journal_names(root, "blobs"):
    match = BLOB_FILE.fullmatch(name)
    if match and match.group(1) == page_id:
      with contextlib.suppress(OSError):
        remove_file(inside(root, "operations", "blobs", name))
  checkpoint("content-removed")
  # The page is gone and can never return, so the intent has done its work.
  # Leftover content is reported, as it always was, rather than retried forever.
  remove_file(intent_path(root, page_id))
  return leftovers


# --- recovery -----------------------------------------------------------------

def settle_all(root: Path) -> dict[str, str]:
  """Finish every pending intent. Returns the page ids that could not settle.

  Called with the lock held at the start of every operation, so no request
  ever acts on a page whose earlier operation is half applied.
  """
  unsettled: dict[str, str] = {}
  for name in journal_names(root, "intents"):
    # The file name is input too. One that is not `<page id>.json` is not an
    # intent: it is never read, applied or removed.
    match = INTENT_FILE.fullmatch(name)
    if match is None:
      continue
    page_id = match.group(1)
    try:
      stored = read_json(intent_path(root, page_id))
      if stored is None:
        continue
      intent = parse_intent(page_id, stored)
      if intent["op"] == "publish":
        apply_publish(root, intent)
      else:
        apply_delete(root, intent)
    except Refusal as exc:
      unsettled[page_id] = str(exc)
    except Exception as exc:  # one page's stored state never stops the others
      unsettled[page_id] = f"{type(exc).__name__}: {exc}"
  # A blob without an intent belongs to a request that died before its commit
  # point; nothing was published, so it is discarded. Only names this service
  # writes are considered; anything else in the folder is left alone.
  for name in journal_names(root, "blobs"):
    match = BLOB_FILE.fullmatch(name)
    if match and not os.path.lexists(intent_path(root, match.group(1))):
      with contextlib.suppress(OSError):
        remove_file(inside(root, "operations", "blobs", name))
  return unsettled


def journal_names(root: Path, folder: str) -> list[str]:
  """Names in one journal folder; none when it is absent or not a real folder."""
  path = inside(root, "operations", folder)
  if path.is_symlink() or not path.is_dir():
    return []
  return sorted(os.listdir(path))


def recover(root: Path) -> dict:
  with operation_lock(root):
    unsettled = settle_all(root)
  return {"status": 200, "body": {"status": "settled", "unsettled": unsettled}}


# --- protocol -----------------------------------------------------------------

ROUTES = {"publish": publish, "delete": delete, "recover": lambda root, body: recover(root)}


def dispatch(request: dict) -> dict:
  route = ROUTES.get(str(request.get("path", "")).strip("/"))
  if route is None or request.get("method") != "POST":
    return {"status": 404, "body": {"status": "not_found", "detail": "Not found."}}
  actor = request.get("actor") if isinstance(request.get("actor"), dict) else {}
  if request.get("public") is True or actor.get("scope") == "public":
    return {"status": 403, "body": {"status": "forbidden", "detail": "Sign in to change pages."}}
  if actor.get("delegated") and actor.get("access") != "write":
    return {"status": 403, "body": {"status": "forbidden", "detail": "This helper cannot change pages."}}
  body = request.get("body") if isinstance(request.get("body"), dict) else {}
  root = storage_root()
  if not root.is_dir():
    return {"status": 503, "body": {"status": "unavailable", "detail": "Pages storage is unavailable."}}
  try:
    return route(root, body)
  except Refusal as refusal:
    return {"status": refusal.http_status, "body": refusal.body}
  except (OSError, ValueError) as exc:
    # Whatever was durably accepted is finished by the next request.
    return {"status": 500, "body": {
      "status": "failed",
      "detail": f"The operation stopped ({type(exc).__name__}). Repeat the same "
                "request with the same key; it finishes or reports what happened.",
    }}


# Möbius may run everything above once and fork each request from it. Module
# setup only defines functions: it reads no request value and opens no file.
MOBIUS_PRELOAD = True

if __name__ == "__main__":
  response = dispatch(json.loads(sys.stdin.read()))
  print(json.dumps(response, ensure_ascii=False, separators=(",", ":")))
