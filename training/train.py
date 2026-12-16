"""Train the 5-tier fluency model (1 = Needs Support ... 5 = Fluent), v4 pipeline.

Data:
  training/data/fluency_dataset_v4.csv   38 real + 200 synthetic rows from the v4 pipeline
  --teacher folder/                      optional: dashboard CSV exports with independent teacher scores
                                         (a teacher_level column, 1-5), added as extra REAL rows

  python training/train.py
  python training/train.py --teacher exports/

Four model types are compared (as in v4 train_model.py), but the winner is chosen
on REAL recordings only: each real recording is predicted by a model trained on
everything except that student. Synthetic rows are never test cases, because they
are generated from the real ones and would make every model look better than it is.

Saves service/models/model.joblib. Commit it and Render redeploys.
"""
import argparse
import glob
import os
import sys

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import (ExtraTreesClassifier, GradientBoostingClassifier,
                              HistGradientBoostingClassifier, RandomForestClassifier)
from sklearn.metrics import confusion_matrix

HERE = os.path.dirname(os.path.abspath(__file__))
FEATURES = ["wpm", "accuracy", "pause_placement", "log_pitch_variance"]
NAMES = {1: "Needs Support", 2: "Developing", 3: "Average", 4: "Good", 5: "Fluent"}
CANDIDATES = {
    "RandomForest": lambda: RandomForestClassifier(n_estimators=300, max_depth=8, min_samples_leaf=2,
                                                   class_weight="balanced", random_state=42),
    "ExtraTrees": lambda: ExtraTreesClassifier(n_estimators=300, max_depth=10, min_samples_leaf=2,
                                               class_weight="balanced", random_state=42),
    "GradientBoosting": lambda: GradientBoostingClassifier(n_estimators=150, learning_rate=0.05, max_depth=3,
                                                           random_state=42),
    "HistGradientBoosting": lambda: HistGradientBoostingClassifier(max_iter=150, learning_rate=0.05, max_depth=4,
                                                                   random_state=42),
}


def load_teacher(folder):
    files = glob.glob(os.path.join(folder, "*.csv")) if os.path.isdir(folder) else [folder]
    df = pd.concat([pd.read_csv(f) for f in files], ignore_index=True).drop_duplicates()
    df = df.rename(columns={f"m_{c}": c for c in FEATURES + ["pitch_variance"]})
    if "log_pitch_variance" not in df and "pitch_variance" in df:
        df["log_pitch_variance"] = np.log1p(df["pitch_variance"])
    df["score"] = pd.to_numeric(df["teacher_level"], errors="coerce")
    df = df.dropna(subset=FEATURES + ["score"])
    df = df[df["score"].between(1, 5)]
    df["score"] = df["score"].astype(int)
    df["source"] = "real"
    return df[["student_id"] + FEATURES + ["score", "source"]]


def held_out_real(make, real, synth):
    preds = []
    for i in range(len(real)):
        train = pd.concat([real[real["student_id"] != real.loc[i, "student_id"]], synth])
        preds.append(int(make().fit(train[FEATURES], train["score"]).predict(real.loc[[i], FEATURES])[0]))
    return np.array(preds)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dataset", default=os.path.join(HERE, "data", "fluency_dataset_v4.csv"))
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
    y = real["score"].to_numpy()
    print(f"{len(real)} real + {len(synth)} synthetic rows. Real tiers: {real['score'].value_counts().sort_index().to_dict()}\n")
    print("Held-out REAL recordings (leave-one-student-out):")

    best = None
    for name, make in CANDIDATES.items():
        p = held_out_real(make, real, synth)
        exact, within = np.mean(p == y), np.mean(abs(p - y) <= 1)
        print(f"  {name:21s} exact {exact:.0%}   within one tier {within:.0%}")
        if best is None or (exact, within) > best[1]:
            best = (name, (exact, within), p)
    name, (exact, within), p = best
    print(f"\nBest: {name}. rows = label, columns = model (tiers 1..5)")
    print(confusion_matrix(y, p, labels=[1, 2, 3, 4, 5]))

    model = CANDIDATES[name]().fit(df[FEATURES], df["score"])
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    joblib.dump({"model": model, "features": FEATURES, "scale": 5, "names": NAMES, "kind": name,
                 "held_out_real": {"exact": round(float(exact), 3), "within_one": round(float(within), 3)}}, args.out)
    print(f"\nSaved {name} to {os.path.abspath(args.out)}")
    if len(real) < 60:
        print("Note: few real recordings. Treat these numbers as a pilot estimate.")


if __name__ == "__main__":
    sys.exit(main())
