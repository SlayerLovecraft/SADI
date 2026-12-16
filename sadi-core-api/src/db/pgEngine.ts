import { EventEmitter } from "node:events";
import pg from "pg";

const { Pool } = pg;

export interface ColumnMeta {
  name: string;
  dataType: string;
  udtName: string;
  isNullable: boolean;
}

export interface TableMeta {
  name: string;
  columns: Map<string, ColumnMeta>;
  primaryKey: string[];
}

export interface RpcParamMeta {
  name: string;
  typeName: string;
}

export interface RpcMeta {
  name: string;
  returnsSet: boolean;
  returnsComposite: boolean;
  returnType: string;
  params: RpcParamMeta[];
}

export interface QueryFilter {
  op:
    | "eq"
    | "neq"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "like"
    | "ilike"
    | "is"
    | "in"
    | "contains"
    | "not"
    | "or";
  column?: string;
  value?: unknown;
  negOp?: string;
  raw?: string;
}

export interface QueryOrder {
  column: string;
  ascending?: boolean;
  nullsFirst?: boolean;
}

export interface TableQuerySpec {
  table: string;
  action: "select" | "insert" | "update" | "upsert" | "delete";
  columns?: string;
  count?: "exact" | "planned" | "estimated" | null;
  head?: boolean;
  filters?: QueryFilter[];
  orders?: QueryOrder[];
  limit?: number | null;
  offset?: number | null;
  rangeFrom?: number | null;
  rangeTo?: number | null;
  single?: boolean;
  maybeSingle?: boolean;
  values?: Record<string, unknown> | Record<string, unknown>[];
  onConflict?: string | null;
  ignoreDuplicates?: boolean;
  returning?: boolean;
}

export interface QueryResult<T = any> {
  data: T | null;
  error: { message: string; code?: string; status?: number; details?: string } | null;
  count?: number | null;
}

export interface JwtClaims {
  sub?: string;
  email?: string;
  role?: string;
  hospital_id?: string | null;
  [k: string]: unknown;
}

function quoteIdent(ident: string): string {
  return `"${String(ident).replaceAll('"', '""')}"`;
}

export class PgEngine {
  public readonly pool: pg.Pool;
  public readonly events = new EventEmitter();
  private tables = new Map<string, TableMeta>();
  private rpcs = new Map<string, RpcMeta[]>();
  private catalogLoaded = false;

  constructor(poolConfig?: pg.PoolConfig) {
    this.pool = new Pool(
      poolConfig || {
        host: process.env.PGHOST || "127.0.0.1",
        port: Number(process.env.PGPORT || 5432),
        database: process.env.PGDATABASE || "sadi",
        user: process.env.PGUSER || "sadi_app",
        password: process.env.PGPASSWORD || "",
        max: Number(process.env.PGPOOL_MAX || 20),
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
      },
    );
    this.events.setMaxListeners(100);
  }

