import { EventEmitter } from "node:events";
import pg from "pg";
import { mapDbErrorToSafeClientError } from "../security/securityMiddleware.ts";

const { Pool } = pg;

const SENSITIVE_COLUMNS = new Set([
  "password",
  "password_hash",
  "encrypted_password",
  "doctor_password",
  "support_notes",
]);

const MAX_CLIENT_SELECT_LIMIT = 5000;

const BLOCKED_CLIENT_RPCS = new Set([
  "doctor_login",
  "patient_login",
  "reset_patient_password",
  "create_patient_with_auth",
  "rebuild_all_patient_family_groups",
  "recompute_family_group_for_phone",
]);

const STAFF_ADMIN_ONLY_FIELDS = new Set([
  "rol",
  "cursos_vida_asignados",
  "grupos_riesgo_asignados",
  "solo_lectura",
  "puede_lanzar_llamadas",
  "puede_enviar_mensajes",
  "puede_crear_campanas",
  "puede_editar_pacientes",
  "is_active",
  "hospital_id",
]);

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
  appRole?: "super_admin" | "hospital_admin" | "operator" | "doctor" | "patient";
  hospital_id?: string | null;
  doctor_id?: string | null;
  patient_id?: string | null;
  sid?: string;
  jti?: string;
  kind?: string;
  [k: string]: unknown;
}

export interface ExecutionOptions {
  enforceClientPolicy?: boolean;
}

