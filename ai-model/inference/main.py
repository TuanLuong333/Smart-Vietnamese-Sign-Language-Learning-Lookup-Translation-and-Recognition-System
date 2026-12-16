"""
FastAPI wrapper for SmartSignLanguage landmark sequence models.

Each model expects rolling MediaPipe feature sequences with 225 features per
frame: left hand, right hand, and pose.
"""

from __future__ import annotations

import base64
import logging
import tempfile
from datetime import datetime
from pathlib import Path
from time import monotonic
from typing import Annotated, Any

import uvicorn
from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from inference import wlasl_landmark_pipeline as pipeline
from inference.vsl_pipeline import VslRecognition
from inference.webcam_stability import WebcamSessions

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


def ai_model_dir() -> Path:
    return Path(__file__).resolve().parents[1]


def model_dir() -> Path:
    return ai_model_dir() / "model"


def hand_landmarker_path() -> Path:
    return model_dir() / "hand_landmarker.task"


app = FastAPI(
    title="SmartSignLanguage Recognition API",
    description="ASL and VSL recognition using MediaPipe hands+pose landmarks and Keras",
    version="6.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

RecognitionModel = pipeline.WlaslLandmarkSequenceModel | VslRecognition
models: dict[str, RecognitionModel] = {}
asl_webcam_sessions = WebcamSessions()
ASL_WEBCAM_CONFIDENCE = {"words": 0.45, "alnum": 0.55, "numbers": 0.25}
IMAGE_TYPES = {"image/jpeg", "image/png", "image/webp"}
VIDEO_TYPES = {"video/mp4", "video/webm"}
MAX_IMAGE_BYTES = 15 * 1024 * 1024
MAX_VIDEO_BYTES = 100 * 1024 * 1024
MIN_STATIC_VIDEO_HAND_FRAMES = 1
MIN_SEQUENCE_VIDEO_HAND_FRAMES = 4


def normalize_mode(mode: str = "words") -> str:
    normalized_mode = mode.lower().strip()
    mode_aliases = {
        "number": "numbers",
        "digit": "numbers",
        "digits": "numbers",
    }
    return mode_aliases.get(normalized_mode, normalized_mode)


def get_model(mode: str = "words") -> RecognitionModel:
    normalized_mode = normalize_mode(mode)
    if normalized_mode not in models:
        raise HTTPException(
            status_code=404,
            detail=f"Recognition mode '{mode}' is not available",
        )
    return models[normalized_mode]


def model_summary(mode: str, loaded_model: RecognitionModel) -> dict[str, Any]:
    return {
        "mode": mode,
        "model": loaded_model.name,
        "model_path": str(loaded_model.model_path),
        "mapping_path": str(loaded_model.mapping_path),
        "hand_landmarker_path": str(loaded_model.hand_task_path),
        "pose_landmarker_path": str(loaded_model.pose_task_path),
        "num_gestures": len(loaded_model.labels),
        "gestures": loaded_model.labels,
        "sequence_length": loaded_model.sequence_length,
        "frames_ready": len(loaded_model.sequence),
        "training_metadata": loaded_model.metadata_summary(),
    }


@app.on_event("startup")
def startup_event() -> None:
    global models

    assets_dir = model_dir()
    loaded_models: dict[str, RecognitionModel] = {}

    loaded_models["words"] = pipeline.WlaslLandmarkSequenceModel(
        assets_dir / "model_landmarks.keras",
        assets_dir / "mapping.json",
        hand_landmarker_path(),
        assets_dir / "pose_landmarker.task",
        name="Words Landmark Keras",
    )

    alnum_model_path = assets_dir / "model_alnum.keras"
    alnum_mapping_path = assets_dir / "mapping_alnum.json"
    if alnum_model_path.exists() and alnum_mapping_path.exists():
        loaded_models["alnum"] = pipeline.WlaslLandmarkSequenceModel(
            alnum_model_path,
            alnum_mapping_path,
            hand_landmarker_path(),
            assets_dir / "pose_landmarker.task",
            name="Alphabet Landmark Keras",
            sequence_strategy="repeat_current",
            use_pose=False,
        )
    else:
        logger.warning(
            "Alphabet model unavailable. Expected %s and %s",
            alnum_model_path,
            alnum_mapping_path,
        )

    number_model_path = assets_dir / "model_number.keras"
    number_mapping_path = assets_dir / "mapping_number.json"
    if number_model_path.exists() and number_mapping_path.exists():
        loaded_models["numbers"] = pipeline.WlaslLandmarkSequenceModel(
            number_model_path,
            number_mapping_path,
            hand_landmarker_path(),
            assets_dir / "pose_landmarker.task",
            name="Number Landmark Keras",
            sequence_strategy="repeat_current",
            use_pose=False,
        )
    else:
        logger.warning(
            "Number model unavailable. Expected %s and %s",
            number_model_path,
            number_mapping_path,
        )

    try:
        loaded_models["vsl"] = VslRecognition(
            assets_dir / "vsl", hand_landmarker_path(),
            assets_dir / "vsl" / "pose_landmarker_full.task",
        )
    except Exception:
        logger.exception("VSL mode unavailable")

    models = loaded_models


@app.get("/health")
def health_check() -> dict[str, Any]:
    default_model = models.get("words")
    vsl_model = models.get("vsl")
    return {
        "status": "healthy" if models else "unhealthy",
        "backend": "wlasl-hands-pose-sequence",
        "model_loaded": bool(models),
        "available_modes": list(models.keys()),
        "vsl": {"available": vsl_model is not None, "labels": vsl_model.labels if vsl_model else []},
        "models": {
            mode: model_summary(mode, loaded_model)
            for mode, loaded_model in models.items()
        },
        "model": default_model.name if default_model else "none",
        "model_path": str(default_model.model_path) if default_model else "",
        "mapping_path": str(default_model.mapping_path) if default_model else "",
        "hand_landmarker_path": str(default_model.hand_task_path) if default_model else "",
        "pose_landmarker_path": str(default_model.pose_task_path) if default_model else "",
        "num_gestures": len(default_model.labels) if default_model else 0,
        "gestures": default_model.labels if default_model else [],
        "sequence_length": default_model.sequence_length if default_model else pipeline.SEQ_LEN,
        "frames_ready": len(default_model.sequence) if default_model else 0,
        "tensorflow_available": pipeline.TENSORFLOW_AVAILABLE,
        "mediapipe_available": pipeline.MEDIAPIPE_AVAILABLE,
        "mediapipe_backend": default_model.extractor.backend if default_model else "",
        "timestamp": str(datetime.now()),
    }


def validate_upload(file: UploadFile, supported_types: set[str], limit: int) -> None:
    if file.content_type not in supported_types:
        formats = ", ".join(sorted(supported_types))
        raise HTTPException(status_code=415, detail=f"Unsupported file type. Use {formats}.")
    if file.size is not None and file.size > limit:
        raise HTTPException(status_code=413, detail=f"File exceeds the {limit // (1024 * 1024)} MiB limit.")


def decode_image(contents: bytes):
    if len(contents) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="Image exceeds the 15 MiB limit.")
    try:
        return pipeline.image_bytes_to_bgr(contents)
    except (ValueError, OSError, pipeline.Image.DecompressionBombError) as exc:
        raise HTTPException(status_code=400, detail="Unable to read this image. Try a JPEG, PNG, or WebP file.") from exc


