import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ModelResponse } from "./types.js";

const CACHE_DIR = path.resolve(".cache");
const CACHE_DB_PATH = path.join(CACHE_DIR, "responses.sqlite"); // this db for storing keys

let db: Database.Database | null = null;

function getDb(): Database.Database {
  if (db) return db;

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  db = new Database(CACHE_DB_PATH);
  db.exec(`
    CREATE TABLE IF NOT EXISTS responses (
      cache_key TEXT PRIMARY KEY,
      model TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  return db;
}

/**
 * Computes a deterministic SHA-256 cache key for a model call.
 */
export function buildCacheKey(
  modelName: string,
  promptVersion: string,
  temperature: number,
  inputText: string
): string {
  const payload = JSON.stringify({
    modelName,
    promptVersion,
    temperature,
    inputText,
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

/**
 * Returns a cached ModelResponse if present, otherwise null.
 */
export function getCachedResponse(cacheKey: string): ModelResponse | null {
  const row = getDb()
    .prepare("SELECT response_json FROM responses WHERE cache_key = ?")
    .get(cacheKey) as { response_json: string } | undefined;

  if (!row) return null;
  return JSON.parse(row.response_json) as ModelResponse;
}

/**
 * Stores a ModelResponse in the local SQLite cache.
 */
export function setCachedResponse(
  cacheKey: string,
  model: string,
  promptVersion: string,
  response: ModelResponse
): void {
  getDb()
    .prepare(
      `INSERT OR REPLACE INTO responses (cache_key, model, prompt_version, response_json, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      cacheKey,
      model,
      promptVersion,
      JSON.stringify(response),
      new Date().toISOString()
    );
}
