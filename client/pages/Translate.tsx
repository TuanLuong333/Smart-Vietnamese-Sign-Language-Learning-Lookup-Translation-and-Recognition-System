import SignVideo from "@/components/SignVideo";
import { useQuery } from "@tanstack/react-query";
﻿import { useEffect, useMemo, useRef, useState } from "react";
import Layout from "@/components/Layout";
import { PremiumPageHeader } from "@/components/PremiumPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, Pause, Play, RotateCcw, Sparkles, Type } from "lucide-react";

type Point = { x: number; y: number; z?: number; v?: number };
type SignFrame = {
  label: string;
  pose: Point[];
  left_hand: Point[];
  right_hand: Point[];
};
type RawSignFrame = Partial<
  Record<"pose" | "left_hand" | "right_hand", Point[]>
>;
type LandmarkData = Record<string, RawSignFrame[]>;
type SequenceItem = {
  word: string;
  status: "available" | "fingerspelled" | "missing";
  letters?: string[];
};

const LANDMARK_DATA_URL = "/data/combined_avg_landmarks.json";
const DEMO_LANDMARK_DATA_URL = "/data/demo-numbers-landmarks.json";
const FRAME_INTERVAL_MS = 55;
const CANVAS_WIDTH = 960;
const CANVAS_HEIGHT = 640;
const MAX_HAND_SEGMENT_LENGTH = 0.25;
const RIGHT_HAND_ONLY_SIGNS = new Set([
  "hello",
  "thank",
  "thank you",
  "you",
  "father",
  "mother",
  "bird",
  "fish",
  "black",
  "red",
  "blue",
  "yellow",
  "pink",
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  ..."abcdefghijklmnopqrstuvwxyz".split(""),
]);

const POSE_CONNECTIONS = [
  [11, 13],
  [13, 15],
  [12, 14],
  [14, 16],
  [11, 12],
  [23, 24],
  [11, 23],
  [12, 24],
  [23, 25],
  [25, 27],
  [24, 26],
  [26, 28],
  [1, 2],
  [2, 3],
  [3, 7],
  [4, 5],
  [5, 6],
  [6, 8],
  [9, 10],
] as const;

const HAND_CONNECTIONS = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [5, 9],
  [9, 10],
  [10, 11],
  [11, 12],
  [9, 13],
  [13, 14],
  [14, 15],
  [15, 16],
  [13, 17],
  [17, 18],
  [18, 19],
  [19, 20],
  [0, 17],
] as const;

const stopWords = new Set([
  "a",
  "am",
  "an",
  "are",
  "as",
  "be",
  "been",
  "being",
  "do",
  "does",
  "for",
  "had",
  "has",
  "have",
  "i",
  "is",
  "it",
  "its",
  "of",
  "the",
  "then",
  "to",
  "was",
  "were",
]);

const samples = [
  "Hello",
  "Thank you",
  "Good morning",
  "I need help",
  "What is your name?",
];

const numberNames = ["zero", "one", "two", "three", "four", "five", "six"];
const demoSamples = ["0 1 2", "Three four five six"];

async function fetchLandmarks(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = (await response.json()) as LandmarkData;
  if (!data || !Object.values(data).some((frames) => Array.isArray(frames) && frames.length > 0)) {
    throw new Error("No landmark frames in dataset");
  }
  return data;
}

