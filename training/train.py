"""Train the flagging model from teacher-checked recordings.

1. In the dashboard, teachers answer "does this student need reading support?"
2. Download CSV for each class (Download CSV button) and put them in one folder.
3. Run:  python training/train.py path/to/csv_folder
         (add --include-read2 to also learn from second readings)

It reports how well the model agrees with teachers using leave-one-student-out
testing (a student's recordings are never in both training and testing), then
saves service/models/model.joblib. Redeploy the service to use it.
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
sys.path.insert(0, os.path.join(HERE, "..", "service"))
from app.extract import FEATURE_NAMES  # noqa: E402  (same features as the service)


def load(folder, include_read2):
    files = glob.glob(os.path.join(folder, "*.csv")) if os.path.isdir(folder) else [folder]
    df = pd.concat([pd.read_csv(f) for f in files], ignore_index=True).drop_duplicates()
    df = df.dropna(subset=["teacher_label"] + FEATURE_NAMES)
    if not include_read2:
        df = df[df["read_number"] == 1]
    df["teacher_label"] = df["teacher_label"].astype(int)
    return df


def report(name, y_true, y_pred):
    tn, fp, fn, tp = confusion_matrix(y_true, y_pred, labels=[0, 1]).ravel()
    recall = tp / (tp + fn) if tp + fn else float("nan")
    precision = tp / (tp + fp) if tp + fp else float("nan")
    acc = (tp + tn) / len(y_true)
    print(f"\n{name}")
    print(f"  Students needing support that were flagged (recall): {tp}/{tp + fn} = {recall:.0%}")
    print(f"  Flags that teachers agreed with (precision):         {tp}/{tp + fp} = {precision:.0%}")
    print(f"  Overall agreement with teachers (accuracy):          {tp + tn}/{len(y_true)} = {acc:.0%}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("csv", help="CSV file or folder of CSVs exported from the dashboard")
    ap.add_argument("--include-read2", action="store_true")
    ap.add_argument("--force", action="store_true", help="save even if the model does worse than the rules")
    ap.add_argument("--out", default=os.path.join(HERE, "..", "service", "models", "model.joblib"))
    args = ap.parse_args()

    df = load(args.csv, args.include_read2)
    n_students = df["student_id"].nunique()
    counts = df["teacher_label"].value_counts().to_dict()
    print(f"{len(df)} checked recordings from {n_students} students "
          f"({counts.get(1, 0)} need support, {counts.get(0, 0)} read fine)")
    if min(counts.get(0, 0), counts.get(1, 0)) < 3:
        sys.exit("Need at least 3 checked recordings of each kind (needs support / reads fine) to train.")

    X = df[FEATURE_NAMES].to_numpy(float)
    y = df["teacher_label"].to_numpy()
    groups = df["student_id"].to_numpy()

    # Baseline: what the starting rules said (listen = flagged; unsure counts as flagged).
    rules_acc = None
    if "tool_status" in df:
        rules_pred = df["tool_status"].isin(["listen", "unsure"]).astype(int).to_numpy()
        report("Starting rules vs teachers", y, rules_pred)
        rules_acc = (rules_pred == y).mean()

    model = make_pipeline(StandardScaler(), LogisticRegression(class_weight="balanced", max_iter=1000))
    pred = cross_val_predict(model, X, y, groups=groups, cv=LeaveOneGroupOut())
    report("Trained model vs teachers (leave-one-student-out)", y, pred)

    if rules_acc is not None and (pred == y).mean() < rules_acc and not args.force:
        sys.exit("\nThe trained model agrees with teachers LESS than the starting rules, so it was NOT saved.\n"
                 "Collect more checked recordings and try again (or use --force).")

    model.fit(X, y)
    coefs = model[-1].coef_[0]
    print("\nWhat pushes towards 'needs support' (+) or 'reads fine' (-):")
    for name, c in sorted(zip(FEATURE_NAMES, coefs), key=lambda t: -abs(t[1])):
        print(f"  {name:>14}: {c:+.2f}")

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    joblib.dump(model, args.out)
    print(f"\nSaved {os.path.abspath(args.out)}. Redeploy the service to start using it.")
    if n_students < 30:
        print("Note: fewer than 30 students. Treat these numbers as a rough pilot estimate.")


if __name__ == "__main__":
    main()
