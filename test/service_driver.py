"""Run one Pages service request for the tests, optionally dying at a checkpoint.

usage: service_driver.py <service.py> [<checkpoint>] < request-envelope.json

PAGES_TRACE=<file> appends one line per step, in order: "fsync <dir>" for a
directory sync, "write <path>" for an atomic file replace and "verify <path>"
for hashing a journaled page.

With a checkpoint name the process exits 137 the first time the service
reaches it, as a killed request would: no cleanup, no reply.
"""

import importlib.util
import json
import os
import sys

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("pages_service", sys.argv[1])
service = importlib.util.module_from_spec(spec)
spec.loader.exec_module(service)
stop_at = sys.argv[2] if len(sys.argv) > 2 else ""
if stop_at:
  def checkpoint(name):
    if name == stop_at:
      os._exit(137)
  service.checkpoint = checkpoint
trace = os.environ.get("PAGES_TRACE")
if trace:
  def traced(label, original):
    def call(path, *rest):
      with open(trace, "a", encoding="utf-8") as log:
        log.write(f"{label} {path}\n")
      return original(path, *rest)
    return call
  service.fsync_dir = traced("fsync", service.fsync_dir)
  service.write_durable = traced("write", service.write_durable)
  service.verified_blob = traced("verify", service.verified_blob)
print(json.dumps(service.dispatch(json.loads(sys.stdin.read()))))
