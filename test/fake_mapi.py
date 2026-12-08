"""A stand-in for `mapi` that hands a service call straight to service.py.

usage: fake_mapi.py -X POST /api/apps/<id>/service/<path> --data-binary @- -w '\\n%{http_code}'
Prints the response body, then a line with the HTTP status, as curl would.
Needs PAGES_SERVICE, PAGES_DRIVER and APP_STORAGE_DIR in the environment.
FAKE_MAPI_PLATFORM=404|403 answers as the platform does before any service runs.
"""

import json
import os
import subprocess
import sys

PLATFORM = {
  "404": {"detail": "App service not found."},
  "403": {"detail": "An app can invoke only its own service."},
}

args = sys.argv[1:]
assert args[:2] == ["-X", "POST"], args
assert args[3:] == ["--data-binary", "@-", "-w", "\\n%{http_code}"], args
marker = "/service/"
assert marker in args[2], args[2]
body = json.loads(sys.stdin.read())
platform = os.environ.get("FAKE_MAPI_PLATFORM", "")
if platform:
  print(json.dumps(PLATFORM[platform]))
  print(platform, end="")
  sys.exit(0)
envelope = {
  "schema": 1, "method": "POST", "path": args[2].split(marker, 1)[1],
  "query": {}, "headers": {}, "body": body, "public": False,
  "actor": json.loads(os.environ.get("FAKE_MAPI_ACTOR") or json.dumps(
    {"scope": None, "app_id": None, "app_slug": None, "delegated": False, "access": "write"}
  )),
}
done = subprocess.run(
  [sys.executable, os.environ["PAGES_DRIVER"], os.environ["PAGES_SERVICE"]],
  input=json.dumps(envelope), capture_output=True, text=True, check=True,
)
response = json.loads(done.stdout)
print(json.dumps(response["body"]))
print(response["status"], end="")
