// ==============================================================================
// spreadsheetSecurity.js — Mitigación INJ-002 (CSV Formula Injection / DDE y límites)
// ==============================================================================

export const MAX_CSV_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
export const MAX_CSV_ROWS = 25000;

const FORMULA_PREFIX_RE = /^[\t\r\n]*[=+\-@]/;
const VALID_E164_PHONE_RE = /^\+\d{7,15}$/;
const PURE_NEGATIVE_NUMBER_RE = /^-\d+(\.\d+)?$/;

/**
 * Neutraliza fórmulas peligrosas (CSV/Excel Formula Injection · CWE-1236) al exportar
 * a Excel/CSV, preservando números negativos puros y teléfonos E.164 válidos (+57...).
 */
export function sanitizeSpreadsheetCell(value) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed) return value;
  if (VALID_E164_PHONE_RE.test(trimmed)) return value;
  if (PURE_NEGATIVE_NUMBER_RE.test(trimmed)) return value;
  if (FORMULA_PREFIX_RE.test(value)) {
    return `'${value}`;
  }
  return value;
}

/**
 * Sanea cadenas provenientes de un CSV importado antes de guardarlas en base de datos,
 * eliminando prefijos de ejecución DDE (=CMD, @SUM, +1+1, etc.) en campos de texto libre.
 */
export function sanitizeImportedCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value).replace(/\0/g, '').trim();
  if (!str) return '';
  if (VALID_E164_PHONE_RE.test(str) || PURE_NEGATIVE_NUMBER_RE.test(str)) {
    return str;
  }
  if (FORMULA_PREFIX_RE.test(str)) {
    return str.replace(/^[\t\r\n]*[=+\-@]+/, '').trim();
  }
  return str;
}

export function sanitizeSpreadsheetRow(row) {
  if (!row || typeof row !== 'object') return row;
  if (Array.isArray(row)) {
    return row.map(sanitizeSpreadsheetCell);
  }
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[k] = sanitizeSpreadsheetCell(v);
  }
  return out;
}

export function sanitizeSpreadsheetMatrix(matrix) {
  if (!Array.isArray(matrix)) return matrix;
  return matrix.map((row) => (Array.isArray(row) ? row.map(sanitizeSpreadsheetCell) : row));
}

/**
 * Sanea todas las celdas de texto plano en un Workbook de ExcelJS antes de serializar
 * (`writeBuffer()`), respetando objetos de fórmula nativos `{ formula: '...' }` y números.
 */
export function sanitizeExcelJsWorkbook(workbook) {
  if (!workbook || typeof workbook.eachSheet !== 'function') return workbook;
  workbook.eachSheet((ws) => {
    if (!ws || typeof ws.eachRow !== 'function') return;
    ws.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: false }, (cell) => {
        if (typeof cell.value === 'string') {
          const safe = sanitizeSpreadsheetCell(cell.value);
          if (safe !== cell.value) {
            cell.value = safe;
          }
        }
      });
    });
  });
  return workbook;
}

export function validateCsvFileLimits(file) {
  if (!file) {
    return { ok: false, error: 'No se seleccionó ningún archivo.' };
  }
  const name = String(file.name || '').toLowerCase();
  if (!name.endsWith('.csv') && file.type && !file.type.includes('csv') && !file.type.includes('text/plain')) {
    return { ok: false, error: 'Formato inválido. Selecciona un archivo CSV (.csv).' };
  }
  if (typeof file.size === 'number' && file.size > MAX_CSV_FILE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: `El archivo (${mb} MB) excede el límite máximo permitido de 15 MB por carga.`,
    };
  }
  return { ok: true, error: null };
}
