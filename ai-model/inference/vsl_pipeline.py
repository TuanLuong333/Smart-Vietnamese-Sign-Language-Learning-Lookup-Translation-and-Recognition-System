"""Inference for the 50-class CoReach T18 VSL ensemble."""

from hashlib import sha256
from os import getenv
from pathlib import Path
from time import monotonic

import numpy as np

from inference import wlasl_landmark_pipeline as landmarks
from inference.webcam_stability import WebcamSession, WebcamSessions


def prepare_sequence(frames, length):
    features = np.stack([frame["features"] for frame in frames])
    detected = np.stack([frame["flags"] for frame in frames])
    times = np.arange(len(frames))

    pose = features[:, :132].reshape(-1, 33, 4)
    left_shoulder, right_shoulder = pose[:, 11, :3], pose[:, 12, :3]
    center = (left_shoulder + right_shoulder) / 2
    scale = np.linalg.norm((left_shoulder - right_shoulder)[:, :2], axis=1)
    valid = detected[:, 2] & (scale > 1e-3)
    if np.any(valid):
        last_valid = np.maximum.accumulate(np.where(valid, times, -1))
        last_valid[last_valid < 0] = np.flatnonzero(valid)[0]
        center, scale = center[last_valid], scale[last_valid]
    else:
        center = np.tile([0.5, 0.5, 0.0], (len(frames), 1))
        scale = np.full(len(frames), 0.2)

    pose[:, :, :3] = (
        (pose[:, :, :3] - center[:, None, :])
        / scale[:, None, None]
        * detected[:, 2, None, None]
    )
    for offset, index in ((132, 0), (195, 1)):
        hands = features[:, offset:offset + 63].reshape(-1, 21, 3)
        hands[:] = (
            (hands - center[:, None, :])
            / scale[:, None, None]
            * detected[:, index, None, None]
        )
        present = np.flatnonzero(detected[:, index])
        if len(present):
            for column in features[:, offset:offset + 63].T:
                column[:] = np.interp(times, present, column[present])

    present = np.flatnonzero(detected[:, 0] | detected[:, 1])
    start, stop = (present[0], present[-1]) if len(present) >= 4 else (0, len(frames) - 1)
    samples = np.linspace(start, max(stop, start + 1), length)
    values = np.concatenate([features, detected], axis=1)
    return np.stack([np.interp(samples, times, column) for column in values.T], axis=1).astype(np.float32)


