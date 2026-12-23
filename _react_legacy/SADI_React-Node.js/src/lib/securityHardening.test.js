import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_CSV_FILE_BYTES,
  sanitizeImportedCsvCell,
  sanitizeSpreadsheetCell,
  sanitizeSpreadsheetMatrix,
  sanitizeSpreadsheetRow,
  validateCsvFileLimits,
} from './spreadsheetSecurity';

describe('SADI Frontend Security Hardening (INJ-002, INJ-003, AUTH-001)', () => {
  it('[INJ-002] neutraliza fórmulas CSV/DDE al exportar a Excel conservando teléfonos +57 y negativos', () => {
    expect(sanitizeSpreadsheetCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(sanitizeSpreadsheetCell('@SUM(1+1)')).toBe("'@SUM(1+1)");
    expect(sanitizeSpreadsheetCell('+1+1')).toBe("'+1+1");
    expect(sanitizeSpreadsheetCell('-HYPERLINK("http://evil")')).toBe("'-HYPERLINK(\"http://evil\")");
    expect(sanitizeSpreadsheetCell('\t=1+1')).toBe("'\t=1+1");

    // Valores legítimos preservados intactos
    expect(sanitizeSpreadsheetCell('+573057120876')).toBe('+573057120876');
    expect(sanitizeSpreadsheetCell('-12.5')).toBe('-12.5');
    expect(sanitizeSpreadsheetCell('Andrés Dueñas')).toBe('Andrés Dueñas');
    expect(sanitizeSpreadsheetCell(42)).toBe(42);
  });

  it('[INJ-002] limpia prefijos peligrosos en importación CSV y valida tamaño máximo 15 MB', () => {
    expect(sanitizeImportedCsvCell('=1+1')).toBe('1+1');
    expect(sanitizeImportedCsvCell('@SUM(A1:A2)')).toBe('SUM(A1:A2)');
    expect(sanitizeImportedCsvCell('+573106783338')).toBe('+573106783338');

    const safeRow = sanitizeSpreadsheetRow({ nombre: '=1+1', telefono: '+573001112233' });
    expect(safeRow.nombre).toBe("'=1+1");
    expect(safeRow.telefono).toBe('+573001112233');

    const safeMatrix = sanitizeSpreadsheetMatrix([['=cmd', 'ok']]);
    expect(safeMatrix[0][0]).toBe("'=cmd");

    expect(validateCsvFileLimits({ name: 'censo.csv', type: 'text/csv', size: 1024 }).ok).toBe(true);
    expect(validateCsvFileLimits({ name: 'enorme.csv', type: 'text/csv', size: MAX_CSV_FILE_BYTES + 1 }).ok).toBe(false);
    expect(validateCsvFileLimits({ name: 'script.exe', type: 'application/octet-stream', size: 500 }).ok).toBe(false);
  });

  it('[INJ-003] callTraceLoggerService.js no usa innerHTML ni document.write', () => {
    const filePath = path.resolve(process.cwd(), 'src/services/callTraceLoggerService.js');
    const src = fs.readFileSync(filePath, 'utf8');
    expect(src).not.toMatch(/\.innerHTML\s*=/);
    expect(src).not.toMatch(/document\.write\s*\(/);
  });

  it('[AUTH-001] authService.js no contiene contraseñas maestras ni fallbacks locales', () => {
    const filePath = path.resolve(process.cwd(), 'src/services/authService.js');
    const src = fs.readFileSync(filePath, 'utf8');
    expect(src).not.toContain('password123');
    expect(src).not.toContain('sadi2026');
    expect(src).not.toContain('Admin123!');
    expect(src).not.toContain('DocSADI2026!');
    expect(src).not.toContain('passwordstaff01');
  });

  it('[BAC-005] Facturación y RIPS (/billing) y Reportes Hospital (/reports) están ocultos y bloqueados para enfermeros/enfermeras', () => {
    const layoutSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/Layout.jsx'), 'utf8');
    expect(layoutSrc).toMatch(/path:\s*['"]\/billing['"][^}]*hospitalOnly:\s*true/);
    expect(layoutSrc).toMatch(/path:\s*['"]\/reports['"][^}]*hospitalOnly:\s*true/);

    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.jsx'), 'utf8');
    const reportsBlock = appSrc.match(/path=["']\/reports["'][\s\S]*?<ReportsPage\s*\/>/)?.[0] || '';
    const billingBlock = appSrc.match(/path=["']\/billing["'][\s\S]*?<BillingPage\s*\/>/)?.[0] || '';
    expect(reportsBlock).toContain('ProtectedRoute');
    expect(reportsBlock).not.toMatch(/['"]doctor['"]/);
    expect(billingBlock).toContain('ProtectedRoute');
    expect(billingBlock).not.toMatch(/['"]doctor['"]/);

    const docReportsBlock = appSrc.match(/path=["']\/doctor\/reports["'][\s\S]*?\/>/)?.[0] || '';
    expect(docReportsBlock).not.toContain('to="/reports"');
  });
});
