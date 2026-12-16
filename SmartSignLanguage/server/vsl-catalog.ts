import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import model from "../ai-model/model/vsl/mapping.json";

const manifestSchema = z.object({
  entries: z.array(z.object({
    word: z.string().trim().min(1),
    aliases: z.array(z.string().trim().min(1)).default([]),
    description: z.string().default(""),
    video: z.string().trim().min(1).optional(),
  })),
});

function normalize(text: string) {
  return (text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
}

interface CatalogEntry {
  id: string;
  word: string;
  aliases: string[];
  description: string;
  file?: string;
}

const entries = new Map<string, CatalogEntry>(model.selected_words.map((word, index) => [
  normalize(word),
  { id: `vsl-${index + 1}`, word, aliases: [], description: "" },
]));

function loadManifest() {
  const path = process.env.VSL_CATALOG_MANIFEST;
  if (!path) return;
  const mediaRoot = dirname(realpathSync(path));
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(path, "utf8")));
  const additions = new Map<string, CatalogEntry>();
  for (const row of manifest.entries) {
    const key = normalize(row.word);
    if (!key || additions.has(key)) throw new Error(`Invalid or duplicate VSL entry: ${row.word}`);
    let file: string | undefined;
    if (row.video) {
      if (isAbsolute(row.video)) throw new Error("VSL media paths must be relative.");
      file = realpathSync(resolve(mediaRoot, row.video));
      const location = relative(mediaRoot, file);
      if (!location || location === ".." || location.startsWith(".." + sep) ||
          isAbsolute(location) || ![".mp4", ".webm"].includes(extname(file).toLowerCase()) ||
          !statSync(file).isFile()) {
        throw new Error(`Invalid VSL video: ${row.video}`);
      }
    }
    additions.set(key, {
      id: entries.get(key)?.id ?? `vsl-curated-${createHash("sha256").update(key).digest("hex").slice(0, 20)}`,
      word: row.word, aliases: row.aliases, description: row.description, file,
    });
  }
  for (const [key, value] of additions) entries.set(key, value);
}

loadManifest();

const entriesById = new Map([...entries.values()].map((entry) => [entry.id, entry]));
const phrases = new Map(entries);
for (const entry of entries.values()) {
  for (const alias of entry.aliases.map(normalize)) {
    if (alias && !phrases.has(alias)) phrases.set(alias, entry);
  }
}

function present(entry: CatalogEntry) {
  return {
    id: entry.id, word: entry.word, description: entry.description,
    mediaStatus: entry.file ? "available" : "missing",
    videoUrl: entry.file ? `/api/content/dictionary-media/${entry.id}` : null,
  };
}

export function listVsl() {
  return Array.from(entries.values()).map(present);
}

export function searchVsl(query: string) {
  const key = normalize(query);
  const matching = new Set<CatalogEntry>();
  const exact = phrases.get(key);
  if (exact) matching.add(exact);
  for (const [phrase, entry] of phrases) {
    if (phrase.includes(key)) matching.add(entry);
  }
  return Array.from(matching).slice(0, 100).map(present);
}

export function vslEntry(id: string) {
  const entry = entriesById.get(id);
  return entry ? present(entry) : null;
}

export function vslVideo(id: string) {
  return entriesById.get(id)?.file;
}

const longestPhrase = Math.max(...[...phrases.keys()].map((phrase) => phrase.split(" ").length));

export function translateVsl(input: string) {
  const words = normalize(input).split(" ");
  const items: { word: string; mediaStatus: string; videoUrl: string | null }[] = [];
  let index = 0;
  while (index < words.length) {
    let length = Math.min(longestPhrase, words.length - index);
    while (length > 0 && !phrases.has(words.slice(index, index + length).join(" "))) length--;
    const entry = length > 0 ? phrases.get(words.slice(index, index + length).join(" ")) : undefined;
    items.push(entry ? present(entry) : { word: words[index], mediaStatus: "unknown", videoUrl: null });
    index += length || 1;
  }
  return items;
}