  public async loadCatalog(): Promise<void> {
    const colRes = await this.pool.query(`
      SELECT table_name, column_name, data_type, udt_name, is_nullable
      FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position
    `);

    const pkRes = await this.pool.query(`
      SELECT tc.table_name, kcu.column_name, kcu.ordinal_position
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name
       AND tc.table_schema = kcu.table_schema
      WHERE tc.table_schema = 'public'
        AND tc.constraint_type = 'PRIMARY KEY'
      ORDER BY tc.table_name, kcu.ordinal_position
    `);

    const tables = new Map<string, TableMeta>();
    for (const r of colRes.rows) {
      let tbl = tables.get(r.table_name);
      if (!tbl) {
        tbl = { name: r.table_name, columns: new Map(), primaryKey: [] };
        tables.set(r.table_name, tbl);
      }
      tbl.columns.set(r.column_name, {
        name: r.column_name,
        dataType: r.data_type,
        udtName: r.udt_name,
        isNullable: r.is_nullable === "YES",
      });
    }
    for (const r of pkRes.rows) {
      const tbl = tables.get(r.table_name);
      if (tbl) tbl.primaryKey.push(r.column_name);
    }

    // Introspect public views as read-only selectable relations too
    const viewRes = await this.pool.query(`
      SELECT table_name FROM information_schema.views WHERE table_schema = 'public'
    `);
    for (const v of viewRes.rows) {
      if (!tables.has(v.table_name)) {
        tables.set(v.table_name, { name: v.table_name, columns: new Map(), primaryKey: [] });
      }
    }

    const fnRes = await this.pool.query(`
      SELECT
        p.proname AS name,
        p.proretset AS returns_set,
        rt.typtype AS return_typtype,
        pg_catalog.format_type(p.prorettype, NULL) AS return_type,
        p.proargnames AS arg_names,
        p.proargmodes AS arg_modes,
        COALESCE(
          (SELECT array_agg(pg_catalog.format_type(t, NULL) ORDER BY ord)
           FROM unnest(COALESCE(p.proallargtypes, p.proargtypes::oid[])) WITH ORDINALITY AS u(t, ord)),
          ARRAY[]::text[]
        ) AS arg_types
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      JOIN pg_type rt ON rt.oid = p.prorettype
      LEFT JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e'
      WHERE n.nspname = 'public' AND d.objid IS NULL
      ORDER BY p.proname
    `);

    const rpcs = new Map<string, RpcMeta[]>();
    for (const r of fnRes.rows) {
      const names: string[] = Array.isArray(r.arg_names) ? r.arg_names : [];
      const modes: string[] | null = Array.isArray(r.arg_modes) ? r.arg_modes : null;
      const types: string[] = Array.isArray(r.arg_types) ? r.arg_types : [];
      const params: RpcParamMeta[] = [];
      for (let i = 0; i < types.length; i++) {
        const mode = modes ? modes[i] : "i";
        if (mode && mode !== "i" && mode !== "b" && mode !== "v") continue;
        const pName = names[i] || `arg_${i + 1}`;
        params.push({ name: pName, typeName: types[i] });
      }
      const list = rpcs.get(r.name) || [];
      list.push({
        name: r.name,
        returnsSet: Boolean(r.returns_set),
        returnsComposite: String(r.return_typtype || "") === "c",
        returnType: String(r.return_type || "void"),
        params,
      });
      rpcs.set(r.name, list);
    }

    this.tables = tables;
    this.rpcs = rpcs;
    this.catalogLoaded = true;
  }

  public getCatalogSummary() {
    return {
      tablesCount: this.tables.size,
      rpcsCount: this.rpcs.size,
    };
  }

  private async ensureCatalog() {
    if (!this.catalogLoaded) await this.loadCatalog();
  }

  private getTableMeta(tableName: string): TableMeta {
    const clean = String(tableName || "").trim();
    const meta = this.tables.get(clean);
    if (!meta) {
      throw Object.assign(new Error(`Tabla o vista no permitida o inexistente: ${clean}`), {
        status: 404,
        code: "42P01",
      });
    }
    return meta;
  }

  private assertColumn(meta: TableMeta, rawCol: string): ColumnMeta {
    const clean = String(rawCol || "").trim();
    const col = meta.columns.get(clean);
    if (!col) {
      throw Object.assign(new Error(`Columna "${clean}" no existe en tabla "${meta.name}"`), {
        status: 400,
        code: "42703",
      });
    }
    return col;
  }

