import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { STORAGE_KEYS, clearTenantLocalCaches } from '@/lib/sadiCore';

const HOSP_A = 'def18888-4d62-4ba8-ac78-19b9f5f2a6a8'; // EPS SADI Salud
const HOSP_B = '6f18518f-b122-446b-95d2-af50f07cd3bd'; // EPS SADI

const mockStaffResponse = { data: [], error: null };
const recordedEqCalls = [];

vi.mock('@/lib/supabase', () => {
  const buildChain = () => {
    const chain = {
      select: vi.fn(() => chain),
      not: vi.fn(() => chain),
      order: vi.fn(() => chain),
      eq: vi.fn((col, val) => {
        recordedEqCalls.push([col, val]);
        return chain;
      }),
      then: (resolve, reject) => Promise.resolve(mockStaffResponse).then(resolve, reject),
    };
    return chain;
  };

  return {
    supabase: {
      from: vi.fn(() => buildChain()),
      rpc: vi.fn(async () => ({ data: { total_patients: 0, by_curso: {}, by_doctor_direct: {} }, error: null })),
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
        refreshSession: vi.fn(async () => ({ data: { session: null }, error: null })),
      },
    },
  };
});

import { staffService, stripStaffTitlePrefix, normalizeStaffRole } from './staffService';
import { telemonitoringService } from './telemonitoringService';

function createMemoryStorage(initialEntries = []) {
  const store = new Map(initialEntries);
  return {
    store,
    storage: {
      get length() {
        return store.size;
      },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(k, String(v));
      },
      removeItem: (k) => {
        store.delete(k);
      },
    },
  };
}

