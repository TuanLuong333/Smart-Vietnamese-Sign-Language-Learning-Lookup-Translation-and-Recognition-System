import { useCallback, useEffect, useRef, useState } from "react";

export interface CameraOptions {
  width?: number;
  height?: number;
  facingMode?: "user" | "environment";
}

interface CameraHook {
  videoRef: React.RefObject<HTMLVideoElement>;
  canvasRef: React.RefObject<HTMLCanvasElement>;
  isActive: boolean;
  hasPermission: boolean;
  error: string | null;
  startCamera: () => Promise<boolean>;
  stopCamera: () => void;
  takeScreenshot: () => string | null;
}

function cameraErrorMessage(error: unknown) {
  if (error instanceof DOMException) {
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Camera access was blocked. Allow camera access in your browser settings and try again.";
      case "NotFoundError":
      case "OverconstrainedError":
        return "No suitable camera was found. Connect a webcam and try again.";
      case "NotReadableError":
        return "The camera could not be opened. Close other apps using it and try again.";
    }
  }
  return "The camera could not start. Check your webcam and try again.";
}

export function useCamera(options: CameraOptions = {}): CameraHook {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [isActive, setIsActive] = useState(false);
  const [hasPermission, setHasPermission] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cameraAttemptRef = useRef(0);

  const { width = 640, height = 480, facingMode = "user" } = options;

  const releaseCamera = useCallback(() => {
    cameraAttemptRef.current += 1;
    const stream = streamRef.current;
    streamRef.current = null;
    stream?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    const video = videoRef.current;
    if (video && video.srcObject === stream) video.srcObject = null;
  }, []);

  const stopCamera = () => {
    releaseCamera();
    setIsActive(false);
    setError(null);
  };

  const startCamera = async (): Promise<boolean> => {
    if (isActive) return true;
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(
        "Camera access requires HTTPS or localhost and a supported browser.",
      );
      return false;
    }
    const attempt = ++cameraAttemptRef.current;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: width },
          height: { ideal: height },
          facingMode,
        },
        audio: false,
      });
      const video = videoRef.current;
      if (attempt !== cameraAttemptRef.current || !video) {
        stream.getTracks().forEach((track) => track.stop());
        return false;
      }
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState === "ended") {
        throw new DOMException("No live camera track", "NotFoundError");
      }
      track.onended = () => {
        if (streamRef.current !== stream) return;
        releaseCamera();
        setIsActive(false);
        setError(
          "The camera disconnected. Reconnect your webcam and start recognition again.",
        );
      };

      video.srcObject = stream;
      await video.play();
      if (attempt !== cameraAttemptRef.current) return false;

      if (canvasRef.current) {
        canvasRef.current.width = video.videoWidth || width;
        canvasRef.current.height = video.videoHeight || height;
      }
      setHasPermission(true);
      setIsActive(true);
      return true;
    } catch (err) {
      if (attempt !== cameraAttemptRef.current) return false;
      releaseCamera();
      setHasPermission(false);
      setIsActive(false);
      setError(cameraErrorMessage(err));
      return false;
    }
  };

  const takeScreenshot = (): string | null => {
    if (!videoRef.current || !canvasRef.current) return null;

    try {
      const ctx = canvasRef.current.getContext("2d");
      if (!ctx) return null;

      canvasRef.current.width = videoRef.current.videoWidth || width;
      canvasRef.current.height = videoRef.current.videoHeight || height;

      ctx.drawImage(
        videoRef.current,
        0,
        0,
        canvasRef.current.width,
        canvasRef.current.height
      );

      return canvasRef.current.toDataURL("image/jpeg");
    } catch (err) {
      console.error("Screenshot error:", err);
      return null;
    }
  };

  useEffect(() => releaseCamera, [releaseCamera]);

  return {
    videoRef,
    canvasRef,
    isActive,
    hasPermission,
    error,
    startCamera,
    stopCamera,
    takeScreenshot,
  };
}
