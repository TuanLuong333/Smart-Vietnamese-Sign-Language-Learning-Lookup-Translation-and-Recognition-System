import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { Link, useLocation } from "react-router-dom";
import Layout from "@/components/Layout";
import { PremiumPageHeader } from "@/components/PremiumPage";
import { useCamera } from "@/hooks/use-camera";
import { useHandDetection } from "@/hooks/use-hand-detection";
import { useAuthStore } from "@/hooks/use-auth";
import { useLearningStore, type RecognitionPracticeResult } from "@/hooks/use-learning-store";
import { vocabularyCards } from "@shared/vocabulary";
import { buildRecognitionSuggestion } from "@shared/sign-metadata";
import {
  clearCanvas,
  drawBoundingBoxes,
  drawHandLandmarks,
} from "@/lib/hand-visualization";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  AlertCircle,
  Camera,
  Image as ImageIcon,
  Play,
  RotateCcw,
  Square,
  TrendingUp,
  Zap,
} from "lucide-react";

interface RecognitionResult {
  timestamp: number;
  gesture: string;
  confidence: number;
  handedness: string;
  feedback?: "uncertain" | "cooldown";
}

interface Stats {
  totalRecognitions: number;
  averageConfidence: number;
  uniqueGestures: number;
  sessionDuration: number;
}

interface HandPoint {
  x: number;
  y: number;
  z: number;
}

interface InferencePrediction {
  status: string;
  gesture: string;
  confidence: number;
  raw_confidence?: number;
  confidence_temperature?: number;
  landmarks: HandPoint[][];
  handedness: string[];
  confidence_scores?: number[];
  bbox?: number[] | null;
  model?: string;
  practiceReceipt?: string;
  stability?: {
    window_size: number;
    matching_votes: number;
    should_record: boolean;
  };
  training_metadata?: {
    frames_ready?: number;
    frames_per_video?: number;
  };
}

interface HandDetectionOverlay {
  landmarks: HandPoint[][];
  handedness: string[];
  confidence: number[];
}

type RecognitionMode = "words" | "alnum" | "numbers" | "vsl";
type RecognitionSource = "camera" | "upload";
type UploadedMediaType = "image" | "video";
type LessonPracticeState = {
  mode?: "lesson-practice";
  lessonId?: string;
  cardId?: string;
  expectedWord?: string;
};

const API_BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:8000";
const PREDICTION_INTERVAL_MS = 120;
const MIN_ACCEPTED_CONFIDENCE = 0.45;
const ALNUM_MIN_ACCEPTED_CONFIDENCE = 0.55;
const NUMBER_MIN_ACCEPTED_CONFIDENCE = 0.25;
const LESSON_PRACTICE_CONFIDENCE = 0.75;
const PRACTICE_REQUIRED_CORRECT = 2;
const PRACTICE_MAX_ATTEMPTS = 3;
const STABILITY_WINDOW_SIZE = 5;
const STABILITY_MIN_VOTES = 2;
const DUPLICATE_RESULT_COOLDOWN_MS = 1200;
const LIVE_RESULT_TTL_MS = 2500;
const HAND_LOST_GRACE_MS = 3000;
const HAND_LOST_MISSES = 10;
const SERVER_SEQUENCE_RESET_COOLDOWN_MS = 1200;

const RECOGNITION_MODES: Array<{
  value: RecognitionMode;
  label: string;
}> = [
  {
    value: "words",
    label: "Words",
  },
  {
    value: "alnum",
    label: "Alphabet",
  },
  {
    value: "numbers",
    label: "Numbers",
  },
  {
    value: "vsl",
    label: "VSL Beta",
  },
];

function inferenceUrl(endpoint: string, mode: RecognitionMode, sessionId?: string) {
  const query = new URLSearchParams({ mode });
  if (sessionId) query.set("session_id", sessionId);
  return `${API_BASE_URL}/api/${endpoint}?${query}`;
}

async function resetSequence(mode: RecognitionMode, sessionId: string) {
  try {
    await fetch(inferenceUrl("reset-sequence", mode, sessionId), {
      method: "POST",
    });
  } catch (err) {
    console.warn("Could not reset inference sequence:", err);
  }
}

function videoToJpegBlob(video: HTMLVideoElement): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth || 640;
  canvas.height = video.videoHeight || 480;
  const context = canvas.getContext("2d");
  if (!context) return Promise.resolve(null);

  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => {
    canvas.toBlob(resolve, "image/jpeg", 0.82);
  });
}

async function readInference(response: Response): Promise<InferencePrediction> {
  const data = await response.json();
  if (!response.ok) {
    throw new Error(typeof data.detail === "string" ? data.detail : "The recognition service could not process this request.");
  }
  return data;
}

function normalizeGestureLabel(value: string) {
  return value.replace(/_/g, " ").replace(/\bthankyou\b/i, "thank you");
}

function comparableGestureLabel(value: string) {
  return normalizeGestureLabel(value).toLowerCase().trim();
}

function formatDetectedHands(
  handedness: string[],
  landmarkCount = handedness.length,
) {
  if (landmarkCount >= 2) {
    const uniqueHands = Array.from(new Set(handedness.filter(Boolean)));
    return uniqueHands.length > 0 ? uniqueHands.join(" + ") : "Two hands";
  }

  return handedness[0] || "Unknown";
}

function mirrorOverlayLandmarks(
  detection: HandDetectionOverlay,
): HandDetectionOverlay {
  return {
    ...detection,
    landmarks: detection.landmarks.map((hand) =>
      hand.map((point) => ({
        ...point,
        x: 1 - point.x,
      })),
    ),
  };
}

function mostVotedGesture(
  predictions: RecognitionResult[],
): RecognitionResult | null {
  const votes = new Map<string, { count: number; best: RecognitionResult }>();

  predictions.forEach((prediction) => {
    const current = votes.get(prediction.gesture);
    if (!current) {
      votes.set(prediction.gesture, { count: 1, best: prediction });
      return;
    }

    votes.set(prediction.gesture, {
      count: current.count + 1,
      best:
        prediction.confidence > current.best.confidence
          ? prediction
          : current.best,
    });
  });

  let winner: { count: number; best: RecognitionResult } | null = null;
  votes.forEach((entry) => {
    if (!winner || entry.count > winner.count) {
      winner = entry;
    }
  });

  return winner && winner.count >= STABILITY_MIN_VOTES ? winner.best : null;
}