function stripSensitiveRow(row: any): any {
  if (!row || typeof row !== "object") return row;
  if (Array.isArray(row)) return row.map(stripSensitiveRow);
  let mutated = false;
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (SENSITIVE_COLUMNS.has(k)) {
      mutated = true;
      continue;
    }
    copy[k] = v;
  }
  return mutated ? copy : row;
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
  private lastCatalogReloadAt = 0;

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
        p.proargnames::text[] AS arg_names,
        p.proargmodes::text[] AS arg_modes,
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
    this.lastCatalogReloadAt = Date.now();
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

  private getSafeStarColumns(meta: TableMeta): string {
    if (meta.columns.size === 0) return "*";
    const cols: string[] = [];
    for (const colName of meta.columns.keys()) {
      if (SENSITIVE_COLUMNS.has(colName)) continue;
      cols.push(quoteIdent(colName));
    }
    return cols.length > 0 ? cols.join(", ") : "*";
  }

  private parseSelectColumns(meta: TableMeta, rawSelect?: string, excludeSensitive = false): string {
    const s = String(rawSelect || "*").trim();
    if (!s || s === "*") return excludeSensitive ? this.getSafeStarColumns(meta) : "*";
    if (s.toLowerCase() === "count") return "count(*)::bigint AS count";
    const cols = s
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (cols.length === 0) return excludeSensitive ? this.getSafeStarColumns(meta) : "*";
    const safeCols: string[] = [];
    for (const c of cols) {
      if (c === "*") {
        safeCols.push(excludeSensitive ? this.getSafeStarColumns(meta) : "*");
        continue;
      }
      if (excludeSensitive && SENSITIVE_COLUMNS.has(c)) {
        throw Object.assign(new Error("Acceso denegado a columna protegida"), {
          status: 403,
          code: "42501",
        });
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

  private assertNoSensitiveFilters(filters: QueryFilter[] = []): void {
    for (const f of filters) {
      if (!f) continue;
      if (f.column && SENSITIVE_COLUMNS.has(String(f.column).trim())) {
        throw Object.assign(new Error("Filtro no permitido sobre columna protegida"), {
          status: 403,
          code: "42501",
        });
      }
      if (f.op === "or" && typeof (f.raw || f.value) === "string") {
        const raw = String(f.raw || f.value);
        for (const sensitive of SENSITIVE_COLUMNS) {
          if (new RegExp(`(^|,)${sensitive}\\.`, "i").test(raw)) {
            throw Object.assign(new Error("Filtro no permitido sobre columna protegida"), {
              status: 403,
              code: "42501",
            });
          }
        }
      }
    }
  }

  public async executeTableQuery(
    spec: TableQuerySpec,
    claims: JwtClaims | null = null,
    options: ExecutionOptions = {},
  ): Promise<QueryResult> {
    const enforce = Boolean(options.enforceClientPolicy);
    return this._executeTableQueryInternal(spec, claims, enforce, false);
  }

  private async _executeTableQueryInternal(
    spec: TableQuerySpec,
    claims: JwtClaims | null,
    enforce: boolean,
    retriedAfterReload: boolean,
  ): Promise<QueryResult> {
    await this.ensureCatalog();
    try {
      if (enforce && !claims?.sub) {
        return {
          data: null,
          error: { message: "Autenticación requerida.", code: "401", status: 401 },
        };
      }

      const meta = this.getTableMeta(spec.table);
      const qTable = `public.${quoteIdent(meta.name)}`;
      const appRole = claims?.appRole || "hospital_admin";
      const isSuperAdmin = appRole === "super_admin";
      const tenantHospitalId = claims?.hospital_id ? String(claims.hospital_id) : null;

      // Políticas de aislamiento y autorización para tráfico HTTP cliente (BAC-001 / DATA-001)
      let effectiveFilters: QueryFilter[] = Array.isArray(spec.filters) ? [...spec.filters] : [];
      if (enforce) {
        this.assertNoSensitiveFilters(effectiveFilters);

        // Proteger tabla hospitals
        if (meta.name === "hospitals") {
          if (!isSuperAdmin && (spec.action === "insert" || spec.action === "upsert" || spec.action === "delete")) {
            return { data: null, error: { message: "No tienes permisos para realizar esta acción.", code: "42501", status: 403 } };
          }
          if (!isSuperAdmin && appRole === "doctor" && spec.action !== "select") {
            return { data: null, error: { message: "No tienes permisos para realizar esta acción.", code: "42501", status: 403 } };
          }
        }

        // Proteger tabla staff: solo hospital_admin / super_admin administran personal
        if (meta.name === "staff" && appRole === "doctor") {
          if (spec.action === "insert" || spec.action === "upsert" || spec.action === "delete") {
            return { data: null, error: { message: "No tienes permisos para administrar personal.", code: "42501", status: 403 } };
          }
          if (spec.action === "update") {
            const patchObj = (Array.isArray(spec.values) ? spec.values[0] : spec.values) || {};
            for (const key of Object.keys(patchObj)) {
              if (STAFF_ADMIN_ONLY_FIELDS.has(key)) {
                return { data: null, error: { message: "No tienes permisos para modificar privilegios de personal.", code: "42501", status: 403 } };
              }
            }
            if (claims?.doctor_id) {
              effectiveFilters.push({ op: "eq", column: "doctor_id", value: claims.doctor_id });
            }
          }
        }

        // Proteger rol patient (solo acceso a su propio registro)
        if (appRole === "patient") {
          if (meta.name === "patients") {
            if (spec.action !== "select" || !claims?.patient_id) {
              return { data: null, error: { message: "No tienes permisos para realizar esta acción.", code: "42501", status: 403 } };
            }
            effectiveFilters.push({ op: "eq", column: "patient_id", value: claims.patient_id });
          } else if (meta.columns.has("patient_id") && claims?.patient_id) {
            if (spec.action !== "select") {
              return { data: null, error: { message: "No tienes permisos para realizar esta acción.", code: "42501", status: 403 } };
            }
            effectiveFilters.push({ op: "eq", column: "patient_id", value: claims.patient_id });
          } else {
            return { data: null, error: { message: "No tienes permisos para acceder a este recurso.", code: "42501", status: 403 } };
          }
        }

        // Aislamiento estricto multi-hospital (tenant pinning) en toda tabla con hospital_id
        if (!isSuperAdmin && meta.columns.has("hospital_id")) {
          if (!tenantHospitalId) {
            return { data: null, error: { message: "Contexto institucional requerido.", code: "42501", status: 403 } };
          }
          if (spec.action === "select" || spec.action === "update" || spec.action === "delete") {
            effectiveFilters.push({ op: "eq", column: "hospital_id", value: tenantHospitalId });
          }
        }
      }

      if (spec.action === "select") {
        const selectExpr = this.parseSelectColumns(meta, spec.columns, enforce);
        const params: unknown[] = [];
        const whereSql = this.buildWhere(meta, effectiveFilters, params);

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

        // INJ-001: Tope estricto de filas en consultas HTTP cliente para prevenir agotamiento de memoria (DoS)
        if (enforce && !spec.head) {
          if (limitVal === null) {
            limitVal = MAX_CLIENT_SELECT_LIMIT;
          } else {
            limitVal = Math.min(limitVal, MAX_CLIENT_SELECT_LIMIT);
          }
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
          const rowsOut = enforce ? res.rows.map(stripSensitiveRow) : res.rows;

          if (spec.single) {
            if (rowsOut.length !== 1) {
              return {
                data: null,
                error: {
                  message: rowsOut.length === 0 ? "No se encontró el registro solicitado" : "Se encontraron múltiples filas",
                  code: "PGRST116",
                  status: 406,
                },
                count: totalCount,
              };
            }
            return { data: rowsOut[0], error: null, count: totalCount };
          }
          if (spec.maybeSingle) {
            return { data: rowsOut[0] ?? null, error: null, count: totalCount };
          }
          return { data: rowsOut, error: null, count: totalCount };
        });
      }

      if (spec.action === "insert" || spec.action === "upsert") {
        const rawRowsIn = Array.isArray(spec.values) ? spec.values : spec.values ? [spec.values] : [];
        if (rawRowsIn.length === 0) return { data: [], error: null };

        // Pin hospital_id en escrituras cliente multi-hospital
        const rowsIn = rawRowsIn.map((r) => {
          const copy = { ...(r || {}) };
          if (enforce && !isSuperAdmin && meta.columns.has("hospital_id") && tenantHospitalId) {
            copy.hospital_id = tenantHospitalId;
          }
          return copy;
        });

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
          ? ` RETURNING ${this.parseSelectColumns(meta, spec.columns, enforce)}`
          : ` RETURNING ${enforce ? this.getSafeStarColumns(meta) : "*"}`;

        const sqlText = `INSERT INTO ${qTable} (${colNames.map(quoteIdent).join(", ")}) VALUES ${valueTuples.join(", ")}${conflictSql}${returningSql}`;

        return await this.runWithOptionalClaims(claims, async (db) => {
          const res = await db.query(sqlText, params);
          const rowsOut = enforce ? res.rows.map(stripSensitiveRow) : res.rows;
          for (const row of rowsOut) {
            this.emitRealtimeChange(meta.name, spec.action === "upsert" ? "UPSERT" : "INSERT", row);
          }
          if (spec.single) return { data: rowsOut[0] ?? null, error: null };
          if (spec.maybeSingle) return { data: rowsOut[0] ?? null, error: null };
          return { data: rowsOut, error: null };
        });
      }

      if (spec.action === "update") {
        const rawPatch = (Array.isArray(spec.values) ? spec.values[0] : spec.values) || {};
        const patch: Record<string, unknown> = { ...rawPatch };
        if (enforce && !isSuperAdmin && meta.columns.has("hospital_id")) {
          // Impide reasignar registros a otro hospital
          delete patch.hospital_id;
        }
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
        const whereSql = this.buildWhere(meta, effectiveFilters, params);
        if (!whereSql) {
          return { data: null, error: { message: "UPDATE requiere al menos un filtro WHERE", status: 400 } };
        }
        const returningSql = ` RETURNING ${this.parseSelectColumns(meta, spec.columns, enforce)}`;
        const sqlText = `UPDATE ${qTable} SET ${sets.join(", ")} ${whereSql}${returningSql}`;

        return await this.runWithOptionalClaims(claims, async (db) => {
          const res = await db.query(sqlText, params);
          const rowsOut = enforce ? res.rows.map(stripSensitiveRow) : res.rows;
          for (const row of rowsOut) {
            this.emitRealtimeChange(meta.name, "UPDATE", row);
          }
          if (spec.single) return { data: rowsOut[0] ?? null, error: null };
          if (spec.maybeSingle) return { data: rowsOut[0] ?? null, error: null };
          return { data: rowsOut, error: null };
        });
      }

      if (spec.action === "delete") {
        const params: unknown[] = [];
        const whereSql = this.buildWhere(meta, effectiveFilters, params);
        if (!whereSql) {
          return { data: null, error: { message: "DELETE requiere al menos un filtro WHERE", status: 400 } };
        }
        const returningSql = spec.returning || spec.columns ? ` RETURNING ${this.parseSelectColumns(meta, spec.columns, enforce)}` : "";
        const sqlText = `DELETE FROM ${qTable} ${whereSql}${returningSql}`;
        return await this.runWithOptionalClaims(claims, async (db) => {
          const res = await db.query(sqlText, params);
          const rowsOut = enforce ? res.rows.map(stripSensitiveRow) : res.rows;
          return { data: rowsOut, error: null };
        });
      }

      return { data: null, error: { message: "Acción no soportada.", status: 400 } };
    } catch (err: any) {
      // CFG-002: Auto-recarga del catálogo con debounce (30s) ante cambios de esquema SQL
      const pgCode = String(err?.code || "");
      if (
        !retriedAfterReload &&
        (pgCode === "42703" || pgCode === "42P01") &&
        Date.now() - this.lastCatalogReloadAt > 30000
      ) {
        try {
          await this.loadCatalog();
          return this._executeTableQueryInternal(spec, claims, enforce, true);
        } catch {
          // continuar al manejo de error seguro
        }
      }

      if (enforce) {
        const safe = mapDbErrorToSafeClientError(err, `rest:${spec.table}:${spec.action}`);
        return { data: null, error: safe };
      }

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
    options: ExecutionOptions = {},
  ): Promise<QueryResult> {
    const enforce = Boolean(options.enforceClientPolicy);
    return this._executeRpcInternal(fnName, rawArgs, claims, enforce, false);
  }

  private async _executeRpcInternal(
    fnName: string,
    rawArgs: Record<string, unknown>,
    claims: JwtClaims | null,
    enforce: boolean,
    retriedAfterReload: boolean,
  ): Promise<QueryResult> {
    await this.ensureCatalog();
    try {
      const cleanName = String(fnName || "").trim();

      if (enforce) {
        if (!claims?.sub) {
          return { data: null, error: { message: "Autenticación requerida.", code: "401", status: 401 } };
        }
        if (BLOCKED_CLIENT_RPCS.has(cleanName)) {
          return { data: null, error: { message: "Operación no permitida por este canal.", code: "42501", status: 403 } };
        }
        const appRole = claims.appRole || "hospital_admin";
        if (appRole === "patient" && cleanName !== "change_patient_password") {
          return { data: null, error: { message: "No tienes permisos para ejecutar esta operación.", code: "42501", status: 403 } };
        }
        // Reportes ejecutivos del hospital reservados exclusivamente a administración hospitalaria
        if (appRole === "doctor" && cleanName === "get_reports_demanda_summary") {
          return {
            data: null,
            error: { message: "Esta sección está reservada exclusivamente para la administración del hospital.", code: "42501", status: 403 },
          };
        }
      }

      const overloads = this.rpcs.get(cleanName);
      if (!overloads || overloads.length === 0) {
        if (!retriedAfterReload && Date.now() - this.lastCatalogReloadAt > 30000) {
          await this.loadCatalog();
          return this._executeRpcInternal(fnName, rawArgs, claims, enforce, true);
        }
        return {
          data: null,
          error: {
            message: enforce ? "Recurso solicitado no disponible." : `Function public.${cleanName} does not exist`,
            code: "42883",
            status: 404,
          },
        };
      }

      const effectiveArgs: Record<string, unknown> = { ...(rawArgs || {}) };
      const providedKeysInitial = Object.keys(effectiveArgs).filter((k) => effectiveArgs[k] !== undefined);

      // Select best overload matching provided parameter names
      let chosen = overloads[0];
      let bestScore = -1;
      for (const ov of overloads) {
        const paramNameSet = new Set(ov.params.map((p) => p.name));
        const matched = providedKeysInitial.filter((k) => paramNameSet.has(k)).length;
        const unmatched = providedKeysInitial.length - matched;
        const score = unmatched === 0 ? matched * 10 - Math.abs(ov.params.length - providedKeysInitial.length) : -100 + matched;
        if (score > bestScore) {
          bestScore = score;
          chosen = ov;
        }
      }

      const paramMetaByName = new Map(chosen.params.map((p) => [p.name, p]));

      // Pin tenant hospital_id / patient_id en RPCs ejecutados por cliente HTTP
      if (enforce && claims) {
        const appRole = claims.appRole || "hospital_admin";
        if (appRole !== "super_admin" && claims.hospital_id) {
          if (paramMetaByName.has("p_hospital_id")) {
            effectiveArgs.p_hospital_id = claims.hospital_id;
          } else if (paramMetaByName.has("hospital_id")) {
            effectiveArgs.hospital_id = claims.hospital_id;
          }
        }
        if (appRole === "patient" && claims.patient_id && paramMetaByName.has("p_patient_id")) {
          effectiveArgs.p_patient_id = claims.patient_id;
        }
      }

      const providedKeys = Object.keys(effectiveArgs).filter((k) => effectiveArgs[k] !== undefined);
      const values: unknown[] = [];
      const namedArgs: string[] = [];

      for (const key of providedKeys) {
        const meta = paramMetaByName.get(key);
        if (!meta) continue;
        let val = effectiveArgs[key];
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
          return { data: enforce ? res.rows.map(stripSensitiveRow) : res.rows, error: null };
        }
        if (chosen.returnsComposite) {
          const res = await db.query(`SELECT * FROM ${callExpr}`, values);
          return { data: enforce ? stripSensitiveRow(res.rows[0] ?? null) : (res.rows[0] ?? null), error: null };
        }
        if (chosen.returnType === "void") {
          await db.query(`SELECT ${callExpr}`, values);
          return { data: null, error: null };
        }
        const res = await db.query(`SELECT ${callExpr} AS result`, values);
        const out = res.rows[0]?.result ?? null;
        return { data: enforce ? stripSensitiveRow(out) : out, error: null };
      });
    } catch (err: any) {
      const pgCode = String(err?.code || "");
      if (
        !retriedAfterReload &&
        (pgCode === "42883" || pgCode === "42703") &&
        Date.now() - this.lastCatalogReloadAt > 30000
      ) {
        try {
          await this.loadCatalog();
          return this._executeRpcInternal(fnName, rawArgs, claims, enforce, true);
        } catch {
          // continuar al manejo de error seguro
        }
      }

      if (enforce) {
        const safe = mapDbErrorToSafeClientError(err, `rpc:${fnName}`);
        return { data: null, error: safe };
      }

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
