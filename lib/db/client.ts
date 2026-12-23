/**
 * Query builder over Cloudflare D1 with the supabase-js call style the routes
 * were written in: `await db.from(table).select(...).eq(...)` resolves to
 * `{ data, error, count, status }` and never throws. It covers what the app
 * uses, not all of PostgREST.
 *
 * Row lists travel as one JSON parameter (json_each) because D1 allows at most
 * 100 bound parameters per statement.
 */
import { fromRow, toColumn, toDbError, type D1Database, type DbError } from "./d1.ts";
import { OPERATIONS, type OperationName } from "./operations.ts";

/* Rows are untyped, as they were with the untyped supabase client. */
/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>;

export interface DbResult<T> {
  data: T | null;
  error: DbError | null;
  /** Rows matching the filters, when requested with `count: "exact"`. */
  count: number | null;
  status: number;
}

/** Tables whose updated_at follows every update. */
const TOUCHED_TABLES = new Set(["litvm_raffle_raffles", "litvm_raffle_users", "litvm_raffle_game_users"]);
/** Many-to-one relations usable as `alias:table(columns)` in select(). */
const RELATIONS: Record<string, string> = { litvm_raffle_raffles: "raffle_id" };

const COMPARISONS: Record<string, string> = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=" };

function name(identifier: string): string {
  const trimmed = identifier.trim();
  if (!/^[a-z_][a-z0-9_]*$/i.test(trimmed)) throw new Error(`Invalid identifier: ${identifier}`);
  return `[${trimmed}]`;
}

/** Split on commas that are not inside parentheses. */
const splitList = (list: string): string[] => list.split(/,(?![^(]*\))/).map((part) => part.trim());

class Query<T> implements PromiseLike<DbResult<T>> {
  private action: "select" | "insert" | "update" | "delete" = "select";
  private columns: string | null = null;
  private rows: Row[] = [];
  private conflict: { target: string; ignore: boolean } | null = null;
  private readonly filters: string[] = [];
  private readonly values: unknown[] = [];
  private readonly orders: string[] = [];
  private window: { limit: number; offset: number } | null = null;
  private counted = false;
  private head = false;
  private cardinality: "many" | "one" | "maybe" = "many";

  private readonly d1: D1Database;
  private readonly table: string;

  constructor(d1: D1Database, table: string) {
    this.d1 = d1;
    this.table = table;
  }

  /* ---- Actions ---- */

  select(columns = "*", options: { count?: "exact"; head?: boolean } = {}): this {
    this.columns = columns;
    this.counted = options.count === "exact";
    this.head = options.head ?? false;
    return this;
  }

  insert(rows: Row | Row[]): this {
    this.action = "insert";
    this.rows = Array.isArray(rows) ? rows : [rows];
    return this;
  }

  upsert(rows: Row | Row[], options: { onConflict: string; ignoreDuplicates?: boolean }): this {
    this.conflict = { target: options.onConflict, ignore: options.ignoreDuplicates ?? false };
    return this.insert(rows);
  }

  update(values: Row): this {
    this.action = "update";
    this.rows = [values];
    return this;
  }

  delete(): this {
    this.action = "delete";
    return this;
  }

  /* ---- Filters ---- */

