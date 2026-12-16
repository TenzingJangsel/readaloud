"""Train the 5-tier fluency model (1 = Needs Support ... 5 = Fluent).

Data:
  training/data/fluency_dataset_5tier.csv   38 real + 200 synthetic rows from the v3 pipeline
  --teacher folder/                         optional: dashboard CSV exports with teacher scores (1-5),
                                            added as extra REAL rows

  python training/train.py
  python training/train.py --teacher exports/

Evaluation is done on REAL recordings only: each real recording is predicted by a
model trained on everything except that student (leave-one-out). Synthetic rows
are never used as test cases, because they are generated from the real ones and
would make the score look better than it is.

Saves service/models/model.joblib. Commit it and Render redeploys.
"""
import argparse
import glob
import os
import sys

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.metrics import confusion_matrix

HERE = os.path.dirname(os.path.abspath(__file__))
FEATURES = ["wpm", "accuracy", "pause_placement", "pitch_variance"]
NAMES = {1: "Needs Support", 2: "Developing", 3: "Average", 4: "Good", 5: "Fluent"}


def new_model():
    return RandomForestClassifier(n_estimators=150, class_weight="balanced", random_state=42)


def load_teacher(folder):
    files = glob.glob(os.path.join(folder, "*.csv")) if os.path.isdir(folder) else [folder]
    df = pd.concat([pd.read_csv(f) for f in files], ignore_index=True).drop_duplicates()
    df = df[df["read_number"] == 1]
    df = df.rename(columns={f"m_{c}": c for c in FEATURES})
    df["score"] = pd.to_numeric(df["teacher_level"], errors="coerce")
    df = df.dropna(subset=FEATURES + ["score"])
    df = df[df["score"].between(1, 5)]
    df["score"] = df["score"].astype(int)
    df["source"] = "real"
    return df[["student_id"] + FEATURES + ["score", "source"]]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset", default=os.path.join(HERE, "data", "fluency_dataset_5tier.csv"))
    ap.add_argument("--teacher", help="CSV file or folder of dashboard exports with teacher scores")
    ap.add_argument("--out", default=os.path.join(HERE, "..", "service", "models", "model.joblib"))
    args = ap.parse_args()

    df = pd.read_csv(args.dataset)[["student_id"] + FEATURES + ["score", "source"]]
    if args.teacher:
        t = load_teacher(args.teacher)
        print(f"Added {len(t)} teacher-scored recordings.")
        df = pd.concat([df, t], ignore_index=True)
    real = df[df["source"] == "real"].reset_index(drop=True)
    synth = df[df["source"] != "real"]
    print(f"{len(real)} real + {len(synth)} synthetic rows")
    print("Real tiers:", real["score"].value_counts().sort_index().to_dict())

    preds = []
    for i in range(len(real)):
        train = pd.concat([real[real["student_id"] != real.loc[i, "student_id"]], synth])
        preds.append(int(new_model().fit(train[FEATURES], train["score"]).predict(real.loc[[i], FEATURES])[0]))
    preds = np.array(preds)
    y = real["score"].to_numpy()
    print(f"\nHeld-out REAL recordings: exact tier {np.mean(preds == y):.0%}, within one tier {np.mean(abs(preds - y) <= 1):.0%}")
    print("rows = label, columns = model (tiers 1..5)")
    print(confusion_matrix(y, preds, labels=[1, 2, 3, 4, 5]))

    model = new_model().fit(df[FEATURES], df["score"])
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    joblib.dump({"model": model, "features": FEATURES, "scale": 5, "names": NAMES}, args.out)
    print("\nImportances:", dict(zip(FEATURES, model.feature_importances_.round(2))))
    print(f"Saved {os.path.abspath(args.out)}")
    if len(real) < 60:
        print("Note: few real recordings. Treat these numbers as a pilot estimate.")


if __name__ == "__main__":
    sys.exit(main())