function normalizeText(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function maxPhraseLength(data: LandmarkData) {
  return Math.max(
    1,
    ...Object.keys(data).map((key) => key.trim().split(/\s+/).length),
  );
}

function buildAnimation(text: string, data: LandmarkData | null) {
  const tokens = normalizeText(text).split(" ").filter(Boolean);
  const frames: SignFrame[] = [];
  const words: string[] = [];
  const unsupported: string[] = [];
  const sequence: SequenceItem[] = [];

  if (!data) {
    return { frames, sequence, unsupported, words };
  }

  const appendLabel = (label: string) => {
    const sequence = data[label];
    if (!Array.isArray(sequence) || sequence.length === 0) {
      return false;
    }

    sequence.forEach((frame) => {
      frames.push({
        label,
        pose: frame.pose ?? [],
        left_hand: frame.left_hand ?? [],
        right_hand: frame.right_hand ?? [],
      });
    });
    words.push(label);
    return true;
  };

  const phraseLimit = maxPhraseLength(data);
  let index = 0;

  while (index < tokens.length) {
    let matched = false;

    for (
      let size = Math.min(phraseLimit, tokens.length - index);
      size > 0;
      size -= 1
    ) {
      const phrase = tokens.slice(index, index + size).join(" ");
      if (appendLabel(phrase)) {
        sequence.push({ word: phrase, status: "available" });
        index += size;
        matched = true;
        break;
      }
    }

    if (matched) {
      continue;
    }

    const word = tokens[index];
    index += 1;

    if (stopWords.has(word)) {
      continue;
    }

    unsupported.push(word);
    const letters: string[] = [];
    word.split("").forEach((letter) => {
      if (appendLabel(letter)) {
        letters.push(letter);
      }
    });
    sequence.push({
      word,
      status: letters.length > 0 ? "fingerspelled" : "missing",
      letters,
    });
  }

  return { frames, sequence, unsupported, words };
}

function drawConnections(
  context: CanvasRenderingContext2D,
  points: Point[],
  connections: readonly (readonly [number, number])[],
  width: number,
  height: number,
  color: string,
  connectedRoot?: number,
) {
  const isVisiblePoint = (point?: Point) =>
    point &&
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    point.x >= 0 &&
    point.x <= 1 &&
    point.y >= 0 &&
    point.y <= 1;
  const drawableConnections = connections.filter(([from, to]) => {
    const fromPoint = points[from];
    const toPoint = points[to];
    if (!isVisiblePoint(fromPoint) || !isVisiblePoint(toPoint)) return false;
    if (connectedRoot === undefined) return true;
    return (
      Math.hypot(fromPoint.x - toPoint.x, fromPoint.y - toPoint.y) <=
      MAX_HAND_SEGMENT_LENGTH
    );
  });
  const visibleIndexes = new Set<number>();

  if (connectedRoot === undefined) {
    points.forEach((point, index) => {
      if (isVisiblePoint(point)) visibleIndexes.add(index);
    });
  } else if (isVisiblePoint(points[connectedRoot])) {
    visibleIndexes.add(connectedRoot);
    let addedPoint = true;
    while (addedPoint) {
      addedPoint = false;
      drawableConnections.forEach(([from, to]) => {
        if (visibleIndexes.has(from) && !visibleIndexes.has(to)) {
          visibleIndexes.add(to);
          addedPoint = true;
        }
        if (visibleIndexes.has(to) && !visibleIndexes.has(from)) {
          visibleIndexes.add(from);
          addedPoint = true;
        }
      });
    }
  }

  context.strokeStyle = color;
  context.lineWidth = 3;
  context.beginPath();
  drawableConnections.forEach(([from, to]) => {
    if (!visibleIndexes.has(from) || !visibleIndexes.has(to)) return;
    context.moveTo(points[from].x * width, points[from].y * height);
    context.lineTo(points[to].x * width, points[to].y * height);
  });
  context.stroke();

  context.fillStyle = color;
  points.forEach((point, index) => {
    if (!visibleIndexes.has(index)) return;
    context.beginPath();
    context.arc(point.x * width, point.y * height, 4, 0, Math.PI * 2);
    context.fill();
  });
}

function drawFrame(canvas: HTMLCanvasElement, frame?: SignFrame) {
  const context = canvas.getContext("2d");
  if (!context) return;

  const { width, height } = canvas;
  context.clearRect(0, 0, width, height);
  context.fillStyle = "#070707";
  context.fillRect(0, 0, width, height);

  if (!frame) {
    context.fillStyle = "#a1a1aa";
    context.font = "20px sans-serif";
    context.textAlign = "center";
    context.fillText(
      "Enter text to generate landmark animation",
      width / 2,
      height / 2,
    );
    return;
  }

  const label = frame.label.toLowerCase();
  const drawLeftHand = !RIGHT_HAND_ONLY_SIGNS.has(label) || frame.right_hand.length === 0;
  const drawRightHand = true;

  drawConnections(
    context,
    frame.pose,
    POSE_CONNECTIONS,
    width,
    height,
    "#22c55e",
  );
  if (drawLeftHand) {
    drawConnections(
      context,
      frame.left_hand,
      HAND_CONNECTIONS,
      width,
      height,
      "#38bdf8",
      0,
    );
  }
  if (drawRightHand) {
    drawConnections(
      context,
      frame.right_hand,
      HAND_CONNECTIONS,
      width,
      height,
      "#f97316",
      0,
    );
  }

  context.fillStyle = "#ffffff";
  context.font = "26px sans-serif";
  context.textAlign = "left";
  context.fillText(frame.label.toUpperCase(), 24, 42);
}

function VslTranslation() {
  const [draft, setDraft] = useState("");
  const [input, setInput] = useState("");
  const [selected, setSelected] = useState(0);
  const query = useQuery({
    queryKey: ["vsl-translation", input],
    enabled: input !== "",
    queryFn: async ({ signal }): Promise<{ items: { word: string; mediaStatus: "available" | "missing" | "unknown"; videoUrl: string | null }[] }> => {
      const response = await fetch(`/api/content/dictionary-translation?${new URLSearchParams({ text: input })}`, { signal });
      if (!response.ok) throw new Error("VSL translation is unavailable.");
      return response.json();
    },
    retry: false,
  });
  const items = query.data?.items ?? [];
  const active = items[selected];
  return (
    <Card className="space-y-4 p-5">
      <p className="text-sm text-muted-foreground">VSL matches text to vocabulary clips in input order. It does not translate VSL grammar.</p>
      <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        setInput(draft.trim());
        setSelected(0);
      }}>
        <label className="block text-sm font-medium" htmlFor="vsl-translation">Vietnamese text</label>
        <textarea id="vsl-translation" className="min-h-24 w-full rounded-md border bg-background p-2" value={draft} maxLength={120} onChange={(event) => setDraft(event.target.value)} placeholder="anh em" />
        <Button type="submit" disabled={!/[\p{L}\p{N}]/u.test(draft)}>Find VSL signs</Button>
      </form>
      {input && query.isPending && <p role="status">Finding signs...</p>}
      {query.isError && <p role="status">VSL translation is unavailable. Try again.</p>}
      {items.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {items.map((item, index) => (
            <Button type="button" key={index} aria-pressed={index === selected} variant={index === selected ? "default" : "outline"} onClick={() => setSelected(index)}>
              {item.word}{item.mediaStatus === "missing" ? " (video missing)" : item.mediaStatus === "unknown" ? " (unknown)" : ""}
            </Button>
          ))}
        </div>
      )}
      {active?.videoUrl && <SignVideo key={selected} src={active.videoUrl} controls autoPlay muted playsInline className="max-h-96 w-full rounded-md bg-black" onEnded={() => {
        if (items[selected + 1]?.videoUrl) setSelected(selected + 1);
      }} />}
      {active && !active.videoUrl && <p role="status">{active.mediaStatus === "missing" ? "No video is available for this sign." : "This word is outside the VSL vocabulary."}</p>}
    </Card>
  );
}

