"""Export ASL number samples from the clips bundled with the web app."""

import argparse
import json
from pathlib import Path

import cv2
import numpy as np

from inference.wlasl_landmark_pipeline import HolisticLandmarkExtractor


NUMBER_NAMES = ("zero", "one", "two", "three", "four", "five", "six")


def points(values):
    if not np.any(values):
        return []
    return [
        {axis: round(float(value), 4) for axis, value in zip("xyz", point)}
        for point in values.reshape(-1, 3)
    ]


def read_clip(path, hand_model, pose_model):
    capture = cv2.VideoCapture(str(path))
    frames = []
    try:
        with HolisticLandmarkExtractor(hand_model, pose_model) as detector:
            while True:
                ok, frame = capture.read()
                if not ok:
                    break
                result = detector.process(frame)
                if result["has_hand"]:
                    index = int(np.argmax(result["hand_scores"]))
                    hand = result["landmarks"][index]
                    side = result["handedness"][index].lower()
                    frames.append({
                        "pose": points(result["features"][126:]),
                        f"{side}_hand": [
                            {axis: round(point[axis], 4) for axis in "xyz"} for point in hand
                        ],
                    })
    finally:
        capture.release()
    if not frames:
        raise RuntimeError(f"No hand landmarks detected in {path.name}")
    return [frames[i] for i in np.linspace(0, len(frames) - 1, 18).round().astype(int)]


def main():
    ai_root = Path(__file__).resolve().parents[1]
    public = ai_root.parent / "public"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--greetings", type=Path, help="Directory containing hello.mp4 and thankyou.mp4")
    args = parser.parse_args()
    model = ai_root / "model"
    hand_model = model / "hand_landmarker.task"
    pose_model = model / "pose_landmarker.task"
    video_dir = public / "videos" / "Numbers"
    dataset = {name: read_clip(video_dir / f"{name}.mp4", hand_model, pose_model)
               for name in NUMBER_NAMES}
    if args.greetings:
        for label, filename in (("hello", "hello.mp4"), ("thank you", "thankyou.mp4")):
            dataset[label] = read_clip(args.greetings / filename, hand_model, pose_model)
        dataset.update({str(index): dataset[name] for index, name in enumerate(NUMBER_NAMES)})
    filename = "combined_avg_landmarks.json" if args.greetings else "demo-numbers-landmarks.json"
    output = public / "data" / filename
    output.parent.mkdir(exist_ok=True)
    output.write_text(json.dumps(dataset, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
