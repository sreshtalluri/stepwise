"""Manually renew a one-week staging test. No production jobs or data.

Run from a shell with CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN set,
then redeploy Modal staging as documented in docs/studio/PREVIEW.md.
"""

from datetime import datetime, timezone
import json
import os
import subprocess
import tempfile
import time
from urllib.request import Request, urlopen

BUCKET = "stepwise-studio"
DURATION = 7 * 86400


def cloudflare(path, payload=None):
    req = Request(
        "https://api.cloudflare.com/client/v4/" + path,
        data=json.dumps(payload).encode() if payload else None,
        headers={"Authorization": "Bearer " + os.environ["CLOUDFLARE_API_TOKEN"],
                 "Content-Type": "application/json"},
    )
    with urlopen(req, timeout=25) as r:
        return json.load(r)["result"]


def main():
    account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
    parent = cloudflare("user/tokens/verify")["id"]
    end = int(time.time()) + DURATION - 3600  # leave time for in-flight jobs
    grant = cloudflare(f"accounts/{account}/r2/temp-access-credentials", {
        "bucket": BUCKET, "parentAccessKeyId": parent,
        "permission": "object-read-write", "ttlSeconds": DURATION,
    })
    # The broad account token stays on this machine. Never pass any secret
    # in a process argument or print the temporary credentials to the console.
    with tempfile.NamedTemporaryFile(mode="w", suffix=".json") as f:
        json.dump({
            "R2_ACCESS_KEY_ID": grant["accessKeyId"],
            "R2_SECRET_ACCESS_KEY": grant["secretAccessKey"],
            "R2_SESSION_TOKEN": grant["sessionToken"],
            "R2_BUCKET_NAME": BUCKET,
            "R2_ENDPOINT_URL": f"https://{account}.r2.cloudflarestorage.com",
            "STEPWISE_PREVIEW_UNTIL": str(end),
        }, f)
        f.flush()
        subprocess.run(["modal", "secret", "create", "stepwise-r2", "--env=staging",
                        "--from-json", f.name, "--force"], check=True, stdout=subprocess.DEVNULL)
    print("Staging grant ready. Redeploy staging. New jobs accepted until",
          datetime.fromtimestamp(end, timezone.utc).isoformat())


if __name__ == "__main__":
    main()
