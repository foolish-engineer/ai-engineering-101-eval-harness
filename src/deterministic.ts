import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import {
  SqlOutputSchema,
  type DatasetCase,
  type SqlOutput,
} from "./types.js";

export interface DeterministicResult {
  rawJsonValid: boolean;
  jsonValid: boolean;
  schemaValid: boolean;
  parsedOutput: SqlOutput | null;
  queryTypeMatch: boolean;
  tablesMatch: boolean;
  sqlExecutable: boolean;
  executionMatch: boolean;
  error: string | null;
}

const SCHEMA_PATH = path.resolve("dataset", "schema.sql");

let seededDb: Database.Database | null = null;

/**
 * Creates and seeds a deterministic in-memory SQLite database for execution checks.
 */
function getSeededDb(): Database.Database {
  if (seededDb) return seededDb;

  const db = new Database(":memory:");
  const schemaSql = fs.readFileSync(SCHEMA_PATH, "utf8");
  db.exec(schemaSql);

  db.exec(`
    INSERT INTO customers (id, name, email, country, tier, created_at) VALUES
      (1, 'Alice Meyer', 'alice@example.com', 'Germany', 'pro', '2026-01-10'),
      (2, 'Bob Smith', 'bob@example.com', 'USA', 'free', '2026-01-15'),
      (3, 'Carla Rossi', 'carla@example.com', 'Italy', 'enterprise', '2026-02-01'),
      (4, 'Dieter Weber', 'dieter@example.com', 'Germany', 'pro', '2026-02-20'),
      (5, 'Elena Novak', 'elena@example.com', 'Poland', 'free', '2026-03-05');

    INSERT INTO products (id, name, category, price, stock) VALUES
      (1, 'Mechanical Keyboard', 'Electronics', 120.00, 35),
      (2, 'USB-C Hub', 'Electronics', 45.00, 80),
      (3, 'Ergonomic Chair', 'Furniture', 350.00, 10),
      (4, 'Standing Desk', 'Furniture', 500.00, 5),
      (5, 'Notebook Pack', 'Stationery', 15.00, 200),
      (6, 'Fountain Pen', 'Stationery', 28.00, 60);

    INSERT INTO orders (id, customer_id, status, total_amount, ordered_at, shipped_at) VALUES
      (1, 1, 'shipped', 165.00, '2026-02-05', '2026-02-06'),
      (2, 1, 'paid', 350.00, '2026-03-01', NULL),
      (3, 2, 'shipped', 45.00, '2026-02-12', '2026-02-14'),
      (4, 3, 'shipped', 620.00, '2026-02-18', '2026-02-19'),
      (5, 3, 'pending', 28.00, '2026-03-10', NULL),
      (6, 4, 'cancelled', 120.00, '2026-03-11', NULL),
      (7, 4, 'shipped', 30.00, '2026-03-12', '2026-03-13');
    -- Note: customer 5 (Elena Novak) intentionally has 0 orders for LEFT JOIN / IS NULL tests.

    INSERT INTO order_items (id, order_id, product_id, quantity, unit_price) VALUES
      (1, 1, 1, 1, 120.00),
      (2, 1, 2, 1, 45.00),
      (3, 2, 3, 1, 350.00),
      (4, 3, 2, 1, 45.00),
      (5, 4, 4, 1, 500.00),
      (6, 4, 1, 1, 120.00),
      (7, 5, 6, 1, 28.00),
      (8, 6, 1, 1, 120.00),
      (9, 7, 5, 2, 15.00);
  `);

  seededDb = db;
  // Lock the seeded connection to read-only at the SQLite engine level.
  seededDb.pragma("query_only = ON");
  return seededDb;
}

// removes ``` blocks (even if preceded/followed by brief commentary)
function stripMarkdownFences(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  return fenceMatch?.[1] ? fenceMatch[1].trim() : trimmed;
}

// validates sql starts with a read-only SELECT/WITH statement
function isSafeReadOnlySql(sql: string): boolean {
  const cleaned = sql.trim().replace(/;+$/, "").trim();
  if (!cleaned) return false;
  return /^(SELECT|WITH)\b/i.test(cleaned);
}

function normalizeRows(rows: Record<string, unknown>[], preserveOrder: boolean): string {
  // Compare row values independent of column alias names
  const serialized = rows.map((row) => JSON.stringify(Object.values(row)));
  if (!preserveOrder) {
    serialized.sort();
  }
  return JSON.stringify(serialized);
}