async def read_image_upload(file: UploadFile):
    validate_upload(file, IMAGE_TYPES, MAX_IMAGE_BYTES)
    return decode_image(await file.read(MAX_IMAGE_BYTES + 1))


@app.post("/api/predict")
async def predict(
    file: UploadFile = File(...), mode: str = "words", session_id: str = Query("", max_length=128),
) -> dict[str, Any]:
    mode = normalize_mode(mode)
    selected_model = get_model(mode)
    try:
        image_bgr = await read_image_upload(file)
        if isinstance(selected_model, VslRecognition):
            result = selected_model.predict(image_bgr, session_id)
        elif session_id:
            key = (mode, session_id)
            session = asl_webcam_sessions.prepare(
                key, selected_model.sequence_length, ASL_WEBCAM_CONFIDENCE[mode], monotonic()
            )
            try:
                prediction = selected_model.predict(image_bgr, feature_buffer=session.sequence)
            except Exception:
                asl_webcam_sessions.reset(key)
                raise
            result = session.update(prediction, monotonic())
            result["training_metadata"]["frames_ready"] = len(session.sequence)
        else:
            result = selected_model.predict(image_bgr)
        result["mode"] = mode.lower()
        return result
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Prediction error: %s", exc, exc_info=True)
        return pipeline.response("error", f"Prediction failed: {exc}")