function calculateStability(predictions: RecognitionResult[], gesture: string) {
  if (predictions.length === 0) return 0;
  const comparableGesture = comparableGestureLabel(gesture);
  const matching = predictions.filter(
    (prediction) =>
      comparableGestureLabel(prediction.gesture) === comparableGesture,
  ).length;
  return Math.round((matching / predictions.length) * 100) / 100;
}

export default function Recognition() {
  const location = useLocation();
  const practiceState = (location.state || {}) as LessonPracticeState;
  const isLessonPractice =
    practiceState.mode === "lesson-practice" &&
    Boolean(
      practiceState.lessonId &&
      practiceState.cardId &&
      practiceState.expectedWord,
    );
  const { user, token } = useAuthStore();
  const userId = user?.id || "guest";
  const learningStore = useLearningStore();
  const { videoRef, canvasRef, isActive, error, startCamera, stopCamera } =
    useCamera({
      width: 640,
      height: 480,
    });
  const animationFrameRef = useRef<number | null>(null);
  const currentFrameRef = useRef(0);
  const isProcessingRef = useRef(false);
  const runRef = useRef<AbortController | null>(null);
  const practiceSessionRef = useRef("");
  const practiceCountRef = useRef({ attempts: 0, correct: 0 });
  const startTimeRef = useRef<number>(Date.now());
  const latestDetectionRef = useRef<HandDetectionOverlay | null>(null);
  const lastHandSeenAtRef = useRef(0);
  const lastPredictionRequestedAtRef = useRef(0);
  const missedHandFramesRef = useRef(0);
  const predictionWindowRef = useRef<RecognitionResult[]>([]);
  const lastAcceptedRef = useRef<RecognitionResult | null>(null);
  const lastServerResetAtRef = useRef(0);
  const practiceFinishedRef = useRef(false);
  const practiceStartedAtRef = useRef(Date.now());
  const uploadedVideoUrlRef = useRef<string | null>(null);
  const uploadedFileRef = useRef<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [isRunning, setIsRunning] = useState(false);
  const [recognitionSource, setRecognitionSource] =
    useState<RecognitionSource>("camera");
  const [uploadedVideoName, setUploadedVideoName] = useState<string | null>(
    null,
  );
  const [uploadedVideoError, setUploadedVideoError] = useState<string | null>(
    null,
  );
  const [uploadedMediaType, setUploadedMediaType] =
    useState<UploadedMediaType | null>(null);
  const [results, setResults] = useState<RecognitionResult[]>([]);
  const [liveResult, setLiveResult] = useState<RecognitionResult | null>(null);
  const [stats, setStats] = useState<Stats>({
    totalRecognitions: 0,
    averageConfidence: 0,
    uniqueGestures: 0,
    sessionDuration: 0,
  });
  const [showBoundingBox, setShowBoundingBox] = useState(true);
  const [showLandmarks, setShowLandmarks] = useState(true);
  const [serverConnected, setServerConnected] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [recognitionMode, setRecognitionMode] =
    useState<RecognitionMode>("words");
  const [vslLabels, setVslLabels] = useState<string[] | null>(null);
  const [sessionId] = useState(() => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  });
  const resetServerSequence = useCallback(
    (mode: RecognitionMode) => resetSequence(mode, sessionId),
    [sessionId],
  );
  const vslAvailable = vslLabels !== null && !isLessonPractice;
  const canPredict = serverConnected && (recognitionMode !== "vsl" || vslAvailable);
  const { detectHands } = useHandDetection(
    isRunning && recognitionSource === "camera",
  );
  const [practiceFeedback, setPracticeFeedback] = useState<string | null>(null);
  const [pendingPractice, setPendingPractice] = useState<RecognitionPracticeResult | null>(null);
  const [savingPractice, setSavingPractice] = useState(false);
  const [practiceError, setPracticeError] = useState<string | null>(null);
  const cancelRun = () => {
    runRef.current?.abort();
    runRef.current = null;
    isProcessingRef.current = false;
    setIsRunning(false);
  };
  const clearPractice = () => {
    practiceFinishedRef.current = false;
    practiceStartedAtRef.current = Date.now();
    practiceCountRef.current = { attempts: 0, correct: 0 };
    setPendingPractice(null);
    setPracticeError(null);
    setPracticeFeedback(null);
    setPracticeAttempts([]);
  };

  const savePractice = async () => {
    if (!pendingPractice || savingPractice) return;
    setSavingPractice(true);
    setPracticeError(null);
    try {
      await learningStore.saveRecognitionPracticeResult(userId, pendingPractice);
      setPendingPractice(null);
      setPracticeFeedback("Practice result saved.");
    } catch {
      setPracticeError("Could not save this result. Try again.");
    } finally {
      setSavingPractice(false);
    }
  };
  const [practiceAttempts, setPracticeAttempts] = useState<
    Array<{
      predictedWord: string;
      isCorrect: boolean;
      confidence: number;
      stabilityScore: number;
      suggestion: string;
    }>
  >([]);

  useEffect(() => {
    const checkServer = async () => {
      try {
        const response = await fetch(`${API_BASE_URL}/health`);
        if (response.ok) {
          const health = await response.json().catch(() => null);
          const labels = health?.vsl?.labels;
          setVslLabels(
            health?.vsl?.available === true
              ? (Array.isArray(labels)
                  ? labels.filter((label): label is string => typeof label === "string")
                  : [])
              : null,
          );
          setServerConnected(true);
          setServerError(null);
          return;
        }

        setServerConnected(false);
        setVslLabels(null);
        setServerError("Inference server returned an unhealthy status");
        setLiveResult(null);
        latestDetectionRef.current = null;
        missedHandFramesRef.current = 0;
      } catch (err) {
        setServerConnected(false);
        setVslLabels(null);
        setServerError("Cannot connect to inference server");
        setLiveResult(null);
        latestDetectionRef.current = null;
        missedHandFramesRef.current = 0;
      }
    };

    checkServer();
    const interval = setInterval(checkServer, 5000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    return () => {
      runRef.current?.abort();
      if (uploadedVideoUrlRef.current) {
        URL.revokeObjectURL(uploadedVideoUrlRef.current);
      }
    };
  }, []);

  const predictFrame = useCallback(
    async (video: HTMLVideoElement, run: AbortController): Promise<InferencePrediction | null> => {
      if (!canPredict || isProcessingRef.current || run.signal.aborted) return null;
      isProcessingRef.current = true;
      try {
        const blob = await videoToJpegBlob(video);
        if (!blob || run.signal.aborted) return null;
        const form = new FormData();
        form.append("file", blob, "frame.jpg");
        const query = new URLSearchParams({ session_id: practiceSessionRef.current });
        const lessonFrame = token && isLessonPractice && practiceState.lessonId && practiceState.cardId;
        if (lessonFrame) {
          query.set("lessonId", practiceState.lessonId!);
          query.set("cardId", practiceState.cardId!);
        }
        const response = await fetch(
          lessonFrame ? `/api/learning/recognition-practice/predict?${query}` : inferenceUrl("predict", recognitionMode, sessionId),
          {
            method: "POST",
            body: form,
            signal: run.signal,
            headers: lessonFrame ? { Authorization: `Bearer ${token}` } : undefined,
          },
        );
        return await readInference(response);
      } catch (err) {
        if (!run.signal.aborted) console.error("Prediction error:", err);
        return null;
      } finally {
        if (runRef.current === run) isProcessingRef.current = false;
      }
    },
    [canPredict, recognitionMode, sessionId, token, isLessonPractice, practiceState.lessonId, practiceState.cardId],
  );

  const processFrame = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;

    if (!video || !canvas) {
      animationFrameRef.current = requestAnimationFrame(processFrame);
      return;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx || video.readyState < video.HAVE_CURRENT_DATA) {
      animationFrameRef.current = requestAnimationFrame(processFrame);
      return;
    }

    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;

    if (recognitionSource === "camera") {
      ctx.save();
      ctx.scale(-1, 1);
      ctx.drawImage(video, -canvas.width, 0, canvas.width, canvas.height);
      ctx.restore();
    } else {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    }

    const clientDetection = detectHands(video);
    if (clientDetection && clientDetection.landmarks.length > 0) {
      latestDetectionRef.current = clientDetection;
      lastHandSeenAtRef.current = Date.now();
      missedHandFramesRef.current = 0;
    }

    const detectionResults =
      clientDetection && clientDetection.landmarks.length > 0
        ? clientDetection
        : latestDetectionRef.current &&
            Date.now() - lastHandSeenAtRef.current < HAND_LOST_GRACE_MS
          ? latestDetectionRef.current
          : null;

    if (detectionResults && detectionResults.landmarks.length > 0) {
      const displayDetection =
        recognitionSource === "camera"
          ? mirrorOverlayLandmarks(detectionResults)
          : detectionResults;

      if (showBoundingBox) {
        drawBoundingBoxes(
          canvas,
          displayDetection.landmarks,
          displayDetection.handedness,
          {
            lineColor: "#00FF00",
            lineWidth: 2,
          },
        );
      }

      if (showLandmarks) {
        drawHandLandmarks(
          canvas,
          displayDetection.landmarks,
          displayDetection.handedness,
          {
            lineColor: "#00FF00",
            pointColor: "#FF0000",
            lineWidth: 2,
            pointRadius: 4,
          },
        );
      }
    }

    currentFrameRef.current += 1;

    const now = Date.now();
    const run = runRef.current;
    if (
      run && !run.signal.aborted && !isProcessingRef.current && serverConnected &&
      now - lastPredictionRequestedAtRef.current >= PREDICTION_INTERVAL_MS
    ) {
      lastPredictionRequestedAtRef.current = now;
      predictFrame(video, run).then((prediction) => {
        if (runRef.current !== run || run.signal.aborted) return;
        if (!prediction) {
          missedHandFramesRef.current += 1;

          if (
            missedHandFramesRef.current >= HAND_LOST_MISSES &&
            Date.now() - lastHandSeenAtRef.current >= HAND_LOST_GRACE_MS
          ) {
            latestDetectionRef.current = null;
            setLiveResult(null);
            predictionWindowRef.current = [];
            const now = Date.now();
            if (
              now - lastServerResetAtRef.current >=
              SERVER_SEQUENCE_RESET_COOLDOWN_MS
            ) {
              lastServerResetAtRef.current = now;
              resetServerSequence(recognitionMode);
            }
          }
          return;
        }

        if (
          prediction.status === "warming_up" &&
          prediction.landmarks.length > 0
        ) {
          missedHandFramesRef.current = 0;
          lastHandSeenAtRef.current = Date.now();
          latestDetectionRef.current = {
            landmarks: prediction.landmarks,
            handedness: prediction.handedness,
            confidence: prediction.confidence_scores ?? [],
          };

          const framesReady = prediction.training_metadata?.frames_ready ?? 0;
          const framesRequired =
            prediction.training_metadata?.frames_per_video ?? 20;

          setLiveResult({
            timestamp: Date.now(),
            gesture: `Collecting frames ${framesReady}/${framesRequired}`,
            confidence: 0,
            handedness: formatDetectedHands(
              prediction.handedness,
              prediction.landmarks.length,
            ),
          });
          return;
        }

        if (prediction.status === "uncertain") {
          missedHandFramesRef.current = 0;
          lastHandSeenAtRef.current = Date.now();
          latestDetectionRef.current = {
            landmarks: prediction.landmarks,
            handedness: prediction.handedness,
            confidence: prediction.confidence_scores ?? [],
          };
          setLiveResult({
            timestamp: Date.now(),
            gesture: "",
            confidence: 0,
            handedness: "",
            feedback: "uncertain",
          });
          return;
        }

        if (prediction.status !== "success") {
          missedHandFramesRef.current += 1;

          if (
            missedHandFramesRef.current >= HAND_LOST_MISSES &&
            Date.now() - lastHandSeenAtRef.current >= HAND_LOST_GRACE_MS
          ) {
            latestDetectionRef.current = null;
            setLiveResult(null);
            predictionWindowRef.current = [];
            const now = Date.now();
            if (
              now - lastServerResetAtRef.current >=
              SERVER_SEQUENCE_RESET_COOLDOWN_MS
            ) {
              lastServerResetAtRef.current = now;
              resetServerSequence(recognitionMode);
            }
          }
          return;
        }

        missedHandFramesRef.current = 0;
        lastHandSeenAtRef.current = Date.now();
        latestDetectionRef.current = {
          landmarks: prediction.landmarks,
          handedness: prediction.handedness,
          confidence: prediction.confidence_scores ?? [],
        };

        const newResult: RecognitionResult = {
          timestamp: Date.now(),
          gesture: normalizeGestureLabel(prediction.gesture),
          confidence: prediction.confidence,
          handedness: formatDetectedHands(
            prediction.handedness,
            prediction.landmarks.length,
          ),
        };

        setLiveResult(newResult);

        const minAcceptedConfidence =
          recognitionMode === "numbers"
            ? NUMBER_MIN_ACCEPTED_CONFIDENCE
            : recognitionMode === "alnum"
              ? ALNUM_MIN_ACCEPTED_CONFIDENCE
              : MIN_ACCEPTED_CONFIDENCE;

        if (
          isLessonPractice &&
          practiceState.lessonId &&
          practiceState.cardId &&
          practiceState.expectedWord &&
          !practiceFinishedRef.current && prediction.stability?.should_record !== false
        ) {
          const expected = comparableGestureLabel(practiceState.expectedWord);
          const predicted = comparableGestureLabel(newResult.gesture);
          const stabilityScore = prediction.stability
            ? prediction.stability.matching_votes / prediction.stability.window_size
            : calculateStability([...predictionWindowRef.current, newResult], newResult.gesture);
          const passedThreshold =
            prediction.confidence >= LESSON_PRACTICE_CONFIDENCE &&
            stabilityScore >= 0.6;
          const isCorrect = expected === predicted && passedThreshold;

          if (isCorrect || prediction.confidence >= minAcceptedConfidence) {
            const targetCard = vocabularyCards.find(
              (card) => card.id === practiceState.cardId,
            );
            let issue: "confused" | "low-confidence" | "unstable" | "correct" =
              "correct";
            if (expected !== predicted) {
              issue = "confused";
            } else if (prediction.confidence < LESSON_PRACTICE_CONFIDENCE) {
              issue = "low-confidence";
            } else if (stabilityScore < 0.6) {
              issue = "unstable";
            }
            const suggestion = buildRecognitionSuggestion(
              targetCard,
              issue,
              newResult.gesture,
            );

            setPracticeFeedback(suggestion);

            const counts = practiceCountRef.current;
            counts.attempts += 1;
            counts.correct += Number(isCorrect);
            setPracticeAttempts((previous) => [...previous, {
              predictedWord: newResult.gesture,
              isCorrect,
              confidence: prediction.confidence,
              stabilityScore,
              suggestion,
            }]);
            const practicePassed = isCorrect && counts.correct >= PRACTICE_REQUIRED_CORRECT;
            if (practicePassed || counts.attempts >= PRACTICE_MAX_ATTEMPTS) {
              practiceFinishedRef.current = true;
              setPendingPractice({
                attemptId: crypto.randomUUID(),
                practiceReceipt: prediction.practiceReceipt,
                lessonId: practiceState.lessonId,
                cardId: practiceState.cardId,
                expectedWord: practiceState.expectedWord,
                predictedWord: prediction.gesture,
                isCorrect: practicePassed,
                confidence: prediction.confidence,
                confusedWith: isCorrect ? undefined : newResult.gesture,
                suggestion,
                attemptCount: counts.attempts,
                durationMs: Date.now() - practiceStartedAtRef.current,
                stabilityScore,
                passedThreshold,
                createdAt: new Date().toISOString(),
              });
            }
          }
        }

        if (prediction.stability) {
          if (prediction.stability.should_record) {
            setResults((previous) => [newResult, ...previous].slice(0, 50));
          } else {
            setLiveResult({ ...newResult, feedback: "cooldown" });
          }
          return;
        }

        if (prediction.confidence < minAcceptedConfidence) {
          predictionWindowRef.current = [];
          return;
        }

        predictionWindowRef.current = [
          ...predictionWindowRef.current,
          newResult,
        ].slice(-STABILITY_WINDOW_SIZE);

        const stableResult = mostVotedGesture(predictionWindowRef.current);
        if (!stableResult) return;

        const lastAccepted = lastAcceptedRef.current;
        const isDuplicate =
          lastAccepted?.gesture === stableResult.gesture &&
          stableResult.timestamp - lastAccepted.timestamp <
            DUPLICATE_RESULT_COOLDOWN_MS;

        if (isDuplicate) return;

        lastAcceptedRef.current = stableResult;
        setResults((prev) => [stableResult, ...prev].slice(0, 50));
      });
    }

    animationFrameRef.current = requestAnimationFrame(processFrame);
  }, [
    canvasRef,
    detectHands,
    isLessonPractice,
    learningStore,
    predictFrame,
    practiceState.cardId,
    practiceState.expectedWord,
    practiceState.lessonId,
    recognitionMode,
    recognitionSource,
    resetServerSequence,
    serverConnected,
    showBoundingBox,
    showLandmarks,
    videoRef,
    userId,
  ]);

  useEffect(() => {
    if (!isRunning) return;
    if (recognitionSource === "upload") {
      return;
    }

    animationFrameRef.current = requestAnimationFrame(processFrame);

    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [isRunning, processFrame, recognitionSource]);

  useEffect(() => {
    if (!liveResult) return;

    const timeout = setTimeout(() => {
      setLiveResult((current) =>
        current && Date.now() - current.timestamp >= LIVE_RESULT_TTL_MS
          ? null
          : current,
      );
    }, LIVE_RESULT_TTL_MS);

    return () => clearTimeout(timeout);
  }, [liveResult]);

  useEffect(() => {
    const updateStats = () => {
      const uniqueGestures = new Set(results.map((r) => r.gesture)).size;
      const averageConfidence =
        results.length > 0
          ? results.reduce((sum, r) => sum + r.confidence, 0) / results.length
          : 0;

      setStats({
        totalRecognitions: results.length,
        averageConfidence,
        uniqueGestures,
        sessionDuration: Math.floor((Date.now() - startTimeRef.current) / 1000),
      });
    };

    updateStats();

    if (!isRunning) return;
    const interval = setInterval(updateStats, 1000);
    return () => clearInterval(interval);
  }, [isRunning, results]);

  const predictUpload = async (file: File, type: UploadedMediaType, run: AbortController) => {
    setLiveResult({
      timestamp: Date.now(),
      gesture: type === "video" ? "Processing uploaded video" : "Processing uploaded image",
      confidence: 0,
      handedness: "Unknown",
    });
    const timeout = window.setTimeout(() => {
      if (runRef.current !== run) return;
      run.abort();
      setUploadedVideoError("Recognition timed out. Try a shorter clip or a smaller file.");
      setLiveResult(null);
    }, 90000);
    try {
      const form = new FormData();
      form.append("file", file, file.name);
      const endpoint = type === "video" ? "predict-video" : "predict";
      const response = await fetch(inferenceUrl(endpoint, recognitionMode), {
        method: "POST", body: form, signal: run.signal,
      });
      const prediction = await readInference(response);
      if (runRef.current !== run || run.signal.aborted) return;
      if (prediction.landmarks.length) {
        latestDetectionRef.current = {
          landmarks: prediction.landmarks,
          handedness: prediction.handedness,
          confidence: prediction.confidence_scores ?? [],
        };
      }
      if (prediction.status !== "success") {
        setUploadedVideoError(prediction.gesture || "No hand was detected. Try another file.");
        setLiveResult(null);
        return;
      }
      const result: RecognitionResult = {
        timestamp: Date.now(),
        gesture: normalizeGestureLabel(prediction.gesture),
        confidence: prediction.confidence,
        handedness: formatDetectedHands(prediction.handedness, prediction.landmarks.length),
      };
      setLiveResult(result);
      const threshold = recognitionMode === "numbers" ? NUMBER_MIN_ACCEPTED_CONFIDENCE
        : recognitionMode === "alnum" ? ALNUM_MIN_ACCEPTED_CONFIDENCE : MIN_ACCEPTED_CONFIDENCE;
      if (result.confidence >= threshold) setResults((previous) => [result, ...previous].slice(0, 50));
    } catch (error) {
      if (!run.signal.aborted && runRef.current === run) {
        setUploadedVideoError(error instanceof Error ? error.message : "Unable to process this file.");
        setLiveResult(null);
      }
    } finally {
      window.clearTimeout(timeout);
      if (runRef.current === run) {
        runRef.current = null;
        setIsRunning(false);
      }
    }
  };

  const handleMediaUpload = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const isImage = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
    const isVideo = ["video/mp4", "video/webm"].includes(file.type);

    if (!isImage && !isVideo) {
      setUploadedVideoError("Choose a JPEG, PNG, WebP, MP4, or WebM file.");
      event.target.value = "";
      return;
    }
    if (isImage && recognitionMode === "vsl") {
      setUploadedVideoError("VSL Beta needs a video showing the complete sign.");
      event.target.value = "";
      return;
    }

    const limit = isImage ? 15 : 100;
    if (file.size > limit * 1024 * 1024) {
      setUploadedVideoError(`${isImage ? "Images" : "Videos"} must be ${limit} MiB or smaller.`);
      event.target.value = "";
      return;
    }
    cancelRun();
    if (uploadedVideoUrlRef.current) {
      URL.revokeObjectURL(uploadedVideoUrlRef.current);
    }

    const nextUrl = URL.createObjectURL(file);
    uploadedVideoUrlRef.current = nextUrl;
    uploadedFileRef.current = file;
    setUploadedVideoName(file.name);
    setUploadedMediaType(isImage ? "image" : "video");
    setUploadedVideoError(null);
    setRecognitionSource("upload");
    const nextMode =
      isImage && recognitionMode === "words" ? "alnum" : recognitionMode;
    if (isImage && recognitionMode === "words") {
      setRecognitionMode("alnum");
    }
    setIsRunning(false);
    stopCamera();
    resetServerSequence(nextMode);

    const video = videoRef.current;
    if (video) {
      video.pause();
      video.srcObject = null;
      video.removeAttribute("src");
      video.load();
    }

    if (isImage) {
      const image = new Image();
      image.onload = () => {
        if (uploadedVideoUrlRef.current !== nextUrl) return;
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;

        canvas.width = image.naturalWidth || 640;
        canvas.height = image.naturalHeight || 480;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      };
      image.onerror = () => {
        if (uploadedVideoUrlRef.current !== nextUrl) return;
        uploadedFileRef.current = null;
        setUploadedVideoError("Unable to load this image. Try another file.");
        URL.revokeObjectURL(nextUrl);
        if (uploadedVideoUrlRef.current === nextUrl) {
          uploadedVideoUrlRef.current = null;
        }
        setUploadedVideoName(null);
      };
      image.src = nextUrl;
    } else if (video) {
      video.src = nextUrl;
      video.load();
    }

    latestDetectionRef.current = null;
    setLiveResult(null);
    predictionWindowRef.current = [];
    currentFrameRef.current = 0;
    if (canvasRef.current) {
      clearCanvas(canvasRef.current);
    }
  };

  const handleSourceChange = (source: RecognitionSource) => {
    if (source === recognitionSource) return;

    cancelRun();
    resetServerSequence(recognitionMode);
    latestDetectionRef.current = null;
    setLiveResult(null);
    predictionWindowRef.current = [];
    currentFrameRef.current = 0;

    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
    }

    const video = videoRef.current;
    if (source === "camera") {
      stopCamera();
      if (video) {
        video.pause();
        video.removeAttribute("src");
        video.load();
      }
    } else {
      stopCamera();
      if (video && uploadedVideoUrlRef.current) {
        video.pause();
        video.srcObject = null;
        video.removeAttribute("src");
        video.load();
      }

      if (
        uploadedMediaType === "image" &&
        (recognitionMode === "words" || recognitionMode === "vsl")
      ) {
        setRecognitionMode("alnum");
        resetServerSequence("alnum");
      }
    }

    setRecognitionSource(source);
  };

  const handleStart = async () => {
    if (!canPredict || runRef.current) return;
    const file = uploadedFileRef.current;
    if (recognitionSource === "upload" && (!file || !uploadedMediaType)) {
      setUploadedVideoError("Please choose an image or video file first.");
      return;
    }
    const run = new AbortController();
    runRef.current = run;
    practiceSessionRef.current = crypto.randomUUID();
    setUploadedVideoError(null);
    setIsRunning(true);
    startTimeRef.current = Date.now();
    practiceStartedAtRef.current = Date.now();
    if (recognitionSource === "upload" && file && uploadedMediaType) {
      void predictUpload(file, uploadedMediaType, run);
      return;
    }
    await resetServerSequence(recognitionMode);
    if (run.signal.aborted) return;
    if (!isActive && !(await startCamera())) {
      if (runRef.current === run) cancelRun();
    }
  };

  const handleStop = () => {
    cancelRun();
    resetServerSequence(recognitionMode);
    if (recognitionSource === "camera") {
      stopCamera();
    } else {
      if (videoRef.current) {
        videoRef.current.pause();
      }
    }
    latestDetectionRef.current = null;
    lastHandSeenAtRef.current = 0;
    lastPredictionRequestedAtRef.current = 0;
    missedHandFramesRef.current = 0;
    setLiveResult(null);
    predictionWindowRef.current = [];
    lastAcceptedRef.current = null;
    lastServerResetAtRef.current = Date.now();
    clearPractice();
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
    }
    if (canvasRef.current) {
      clearCanvas(canvasRef.current);
    }
  };

  const handleReset = () => {
    cancelRun();
    stopCamera();
    resetServerSequence(recognitionMode);
    setResults([]);
    latestDetectionRef.current = null;
    lastHandSeenAtRef.current = 0;
    lastPredictionRequestedAtRef.current = 0;
    missedHandFramesRef.current = 0;
    setLiveResult(null);
    predictionWindowRef.current = [];
    lastAcceptedRef.current = null;
    lastServerResetAtRef.current = Date.now();
    clearPractice();
    currentFrameRef.current = 0;
    if (recognitionSource === "upload" && videoRef.current) {
      videoRef.current.pause();
      videoRef.current.currentTime = 0;
    }
    setStats({
      totalRecognitions: 0,
      averageConfidence: 0,
      uniqueGestures: 0,
      sessionDuration: 0,
    });
  };

  const handleModeChange = (mode: RecognitionMode) => {
    if (mode === recognitionMode) return;
    if (
      recognitionSource === "upload" &&
      uploadedMediaType === "image" &&
      (mode === "words" || mode === "vsl")
    ) {
      setUploadedVideoError(
        "Image upload supports Alphabet and Numbers modes only.",
      );
      return;
    }
    cancelRun();
    stopCamera();
    setUploadedVideoError(null);
    setRecognitionMode(mode);
    resetServerSequence(mode);
    setResults([]);
    latestDetectionRef.current = null;
    lastHandSeenAtRef.current = 0;
    lastPredictionRequestedAtRef.current = 0;
    missedHandFramesRef.current = 0;
    setLiveResult(null);
    predictionWindowRef.current = [];
    lastAcceptedRef.current = null;
    lastServerResetAtRef.current = Date.now();
    clearPractice();
    currentFrameRef.current = 0;
  };

  const latestResult =
    liveResult && Date.now() - liveResult.timestamp < LIVE_RESULT_TTL_MS
      ? liveResult
      : null;

  return (
    <Layout>
      <div className="ssl-app-page px-4 py-5 md:py-7">
        <div className="ssl-page-shell">
          <PremiumPageHeader
            eyebrow="Live gesture intelligence"
            title="Realtime Sign Recognition"
            description="Use your camera or upload an image or video to receive landmark-powered sign recognition feedback."
            icon={<Camera className="h-6 w-6" />}
            aside={
              <div className="grid grid-cols-3 gap-2 text-center md:min-w-[360px]">
                <div className="rounded-xl border border-white/70 bg-white/55 px-3 py-2 backdrop-blur dark:border-white/10 dark:bg-white/5">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Recognitions
                  </p>
                  <p className="text-lg font-bold text-slate-950 dark:text-white">
                    {stats.totalRecognitions}
                  </p>
                </div>
                <div className="rounded-xl border border-white/70 bg-white/55 px-3 py-2 backdrop-blur dark:border-white/10 dark:bg-white/5">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Avg confidence
                  </p>
                  <p className="text-lg font-bold text-slate-950 dark:text-white">
                    {(stats.averageConfidence * 100).toFixed(0)}%
                  </p>
                </div>
                <div className="rounded-xl border border-white/70 bg-white/55 px-3 py-2 backdrop-blur dark:border-white/10 dark:bg-white/5">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Mode
                  </p>
                  <p className="truncate text-lg font-bold text-slate-950 dark:text-white">
                    {
                      RECOGNITION_MODES.find(
                        (mode) => mode.value === recognitionMode,
                      )?.label
                    }
                  </p>
                </div>
              </div>
            }
          />

          <div className="mt-5">
            {isLessonPractice && practiceState.expectedWord && (
              <Card className="mb-6 p-5 border-primary/30 bg-primary/5">
                <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
                  <div>
                    <Badge variant="outline" className="mb-2">
                      Practice Lesson Sign
                    </Badge>
                    <h2 className="text-2xl font-bold">
                      Target sign: {practiceState.expectedWord}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      Confirm the target twice, then choose Save Result to add the round to your history.
                    </p>
                    {practiceFeedback && (
                      <p className="mt-3 text-sm font-medium">
                        {practiceFeedback}
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2 text-xs">
                      <Badge variant="secondary">
                        Attempts: {practiceAttempts.length}/
                        {PRACTICE_MAX_ATTEMPTS}
                      </Badge>
                      <Badge variant="secondary">
                        Correct:{" "}
                        {
                          practiceAttempts.filter(
                            (attempt) => attempt.isCorrect,
                          ).length
                        }
                        /{PRACTICE_REQUIRED_CORRECT}
                      </Badge>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="outline" asChild>
                      <Link to="/learn">Watch Demo Again</Link>
                    </Button>
                    <Button onClick={savePractice} disabled={!pendingPractice || savingPractice}>
                      {savingPractice ? "Saving..." : "Save Result"}
                    </Button>
                    {practiceError && <p role="alert" className="text-sm text-destructive">{practiceError}</p>}
                    <Button variant="outline" onClick={handleReset} disabled={savingPractice}>
                      Retry
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        if (practiceState.lessonId) {
                          learningStore.recordLessonRecognition(
                            practiceState.lessonId,
                            userId,
                            false,
                          );
                          setPracticeFeedback(
                            "Marked for review. This sign will stay in your practice queue.",
                          );
                        }
                      }}
                    >
                      Mark for Review
                    </Button>
                  </div>
                </div>
              </Card>
            )}

            <div className="grid gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(340px,1fr)]">
              <section className="space-y-4">
                <div>
                  <h2 className="mb-2 text-xl font-semibold">
                    Recognition Workspace
                  </h2>
                  <Card className="overflow-hidden bg-black shadow-sm">
                    <div className="relative bg-black">
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        controls={
                          recognitionSource === "upload" &&
                          uploadedMediaType === "video"
                        }
                        className={
                          recognitionSource === "upload" &&
                          uploadedMediaType === "video"
                            ? "w-full h-auto max-h-[430px]"
                            : "hidden"
                        }
                      />
                      <canvas
                        ref={canvasRef}
                        className={
                          recognitionSource === "upload" &&
                          uploadedMediaType === "video"
                            ? "hidden"
                            : "w-full h-auto max-h-[430px]"
                        }
                        style={{ aspectRatio: "640/480" }}
                      />

                      <div className="absolute top-4 left-4">
                        <Badge
                          variant={
                            isRunning
                              ? "default"
                              : isActive || uploadedVideoName
                                ? "outline"
                                : "secondary"
                          }
                          className={
                            isRunning
                              ? "bg-green-500 text-white"
                              : isActive || uploadedVideoName
                                ? "bg-yellow-500 text-white"
                                : ""
                          }
                        >
                          <Zap className="h-3 w-3 mr-1" />
                          {isRunning
                            ? "Recognizing"
                            : isActive || uploadedVideoName
                              ? "Ready"
                              : "Standby"}
                        </Badge>
                      </div>
                    </div>
                  </Card>
                </div>

                {error && (
                  <Card className="border-red-200 bg-red-50">
                    <div className="flex items-start gap-3 p-4">
                      <AlertCircle className="h-5 w-5 text-red-600 mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="font-semibold text-red-900 text-sm">
                          Camera Error
                        </p>
                        <p className="text-red-800 text-sm">{error}</p>
                      </div>
                    </div>
                  </Card>
                )}

                {!serverConnected && serverError && (
                  <Card className="border-yellow-200 bg-yellow-50">
                    <div className="flex items-start gap-3 p-4">
                      <AlertCircle className="h-5 w-5 text-yellow-600 mt-0.5 flex-shrink-0" />
                      <div>
                        <p className="font-semibold text-yellow-900 text-sm">
                          Recognition Unavailable
                        </p>
                        <p className="text-yellow-800 text-sm">
                          Recognition is not ready yet. Please try again in a
                          moment.
                        </p>
                      </div>
                    </div>
                  </Card>
                )}
              </section>

              <aside className="space-y-3 lg:sticky lg:top-20 lg:self-start">
                <Card className="overflow-hidden shadow-sm">
                  <div className="space-y-2.5 p-3">
                    <div className="flex items-start gap-3">
                      <div className="rounded-lg bg-primary/10 p-2.5 text-primary">
                        <Camera className="h-5 w-5" />
                      </div>
                      <div>
                        <h2 className="text-lg font-semibold">
                          Recognition Controls
                        </h2>
                        <p className="text-xs text-muted-foreground">
                          Choose a source and model before starting.
                        </p>
                      </div>
                    </div>

                    <div data-tour="recognition-source">
                      <p className="mb-1.5 text-sm font-medium">
                        Choose input source
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant={
                            recognitionSource === "camera"
                              ? "default"
                              : "outline"
                          }
                          onClick={() => handleSourceChange("camera")}
                          className="h-9 gap-2"
                        >
                          <Camera className="h-4 w-4" />
                          Camera
                        </Button>
                        <Button
                          type="button"
                          variant={
                            recognitionSource === "upload"
                              ? "default"
                              : "outline"
                          }
                          onClick={() => {
                            if (recognitionSource !== "upload") {
                              handleSourceChange("upload");
                            }
                            fileInputRef.current?.click();
                          }}
                          className="h-9 gap-2"
                        >
                          <ImageIcon className="h-4 w-4" />
                          Upload file
                        </Button>
                      </div>
                    </div>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept={recognitionMode === "vsl" ? "video/mp4,video/webm" : "image/jpeg,image/png,image/webp,video/mp4,video/webm"}
                      className="hidden"
                      onChange={handleMediaUpload}
                    />

                    {recognitionSource === "upload" && (
                      <div className="rounded-md border border-dashed p-4">
                        <div className="min-w-0">
                          <p className="text-sm font-medium">
                            {uploadedVideoName || "No file selected"}
                          </p>
                          <p className="text-sm text-muted-foreground">
                            {recognitionMode === "vsl"
                              ? "Upload a short video showing one complete sign."
                              : "Choose a video for any mode, or a JPG/PNG image for Alphabet and Numbers."}
                          </p>
                          {uploadedVideoError && (
                            <p className="mt-1 text-sm text-red-600">
                              {uploadedVideoError}
                            </p>
                          )}
                        </div>
                      </div>
                    )}

                    <div data-tour="recognition-mode">
                      <p className="mb-1.5 text-sm font-medium">
                        Recognition mode
                      </p>
                      <div className={`grid gap-2 ${vslAvailable ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3"}`}>
                        {RECOGNITION_MODES.filter(
                          ({ value }) => value !== "vsl" || vslAvailable,
                        ).map((mode) => {
                          const isSelected = recognitionMode === mode.value;
                          const isUploadWordsDisabled =
                            recognitionSource === "upload" &&
                            uploadedMediaType === "image" &&
                            (mode.value === "words" || mode.value === "vsl");
                          return (
                            <Button
                              key={mode.value}
                              type="button"
                              variant={isSelected ? "default" : "outline"}
                              aria-pressed={isSelected}
                              disabled={
                                isUploadWordsDisabled ||
                                (isRunning &&
                                  (recognitionMode === "vsl" || mode.value === "vsl"))
                              }
                              onClick={() => handleModeChange(mode.value)}
                              className="h-9"
                            >
                              {mode.label}
                            </Button>
                          );
                        })}
                      </div>
                      {recognitionMode === "vsl" && (
                        <div className="mt-3 space-y-2 text-sm text-muted-foreground">
                          {vslAvailable ? (
                            <>
                              <p>
                                Vietnamese Sign Language beta. Use a webcam or
                                video and show one sign at a time, keeping both
                                hands in view. Predictions may be inaccurate,
                                especially with unfamiliar signers or camera setups.
                              </p>
                              {vslLabels && vslLabels.length > 0 && (
                                <details>
                                  <summary className="cursor-pointer font-medium">
                                    Model vocabulary ({vslLabels.length} signs)
                                  </summary>
                                  <p className="mt-2 max-h-32 overflow-y-auto">
                                    {vslLabels.join(", ")}
                                  </p>
                                </details>
                              )}
                            </>
                          ) : (
                            <p role="status">VSL Beta is unavailable.</p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 border-t p-3">
                    {!isRunning ? (
                      <Button
                        onClick={handleStart}
                        data-tour="recognition-start"
                        disabled={
                          !canPredict ||
                          (recognitionSource === "upload" && !uploadedVideoName)
                        }
                        className="gap-2"
                        size="default"
                      >
                        <Play className="h-4 w-4" />
                        Start Recognition
                      </Button>
                    ) : (
                      <Button
                        onClick={handleStop}
                        variant="destructive"
                        className="gap-2"
                        size="default"
                      >
                        <Square className="h-4 w-4" />
                        Stop Recognition
                      </Button>
                    )}

                    <Button
                      onClick={handleReset}
                      variant="outline"
                      className="gap-2"
                      size="default"
                    >
                      <RotateCcw className="h-4 w-4" />
                      Reset Session
                    </Button>
                  </div>
                </Card>

                <Card className="p-4 shadow-sm">
                  <div className="mb-3 flex items-start gap-3">
                    <div className="rounded-lg bg-primary/10 p-2.5 text-primary">
                      <Zap className="h-5 w-5" />
                    </div>
                    <div>
                      <h2 className="text-lg font-semibold">Latest Result</h2>
                      <p className="text-xs text-muted-foreground">
                        Most recent prediction from the active session.
                      </p>
                    </div>
                  </div>

                  {latestResult?.feedback === "uncertain" ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      Not confident yet. Show one complete sign, keeping your
                      hands in frame.
                    </p>
                  ) : latestResult ? (
                    <div className="space-y-4">
                      <div>
                        <p className="text-sm text-muted-foreground">Gesture</p>
                        <p className="text-4xl font-bold tracking-tight">
                          {latestResult.gesture}
                        </p>
                        {latestResult.feedback === "cooldown" && (
                          <p role="status" className="mt-1 text-sm text-muted-foreground">
                            Sign recognized. Waiting before adding another repeat.
                          </p>
                        )}
                      </div>
                      <div>
                        <div className="mb-2 flex justify-between text-sm">
                          <span className="text-muted-foreground">
                            Confidence
                          </span>
                          <span className="font-semibold">
                            {(latestResult.confidence * 100).toFixed(1)}%
                          </span>
                        </div>
                        <div className="h-2 w-full rounded-full bg-muted">
                          <div
                            className="h-2 rounded-full bg-primary transition-all"
                            style={{
                              width: `${latestResult.confidence * 100}%`,
                            }}
                          />
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-muted-foreground">Hands</span>
                        <Badge variant="outline">
                          {latestResult.handedness}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {new Date(latestResult.timestamp).toLocaleTimeString()}
                      </p>
                    </div>
                  ) : (
                    <div className="py-5 text-center text-muted-foreground">
                      <Camera className="mx-auto mb-2 h-8 w-8 opacity-50" />
                      <p>
                        No result yet. Start recognition and show your hand.
                      </p>
                    </div>
                  )}
                </Card>
              </aside>
            </div>

            <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(320px,1fr)]">
              <Card className="p-5 shadow-sm">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <h2 className="text-xl font-semibold">Recognition History</h2>
                  {results.length > 0 && (
                    <Badge variant="secondary">{results.length} results</Badge>
                  )}
                </div>
                {results.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Recognition results will appear here during the session.
                  </p>
                ) : (
                  <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                    {results.map((result, index) => (
                      <div
                        key={`${result.timestamp}-${index}`}
                        className="flex items-center justify-between rounded-lg bg-muted p-3 transition-colors hover:bg-muted/80"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate font-semibold">
                            {result.gesture}
                          </p>
                          <p className="text-sm text-muted-foreground">
                            {result.handedness}
                          </p>
                        </div>
                        <div className="text-right">
                          <Badge variant="outline">
                            {(result.confidence * 100).toFixed(1)}%
                          </Badge>
                          <p className="mt-1 text-xs text-muted-foreground">
                            {new Date(result.timestamp).toLocaleTimeString()}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card className="p-5 shadow-sm">
                <div className="mb-4 flex items-start gap-3">
                  <div className="rounded-xl bg-primary/10 p-3 text-primary">
                    <TrendingUp className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-xl font-semibold">Session Stats</h2>
                    <p className="text-sm text-muted-foreground">
                      Results update automatically while recognition is running.
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <p className="text-sm text-muted-foreground">
                      Total Recognitions
                    </p>
                    <p className="text-3xl font-bold">
                      {stats.totalRecognitions}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">
                      Average Confidence
                    </p>
                    <p className="text-3xl font-bold">
                      {(stats.averageConfidence * 100).toFixed(1)}%
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">
                      Unique Gestures
                    </p>
                    <p className="text-3xl font-bold">{stats.uniqueGestures}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">
                      Session Duration
                    </p>
                    <p className="text-3xl font-bold">
                      {Math.floor(stats.sessionDuration / 60)}m{" "}
                      {stats.sessionDuration % 60}s
                    </p>
                  </div>
                </div>
              </Card>
            </div>

            <Card className="mt-6 p-5 shadow-sm">
              <h2 className="mb-4 text-xl font-semibold">Advanced Options</h2>
              <div className="space-y-3">
                <label className="flex cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    checked={showBoundingBox}
                    onChange={(e) => setShowBoundingBox(e.target.checked)}
                    className="h-4 w-4 rounded"
                  />
                  <span className="text-sm font-medium">
                    Show Bounding Boxes
                  </span>
                </label>
                <label className="flex cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    checked={showLandmarks}
                    onChange={(e) => setShowLandmarks(e.target.checked)}
                    className="h-4 w-4 rounded"
                  />
                  <span className="text-sm font-medium">Show Landmarks</span>
                </label>
              </div>
            </Card>
          </div>
        </div>
      </div>
    </Layout>
  );
}