class VslRecognition:
    name = "CoReach T18 VSL Landmark Ensemble"

    def __init__(self, directory: Path, hand_task: Path, pose_task: Path):
        self.mapping_path = directory / "mapping.json"
        self.labels, self.mapping = landmarks.load_mapping(self.mapping_path)
        self.sequence_length = self.mapping["seq_len"]
        self.feature_dim = self.mapping["feature_dim"]
        self.hand_task_path = hand_task
        self.pose_task_path = pose_task
        # The T22 words threshold is a starting point. The T18 VSL model has no live calibration.
        self.min_confidence = float(getenv("VSL_WEBCAM_MIN_CONFIDENCE", "0.45"))
        if not np.isfinite(self.min_confidence) or not 0 <= self.min_confidence <= 1:
            raise ValueError("VSL_WEBCAM_MIN_CONFIDENCE must be between 0 and 1")
        self.sessions = WebcamSessions()
        self.models = []
        for file_name, expected_digest in self.mapping["ensemble"].items():
            model_path = directory / file_name
            if sha256(model_path.read_bytes()).hexdigest() != expected_digest:
                raise ValueError(f"Unexpected digest for {model_path.name}")
            model = landmarks.load_model(str(model_path), compile=False, safe_mode=True)
            if tuple(model.input_shape[1:]) != (self.sequence_length, self.feature_dim):
                raise ValueError(f"Unexpected input shape for {model_path.name}")
            if model.output_shape[-1] != len(self.labels):
                raise ValueError(f"Unexpected class count for {model_path.name}")
            self.models.append(model)
        self.model_path = directory / next(iter(self.mapping["ensemble"]))
        self.extractor = landmarks.HolisticLandmarkExtractor(hand_task, pose_task, vsl_features=True)

    @property
    def sequence(self):
        session = self.sessions.get("")
        return session.sequence if session else ()

    def metadata_summary(self):
        return {
            "num_classes": len(self.labels),
            "classes": self.labels,
            "seq_len": self.sequence_length,
            "feature_dim": self.feature_dim,
            "architecture": self.mapping["architecture"],
            "language": self.mapping["language"],
            "source": self.mapping["source"],
            "ensemble_members": list(self.mapping["ensemble"]),
            "reported_test": self.mapping["reported_test"],
            "live_extraction_mode": "image",
            "video_extraction_mode": "video",
            "webcam_stability": {
                "min_confidence": self.min_confidence,
                "window_size": WebcamSession.window_size,
                "required_votes": WebcamSession.required_votes,
                "cooldown_seconds": WebcamSession.cooldown_seconds,
            },
        }

    def reset(self, session_id=None):
        self.sessions.reset(session_id)

    def predict(self, image_bgr, session_id=""):
        session = self.sessions.prepare(
            session_id, self.sequence_length, self.min_confidence, monotonic()
        )
        extracted = self.extractor.process(image_bgr)
        frames = session.sequence
        frames.append(extracted)

        if not extracted["has_hand"]:
            prediction = self.result("no_hand", "No hand detected", extracted, len(frames))
        elif len(frames) < self.sequence_length:
            prediction = self.result("warming_up", "Collecting VSL frames", extracted, len(frames))
        else:
            prediction = self.predict_frames(frames)
        result = session.update(prediction, monotonic())
        if result["status"] == "no_hand":
            result["training_metadata"]["frames_ready"] = len(frames)
        return result

    def result(self, status, gesture, extracted, count, **prediction):
        result = landmarks.response(
            status,
            gesture,
            landmarks=extracted.get("landmarks"),
            handedness=extracted.get("handedness"),
            confidence_scores=extracted.get("hand_scores"),
            bbox=extracted.get("bbox"),
            model_name=self.name,
            frames_ready=count,
            frames_required=self.sequence_length,
            **prediction,
        )
        result["mode"] = "vsl"
        result["training_metadata"]["feature_dim"] = self.feature_dim
        return result

    def predict_frames(self, frames):
        last_hand = next((frame for frame in reversed(frames) if frame["has_hand"]), None)
        count = sum(frame["has_hand"] for frame in frames)
        if count == 0:
            return self.result("no_hand", "No hand detected", {}, 0)
        if count < 4:
            return self.result("warming_up", "Show the full sign, including your hands", last_hand, count)
        sequence = prepare_sequence(frames, self.sequence_length)[None, ...]
        scores = np.mean([model(sequence, training=False).numpy()[0] for model in self.models], axis=0)
        top = [
            {"class_id": int(index), "gesture": self.labels[index], "confidence": float(scores[index])}
            for index in np.argsort(scores)[-5:][::-1]
        ]
        return self.result("success", top[0]["gesture"], last_hand, min(len(frames), self.sequence_length),
                           class_id=top[0]["class_id"], confidence=top[0]["confidence"], top_predictions=top)

    def predict_video(self, path, sample_count):
        capture = landmarks.cv2.VideoCapture(path)
        if not capture.isOpened():
            capture.release()
            return self.result("error", "Unable to read this video. Try an H.264 MP4 or WebM file.", {}, 0)
        try:
            total_frames = int(capture.get(landmarks.cv2.CAP_PROP_FRAME_COUNT))
            fps = capture.get(landmarks.cv2.CAP_PROP_FPS)
            fps = fps if np.isfinite(fps) and 0 < fps <= 240 else 30
            indices = (
                np.linspace(0, total_frames - 1, sample_count).round().astype(int)
                if total_frames > sample_count else range(total_frames or sample_count)
            )
            frames = []
            with landmarks.HolisticLandmarkExtractor(
                self.hand_task_path, self.pose_task_path, vsl_features=True, video_mode=True
            ) as extractor:
                for index in indices:
                    if total_frames > sample_count:
                        capture.set(landmarks.cv2.CAP_PROP_POS_FRAMES, int(index))
                    ok, frame = capture.read()
                    if ok:
                        frames.append(extractor.process(frame, timestamp_ms=round(index * 1000 / fps)))
                    elif total_frames <= sample_count:
                        break
            if not frames:
                return self.result("error", "Unable to decode any video frames.", {}, 0)
            result = self.predict_frames(frames)
            result.update(
                frames_processed=len(frames),
                frames_with_hands=sum(frame["has_hand"] for frame in frames),
                video_total_frames=total_frames,
                sequence_resampled=result["status"] == "success",
            )
            return result
        finally:
            capture.release()
