"""Train the level model (Poor / Intermediate / Good) from teacher-checked recordings.

1. Teachers listen and release a verdict in the dashboard.
2. Download CSV for each class/passage/week (Download CSV button) into one folder.
3. Run:  python training/train.py path/to/csv_folder
         (add --include-read2 to also learn from second readings)

It reports how often the starting rules and the trained model agree with the
teachers, using leave-one-student-out testing (a student's recordings are never
in both training and testing). The model is saved to service/models/model.joblib
only if it does better than the rules. Redeploy the service to use it.
"""
import argparse
import glob
import os
import sys

import joblib
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import confusion_matrix
from sklearn.model_selection import LeaveOneGroupOut, cross_val_predict
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

HERE = os.path.dirname(os.path.abspath(__file__))
LEVELS = ["poor", "intermediate", "good"]
ACOUSTIC = ["wpm", "pause_ratio", "long_pauses", "longest_pause", "pitch_sd_st"]
WORDS = ["accuracy", "wcpm", "repetitions", "phrasing", "choppy_pauses", "stuck_pauses"]


def load(folder, include_read2):
    files = glob.glob(os.path.join(folder, "*.csv")) if os.path.isdir(folder) else [folder]
    df = pd.concat([pd.read_csv(f) for f in files], ignore_index=True).drop_duplicates()
    df = df[df["teacher_level"].isin(LEVELS)]
    if not include_read2:
        df = df[df["read_number"] == 1]
    return df


def report(name, y_true, y_pred):
    print(f"\n{name}")
    acc = (np.array(y_true) == np.array(y_pred)).mean()
    print(f"  Agreement with teachers: {acc:.0%}")
    cm = confusion_matrix(y_true, y_pred, labels=LEVELS)
    print("  rows = teacher, columns = tool")
    print("                " + "".join(f"{l:>14}" for l in LEVELS))
    for l, row in zip(LEVELS, cm):
        print(f"  {l:>14}" + "".join(f"{v:>14}" for v in row))
    poor = cm[0].sum()
    if poor:
        print(f"  Poor readers the tool also called Poor: {cm[0][0]}/{poor}")
    return acc


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("csv", help="CSV file or folder of CSVs exported from the dashboard")
    ap.add_argument("--include-read2", action="store_true")
    ap.add_argument("--force", action="store_true", help="save even if the model does worse than the rules")
    ap.add_argument("--out", default=os.path.join(HERE, "..", "service", "models", "model.joblib"))
    args = ap.parse_args()

    df = load(args.csv, args.include_read2)
    # Use word-accuracy features only if every row has them (i.e. speech recognition was on).
    features = ACOUSTIC + [c for c in WORDS if c in df and df[c].notna().all()]
    df = df.dropna(subset=features)
    counts = df["teacher_level"].value_counts().to_dict()
    print(f"{len(df)} checked recordings from {df['student_id'].nunique()} students: "
          + ", ".join(f"{counts.get(l, 0)} {l}" for l in LEVELS))
    print("Features:", ", ".join(features))
    if min(counts.get(l, 0) for l in LEVELS) < 3:
        sys.exit("Need at least 3 teacher-checked recordings at EACH level (poor, intermediate, good) to train.")

    X = df[features].to_numpy(float)
    y = df["teacher_level"].to_numpy()
    groups = df["student_id"].to_numpy()

    rules_acc = None
    if "tool_level" in df and df["tool_level"].isin(LEVELS).all():
        rules_acc = report("Starting rules vs teachers", y, df["tool_level"].to_numpy())

    model = make_pipeline(StandardScaler(), LogisticRegression(class_weight="balanced", max_iter=2000))
    pred = cross_val_predict(model, X, y, groups=groups, cv=LeaveOneGroupOut())
    model_acc = report("Trained model vs teachers (leave-one-student-out)", y, pred)

    if rules_acc is not None and model_acc < rules_acc and not args.force:
        sys.exit("\nThe trained model agrees with teachers LESS than the starting rules, so it was NOT saved.\n"
                 "Collect more checked recordings and try again (or use --force).")

    model.fit(X, y)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    joblib.dump({"model": model, "features": features}, args.out)
    print(f"\nSaved {os.path.abspath(args.out)}. Redeploy the service to start using it.")
    if df["student_id"].nunique() < 30:
        print("Note: fewer than 30 students. Treat these numbers as a rough pilot estimate.")


if __name__ == "__main__":
    main()