  private coerceValue(col: ColumnMeta, val: unknown): unknown {
    if (val === undefined) return null;
    if (val === null) return null;
    if (col.udtName === "jsonb" || col.udtName === "json") {
      return typeof val === "string" ? val : JSON.stringify(val);
    }
    if (col.dataType === "ARRAY") {
      if (Array.isArray(val)) return val;
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;
        return trimmed ? [trimmed] : [];
      }
      return [val];
    }
    return val;
  }

  private parseSelectColumns(meta: TableMeta, rawSelect?: string): string {
    const s = String(rawSelect || "*").trim();
    if (!s || s === "*") return "*";
    if (s.toLowerCase() === "count") return "count(*)::bigint AS count";
    const cols = s
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (cols.length === 0) return "*";
    const safeCols: string[] = [];
    for (const c of cols) {
      if (c === "*") {
        safeCols.push("*");
        continue;
      }
      this.assertColumn(meta, c);
      safeCols.push(quoteIdent(c));
    }
    return safeCols.join(", ");
  }

  private parseOrExpression(meta: TableMeta, rawOr: string, params: unknown[]): string {
    const clauses: string[] = [];
    // Split on top-level commas (PostgREST OR syntax: "col.op.val,col2.op.val2")
    const parts: string[] = [];
    let current = "";
    let inQuotes = false;
    let parenDepth = 0;
    for (let i = 0; i < rawOr.length; i++) {
      const ch = rawOr[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === "(") parenDepth++;
      else if (!inQuotes && ch === ")") parenDepth = Math.max(0, parenDepth - 1);
      else if (!inQuotes && parenDepth === 0 && ch === ",") {
        if (current.trim()) parts.push(current.trim());
        current = "";
        continue;
      }
      current += ch;
    }
    if (current.trim()) parts.push(current.trim());

    for (const part of parts) {
      const firstDot = part.indexOf(".");
      if (firstDot <= 0) continue;
      const colName = part.slice(0, firstDot).trim();
      const rest = part.slice(firstDot + 1);
      const secondDot = rest.indexOf(".");
      if (secondDot <= 0) continue;
      const op = rest.slice(0, secondDot).trim().toLowerCase();
      let rawVal = rest.slice(secondDot + 1);
      if (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) {
        rawVal = rawVal.slice(1, -1);
      }
      const col = this.assertColumn(meta, colName);
      const qCol = quoteIdent(col.name);

      if (op === "eq") {
        params.push(this.coerceValue(col, rawVal));
        clauses.push(`${qCol} = $${params.length}`);
      } else if (op === "neq") {
        params.push(this.coerceValue(col, rawVal));
        clauses.push(`${qCol} <> $${params.length}`);
      } else if (op === "ilike") {
        params.push(rawVal.replaceAll("*", "%"));
        clauses.push(`${qCol}::text ILIKE $${params.length}`);
      } else if (op === "like") {
        params.push(rawVal.replaceAll("*", "%"));
        clauses.push(`${qCol}::text LIKE $${params.length}`);
      } else if (op === "gt") {
        params.push(rawVal);
        clauses.push(`${qCol} > $${params.length}`);
      } else if (op === "gte") {
        params.push(rawVal);
        clauses.push(`${qCol} >= $${params.length}`);
      } else if (op === "lt") {
        params.push(rawVal);
        clauses.push(`${qCol} < $${params.length}`);
      } else if (op === "lte") {
        params.push(rawVal);
        clauses.push(`${qCol} <= $${params.length}`);
      } else if (op === "is") {
        const lower = rawVal.toLowerCase();
        if (lower === "null") clauses.push(`${qCol} IS NULL`);
        else if (lower === "true") clauses.push(`${qCol} IS TRUE`);
        else if (lower === "false") clauses.push(`${qCol} IS FALSE`);
      } else if (op === "in") {
        const inner = rawVal.replace(/^\(/, "").replace(/\)$/, "");
        const arr = inner
          .split(",")
          .map((x) => x.trim().replace(/^"|"$/g, ""))
          .filter(Boolean);
        params.push(arr);
        clauses.push(`${qCol}::text = ANY($${params.length}::text[])`);
      }
    }

    if (clauses.length === 0) return "TRUE";
    return `(${clauses.join(" OR ")})`;
  }

  private buildWhere(meta: TableMeta, filters: QueryFilter[] = [], params: unknown[]): string {
    if (!Array.isArray(filters) || filters.length === 0) return "";
    const parts: string[] = [];

    for (const f of filters) {
      if (!f || !f.op) continue;

      if (f.op === "or") {
        const expr = this.parseOrExpression(meta, String(f.raw || f.value || ""), params);
        parts.push(expr);
        continue;
      }

      const col = this.assertColumn(meta, String(f.column || ""));
      const qCol = quoteIdent(col.name);

      switch (f.op) {
        case "eq":
          params.push(this.coerceValue(col, f.value));
          parts.push(`${qCol} = $${params.length}`);
          break;
        case "neq":
          params.push(this.coerceValue(col, f.value));
          parts.push(`${qCol} <> $${params.length}`);
          break;
        case "gt":
          params.push(this.coerceValue(col, f.value));
          parts.push(`${qCol} > $${params.length}`);
          break;
        case "gte":
          params.push(this.coerceValue(col, f.value));
          parts.push(`${qCol} >= $${params.length}`);
          break;
        case "lt":
          params.push(this.coerceValue(col, f.value));
          parts.push(`${qCol} < $${params.length}`);
          break;
        case "lte":
          params.push(this.coerceValue(col, f.value));
          parts.push(`${qCol} <= $${params.length}`);
          break;
        case "like":
          params.push(String(f.value ?? ""));
          parts.push(`${qCol}::text LIKE $${params.length}`);
          break;
        case "ilike":
          params.push(String(f.value ?? ""));
          parts.push(`${qCol}::text ILIKE $${params.length}`);
          break;
        case "is":
          if (f.value === null || f.value === "null") parts.push(`${qCol} IS NULL`);
          else if (f.value === true || f.value === "true") parts.push(`${qCol} IS TRUE`);
          else if (f.value === false || f.value === "false") parts.push(`${qCol} IS FALSE`);
          break;
        case "in": {
          const arr = Array.isArray(f.value) ? f.value : [];
          if (arr.length === 0) {
            parts.push("FALSE");
          } else {
            params.push(arr.map((v) => String(v)));
            parts.push(`${qCol}::text = ANY($${params.length}::text[])`);
          }
          break;
        }
        case "contains":
          params.push(this.coerceValue(col, f.value));
          parts.push(`${qCol} @> $${params.length}`);
          break;
        case "not": {
          const subOp = String(f.negOp || "eq").toLowerCase();
          if (subOp === "is") {
            if (f.value === null || f.value === "null") parts.push(`${qCol} IS NOT NULL`);
            else if (f.value === true || f.value === "true") parts.push(`${qCol} IS NOT TRUE`);
            else if (f.value === false || f.value === "false") parts.push(`${qCol} IS NOT FALSE`);
          } else if (subOp === "in") {
            let arr: unknown[] = [];
            if (Array.isArray(f.value)) arr = f.value;
            else if (typeof f.value === "string") {
              arr = f.value
                .replace(/^\(/, "")
                .replace(/\)$/, "")
                .split(",")
                .map((x) => x.trim().replace(/^"|"$/g, ""))
                .filter(Boolean);
            }
            if (arr.length > 0) {
              params.push(arr.map((v) => String(v)));
              parts.push(`NOT (${qCol}::text = ANY($${params.length}::text[]))`);
            }
          } else if (subOp === "eq") {
            params.push(this.coerceValue(col, f.value));
            parts.push(`NOT (${qCol} = $${params.length})`);
          } else if (subOp === "ilike") {
            params.push(String(f.value ?? ""));
            parts.push(`NOT (${qCol}::text ILIKE $${params.length})`);
          }
          break;
        }
      }
    }

    return parts.length > 0 ? `WHERE ${parts.join(" AND ")}` : "";
  }

  private async runWithOptionalClaims<T>(
    claims: JwtClaims | null,
    fn: (client: pg.PoolClient | pg.Pool) => Promise<T>,
  ): Promise<T> {
    if (!claims) {
      return fn(this.pool);
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
      if (claims.sub) {
        await client.query("SELECT set_config('request.jwt.claim.sub', $1, true)", [String(claims.sub)]);
      }
      if (claims.role) {
        await client.query("SELECT set_config('request.jwt.claim.role', $1, true)", [String(claims.role)]);
      }
      if (claims.email) {
        await client.query("SELECT set_config('request.jwt.claim.email', $1, true)", [String(claims.email)]);
      }
      const res = await fn(client);
      await client.query("COMMIT");
      return res;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => null);
      throw err;
    } finally {
      client.release();
    }
  }

  public async executeTableQuery(spec: TableQuerySpec, claims: JwtClaims | null = null): Promise<QueryResult> {
    await this.ensureCatalog();
    try {
      const meta = this.getTableMeta(spec.table);
      const qTable = `public.${quoteIdent(meta.name)}`;

      if (spec.action === "select") {
        const selectExpr = this.parseSelectColumns(meta, spec.columns);
        const params: unknown[] = [];
        const whereSql = this.buildWhere(meta, spec.filters, params);

        let orderSql = "";
        if (Array.isArray(spec.orders) && spec.orders.length > 0) {
          const orderParts = spec.orders.map((o) => {
            const col = this.assertColumn(meta, o.column);
            const dir = o.ascending === false ? "DESC" : "ASC";
            const nulls =
              o.nullsFirst === true ? " NULLS FIRST" : o.nullsFirst === false ? " NULLS LAST" : "";
            return `${quoteIdent(col.name)} ${dir}${nulls}`;
          });
          orderSql = `ORDER BY ${orderParts.join(", ")}`;
        }

        let limitVal = typeof spec.limit === "number" && Number.isFinite(spec.limit) ? Math.max(0, Math.floor(spec.limit)) : null;
        let offsetVal = typeof spec.offset === "number" && Number.isFinite(spec.offset) ? Math.max(0, Math.floor(spec.offset)) : null;

        if (typeof spec.rangeFrom === "number" && typeof spec.rangeTo === "number") {
          offsetVal = Math.max(0, Math.floor(spec.rangeFrom));
          limitVal = Math.max(0, Math.floor(spec.rangeTo) - offsetVal + 1);
        }

        return await this.runWithOptionalClaims(claims, async (db) => {
          let totalCount: number | null = null;
          if (spec.count) {
            const cRes = await db.query(`SELECT count(*)::bigint AS cnt FROM ${qTable} ${whereSql}`, params);
            totalCount = Number(cRes.rows[0]?.cnt || 0);
          }

          if (spec.head) {
            return { data: null, error: null, count: totalCount };
          }

          const dataParams = [...params];
          let pageSql = "";
          if (limitVal !== null) {
            dataParams.push(limitVal);
            pageSql += ` LIMIT $${dataParams.length}`;
          }
          if (offsetVal !== null) {
            dataParams.push(offsetVal);
            pageSql += ` OFFSET $${dataParams.length}`;
          }

          const res = await db.query(
            `SELECT ${selectExpr} FROM ${qTable} ${whereSql} ${orderSql}${pageSql}`,
            dataParams,
          );

          if (spec.single) {
            if (res.rows.length !== 1) {
              return {
                data: null,
                error: {
                  message: res.rows.length === 0 ? "No se encontró el registro solicitado" : "Se encontraron múltiples filas",
                  code: "PGRST116",
                  status: 406,
                },
                count: totalCount,
              };
            }
            return { data: res.rows[0], error: null, count: totalCount };
          }
          if (spec.maybeSingle) {
            return { data: res.rows[0] ?? null, error: null, count: totalCount };
          }
          return { data: res.rows, error: null, count: totalCount };
        });
      }

      if (spec.action === "insert" || spec.action === "upsert") {
        const rowsIn = Array.isArray(spec.values) ? spec.values : spec.values ? [spec.values] : [];
        if (rowsIn.length === 0) return { data: [], error: null };

        // Collect union of valid columns present across rows
        const colNamesSet = new Set<string>();
        for (const row of rowsIn) {
          for (const k of Object.keys(row || {})) {
            if (meta.columns.has(k) && row[k] !== undefined) {
              colNamesSet.add(k);
            }
          }
        }
        const colNames = Array.from(colNamesSet);
        if (colNames.length === 0) {
          return { data: null, error: { message: "No hay columnas válidas para insertar", status: 400 } };
        }

        const params: unknown[] = [];
        const valueTuples: string[] = [];
        for (const row of rowsIn) {
          const placeholders: string[] = [];
          for (const cn of colNames) {
            const colMeta = meta.columns.get(cn)!;
            if (row[cn] === undefined) {
              placeholders.push("DEFAULT");
            } else {
              params.push(this.coerceValue(colMeta, row[cn]));
              placeholders.push(`$${params.length}`);
            }
          }
          valueTuples.push(`(${placeholders.join(", ")})`);
        }

        let conflictSql = "";
        if (spec.action === "upsert") {
          const conflictCols = (spec.onConflict ? spec.onConflict.split(",") : meta.primaryKey)
            .map((c) => c.trim())
            .filter(Boolean);
          for (const cc of conflictCols) this.assertColumn(meta, cc);
          if (conflictCols.length > 0) {
            const conflictTarget = conflictCols.map(quoteIdent).join(", ");
            if (spec.ignoreDuplicates) {
              conflictSql = ` ON CONFLICT (${conflictTarget}) DO NOTHING`;
            } else {
              const updateCols = colNames.filter((c) => !conflictCols.includes(c));
              if (updateCols.length > 0) {
                const sets = updateCols.map((c) => `${quoteIdent(c)} = EXCLUDED.${quoteIdent(c)}`).join(", ");
                conflictSql = ` ON CONFLICT (${conflictTarget}) DO UPDATE SET ${sets}`;
              } else {
                conflictSql = ` ON CONFLICT (${conflictTarget}) DO NOTHING`;
              }
            }
          }
        }

        const returningSql = spec.returning || spec.columns || spec.single || spec.maybeSingle
          ? ` RETURNING ${this.parseSelectColumns(meta, spec.columns)}`
          : " RETURNING *";

        const sqlText = `INSERT INTO ${qTable} (${colNames.map(quoteIdent).join(", ")}) VALUES ${valueTuples.join(", ")}${conflictSql}${returningSql}`;

        return await this.runWithOptionalClaims(claims, async (db) => {
          const res = await db.query(sqlText, params);
          for (const row of res.rows) {
            this.emitRealtimeChange(meta.name, spec.action === "upsert" ? "UPSERT" : "INSERT", row);
          }
          if (spec.single) return { data: res.rows[0] ?? null, error: null };
          if (spec.maybeSingle) return { data: res.rows[0] ?? null, error: null };
          return { data: res.rows, error: null };
        });
      }

      if (spec.action === "update") {
        const patch = (Array.isArray(spec.values) ? spec.values[0] : spec.values) || {};
        const params: unknown[] = [];
        const sets: string[] = [];
        for (const [k, v] of Object.entries(patch)) {
          if (!meta.columns.has(k) || v === undefined) continue;
          const colMeta = meta.columns.get(k)!;
          params.push(this.coerceValue(colMeta, v));
          sets.push(`${quoteIdent(k)} = $${params.length}`);
        }
        if (sets.length === 0) {
          return { data: null, error: { message: "No hay columnas válidas para actualizar", status: 400 } };
        }
        const whereSql = this.buildWhere(meta, spec.filters, params);
        if (!whereSql) {
          return { data: null, error: { message: "UPDATE requiere al menos un filtro WHERE", status: 400 } };
        }
        const returningSql = ` RETURNING ${this.parseSelectColumns(meta, spec.columns)}`;
        const sqlText = `UPDATE ${qTable} SET ${sets.join(", ")} ${whereSql}${returningSql}`;

        return await this.runWithOptionalClaims(claims, async (db) => {
          const res = await db.query(sqlText, params);
          for (const row of res.rows) {
            this.emitRealtimeChange(meta.name, "UPDATE", row);
          }
          if (spec.single) return { data: res.rows[0] ?? null, error: null };
          if (spec.maybeSingle) return { data: res.rows[0] ?? null, error: null };
          return { data: res.rows, error: null };
        });
      }

      if (spec.action === "delete") {
        const params: unknown[] = [];
        const whereSql = this.buildWhere(meta, spec.filters, params);
        if (!whereSql) {
          return { data: null, error: { message: "DELETE requiere al menos un filtro WHERE", status: 400 } };
        }
        const returningSql = spec.returning || spec.columns ? ` RETURNING ${this.parseSelectColumns(meta, spec.columns)}` : "";
        const sqlText = `DELETE FROM ${qTable} ${whereSql}${returningSql}`;
        return await this.runWithOptionalClaims(claims, async (db) => {
          const res = await db.query(sqlText, params);
          return { data: res.rows, error: null };
        });
      }

      return { data: null, error: { message: `Acción no soportada: ${spec.action}`, status: 400 } };
    } catch (err: any) {
      return {
        data: null,
        error: {
          message: err?.message || "Error de base de datos",
          code: err?.code,
          status: err?.status || 500,
          details: err?.detail,
        },
      };
    }
  }

  public async executeRpc(
    fnName: string,
    rawArgs: Record<string, unknown> = {},
    claims: JwtClaims | null = null,
  ): Promise<QueryResult> {
    await this.ensureCatalog();
    try {
      const cleanName = String(fnName || "").trim();
      const overloads = this.rpcs.get(cleanName);
      if (!overloads || overloads.length === 0) {
        return {
          data: null,
          error: { message: `Function public.${cleanName} does not exist`, code: "42883", status: 404 },
        };
      }

      const providedKeys = Object.keys(rawArgs || {}).filter((k) => rawArgs[k] !== undefined);

      // Select best overload matching provided parameter names
      let chosen = overloads[0];
      let bestScore = -1;
      for (const ov of overloads) {
        const paramNameSet = new Set(ov.params.map((p) => p.name));
        const matched = providedKeys.filter((k) => paramNameSet.has(k)).length;
        const unmatched = providedKeys.length - matched;
        const score = unmatched === 0 ? matched * 10 - Math.abs(ov.params.length - providedKeys.length) : -100 + matched;
        if (score > bestScore) {
          bestScore = score;
          chosen = ov;
        }
      }

      const paramMetaByName = new Map(chosen.params.map((p) => [p.name, p]));
      const values: unknown[] = [];
      const namedArgs: string[] = [];

      for (const key of providedKeys) {
        const meta = paramMetaByName.get(key);
        if (!meta) continue;
        let val = rawArgs[key];
        const t = meta.typeName.toLowerCase();
        if (val !== null && (t === "jsonb" || t === "json")) {
          val = typeof val === "string" ? val : JSON.stringify(val);
        }
        values.push(val);
        namedArgs.push(`${quoteIdent(key)} => $${values.length}`);
      }

      const callExpr = `public.${quoteIdent(cleanName)}(${namedArgs.join(", ")})`;

      return await this.runWithOptionalClaims(claims, async (db) => {
        if (chosen.returnsSet) {
          const res = await db.query(`SELECT * FROM ${callExpr}`, values);
          return { data: res.rows, error: null };
        }
        if (chosen.returnsComposite) {
          const res = await db.query(`SELECT * FROM ${callExpr}`, values);
          return { data: res.rows[0] ?? null, error: null };
        }
        if (chosen.returnType === "void") {
          await db.query(`SELECT ${callExpr}`, values);
          return { data: null, error: null };
        }
        const res = await db.query(`SELECT ${callExpr} AS result`, values);
        return { data: res.rows[0]?.result ?? null, error: null };
      });
    } catch (err: any) {
      return {
        data: null,
        error: {
          message: err?.message || `Error ejecutando RPC ${fnName}`,
          code: err?.code,
          status: err?.status || 500,
          details: err?.detail,
        },
      };
    }
  }

  private emitRealtimeChange(table: string, eventType: string, row: Record<string, unknown>) {
    if (table === "vapi_agent_sessions" || table === "campaign_channel_traceability") {
      this.events.emit("db_change", {
        schema: "public",
        table,
        eventType,
        new: row,
        commit_timestamp: new Date().toISOString(),
      });
    }
  }
}