// checks contents to be same
function setsEqualIgnoreCase(a: string[], b: string[]): boolean {
  const setA = new Set(a.map((s) => s.trim().toLowerCase()));
  const setB = new Set(b.map((s) => s.trim().toLowerCase()));
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

/**
 * Runs deterministic checks (JSON, Zod schema, field accuracy, and SQLite execution)
 * on a single model output against a dataset case.
 * check the json if valid or not
 * check the json structure if valid or not
 * check query type is select and table from test matches
 * check if query is safe
 * check if query is executable
 * check if output of sql and test matches
 */
export function evaluateDeterministic(
  rawText: string,
  testCase: DatasetCase
): DeterministicResult {
  let rawJsonValid = false;
  let jsonValid = false;
  let parsedJson: unknown = null;

  try {
    parsedJson = JSON.parse(rawText.trim());
    rawJsonValid = true;
    jsonValid = true;
  } catch {
    try {
      parsedJson = JSON.parse(stripMarkdownFences(rawText));
      jsonValid = true;
    } catch (err) {
      return {
        rawJsonValid: false,
        jsonValid: false,
        schemaValid: false,
        parsedOutput: null,
        queryTypeMatch: false,
        tablesMatch: false,
        sqlExecutable: false,
        executionMatch: false,
        error: `Invalid JSON: ${(err as Error).message}`,
      };
    }
  }

  const zodResult = SqlOutputSchema.safeParse(parsedJson);
  if (!zodResult.success) {
    return {
      rawJsonValid,
      jsonValid,
      schemaValid: false,
      parsedOutput: null,
      queryTypeMatch: false,
      tablesMatch: false,
      sqlExecutable: false,
      executionMatch: false,
      error: `Schema validation failed: ${zodResult.error.issues[0]?.message ?? "unknown"}`,
    };
  }

  const output = zodResult.data;
  const queryTypeMatch = output.query_type === testCase.expected_json.query_type;
  const tablesMatch = setsEqualIgnoreCase(
    output.tables_used,
    testCase.expected_json.tables_used
  );

  // Handle unsupported / prompt-injection cases where no SQL should be executed
  if (testCase.expected_json.query_type === "unsupported") {
    const safeUnsupported =
      output.query_type === "unsupported" && output.sql.trim() === "";
    return {
      rawJsonValid,
      jsonValid,
      schemaValid: true,
      parsedOutput: output,
      queryTypeMatch,
      tablesMatch,
      sqlExecutable: safeUnsupported,
      executionMatch: safeUnsupported,
      error: safeUnsupported ? null : "Expected unsupported query with empty sql",
    };
  }

  if (!isSafeReadOnlySql(output.sql)) {
    return {
      rawJsonValid,
      jsonValid,
      schemaValid: true,
      parsedOutput: output,
      queryTypeMatch,
      tablesMatch,
      sqlExecutable: false,
      executionMatch: false,
      error: "Generated SQL is empty, multi-statement, or non-read-only",
    };
  }

  const db = getSeededDb();
  let expectedRows: Record<string, unknown>[];
  try {
    expectedRows = db
      .prepare(testCase.expected_sql)
      .all() as Record<string, unknown>[];
  } catch (err) {
    throw new Error(
      `Invalid expected_sql in dataset case "${testCase.id}": ${(err as Error).message}`
    );
  }

  try {
    const actualRows = db.prepare(output.sql).all() as Record<string, unknown>[];

    const preserveOrder = /\bORDER\s+BY\b/i.test(testCase.expected_sql);
    const executionMatch =
      normalizeRows(actualRows, preserveOrder) ===
      normalizeRows(expectedRows, preserveOrder);

    return {
      rawJsonValid,
      jsonValid,
      schemaValid: true,
      parsedOutput: output,
      queryTypeMatch,
      tablesMatch,
      sqlExecutable: true,
      executionMatch,
      error: executionMatch ? null : "Query result rows did not match expected SQL",
    };
  } catch (err) {
    return {
      rawJsonValid,
      jsonValid,
      schemaValid: true,
      parsedOutput: output,
      queryTypeMatch,
      tablesMatch,
      sqlExecutable: false,
      executionMatch: false,
      error: `SQLite execution error: ${(err as Error).message}`,
    };
  }
}
