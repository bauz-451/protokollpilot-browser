/**
 * SQLite im Browser (sql.js, WebAssembly) mit der Schnittstelle von
 * Cloudflare D1, damit die bestehende Protokoll-API unverändert läuft.
 * Die Datenbank wird nach jeder Änderung verschlüsselt in IndexedDB abgelegt.
 */
import initSqlJs, { type Database, type SqlValue } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm-browser.wasm?url";
import journal from "../../drizzle/meta/_journal.json";
import { getDecrypted, putEncrypted } from "./vault";

const migrationFiles = import.meta.glob("../../drizzle/*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const DB_BLOB = "database";

type Row = Record<string, unknown>;
export type D1Result = { results: Row[]; meta: { changes: number } };

export class LocalD1 {
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private persisting: Promise<void> = Promise.resolve();
  constructor(private db: Database) {}

  prepare(sql: string) { return new Statement(this, sql, []); }

  async batch(statements: Statement[]) {
    // Ohne await zwischen den Anweisungen, damit keine andere Anfrage hineinläuft.
    this.db.exec("BEGIN");
    try {
      const results = statements.map((statement) => statement.execute());
      this.db.exec("COMMIT");
      this.schedulePersist();
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** @internal */
  query(sql: string, args: unknown[]): D1Result {
    const statement = this.db.prepare(sql);
    try {
      statement.bind(args.map(toSql));
      const results: Row[] = [];
      while (statement.step()) results.push(statement.getAsObject());
      return { results, meta: { changes: this.db.getRowsModified() } };
    } finally {
      statement.free();
    }
  }

  schedulePersist() {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => { this.persistTimer = null; void this.flush(); }, 200);
  }

  /** Schreibt den aktuellen Stand sofort verschlüsselt weg. */
  flush() {
    if (this.persistTimer) { clearTimeout(this.persistTimer); this.persistTimer = null; }
    const snapshot = this.db.export();
    this.persisting = this.persisting.catch(() => {}).then(() => putEncrypted(DB_BLOB, snapshot));
    return this.persisting;
  }
}

class Statement {
  constructor(private owner: LocalD1, private sql: string, private args: unknown[]) {}
  bind(...values: unknown[]) { return new Statement(this.owner, this.sql, values); }
  async first<T = Row>(): Promise<T | null> { return (this.owner.query(this.sql, this.args).results[0] as T) ?? null; }
  async all<T = Row>() { return { results: this.owner.query(this.sql, this.args).results as T[] }; }
  async run() { const result = this.execute(); this.owner.schedulePersist(); return result; }
  /** @internal */
  execute() { const { meta } = this.owner.query(this.sql, this.args); return { meta }; }
}

function toSql(value: unknown): SqlValue {
  if (value === undefined) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  return value as SqlValue;
}

function applyMigrations(db: Database) {
  db.exec("CREATE TABLE IF NOT EXISTS __local_migrations (tag TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  for (const entry of journal.entries) {
    const done = db.exec("SELECT 1 FROM __local_migrations WHERE tag = ?", [entry.tag]);
    if (done.length) continue;
    const file = Object.entries(migrationFiles).find(([path]) => path.endsWith(`/${entry.tag}.sql`));
    if (!file) throw new Error(`Migration ${entry.tag} fehlt.`);
    db.exec("BEGIN");
    try {
      for (const sql of file[1].split("--> statement-breakpoint")) if (sql.trim()) db.exec(sql);
      db.exec("INSERT INTO __local_migrations (tag, applied_at) VALUES (?, ?)", [entry.tag, new Date().toISOString()]);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

let sqlReady: ReturnType<typeof initSqlJs> | null = null;

export async function openLocalDatabase() {
  sqlReady ??= initSqlJs({ locateFile: () => wasmUrl });
  const SQL = await sqlReady;
  const stored = await getDecrypted(DB_BLOB);
  const db = new SQL.Database(stored ?? undefined);
  db.exec("PRAGMA foreign_keys = ON");
  applyMigrations(db);
  const d1 = new LocalD1(db);
  await d1.flush();
  return d1;
}
