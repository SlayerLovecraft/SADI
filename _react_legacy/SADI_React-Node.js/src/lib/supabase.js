// @/lib/supabase.js — Adaptador de compatibilidad hacia el Núcleo SADI (PostgreSQL 17 en VPS)
// Cero dependencias de @supabase/supabase-js y cero credenciales de Supabase.
import { createSadiApiClient, getSadiApiUrl } from './sadiApiClient';
import { wrapSupabaseForLocalSinglePatient } from './localSinglePatientSandbox';

const sadiApiUrl = getSadiApiUrl();
const rawSadiClient = createSadiApiClient(sadiApiUrl);

export const sadiClient = wrapSupabaseForLocalSinglePatient(rawSadiClient);
export const supabase = sadiClient;

export const testConnection = async () => {
  try {
    const res = await fetch(`${sadiApiUrl}/health`);
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.ok) {
      throw new Error(json?.error || `HTTP ${res.status}`);
    }
    console.log('✅ Conexión al Núcleo SADI (PostgreSQL 17) exitosa:', json.database);
    return true;
  } catch (error) {
    console.error('❌ Error de conexión con el Núcleo SADI:', error);
    return false;
  }
};
