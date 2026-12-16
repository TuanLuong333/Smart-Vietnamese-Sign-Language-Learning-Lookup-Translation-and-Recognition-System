import { Request, RequestHandler, Response, Router } from "express";
import { google } from "googleapis";
import { driveVideoMap } from "../../shared/google-drive";
import path from "path";
import { constants, accessSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
const router = Router();

const videoUnavailable = {
  code: "VIDEO_UNAVAILABLE",
  error: "Video playback is currently unavailable.",
};

function resolveServiceAccountKeyPath() {
  return path.resolve(
    process.cwd(),
    "service-account-key.json",
  );
}

function hasDriveCredentials() {
  try {
    accessSync(resolveServiceAccountKeyPath(), constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

async function streamPublicVideo(fileId: string, req: Request, res: Response) {
  const url = new URL("https://drive.google.com/uc");
  url.searchParams.set("export", "download");
  url.searchParams.set("id", fileId);
  const abort = new AbortController();
  const cancel = () => abort.abort();
  const timer = setTimeout(cancel, 15000);
  res.once("close", cancel);

  try {
    const headers = req.headers.range ? { Range: req.headers.range } : {};
    const upstream = await fetch(url, { headers, signal: abort.signal });
    clearTimeout(timer);
    const contentType = upstream.headers.get("content-type") || "";
    if (upstream.status === 416) {
      const range = upstream.headers.get("content-range");
      if (range) res.set("Content-Range", range);
      await upstream.body?.cancel();
      return res.sendStatus(416);
    }
    if (!upstream.ok || !upstream.body || !contentType.startsWith("video/")) {
      await upstream.body?.cancel();
      return res.status(503).json(videoUnavailable);
    }

    for (const header of ["content-type", "content-length", "content-range", "accept-ranges"]) {
      const value = upstream.headers.get(header);
      if (value) res.set(header, value);
    }
    res.status(upstream.status).set("Cache-Control", "private, max-age=3600");
    if (req.method === "HEAD") {
      await upstream.body.cancel();
      return res.end();
    }
    await pipeline(Readable.fromWeb(upstream.body as ReadableStream), res);
  } catch (error) {
    if (!res.headersSent && !res.destroyed) return res.status(503).json(videoUnavailable);
    if (!res.destroyed) res.destroy(error instanceof Error ? error : undefined);
  } finally {
    clearTimeout(timer);
    res.off("close", cancel);
  }
}

// ── Auth ─────────────────────────────────────────────────────────────────────

let _auth: InstanceType<typeof google.auth.GoogleAuth> | null = null;

function getAuth() {
  if (_auth) return _auth;

  _auth = new google.auth.GoogleAuth({
    keyFile: resolveServiceAccountKeyPath(),
    scopes: ["https://www.googleapis.com/auth/drive.readonly"],
  });

  return _auth;
}

// ── Handlers ─────────────────────────────────────────────────────────────────

const getVideoInfo = (req: Request<{ videoKey: string }>, res: any) => {
  const { videoKey } = req.params;
  const video = driveVideoMap[videoKey];

  if (!video) {
    return res.status(404).json({
      error: "Video not found",
      availableVideos: Object.keys(driveVideoMap),
    });
  }

  if (video.fileId.includes("PLACEHOLDER")) {
    return res.status(400).json({
      error: "Video ID not configured",
      message: `File ID for "${videoKey}" is not configured.`,
    });
  }

  return res.json({
    url: `/api/video-stream/${videoKey}`,
    name: video.name,
    videoKey,
    type: "google-drive",
  });
};

const streamVideo = (req: Request<{ videoKey: string }>, res: any) => {
  const { videoKey } = req.params;
  const video = driveVideoMap[videoKey];

  if (!video || video.fileId.includes("PLACEHOLDER")) {
    return res.status(404).json({ error: "Video not found or not configured" });
  }

  if (!hasDriveCredentials()) {
    return streamPublicVideo(video.fileId, req, res);
  }

  void (async () => {
    try {
      const auth = getAuth();
      const drive = google.drive({ version: "v3", auth });

      // Fetch file metadata to get size and mime type
      const meta = await drive.files.get({
        fileId: video.fileId,
        fields: "mimeType,size",
      });

      const mimeType = meta.data.mimeType ?? "video/mp4";
      const fileSize = Number(meta.data.size ?? 0);
      const ranges = fileSize > 0 ? req.range(fileSize) : undefined;
      if (ranges === -1 && req.headers.range?.startsWith("bytes=")) {
        return res.set("Content-Range", `bytes */${fileSize}`).sendStatus(416);
      }
      const range = Array.isArray(ranges) && ranges.type === "bytes" && ranges.length === 1
        ? ranges[0]
        : undefined;
      const headers = range ? { Range: `bytes=${range.start}-${range.end}` } : {};
      const driveRes = await drive.files.get(
        { fileId: video.fileId, alt: "media" },
        { responseType: "stream", headers },
      );

      res.setHeader("Content-Type", mimeType);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.setHeader("Access-Control-Allow-Origin", "*");

      const partial = range && driveRes.status === 206;
      if (partial) {
        res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${fileSize}`);
        res.setHeader("Content-Length", range.end - range.start + 1);
      } else if (fileSize > 0) {
        res.setHeader("Content-Length", fileSize);
      }
      res.status(partial ? 206 : 200);
      (driveRes.data as NodeJS.ReadableStream)
        .on("error", (err) => {
          console.error("[video-stream] stream error:", err.message);
          if (!res.headersSent) {
            res.removeHeader("Content-Length");
            res.removeHeader("Content-Range");
            res.removeHeader("Cache-Control");
            res.status(503).json(videoUnavailable);
          } else {
            res.destroy();
          }
        })
        .pipe(res);
    } catch (err: any) {
      console.error("[video-stream] error:", err?.message ?? err);
      if (res.headersSent) return;

      const status =
        err?.code === 404 || err?.status === 404 ? 404
        : err?.code === 403 || err?.status === 403 ? 403
        : 503;

      res.status(status).json(videoUnavailable);
    }
  })();
};

const listVideos: RequestHandler = (_req, res) => {
  const videos = Object.entries(driveVideoMap).map(([key, value]) => ({
    key,
    name: value.name,
    configured: !value.fileId.includes("PLACEHOLDER"),
    streamUrl: `/api/video-stream/${key}`,
  }));

  res.json({
    total: videos.length,
    configured: videos.filter((v) => v.configured).length,
    videos,
  });
};

// ── Routes ───────────────────────────────────────────────────────────────────

router.get("/video/:videoKey", getVideoInfo);
router.get("/video-stream/:videoKey", streamVideo);
router.get("/videos/list", listVideos);

export default router;