  private compare(column: string, operator: string, value: unknown): this {
    this.filters.push(this.condition(column, operator, value));
    return this;
  }
  private condition(column: string, operator: string, value: unknown): string {
    this.values.push(toColumn(column.trim(), value));
    return `${name(column)} ${COMPARISONS[operator]} ?`;
  }
  eq(column: string, value: unknown): this {
    return this.compare(column, "eq", value);
  }
  neq(column: string, value: unknown): this {
    return this.compare(column, "neq", value);
  }
  gt(column: string, value: unknown): this {
    return this.compare(column, "gt", value);
  }
  gte(column: string, value: unknown): this {
    return this.compare(column, "gte", value);
  }
  lt(column: string, value: unknown): this {
    return this.compare(column, "lt", value);
  }
  lte(column: string, value: unknown): this {
    return this.compare(column, "lte", value);
  }
  in(column: string, values: readonly unknown[]): this {
    this.filters.push(`${name(column)} IN (SELECT value FROM json_each(?))`);
    this.values.push(JSON.stringify(values.map((value) => toColumn(column, value))));
    return this;
  }
  is(column: string, value: null): this {
    void value;
    this.filters.push(`${name(column)} IS NULL`);
    return this;
  }
  not(column: string, operator: "is", value: null): this {
    void operator;
    void value;
    this.filters.push(`${name(column)} IS NOT NULL`);
    return this;
  }
  /** Case-insensitive for ASCII, with % and _ as wildcards. */
  ilike(column: string, pattern: string): this {
    this.filters.push(`${name(column)} LIKE ? ESCAPE '\\'`);
    this.values.push(pattern);
    return this;
  }
  /** `a.is.null,b.lt.5`: conditions joined by OR. */
  or(conditions: string): this {
    const parts = splitList(conditions).map((condition) => {
      const [column, operator, ...rest] = condition.split(".");
      const value = rest.join(".");
      if (operator === "is" && value === "null") return `${name(column)} IS NULL`;
      if (!COMPARISONS[operator]) throw new Error(`Unsupported condition: ${condition}`);
      return this.condition(column, operator, value);
    });
    this.filters.push(`(${parts.join(" OR ")})`);
    return this;
  }

  /* ---- Shape ---- */

  order(column: string, options: { ascending?: boolean } = {}): this {
    this.orders.push(`${name(column)} ${options.ascending === false ? "DESC" : "ASC"}`);
    return this;
  }
  limit(count: number): this {
    this.window = { limit: count, offset: this.window?.offset ?? 0 };
    return this;
  }
  /** Both ends are inclusive. */
  range(from: number, to: number): this {
    this.window = { limit: Math.max(0, to - from + 1), offset: from };
    return this;
  }
  /** Exactly one row, otherwise error PGRST116. */
  single(): PromiseLike<DbResult<any>> {
    this.cardinality = "one";
    return this as unknown as PromiseLike<DbResult<any>>;
  }
  /** One row or null. */
  maybeSingle(): PromiseLike<DbResult<any>> {
    this.cardinality = "maybe";
    return this as unknown as PromiseLike<DbResult<any>>;
  }

  /* ---- Execution ---- */

  then<A = DbResult<T>, B = never>(
    onfulfilled?: ((value: DbResult<T>) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.run().then(onfulfilled, onrejected);
  }

  private where(): string {
    return this.filters.length ? ` WHERE ${this.filters.join(" AND ")}` : "";
  }

  private projection(): { sql: string; relations: string[] } {
    const relations: string[] = [];
    const sql = splitList(this.columns ?? "*").map((column) => {
      if (column === "*") return `${name(this.table)}.*`;
      const relation = /^(\w+):(\w+)\(([^)]*)\)$/.exec(column);
      if (!relation) return `${name(this.table)}.${name(column)}`;
      const [, alias, table, list] = relation;
      const key = RELATIONS[table];
      if (!key) throw new Error(`Unknown relation: ${table}`);
      relations.push(alias);
      const fields = splitList(list).map((field) => `'${field}', r.${name(field)}`);
      return `(SELECT json_object(${fields.join(", ")}) FROM ${name(table)} r WHERE r.id = ${name(this.table)}.${name(key)}) AS ${name(alias)}`;
    });
    return { sql: sql.join(", "), relations };
  }