export default function Translate() {
  const [language, setLanguage] = useState<"asl" | "vsl">("asl");
  const [draftInput, setDraftInput] = useState("");
  const [generatedInput, setGeneratedInput] = useState("");
  const [isPlaying, setIsPlaying] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [hasCompleted, setHasCompleted] = useState(false);
  const [frameIndex, setFrameIndex] = useState(0);
  const [landmarkData, setLandmarkData] = useState<LandmarkData | null>(null);
  const [loadError, setLoadError] = useState("");
  const [usingDemo, setUsingDemo] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number>();
  const generationTimerRef = useRef<number>();
  const lastTickRef = useRef(0);

  const animation = useMemo(
    () => buildAnimation(generatedInput, landmarkData),
    [generatedInput, landmarkData],
  );
  const activeFrame = animation.frames[frameIndex];
  const hasDraftInput = draftInput.trim().length > 0;
  const hasGeneratedInput = generatedInput.trim().length > 0;
  const matchedCount = animation.sequence.filter(
    (item) => item.status === "available",
  ).length;
  const fingerspelledCount = animation.sequence.filter(
    (item) => item.status === "fingerspelled",
  ).length;
  const missingCount = animation.sequence.filter(
    (item) => item.status === "missing",
  ).length;

  useEffect(() => {
    let cancelled = false;

    async function loadLandmarks() {
      try {
        const data = await fetchLandmarks(LANDMARK_DATA_URL);
        if (!cancelled) setLandmarkData(data);
      } catch {
        if (cancelled) return;
        try {
          const demo = await fetchLandmarks(DEMO_LANDMARK_DATA_URL);
          if (cancelled) return;
          const digits = Object.fromEntries(numberNames.map((name, digit) => [String(digit), demo[name]]));
          setLandmarkData({ ...demo, ...digits });
          setUsingDemo(true);
        } catch {
          if (!cancelled) setLoadError("Landmark samples could not be loaded.");
        }
      }
    }

    loadLandmarks();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setFrameIndex(0);
    setHasCompleted(false);
  }, [generatedInput]);

  useEffect(() => () => window.clearTimeout(generationTimerRef.current), []);

  useEffect(() => {
    if (canvasRef.current) {
      drawFrame(canvasRef.current, activeFrame);
    }
  }, [activeFrame]);

  useEffect(() => {
    if (!isPlaying || animation.frames.length === 0) return;

    const tick = (time: number) => {
      if (time - lastTickRef.current > FRAME_INTERVAL_MS) {
        setFrameIndex((current) => {
          const next = current + 1;
          if (next >= animation.frames.length) {
            setIsPlaying(false);
            setHasCompleted(true);
            return animation.frames.length - 1;
          }
          return next;
        });
        lastTickRef.current = time;
      }
      animationRef.current = requestAnimationFrame(tick);
    };

    animationRef.current = requestAnimationFrame(tick);
    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
    };
  }, [animation.frames.length, isPlaying]);

  const progress =
    animation.frames.length > 0
      ? Math.round(((frameIndex + 1) / animation.frames.length) * 100)
      : 0;
  const statusLabel = loadError
    ? "Error"
    : isGenerating
      ? "Generating"
      : isPlaying
        ? "Playing"
        : hasCompleted
          ? "Completed"
          : animation.frames.length > 0
            ? "Ready"
            : hasGeneratedInput
              ? "No playable signs"
              : "Waiting";
  const actionHint = !landmarkData
    ? loadError || "Loading signs..."
    : !hasDraftInput
      ? "Enter a sentence to begin."
      : draftInput.length > 120
        ? "Shorter sentences are easier to read as signs."
        : "Press Translate & Play to start.";

  const handleGenerate = () => {
    if (!hasDraftInput || isGenerating) return;
    setIsGenerating(true);
    setIsPlaying(false);
    setHasCompleted(false);

    generationTimerRef.current = window.setTimeout(() => {
      playTranslation(draftInput.trim());
    }, 180);
  };

  const playTranslation = (input: string) => {
    window.clearTimeout(generationTimerRef.current);
    setGeneratedInput(input);
    setFrameIndex(0);
    lastTickRef.current = performance.now();
    setIsGenerating(false);
    setIsPlaying(buildAnimation(input, landmarkData).frames.length > 0);
    setHasCompleted(false);
  };

  const handleSample = (sample: string) => {
    setDraftInput(sample);
    playTranslation(sample);
  };

  return (
    <Layout>
      <main className="ssl-app-page px-4 py-5 md:py-7">
        <div className="ssl-page-shell">
          <PremiumPageHeader
            eyebrow="AI communication studio"
            title="Text to Sign Translation"
            description="Turn everyday sentences into clear visual sign sequences with an elegant, focused playback experience."
            icon={<Type className="h-6 w-6" />}
            aside={language === "asl" && (
              <Badge
                className="w-fit border border-emerald-200 bg-emerald-50 px-4 py-2 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-400/20 dark:bg-emerald-400/10 dark:text-emerald-300"
                role="status"
                aria-live="polite"
              >
                {statusLabel}
              </Badge>
            )}
          />
          <label className="my-4 flex items-center gap-2 text-sm">
            Sign language
            <select className="rounded-md border bg-background p-2" value={language} onChange={(event) => {
              const next = event.target.value === "vsl" ? "vsl" : "asl";
              setLanguage(next);
              if (next === "vsl") {
                window.clearTimeout(generationTimerRef.current);
                setIsGenerating(false);
                setIsPlaying(false);
              }
            }}>
              <option value="asl">ASL</option>
              <option value="vsl">VSL</option>
            </select>
          </label>
          {language === "vsl" && <VslTranslation />}
          <div hidden={language === "vsl"}>


          <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(340px,0.78fr)_minmax(0,1.22fr)]">
            <section className="space-y-4">
              <Card className="p-5 shadow-sm">
                <div className="mb-4 flex items-start gap-3">
                  <div className="rounded-xl bg-primary/10 p-3 text-primary">
                    <Type className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-xl font-semibold">Enter Text</h2>
                    <p className="text-sm text-muted-foreground">
                      {usingDemo
                        ? "Local ASL samples cover numbers 0 to 6."
                        : "Short daily sentences work best."}
                    </p>
                  </div>
                </div>

                <label htmlFor="translate-input" className="sr-only">
                  Enter text to translate into sign language
                </label>
                <Textarea
                  id="translate-input"
                  data-tour="translate-input"
                  value={draftInput}
                  onChange={(event) => setDraftInput(event.target.value)}
                  maxLength={160}
                  className="min-h-32 resize-none text-base focus-visible:ring-2 focus-visible:ring-primary"
                  placeholder={usingDemo ? "Example: zero one two" : "Example: hello, thank you, good morning"}
                />
                <div className="mt-2 flex items-center justify-between gap-3 text-sm">
                  <p
                    className="text-muted-foreground"
                    role="status"
                    aria-live="polite"
                  >
                    {actionHint}
                  </p>
                  <span className="shrink-0 text-muted-foreground">
                    {draftInput.length}/160
                  </span>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-[1fr_auto]">
                  <Button
                    type="button"
                    data-tour="translate-action"
                    size="lg"
                    onClick={handleGenerate}
                    disabled={!hasDraftInput || isGenerating || !landmarkData}
                    className="gap-2 text-base"
                    aria-label="Translate and play sign language animation"
                  >
                    {isGenerating ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                    {isGenerating ? "Translating..." : "Translate & Play"}
                  </Button>
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    onClick={() => {
                      setDraftInput("");
                      playTranslation("");
                    }}
                    disabled={!draftInput && !generatedInput}
                    className="gap-2"
                    aria-label="Clear translated text"
                  >
                    <RotateCcw className="h-4 w-4" />
                    Clear
                  </Button>
                </div>

                <div className="mt-4">
                  <p className="mb-2 text-sm font-medium">Examples</p>
                  <div className="flex flex-wrap gap-2">
                    {(usingDemo ? demoSamples : samples).map((sample) => (
                      <Button
                        key={sample}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => handleSample(sample)}
                        className="rounded-full focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        {sample}
                      </Button>
                    ))}
                  </div>
                </div>
              </Card>

              <Card className="p-5 shadow-sm">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <h2 className="text-xl font-semibold">Sign Sequence</h2>
                  {animation.sequence.length > 0 && (
                    <Badge variant="secondary">
                      {animation.sequence.length} signs
                    </Badge>
                  )}
                </div>
                {animation.sequence.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    The translated signs will appear here.
                  </p>
                ) : (
                  <div className="flex max-h-44 flex-wrap gap-2 overflow-y-auto pr-1">
                    {animation.sequence.map((item, index) => (
                      <Badge
                        key={`${item.word}-${index}`}
                        variant={
                          item.status === "available" ? "default" : "secondary"
                        }
                        className={
                          item.status === "fingerspelled"
                            ? "bg-amber-500 text-white"
                            : item.status === "missing"
                              ? "bg-red-600 text-white"
                              : ""
                        }
                      >
                        {item.word}
                        {item.status === "fingerspelled" ? " - spelled" : ""}
                      </Badge>
                    ))}
                  </div>
                )}
                {fingerspelledCount > 0 && (
                  <p className="mt-3 text-sm text-muted-foreground">
                    Some words are spelled letter by letter.
                  </p>
                )}
                {missingCount > 0 && (
                  <p className="mt-3 text-sm text-destructive">
                    Some signs are unavailable. Try simpler words.
                  </p>
                )}
              </Card>
            </section>

            <section className="lg:sticky lg:top-24 lg:self-start">
              <Card className="overflow-hidden shadow-sm" data-tour="translate-preview">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
                  <div>
                    <h2 className="text-xl font-semibold">
                      Sign Animation Preview
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      The animation starts after translation.
                    </p>
                  </div>
                  <Badge
                    variant={loadError ? "destructive" : "secondary"}
                    className={
                      isPlaying
                        ? "bg-indigo-600 text-white"
                        : animation.frames.length > 0
                          ? "bg-green-600 text-white"
                          : ""
                    }
                    role="status"
                    aria-live="polite"
                  >
                    {isGenerating
                      ? "Translating"
                      : isPlaying
                        ? "Playing"
                        : hasCompleted
                          ? "Completed"
                          : animation.frames.length > 0
                            ? "Ready"
                            : hasGeneratedInput
                              ? "No playable signs"
                              : "Empty"}
                  </Badge>
                </div>

                <div className="relative bg-black">
                  <canvas
                    ref={canvasRef}
                    width={CANVAS_WIDTH}
                    height={CANVAS_HEIGHT}
                    className="block w-full aspect-video"
                  />
                  {!hasGeneratedInput && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/30 px-6 text-center">
                      <div className="max-w-sm rounded-xl border border-white/10 bg-black/55 p-5 text-white backdrop-blur">
                        <Sparkles className="mx-auto mb-3 h-8 w-8 text-cyan-300" />
                        <p className="font-medium">
                          Enter text and press Translate & Play.
                        </p>
                      </div>
                    </div>
                  )}
                  {isGenerating && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/50 px-6 text-center">
                      <div className="rounded-xl border border-white/10 bg-black/70 p-5 text-white backdrop-blur">
                        <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-cyan-300" />
                        <p className="font-medium">Translating...</p>
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-4 p-4">
                  <div className="flex flex-wrap gap-3">
                    <Button
                      size="lg"
                      onClick={() => {
                        if (isPlaying) {
                          setIsPlaying(false);
                          return;
                        }
                        if (
                          hasCompleted ||
                          frameIndex >= animation.frames.length - 1
                        ) {
                          setFrameIndex(0);
                        }
                        lastTickRef.current = performance.now();
                        setIsPlaying(true);
                        setHasCompleted(false);
                      }}
                      disabled={isGenerating || animation.frames.length === 0}
                      className="gap-2"
                      aria-label={
                        isPlaying ? "Pause animation" : "Play animation"
                      }
                    >
                      {isPlaying ? (
                        <Pause className="h-4 w-4" />
                      ) : (
                        <Play className="h-4 w-4" />
                      )}
                      {isPlaying ? "Pause" : "Play"}
                    </Button>
                    <Button
                      size="lg"
                      variant="outline"
                      onClick={() => {
                        setFrameIndex(0);
                        lastTickRef.current = performance.now();
                        setIsPlaying(true);
                        setHasCompleted(false);
                      }}
                      disabled={isGenerating || animation.frames.length === 0}
                      className="gap-2"
                    >
                      <RotateCcw className="h-4 w-4" />
                      Replay
                    </Button>
                    {missingCount > 0 && (
                      <Badge variant="destructive" className="h-10 px-4">
                        Some signs unavailable
                      </Badge>
                    )}
                    {matchedCount > 0 && missingCount === 0 && (
                      <Badge className="h-10 bg-green-600 px-4 text-white">
                        All signs ready
                      </Badge>
                    )}
                  </div>

                  <div>
                    <div className="mb-2 flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">
                        Playback {progress}%
                      </span>
                      <span className="font-medium">
                        {animation.frames.length > 0
                          ? `${frameIndex + 1} / ${animation.frames.length}`
                          : "No animation"}
                      </span>
                    </div>
                    <div
                      className="h-3 overflow-hidden rounded-full bg-muted"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={progress}
                      aria-label="Playback progress"
                    >
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{ width: `${progress}%` }}
                      />
                    </div>
                  </div>
                </div>
              </Card>
            </section>
          </div>
          </div>
        </div>
      </main>
    </Layout>
  );
}
