import { useEffect, useState } from "react";
import Layout from "@/components/Layout";
import SignVideo from "@/components/SignVideo";
import { PremiumPageHeader } from "@/components/PremiumPage";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useQuery } from "@tanstack/react-query";
import { Search, Video } from "lucide-react";
import {
  categoryLabels,
  difficultyLabels,
  type VocabularyCard,
} from "@shared/vocabulary";

type DictionaryEntry = Omit<VocabularyCard, "videoUrl" | "category" | "difficulty"> & Partial<Pick<VocabularyCard, "category" | "difficulty">> & {
  videoUrl: string | null;
  mediaStatus: "available" | "missing";
};

export default function Lookup() {
  const [language, setLanguage] = useState<"asl" | "vsl">("asl");
  const [query, setQuery] = useState("");
  const [settledQuery, setSettledQuery] = useState("");
  const [selectedCardId, setSelectedCardId] = useState("");
  const queryError = query.length > 120
    ? "Enter no more than 120 characters."
    : !/[\p{L}\p{N}]/u.test(query)
      ? "Enter a word or phrase to search."
      : "";

  useEffect(() => {
    const timer = window.setTimeout(() => setSettledQuery(query), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  const isQueryReady = !queryError && settledQuery === query;
  const { data, isPending, isError } = useQuery({
    queryKey: ["dictionary", language, settledQuery],
    queryFn: async ({ signal }): Promise<{ entries: DictionaryEntry[] }> => {
      const search = new URLSearchParams({ q: settledQuery, language });
      const response = await fetch(`/api/content/dictionary?${search}`, { signal });
      if (!response.ok) throw new Error("Could not search the vocabulary.");
      return response.json();
    },
    enabled: isQueryReady,
    retry: false,
  });
  const results = isQueryReady ? data?.entries ?? [] : [];
  const resultsMessage = queryError || (!isQueryReady || isPending
    ? "Searching vocabulary..."
    : isError
      ? "Vocabulary search is unavailable. Try again."
      : "No matching vocabulary word found.");

  const selectedCard =
    results.find((card) => card.id === selectedCardId) || results[0] || null;

  return (
    <Layout>
      <div className="ssl-app-page px-4">
        <div className="ssl-page-shell py-7 space-y-6">
          <PremiumPageHeader
            eyebrow="Visual vocabulary library"
            title="Sign Video Lookup"
            description="Search the learning library and watch the matching sign video instantly whenever you need a clear reference."
            icon={<Video className="h-6 w-6" />}
          />
          <div className="grid lg:grid-cols-[minmax(0,1fr)_minmax(360px,0.8fr)] gap-6">
            {/* ── PHASE 2: Redesigned search card ── */}
            <Card className="p-5 space-y-4 border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-xl font-semibold text-slate-900 dark:text-white">
                  Search Vocabulary
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                  Type a word or part of a word. Typing "ch" shows all words
                  containing "ch".
                </p>
              </div>

              <label className="flex items-center gap-2 text-sm">
                Sign language
                <select className="rounded-md border bg-background p-2" value={language}
                  onChange={(event) => setLanguage(event.target.value === "vsl" ? "vsl" : "asl")}>
                  <option value="asl">ASL</option>
                  <option value="vsl">VSL</option>
                </select>
              </label>
              {language === "vsl" && <p className="text-sm text-muted-foreground">VSL vocabulary comes from the model catalog and curated additions. Available videos are marked in each result.</p>}

              {/* Search input — thêm focus ring xanh đồng nhất với Index */}
              <div className="relative" data-tour="lookup-search">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <Input
                  aria-label="Search vocabulary"
                  aria-describedby="dictionary-search-message"
                  aria-invalid={query.length > 120}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  className="pl-9 border-slate-200 dark:border-slate-700 focus-visible:ring-[#0056d2] focus-visible:border-[#0056d2]"
                  placeholder={language === "vsl" ? "Example: anh em" : "Example: ch, school, thank you"}
                />
              </div>

              {/* Count chip */}
              <div className="flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 dark:bg-blue-950/40 border border-blue-100 dark:border-blue-900 px-3 py-1 text-xs font-semibold text-[#0056d2] dark:text-blue-300">
                  <Search className="h-3 w-3" />
                  {results.length} word{results.length === 1 ? "" : "s"} found
                </span>
              </div>

              {/* ── Word list: selected = #0056d2 accent, border-left highlight ── */}
              <div
                className="max-h-[520px] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700 divide-y divide-slate-100 dark:divide-slate-800"
                data-tour="lookup-results"
                aria-live="polite"
              >
                {results.length === 0 ? (
                  <div id="dictionary-search-message" className="p-6 text-sm text-slate-500 text-center">
                    {resultsMessage}
                  </div>
                ) : (
                  results.map((card) => {
                    const isSelected = selectedCard?.id === card.id;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        onClick={() => setSelectedCardId(card.id)}
                        aria-pressed={isSelected}
                        className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-sm transition-all duration-150 ${
                          isSelected
                            ? "border-l-[3px] border-l-[#0056d2] bg-blue-50 dark:bg-blue-950/30 pl-[13px]"
                            : "border-l-[3px] border-l-transparent hover:bg-slate-50 dark:hover:bg-slate-800/50"
                        }`}
                      >
                        <span
                          className={`font-semibold ${isSelected ? "text-[#0056d2] dark:text-blue-300" : "text-slate-800 dark:text-slate-100"}`}
                        >
                          {card.word}
                        </span>
                        <span
                          className={`text-xs rounded-full px-2 py-0.5 ${
                            isSelected
                              ? "bg-[#0056d2] text-white"
                              : "bg-slate-100 dark:bg-slate-700 text-slate-500 dark:text-slate-300"
                          }`}
                        >
                          {card.category ? categoryLabels[card.category] : card.mediaStatus === "available" ? "Video available" : "Video missing"}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </Card>

            {/* Detail card (unchanged from phase 1) */}
            <Card className="overflow-hidden" data-tour="lookup-video">
              {selectedCard ? (
                <div className="space-y-4 p-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <h2 className="text-3xl font-bold">
                        {selectedCard.word}
                      </h2>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {selectedCard.description}
                      </p>
                    </div>
                    {selectedCard.category && <Badge variant="secondary">
                      {categoryLabels[selectedCard.category]}
                    </Badge>}
                  </div>

                  {selectedCard.mediaStatus === "available" && selectedCard.videoUrl ? (
                    <div className="overflow-hidden rounded-md bg-black">
                      <SignVideo
                        key={selectedCard.videoUrl}
                        src={selectedCard.videoUrl}
                        className="block w-full aspect-video"
                        controls
                        autoPlay
                        muted
                        playsInline
                      />
                    </div>
                  ) : (
                    <p role="status" className="rounded-md bg-muted p-4 text-sm text-muted-foreground">
                      No sign video is available for this word.
                    </p>
                  )}

                  <div className="flex flex-wrap gap-2">
                    {selectedCard.difficulty && <Badge variant="outline">
                      {difficultyLabels[selectedCard.difficulty]}
                    </Badge>}
                    {selectedCard.example && (
                      <Badge variant="outline">{selectedCard.example}</Badge>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex min-h-96 items-center justify-center text-muted-foreground">
                  <Video className="mr-2 h-5 w-5" />
                  Select a word to play its video.
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>
    </Layout>
  );
}
