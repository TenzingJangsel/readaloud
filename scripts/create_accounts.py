"""Create or update sign-in accounts from a CSV (run by the admin, once per term).

CSV columns: id,role,class,roll,name,password
  DGI-2026-0147,student,9B,01,,ChangeMe147
  T-001,teacher,,,Ms. Dema,ChangeMeT001

Needs a Firebase service-account key (Firebase console > Project settings >
Service accounts > Generate new private key). Keep that file secret and never
put it in the web folder or on GitHub.

  pip install firebase-admin
  python scripts/create_accounts.py accounts.csv path/to/service-account.json
"""
import csv
import sys

import firebase_admin
from firebase_admin import auth, credentials, firestore

ID_EMAIL_DOMAIN = "readaloud.dgi.local"   # must match web/config.js


def main(csv_path, key_path):
    firebase_admin.initialize_app(credentials.Certificate(key_path))
    db = firestore.client()
    made = updated = 0
    with open(csv_path, newline="", encoding="utf-8-sig") as fh:
        for row in csv.DictReader(fh):
            uid_text = row["id"].strip()
            role = row["role"].strip().lower()
            if role not in ("student", "teacher"):
                print(f"Skipped {uid_text}: role must be student or teacher"); continue
            email = f"{uid_text.lower()}@{ID_EMAIL_DOMAIN}"
            try:
                user = auth.get_user_by_email(email)
                kwargs = {"password": row["password"]} if row.get("password") else {}
                auth.update_user(user.uid, **kwargs); updated += 1
            except auth.UserNotFoundError:
                if len(row.get("password", "")) < 6:
                    print(f"Skipped {uid_text}: password must be at least 6 characters"); continue
                user = auth.create_user(email=email, password=row["password"]); made += 1
            claims = {"role": role, "name": row.get("name", "").strip()}
            if role == "student":
                claims.update(studentId=uid_text, className=row["class"].strip(), roll=row.get("roll", "").strip())
            auth.set_custom_user_claims(user.uid, claims)
            db.collection("users").document(user.uid).set(claims)
    print(f"Created {made}, updated {updated} accounts.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
