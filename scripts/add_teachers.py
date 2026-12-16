"""Let teachers use "Sign in with Google" (academy.bt accounts).

  pip install firebase-admin
  python scripts/add_teachers.py key.json dema.choden@academy.bt "pema.wangmo@academy.bt=Ms. Pema"
  python scripts/add_teachers.py key.json --remove dema.choden@academy.bt

Students don't need this: an academy.bt email ending in a 4-digit year
(tenzing.jangseld2023@academy.bt) is recognised as a student automatically.
"""
import re
import sys

import firebase_admin
from firebase_admin import credentials, firestore

DOMAIN = "academy.bt"   # must match GOOGLE_DOMAIN in web/config.js


def main(key, args):
    remove = "--remove" in args
    args = [a for a in args if a != "--remove"]
    firebase_admin.initialize_app(credentials.Certificate(key))
    db = firestore.client()
    for a in args:
        addr, _, name = a.partition("=")
        addr = addr.strip().lower()
        if not addr.endswith("@" + DOMAIN):
            print(f"Skipped {addr}: not an @{DOMAIN} address"); continue
        if re.search(r"\d{4}@", addr):
            print(f"Note: {addr} looks like a student address (has a year). Adding anyway.")
        ref = db.collection("teachers").document(addr)
        if remove:
            ref.delete(); print(f"Removed {addr}")
        else:
            ref.set({"name": name.strip()}); print(f"Added {addr}")


if __name__ == "__main__":
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2:])
