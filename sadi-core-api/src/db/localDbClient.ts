import type { PgEngine, QueryFilter, QueryOrder, QueryResult, TableQuerySpec } from "./pgEngine.ts";

/**
 * Cliente interno compatible con la interfaz `.from() / .rpc()` respaldado 100% por
 * PostgreSQL 17 local vía `PgEngine` (CERO dependencias de Supabase ni tráfico externo).
 */
class LocalTableQueryBuilder implements PromiseLike<QueryResult> {
  private spec: TableQuerySpec;
  private engine: PgEngine;

  constructor(engine: PgEngine, table: string) {
    this.engine = engine;
    this.spec = {
      table,
      action: "select",
      filters: [],
      orders: [],
    };
  }

  select(columns = "*", opts?: { count?: "exact" | "planned" | "estimated"; head?: boolean }) {
    if (this.spec.action === "select") {
      this.spec.columns = columns;
      if (opts?.count) this.spec.count = opts.count;
      if (opts?.head) this.spec.head = opts.head;
    } else {
      this.spec.returning = true;
      this.spec.columns = columns;
    }
    return this;
  }

  insert(values: Record<string, unknown> | Record<string, unknown>[]) {
    this.spec.action = "insert";
    this.spec.values = values;
    return this;
  }

  update(values: Record<string, unknown>) {
    this.spec.action = "update";
    this.spec.values = values;
    return this;
  }

  upsert(
    values: Record<string, unknown> | Record<string, unknown>[],
    opts?: { onConflict?: string; ignoreDuplicates?: boolean },
  ) {
    this.spec.action = "upsert";
    this.spec.values = values;
    this.spec.onConflict = opts?.onConflict || null;
    this.spec.ignoreDuplicates = Boolean(opts?.ignoreDuplicates);
    return this;
  }

  delete() {
    this.spec.action = "delete";
    return this;
  }

  private pushFilter(f: QueryFilter) {
    this.spec.filters!.push(f);
    return this;
  }

  eq(column: string, value: unknown) { return this.pushFilter({ op: "eq", column, value }); }
  neq(column: string, value: unknown) { return this.pushFilter({ op: "neq", column, value }); }
  gt(column: string, value: unknown) { return this.pushFilter({ op: "gt", column, value }); }
  gte(column: string, value: unknown) { return this.pushFilter({ op: "gte", column, value }); }
  lt(column: string, value: unknown) { return this.pushFilter({ op: "lt", column, value }); }
  lte(column: string, value: unknown) { return this.pushFilter({ op: "lte", column, value }); }
  like(column: string, value: string) { return this.pushFilter({ op: "like", column, value }); }
  ilike(column: string, value: string) { return this.pushFilter({ op: "ilike", column, value }); }
  is(column: string, value: unknown) { return this.pushFilter({ op: "is", column, value }); }
  in(column: string, values: unknown[]) { return this.pushFilter({ op: "in", column, value: values }); }
  contains(column: string, value: unknown) { return this.pushFilter({ op: "contains", column, value }); }
  not(column: string, negOp: string, value: unknown) { return this.pushFilter({ op: "not", column, negOp, value }); }
  or(raw: string) { return this.pushFilter({ op: "or", raw }); }

  match(query: Record<string, unknown>) {
    for (const [k, v] of Object.entries(query || {})) {
      this.eq(k, v);
    }
    return this;
  }

  filter(column: string, op: string, value: unknown) {
    const normalized = String(op || "eq").toLowerCase();
    if (normalized.startsWith("not.")) {
      return this.not(column, normalized.slice(4), value);
    }
    return this.pushFilter({ op: normalized as QueryFilter["op"], column, value });
  }

  order(column: string, opts?: { ascending?: boolean; nullsFirst?: boolean }) {
    const o: QueryOrder = {
      column,
      ascending: opts?.ascending !== false,
      nullsFirst: opts?.nullsFirst,
    };
    this.spec.orders!.push(o);
    return this;
  }

  limit(n: number) {
    this.spec.limit = n;
    return this;
  }

  range(from: number, to: number) {
    this.spec.rangeFrom = from;
    this.spec.rangeTo = to;
    return this;
  }

  single() {
    this.spec.single = true;
    return this;
  }

  maybeSingle() {
    this.spec.maybeSingle = true;
    return this;
  }

  private exec(): Promise<QueryResult> {
    return this.engine.executeTableQuery(this.spec);
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<QueryResult | TResult> {
    return this.exec().catch(onrejected);
  }
}

export interface LocalDbClient {
  from: (table: string) => LocalTableQueryBuilder;
  rpc: (fnName: string, params?: Record<string, unknown>) => Promise<QueryResult>;
}

export function createLocalDbClient(engine: PgEngine): LocalDbClient {
  return {
    from: (table: string) => new LocalTableQueryBuilder(engine, table),
    rpc: (fnName: string, params: Record<string, unknown> = {}) => engine.executeRpc(fnName, params),
  };
}
