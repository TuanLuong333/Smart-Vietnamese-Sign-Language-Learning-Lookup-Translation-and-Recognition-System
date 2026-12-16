import jwt from "jsonwebtoken";
import { createHash, randomUUID } from "node:crypto";
import { getDatabase } from "./db";

const JWT_SECRET = process.env.JWT_SECRET || "your-secret-key-change-in-production";
const JWT_EXPIRES_IN = "7d";

export interface TokenPayload {
  userId: string;
  email: string;
  role?: "user" | "admin";
  exp?: number;
}

export function generateToken(payload: TokenPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN, jwtid: randomUUID() });
}

export function verifyToken(token: string): TokenPayload | null {
  let decoded: TokenPayload;
  try {
    decoded = jwt.verify(token, JWT_SECRET) as TokenPayload;
  } catch {
    return null;
  }
  if (typeof decoded.userId !== "string" || typeof decoded.email !== "string") return null;
  const db = getDatabase();
  try {
    return db.prepare("SELECT 1 FROM revoked_tokens WHERE digest = ?")
      .get(tokenDigest(token)) ? null : decoded;
  } finally {
    db.close();
  }
}

function tokenDigest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function revokeToken(token: string) {
  const payload = verifyToken(token);
  if (!payload?.exp) return;
  const db = getDatabase();
  try {
    db.prepare("DELETE FROM revoked_tokens WHERE expiresAt <= ?")
      .run(Math.floor(Date.now() / 1000));
    db.prepare("INSERT OR IGNORE INTO revoked_tokens (digest, expiresAt) VALUES (?, ?)")
      .run(tokenDigest(token), payload.exp);
  } finally {
    db.close();
  }
}

export function extractToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;

  const parts = authHeader.split(" ");
  if (parts.length !== 2 || parts[0] !== "Bearer") {
    return null;
  }

  return parts[1];
}