  private statement(): string {
    const table = name(this.table);
    if (this.action === "select") {
      const order = this.orders.length ? ` ORDER BY ${this.orders.join(", ")}` : "";
      const window = this.window ? ` LIMIT ${Math.trunc(this.window.limit)} OFFSET ${Math.trunc(this.window.offset)}` : "";
      return `SELECT ${this.projection().sql} FROM ${table}${this.where()}${order}${window}`;
    }

    // Writes only return rows when select() was chained.
    const returning = ` RETURNING ${this.columns ? splitList(this.columns).map((c) => (c === "*" ? c : name(c))).join(", ") : "1"}`;
    if (this.action === "delete") return `DELETE FROM ${table}${this.where()}${returning}`;

    if (this.action === "update") {
      const values = { ...this.rows[0] };
      if (TOUCHED_TABLES.has(this.table)) values.updated_at = new Date().toISOString();
      const columns = Object.keys(values).filter((column) => values[column] !== undefined);
      // SET comes before WHERE, so its values do too.
      this.values.unshift(...columns.map((column) => toColumn(column, values[column])));
      return `UPDATE ${table} SET ${columns.map((column) => `${name(column)} = ?`).join(", ")}${this.where()}${returning}`;
    }

    const columns = [...new Set(this.rows.flatMap((row) => Object.keys(row).filter((column) => row[column] !== undefined)))];
    this.values.push(
      JSON.stringify(this.rows.map((row) => Object.fromEntries(columns.map((column) => [column, toColumn(column, row[column])])))),
    );
    const names = columns.map(name);
    const source = columns.map((column) => `json_extract(value, '$.${column}')`);
    let conflict = "";
    if (this.conflict) {
      const target = splitList(this.conflict.target);
      const updates = columns.filter((column) => !target.includes(column));
      conflict = ` ON CONFLICT (${target.map(name).join(", ")}) DO ${
        this.conflict.ignore || !updates.length
          ? "NOTHING"
          : `UPDATE SET ${updates.map((column) => `${name(column)} = excluded.${name(column)}`).join(", ")}`
      }`;
    }
    // "WHERE true" keeps SQLite from reading ON CONFLICT as a join condition.
    return `INSERT INTO ${table} (${names.join(", ")}) SELECT ${source.join(", ")} FROM json_each(?) WHERE true${conflict}${returning}`;
  }

  private async run(): Promise<DbResult<T>> {
    try {
      if (this.action === "insert" && !this.rows.length) return { data: null, error: null, count: null, status: 201 };

      let rows: Row[] = [];
      let count: number | null = null;
      if (!this.head) {
        const sql = this.statement();
        rows = (await this.d1.prepare(sql).bind(...this.values).all()).results;
      }
      if (this.counted) {
        if (this.head || this.window) {
          const sql = `SELECT COUNT(*) AS n FROM ${name(this.table)}${this.where()}`;
          count = Number((await this.d1.prepare(sql).bind(...this.values).all()).results[0].n);
        } else {
          count = rows.length;
        }
      }

      const status = this.action === "insert" ? 201 : 200;
      if (this.columns === null || this.head) return { data: null, error: null, count, status };

      const { relations } = this.projection();
      for (const row of rows) {
        fromRow(row);
        for (const alias of relations) row[alias] = row[alias] === null ? null : JSON.parse(row[alias]);
      }
      if (this.cardinality === "many") return { data: rows as T, error: null, count, status };
      if (rows.length === 1) return { data: rows[0] as T, error: null, count, status };
      if (rows.length === 0 && this.cardinality === "maybe") return { data: null, error: null, count, status };
      return {
        data: null,
        error: {
          code: "PGRST116",
          message: "JSON object requested, multiple (or no) rows returned",
          details: `The result contains ${rows.length} rows`,
          hint: null,
        },
        count: null,
        status: 406,
      };
    } catch (error) {
      return failure(error);
    }
  }
}

function failure(error: unknown): DbResult<never> {
  const dbError = toDbError(error);
  const status = dbError.code === "42P01" ? 404 : dbError.code === "23505" ? 409 : dbError.code === "XX000" ? 500 : 400;
  return { data: null, error: dbError, count: null, status };
}

export interface DbClient {
  from(table: string): Query<any[]>;
  rpc(operation: string, args?: Record<string, unknown>): PromiseLike<DbResult<any>>;
}

export function createDbClient(d1: D1Database): DbClient {
  return {
    from: (table) => new Query<any[]>(d1, table),
    async rpc(operation, args = {}) {
      try {
        const run = OPERATIONS[operation as OperationName] as
          | ((d1: D1Database, args: Record<string, unknown>) => Promise<unknown>)
          | undefined;
        if (!run) throw { code: "PGRST202", message: `Unknown operation: ${operation}`, details: null, hint: null } satisfies DbError;
        return { data: await run(d1, args), error: null, count: null, status: 200 };
      } catch (error) {
        return failure(error);
      }
    },
  };
}
