import type { LocalDbClient } from "../db/localDbClient.ts";

let sharedDbClient: LocalDbClient | null = null;

export function registerRuntimeDbClient(client: LocalDbClient) {
  sharedDbClient = client;
}

/**
 * Compatibilidad para funciones migradas al Núcleo SADI:
 * reemplaza el antiguo `createClient(SADI_API_URL, SERVICE_ROLE)` por el cliente
 * local directo a PostgreSQL 17 (`127.0.0.1:5432`) sin ninguna llamada externa.
 */
export function createClient(_ignoredUrl?: string, _ignoredKey?: string, _ignoredOpts?: unknown): LocalDbClient {
  if (!sharedDbClient) {
    throw new Error("LocalDbClient no inicializado en el Núcleo SADI");
  }
  return sharedDbClient;
}

export type SadiDbClient = LocalDbClient;

// Shim liviano para lectura de variables de entorno en los módulos portados
if (!(globalThis as any).Deno) {
  (globalThis as any).Deno = {
    env: {
      get: (key: string) => process.env[key],
      toObject: () => ({ ...process.env }),
    },
  };
}
