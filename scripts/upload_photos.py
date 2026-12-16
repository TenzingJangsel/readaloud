"""Upload student photos so teachers see faces while grading.

Put the photos in one folder, each named by student ID, e.g.
    photos/DGI-2026-0147.jpg   photos/DGI-2026-0152.png
(Students must already have accounts, see create_accounts.py.)

  pip install firebase-admin pillow
  python scripts/upload_photos.py photos key.json

Each photo is cropped to a square, shrunk to 240 x 240 and stored in the
database (about 20 KB each). Only teachers can see them. Run it again any
time to add or replace photos.
"""
import io
import os
import sys

import firebase_admin
from firebase_admin import auth, credentials, firestore
from PIL import Image, ImageOps

ID_EMAIL_DOMAIN = "readaloud.dgi.local"   # must match web/config.js
EXTS = {".jpg", ".jpeg", ".png", ".webp"}


def thumbnail(path: str) -> bytes:
    with Image.open(path) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        im = ImageOps.fit(im, (240, 240), Image.LANCZOS, centering=(0.5, 0.35))   # keep the face
        out = io.BytesIO()
        im.save(out, "JPEG", quality=80, optimize=True)
        return out.getvalue()


def main(folder, key_path):
    firebase_admin.initialize_app(credentials.Certificate(key_path))
    db = firestore.client()
    done, skipped = 0, []
    for name in sorted(os.listdir(folder)):
        stem, ext = os.path.splitext(name)
        if ext.lower() not in EXTS:
            continue
        try:
            user = auth.get_user_by_email(f"{stem.strip().lower()}@{ID_EMAIL_DOMAIN}")
        except auth.UserNotFoundError:
            skipped.append(f"{name} (no account for {stem})"); continue
        try:
            data = thumbnail(os.path.join(folder, name))
        except Exception as e:
            skipped.append(f"{name} ({e})"); continue
        claims = user.custom_claims or {}
        db.collection("photos").document(user.uid).set({
            "data": data, "contentType": "image/jpeg", "studentId": stem, "className": claims.get("className", "")})
        db.collection("users").document(user.uid).set({"hasPhoto": True}, merge=True)
        done += 1
    print(f"Uploaded {done} photos.")
    for s in skipped:
        print("Skipped:", s)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