@app.post("/api/predict-base64")
async def predict_base64(data: dict[str, Any]) -> dict[str, Any]:
    mode = normalize_mode(str(data.get("mode") or "words"))
    selected_model = get_model(mode)
    try:
        base64_str = data.get("image")
        if not isinstance(base64_str, str) or not base64_str:
            raise HTTPException(status_code=400, detail="No base64 image provided.")
        if "," in base64_str:
            base64_str = base64_str.split(",", 1)[1]

        if len(base64_str) > 4 * ((MAX_IMAGE_BYTES + 2) // 3):
            raise HTTPException(status_code=413, detail="Image exceeds the 15 MiB limit.")
        try:
            contents = base64.b64decode(base64_str, validate=True)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Unable to decode this base64 image.") from exc
        image_bgr = decode_image(contents)
        result = selected_model.predict(image_bgr)
        result["mode"] = mode.lower()
        return result
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Base64 prediction error: %s", exc, exc_info=True)
        return pipeline.response("error", f"Prediction failed: {exc}")


@app.post("/api/batch-predict")
async def batch_predict(files: list[UploadFile] = File(...), mode: str = "words") -> dict[str, Any]:
    mode = normalize_mode(mode)
    selected_model = get_model(mode)
    results = []
    for file in files:
        try:
            prediction = selected_model.predict(await read_image_upload(file))
            prediction["file"] = file.filename
            prediction["mode"] = mode.lower()
            results.append(prediction)
        except HTTPException as exc:
            results.append({"file": file.filename, "error": exc.detail, "status_code": exc.status_code})
        except Exception as exc:
            results.append({"file": file.filename, "error": str(exc)})

    return {"results": results}


def sample_video_frame_indices(total_frames: int, sample_count: int) -> list[int]:
    if total_frames <= 0:
        return []
    if total_frames <= sample_count:
        return list(range(total_frames))
    if sample_count <= 1:
        return [total_frames // 2]

    start = min(max(int(total_frames * 0.05), 0), total_frames - 1)
    end = max(start, min(int(total_frames * 0.95), total_frames - 1))
    if start == end:
        return [start]

    return [
        round(start + ((end - start) * index) / (sample_count - 1))
        for index in range(sample_count)
    ]


def should_scan_video_sequentially(total_frames: int, sample_count: int) -> bool:
    return total_frames <= 0 or total_frames <= sample_count


def video_frame_variants(frame_bgr: pipeline.np.ndarray) -> list[pipeline.np.ndarray]:
    variants = [frame_bgr]
    height, width = frame_bgr.shape[:2]

    if max(width, height) < 960:
        scale = 960 / max(width, height)
        variants.append(
            pipeline.cv2.resize(
                frame_bgr,
                (int(width * scale), int(height * scale)),
                interpolation=pipeline.cv2.INTER_CUBIC,
            )
        )

    variants.append(pipeline.cv2.flip(frame_bgr, 1))

    if height > width:
        variants.append(pipeline.cv2.rotate(frame_bgr, pipeline.cv2.ROTATE_90_CLOCKWISE))
        variants.append(
            pipeline.cv2.rotate(frame_bgr, pipeline.cv2.ROTATE_90_COUNTERCLOCKWISE)
        )

    return variants


def extract_video_frame(
    selected_model: pipeline.WlaslLandmarkSequenceModel,
    frame_bgr: pipeline.np.ndarray,
) -> dict[str, Any]:
    first_extracted: dict[str, Any] | None = None

    for variant in video_frame_variants(frame_bgr):
        extracted = selected_model.extractor.process(variant)
        if first_extracted is None:
            first_extracted = extracted
        if extracted["has_hand"]:
            features = extracted["features"].copy()
            if not selected_model.use_pose:
                features[126:225] = 0
            extracted["features"] = features
            return extracted

    return first_extracted or selected_model.extractor.process(frame_bgr)


def predict_video_features(
    selected_model: pipeline.WlaslLandmarkSequenceModel,
    feature_frames: list[pipeline.np.ndarray],
    last_extracted: dict[str, Any],
) -> dict[str, Any] | None:
    min_hand_frames = (
        MIN_STATIC_VIDEO_HAND_FRAMES
        if selected_model.sequence_strategy == "repeat_current"
        else MIN_SEQUENCE_VIDEO_HAND_FRAMES
    )
    if len(feature_frames) < min_hand_frames:
        return None

    target_count = selected_model.sequence_length
    source_sequence = pipeline.np.array(feature_frames, dtype=pipeline.np.float32)

    if selected_model.sequence_strategy == "repeat_current":
        normalized_frames = pipeline.normalize_sequence(source_sequence)
        repeated_sequences = pipeline.np.repeat(normalized_frames[:, None, :], target_count, axis=1)
        frame_probabilities = selected_model.model.predict(repeated_sequences, verbose=0)
        raw_prediction = pipeline.np.mean(frame_probabilities, axis=0)
    else:
        sample_positions = pipeline.np.linspace(0, len(source_sequence) - 1, target_count)
        sample_indices = pipeline.np.rint(sample_positions).astype(int)
        resampled_sequence = pipeline.normalize_sequence(source_sequence[sample_indices])
        raw_prediction = selected_model.model.predict(
            pipeline.np.array([resampled_sequence], dtype=pipeline.np.float32),
            verbose=0,
        )[0]

    prediction = pipeline.calibrate_probabilities(
        raw_prediction,
        selected_model.confidence_temperature,
    )
    class_id = int(pipeline.np.argmax(prediction))
    gesture = (
        selected_model.labels[class_id]
        if class_id < len(selected_model.labels)
        else f"Gesture_{class_id}"
    )

    top_indices = pipeline.np.argsort(prediction)[-5:][::-1]
    top_predictions = [
        {
            "class_id": int(index),
            "gesture": selected_model.labels[int(index)]
            if int(index) < len(selected_model.labels)
            else f"Gesture_{int(index)}",
            "confidence": float(prediction[int(index)]),
            "raw_confidence": float(raw_prediction[int(index)]),
        }
        for index in top_indices
    ]

    return pipeline.response(
        "success",
        gesture,
        confidence=float(prediction[class_id]),
        raw_confidence=float(raw_prediction[class_id]),
        class_id=class_id,
        landmarks=last_extracted.get("landmarks") or [],
        handedness=last_extracted.get("handedness") or [],
        confidence_scores=last_extracted.get("hand_scores") or [],
        top_predictions=top_predictions,
        bbox=last_extracted.get("bbox"),
        model_name=selected_model.name,
        frames_ready=target_count,
        frames_required=target_count,
        confidence_temperature=selected_model.confidence_temperature,
    )


@app.post("/api/predict-video")
async def predict_video(
    file: UploadFile = File(...),
    mode: str = "words",
    sample_count: Annotated[int, Query(ge=1, le=240)] = 240,
) -> dict[str, Any]:
    mode = normalize_mode(mode)
    selected_model = get_model(mode)
    if not isinstance(selected_model, VslRecognition):
        selected_model.reset()

    suffix = Path(file.filename or "upload.mp4").suffix or ".mp4"
    temp_path = ""
    capture = None
    validate_upload(file, VIDEO_TYPES, MAX_VIDEO_BYTES)

    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp_file:
            temp_path = temp_file.name
            total_bytes = 0
            while chunk := await file.read(1024 * 1024):
                total_bytes += len(chunk)
                if total_bytes > MAX_VIDEO_BYTES:
                    raise HTTPException(status_code=413, detail="Video exceeds the 100 MiB limit.")
                temp_file.write(chunk)

        if isinstance(selected_model, VslRecognition):
            result = selected_model.predict_video(temp_path, sample_count)
            if result["status"] == "error":
                raise HTTPException(status_code=400, detail=result["gesture"])
            return result

        capture = pipeline.cv2.VideoCapture(temp_path)
        if not capture.isOpened():
            raise HTTPException(status_code=400, detail="Unable to read this video. Try an H.264 MP4 or WebM file.")

        total_frames = int(capture.get(pipeline.cv2.CAP_PROP_FRAME_COUNT))
        use_sequential_read = should_scan_video_sequentially(total_frames, sample_count)
        frame_indices = (
            list(range(sample_count))
            if use_sequential_read and total_frames <= 0
            else sample_video_frame_indices(total_frames, sample_count)
        )

        last_extracted: dict[str, Any] | None = None
        feature_frames: list[pipeline.np.ndarray] = []
        frames_processed = 0

        if not frame_indices:
            frame_indices = list(range(sample_count))
            use_sequential_read = True

        for frame_index in frame_indices:
            if not use_sequential_read:
                capture.set(pipeline.cv2.CAP_PROP_POS_FRAMES, frame_index)
            ok, frame_bgr = capture.read()
            if not ok or frame_bgr is None:
                continue

            frames_processed += 1
            extracted = extract_video_frame(selected_model, frame_bgr)
            if not extracted["has_hand"]:
                continue

            last_extracted = extracted
            feature_frames.append(extracted["features"])

        frames_with_hands = len(feature_frames)
        if frames_processed == 0:
            raise HTTPException(status_code=400, detail="Unable to decode any video frames.")

        video_prediction = predict_video_features(
            selected_model,
            feature_frames,
            last_extracted or {},
        )
        if video_prediction:
            video_prediction["mode"] = mode.lower()
            video_prediction["frames_processed"] = frames_processed
            video_prediction["frames_with_hands"] = frames_with_hands
            video_prediction["video_total_frames"] = total_frames
            video_prediction["sequence_resampled"] = (
                selected_model.sequence_strategy != "repeat_current"
            )
            selected_model.reset()
            return video_prediction

        selected_model.reset()

        return pipeline.response(
            "warming_up" if frames_with_hands else "no_hand",
            (
                f"Detected {frames_with_hands}/{MIN_SEQUENCE_VIDEO_HAND_FRAMES} "
                "hand frames. Use a clearer video showing the full sign."
                if frames_with_hands
                else "No readable hand frames detected in this video."
            ),
            model_name=selected_model.name,
            frames_ready=frames_with_hands,
            frames_required=selected_model.sequence_length,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.error("Video prediction error: %s", exc, exc_info=True)
        return pipeline.response("error", f"Video prediction failed: {exc}")
    finally:
        if capture is not None:
            capture.release()
        if temp_path:
            try:
                Path(temp_path).unlink(missing_ok=True)
            except Exception:
                logger.warning("Could not delete temp video: %s", temp_path)


@app.post("/api/reset-sequence")
async def reset_sequence(mode: str = "words", session_id: str = Query("", max_length=128)) -> dict[str, Any]:
    mode = normalize_mode(mode)
    selected_model = get_model(mode)
    if isinstance(selected_model, VslRecognition):
        selected_model.reset(session_id)
    elif session_id:
        asl_webcam_sessions.reset((mode, session_id))
    else:
        selected_model.reset()
    return {"status": "success", "mode": mode.lower(), "frames_ready": 0}


@app.post("/api/reset-all-sequences")
async def reset_all_sequences() -> dict[str, Any]:
    asl_webcam_sessions.reset()
    for loaded_model in models.values():
        loaded_model.reset()
    return {"status": "success", "modes": list(models.keys()), "frames_ready": 0}


@app.get("/api/gestures")
def list_gestures(mode: str = "words") -> dict[str, Any]:
    mode = normalize_mode(mode)
    selected_model = get_model(mode)
    return {
        "mode": mode.lower(),
        "gestures": selected_model.labels,
        "count": len(selected_model.labels),
        "model": selected_model.name,
        "training_metadata": selected_model.metadata_summary(),
    }


@app.get("/api/info")
def get_info() -> dict[str, Any]:
    return {
        "name": "SmartSignLanguage Recognition API",
        "version": "6.0.0",
        "backend": "wlasl-hands-pose-sequence",
        "model_loaded": bool(models),
        "available_modes": list(models.keys()),
        "models": {
            mode: model_summary(mode, loaded_model)
            for mode, loaded_model in models.items()
        },
        "supported_formats": ["image/jpeg", "image/png"],
        "endpoints": [
            "/health",
            "/api/predict",
            "/api/predict-base64",
            "/api/batch-predict",
            "/api/predict-video",
            "/api/reset-sequence",
            "/api/reset-all-sequences",
            "/api/gestures",
            "/api/info",
        ],
    }


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)