describe('Multi-hospital staff isolation (staffService & telemonitoringService)', () => {
  let origStorage;
  let origWindow;
  let mem;

  beforeEach(() => {
    origStorage = globalThis.localStorage;
    origWindow = globalThis.window;
    mem = createMemoryStorage();
    globalThis.window = globalThis.window || {};
    globalThis.localStorage = mem.storage;
    recordedEqCalls.length = 0;
    mockStaffResponse.data = [];
    mockStaffResponse.error = null;
  });

  afterEach(() => {
    globalThis.localStorage = origStorage;
    globalThis.window = origWindow;
  });

  it('returns empty list (NEVER Hospital A snapshot or SEED_DOCTORS_3280) when Hospital B has 0 staff', async () => {
    mem.store.set(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: HOSP_B, email: 'andres.zenon@apropiatic.com.co', role: 'hospital_admin', hospitalId: HOSP_B })
    );
    // Contaminar localStorage con snapshot legado global y con snapshot del Hospital A
    mem.store.set(
      'sadi_staff_snapshot_v1',
      JSON.stringify([{ id: 'doc-a1', doctor_id: 'doc-a1', nombre: 'Jefe Sandra Duque', hospitalId: HOSP_A }])
    );
    mem.store.set(
      `sadi_staff_snapshot_v2_${HOSP_A}`,
      JSON.stringify([{ id: 'doc-a1', doctor_id: 'doc-a1', nombre: 'Jefe Sandra Duque', hospitalId: HOSP_A }])
    );

    mockStaffResponse.data = [];
    mockStaffResponse.error = null;

    const res = await staffService.getAll();

    expect(res.success).toBe(true);
    expect(res.data).toEqual([]);
    expect(mem.store.has('sadi_staff_snapshot_v1')).toBe(false);
    expect(recordedEqCalls).toContainEqual(['hospital_id', HOSP_B]);
  });

  it('never falls back to SEED_DOCTORS_3280 on DB error for a hospital without its own snapshot', async () => {
    mem.store.set(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: HOSP_B, email: 'andres.zenon@apropiatic.com.co', role: 'hospital_admin', hospitalId: HOSP_B })
    );
    mem.store.set(
      `sadi_staff_snapshot_v2_${HOSP_A}`,
      JSON.stringify([{ id: 'doc-a1', doctor_id: 'doc-a1', nombre: 'Jefe Sandra Duque', hospitalId: HOSP_A }])
    );

    mockStaffResponse.data = null;
    mockStaffResponse.error = { message: 'Network error' };

    const res = await staffService.getAll();

    expect(res.success).toBe(false);
    expect(res.data).toEqual([]);
  });

  it('filters out any foreign hospital staff rows as client defense-in-depth', async () => {
    mem.store.set(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: HOSP_B, email: 'andres.zenon@apropiatic.com.co', role: 'hospital_admin', hospitalId: HOSP_B })
    );

    mockStaffResponse.data = [
      {
        doctor_id: '11111111-1111-1111-1111-111111111111',
        doctor_name: 'Enf. Propia Hospital B',
        doctor_email: 'propia@eps-sadi.co',
        doctor_specialty: 'Enfermería',
        rol: 'Enfermera',
        hospital_id: HOSP_B,
        is_active: true,
      },
      {
        doctor_id: '22222222-2222-2222-2222-222222222222',
        doctor_name: 'Enf. Ajena Hospital A',
        doctor_email: 'ajena@eps-sadi-salud.co',
        doctor_specialty: 'Enfermería',
        rol: 'Enfermera',
        hospital_id: HOSP_A,
        is_active: true,
      },
    ];

    const res = await staffService.getAll();

    expect(res.success).toBe(true);
    expect(res.data).toHaveLength(1);
    expect(res.data[0].nombre).toBe('Propia Hospital B');
    expect(res.data[0].rol).toBe('Enfermera');
    expect(res.data[0].hospitalId).toBe(HOSP_B);
  });

  it('strips Dr./Dra./Enf./Jefe prefixes and maps staff strictly to Enfermero (male) or Enfermera (female)', () => {
    expect(stripStaffTitlePrefix('Dr. Alejandro Morales Restrepo')).toBe('Alejandro Morales Restrepo');
    expect(stripStaffTitlePrefix('Dra. Sandra Milena Castaño Ríos')).toBe('Sandra Milena Castaño Ríos');
    expect(stripStaffTitlePrefix('Enf. Carlos Andrés Martínez Gómez')).toBe('Carlos Andrés Martínez Gómez');
    expect(stripStaffTitlePrefix('Jefe Sandra Milena Duque Ríos')).toBe('Sandra Milena Duque Ríos');

    expect(normalizeStaffRole('Médico General', 'Alejandro Morales Restrepo')).toBe('Enfermero');
    expect(normalizeStaffRole('Especialista', 'Mauricio Villa Cardona')).toBe('Enfermero');
    expect(normalizeStaffRole('Enfermera', 'Carlos Andrés Martínez Gómez')).toBe('Enfermero');
    expect(normalizeStaffRole('Especialista', 'Natalia Ocampo Henao')).toBe('Enfermera');
    expect(normalizeStaffRole('Enfermera Jefe', 'Sandra Milena Duque Ríos')).toBe('Enfermera');
    expect(normalizeStaffRole('Enfermero', 'Brayan Torres')).toBe('Enfermero');
    expect(normalizeStaffRole('Enfermera', 'Yurani Pérez')).toBe('Enfermera');
  });

  it('telemonitoringService.getDoctors returns [] (never SEED_DOCTORS_3280 or legacy snapshot) when Hospital B has 0 staff', async () => {
    mem.store.set(
      STORAGE_KEYS.USER,
      JSON.stringify({ id: HOSP_B, email: 'andres.zenon@apropiatic.com.co', role: 'hospital_admin', hospitalId: HOSP_B })
    );
    mem.store.set(
      'sadi_staff_snapshot_v1',
      JSON.stringify([{ id: 'doc-a1', doctor_id: 'doc-a1', name: 'Jefe Sandra Duque', hospital_id: HOSP_A }])
    );

    mockStaffResponse.data = [];
    mockStaffResponse.error = null;

    const doctors = await telemonitoringService.getDoctors();
    expect(doctors).toEqual([]);
    expect(mem.store.has('sadi_staff_snapshot_v1')).toBe(false);
    expect(recordedEqCalls).toContainEqual(['hospital_id', HOSP_B]);
  });

  it('clearTenantLocalCaches removes cross-tenant caches while preserving theme', () => {
    mem.store.set(STORAGE_KEYS.THEME, 'dark');
    mem.store.set('sadi_staff_snapshot_v1', '[{"id":"a"}]');
    mem.store.set(`sadi_staff_snapshot_v2_${HOSP_A}`, '[{"id":"a"}]');
    mem.store.set(STORAGE_KEYS.CAMPAIGNS, '[{"id":"c1"}]');
    mem.store.set(`sadi_3280_alerts_v2_${HOSP_A}`, '[{"id":"al1"}]');

    expect(clearTenantLocalCaches()).toBe(true);

    expect(mem.store.get(STORAGE_KEYS.THEME)).toBe('dark');
    expect(mem.store.has('sadi_staff_snapshot_v1')).toBe(false);
    expect(mem.store.has(`sadi_staff_snapshot_v2_${HOSP_A}`)).toBe(false);
    expect(mem.store.has(STORAGE_KEYS.CAMPAIGNS)).toBe(false);
    expect(mem.store.has(`sadi_3280_alerts_v2_${HOSP_A}`)).toBe(false);
  });
});
