// ==============================================================================
// campaignExcelExportService.js - EXPORTACIÓN EXACTA HOJA "Campañas" (A..AJ)
// Replica 1-a-1 las 36 columnas, títulos, anchos, colores (#1F3A5F, #0F7C8C,
// #FFF7D6), fuentes (#0000FF editable), formatos numéricos/COP/fechas, listas
// desplegables, fórmulas activas + valores cacheados y hojas de catálogo de
// `documents/Tablero_SADI_Campanas.xlsx`.
// ==============================================================================

import { getColombiaTodayIso } from '@/lib/sadiCore';
import { sanitizeExcelJsWorkbook } from '@/lib/spreadsheetSecurity';
import {
  EXCEL_PALETTE,
  EXCEL_CHANNELS,
  EXCEL_CURSOS_VIDA,
  EXCEL_GRUPOS_RIESGO,
  EXCEL_ESTADOS,
  EXCEL_TIPOS_CAMPANA,
  EXCEL_FREQUENCY_RULES,
  COLOMBIA_HOLIDAYS,
  EXCEL_PARAMS,
  expandCampaignsToExcelRows,
} from '@/services/sadiExcelTemplateConfig';

export const CAMPAIGNS_EXCEL_COLUMNS = Object.freeze([
  { col: 'A', width: 8, editable: true, header: 'ID' },
  { col: 'B', width: 34, editable: true, header: 'Nombre de la campaña' },
  { col: 'C', width: 24, editable: true, header: 'Curso de vida' },
  { col: 'D', width: 30, editable: true, header: 'Grupo de riesgo' },
  { col: 'E', width: 18, editable: true, header: 'Intervención / servicio' },
  { col: 'F', width: 20, editable: true, header: 'Canal de contacto' },
  { col: 'G', width: 12, editable: true, header: 'Fecha inicio' },
  { col: 'H', width: 13, editable: true, header: 'Fecha fin' },
  { col: 'I', width: 14, editable: true, header: 'Población objetivo (personas o citas en el periodo)' },
  { col: 'J', width: 13, editable: true, header: 'Contactos por persona (opcional, reemplaza el sugerido)' },
  { col: 'K', width: 12, editable: true, header: 'Estado' },
  { col: 'L', width: 9, editable: false, header: 'Usa gateway' },
  { col: 'M', width: 10, editable: false, header: 'Días de contacto (lun-sáb)' },
  { col: 'N', width: 13, editable: false, header: 'Llamadas totales por gateway' },
  { col: 'O', width: 13, editable: false, header: 'Llamadas por día requeridas' },
  { col: 'P', width: 10, editable: false, header: '% del tope diario' },
  { col: 'Q', width: 13, editable: false, header: 'Contactos efectivos esperados' },
  { col: 'R', width: 11, editable: false, header: 'Duración (días calendario)' },
  { col: 'S', width: 28, editable: false, header: 'Validación' },
  { col: 'T', width: 40, editable: true, header: 'Regla y motivo de contacto' },
  { col: 'U', width: 7, editable: false, header: 'Regla' },
  { col: 'V', width: 11, editable: false, header: 'Tipo de frecuencia' },
  { col: 'W', width: 12, editable: false, header: 'Contactos sugeridos por persona' },
  { col: 'X', width: 13, editable: false, header: 'Contactos aplicados por persona' },
  { col: 'Y', width: 13, editable: false, header: 'Contactos totales (todos los canales)' },
  { col: 'Z', width: 10, editable: false, header: 'Prioridad en gateway' },
  { col: 'AA', width: 13, editable: false, header: 'Contactos por día (todos los canales)' },
  { col: 'AB', width: 12, editable: false, header: 'Costo por contacto (COP)' },
  { col: 'AC', width: 15, editable: false, header: 'Costo variable total campaña (COP)' },
  { col: 'AD', width: 12, editable: false, header: 'Llamadas asignadas (con tope)' },
  { col: 'AE', width: 13, editable: false, header: 'Llamadas derivadas a respaldo' },
  { col: 'AF', width: 14, editable: false, header: 'Costo canal propio ajustado (COP)' },
  { col: 'AG', width: 13, editable: false, header: 'Costo canal de respaldo (COP)' },
  { col: 'AH', width: 15, editable: false, header: 'Costo total ajustado (COP)' },
  { col: 'AI', width: 14, editable: false, header: 'SMS de víspera por día (citas del lunes: se envían el domingo)' },
  { col: 'AJ', width: 22, editable: true, header: 'Tipo de campaña' },
]);

const THIN_BORDER = {
  top: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
  left: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
  bottom: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
  right: { style: 'thin', color: { argb: EXCEL_PALETTE.BORDER_ARGB } },
};

const COP_FMT = '"$" #,##0';

function addSupportSheets(wb) {
  // 1. Catálogos (mismas coordenadas exactas usadas por las fórmulas de Campañas)
  const wsCat = wb.addWorksheet('Catálogos');
  wsCat.getCell('A1').value = 'Catálogos';
  wsCat.getCell('A1').font = { name: 'Calibri', size: 14, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  wsCat.getCell('A2').value = 'Listas que alimentan los desplegables y fórmulas de la hoja Campañas.';
  wsCat.getCell('A2').font = { name: 'Calibri', size: 9, color: { argb: EXCEL_PALETTE.SUBTITLE_ARGB } };

  const catHeaders = [
    ['A4', 'Curso de vida'],
    ['C4', 'Grupo de riesgo'],
    ['E4', 'Canal de contacto'],
    ['F4', 'Usa canal de voz del gateway'],
    ['G4', 'Color'],
    ['I4', 'Estado'],
    ['K4', 'Tipo de campaña'],
  ];
  catHeaders.forEach(([ref, text]) => {
    const c = wsCat.getCell(ref);
    c.value = text;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    c.border = THIN_BORDER;
  });

  EXCEL_CURSOS_VIDA.forEach((v, i) => {
    const c = wsCat.getCell(5 + i, 1);
    c.value = v;
    c.border = THIN_BORDER;
  });
  EXCEL_GRUPOS_RIESGO.forEach((v, i) => {
    const c = wsCat.getCell(5 + i, 3);
    c.value = v;
    c.border = THIN_BORDER;
  });
  EXCEL_CHANNELS.forEach((ch, i) => {
    const r = 5 + i;
    wsCat.getCell(r, 5).value = ch.label;
    wsCat.getCell(r, 5).border = THIN_BORDER;
    wsCat.getCell(r, 6).value = ch.usesGatewayLabel;
    wsCat.getCell(r, 6).alignment = { horizontal: 'center' };
    wsCat.getCell(r, 6).border = THIN_BORDER;
    wsCat.getCell(r, 7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: ch.argb } };
    wsCat.getCell(r, 7).border = THIN_BORDER;
  });
  EXCEL_ESTADOS.forEach((v, i) => {
    const c = wsCat.getCell(5 + i, 9);
    c.value = v;
    c.border = THIN_BORDER;
  });
  EXCEL_TIPOS_CAMPANA.forEach((v, i) => {
    const c = wsCat.getCell(5 + i, 11);
    c.value = v;
    c.border = THIN_BORDER;
  });

  wsCat.getColumn(1).width = 28;
  wsCat.getColumn(3).width = 36;
  wsCat.getColumn(5).width = 24;
  wsCat.getColumn(6).width = 16;
  wsCat.getColumn(7).width = 10;
  wsCat.getColumn(9).width = 14;
  wsCat.getColumn(11).width = 24;

  // 2. Frecuencias de contacto (filas 6..27 exactas)
  const wsFreq = wb.addWorksheet('Frecuencias de contacto');
  wsFreq.getCell('A1').value = 'Frecuencias de contacto por regla';
  wsFreq.getCell('A1').font = { name: 'Calibri', size: 14, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  const fHeaders = [
    'Regla y motivo (clave)',
    'Regla',
    'Motivo / evento',
    'Momento del contacto',
    'Tipo de frecuencia',
    'Intervalo (días)',
    'Contactos fijos o máximo por persona',
    'Canales permitidos',
    'Consume gateway',
    'Prioridad en gateway (1 = máxima)',
    'Observación',
  ];
  fHeaders.forEach((h, i) => {
    const c = wsFreq.getCell(5, i + 1);
    c.value = h;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    c.border = THIN_BORDER;
  });
  EXCEL_FREQUENCY_RULES.forEach((rule, idx) => {
    const r = 6 + idx;
    const vals = [
      rule.key,
      rule.rule,
      rule.motivo,
      rule.momento,
      rule.tipo,
      rule.intervaloDias == null ? '' : rule.intervaloDias,
      rule.maxContactos == null ? '' : rule.maxContactos,
      rule.canales,
      rule.gateway,
      rule.prioridad,
      rule.obs,
    ];
    vals.forEach((v, ci) => {
      const c = wsFreq.getCell(r, ci + 1);
      c.value = v;
      c.border = THIN_BORDER;
      c.font = { name: 'Calibri', size: 9 };
    });
  });
  [42, 28, 30, 30, 14, 12, 14, 34, 12, 14, 38].forEach((w, i) => {
    wsFreq.getColumn(i + 1).width = w;
  });

  // 3. Costos (filas 5..10 exactas: A=Canal, E=Costo por contacto COP)
  const wsCost = wb.addWorksheet('Costos');
  wsCost.getCell('A1').value = 'Costos variables por canal de contacto (COP)';
  wsCost.getCell('A1').font = { name: 'Calibri', size: 14, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  ['Canal', 'Unidad de cobro', 'Tarifa (COP)', 'Minutos facturados por contacto', 'Costo por contacto (COP)', 'Fuente / supuesto'].forEach((h, i) => {
    const c = wsCost.getCell(4, i + 1);
    c.value = h;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    c.border = THIN_BORDER;
  });
  EXCEL_CHANNELS.forEach((ch, idx) => {
    const r = 5 + idx;
    wsCost.getCell(r, 1).value = ch.label;
    wsCost.getCell(r, 2).value = ch.unit;
    wsCost.getCell(r, 3).value = ch.rateCop;
    wsCost.getCell(r, 3).numFmt = COP_FMT;
    wsCost.getCell(r, 4).value = ch.billedMinutes == null ? '' : ch.billedMinutes;
    wsCost.getCell(r, 5).value = ch.costPerContact;
    wsCost.getCell(r, 5).numFmt = COP_FMT;
    wsCost.getCell(r, 6).value = ch.sourceNote;
    for (let ci = 1; ci <= 6; ci += 1) wsCost.getCell(r, ci).border = THIN_BORDER;
  });
  [26, 14, 14, 18, 18, 46].forEach((w, i) => {
    wsCost.getColumn(i + 1).width = w;
  });

  // 4. Parámetros (mismas filas B17=0.45, B21=500, B23=6 exactas del Excel)
  const wsPar = wb.addWorksheet('Parámetros');
  wsPar.getCell('A1').value = 'Parámetros del Motor de Asistentes IA SADI';
  wsPar.getCell('A1').font = { name: 'Calibri', size: 14, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  ['Parámetro', 'Valor', 'Nota'].forEach((h, i) => {
    const c = wsPar.getCell(3, i + 1);
    c.value = h;
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    c.border = THIN_BORDER;
  });
  const paramRows = [
    [4, 'Líneas concurrentes del motor', EXCEL_PARAMS.gsmChannels, 'Motor de Asistentes IA SADI (canales automáticos y atención asistida).', '0'],
    [5, 'Duración máxima por llamada (min)', EXCEL_PARAMS.maxCallMin, 'Parámetro operativo.', '0'],
    [6, 'Intervalo de reposo entre llamadas (min)', EXCEL_PARAMS.cooldownMin, 'Parámetro operativo.', '0'],
    [7, 'Ciclo por canal (min)', 5, 'Llamada + intervalo.', '0'],
    [8, 'Llamadas por canal por hora', 12, '', '0'],
    [9, 'Capacidad del motor por hora (llamadas)', 384, 'Todas las líneas en paralelo.', '0'],
    [10, 'Tope diario máximo del motor', EXCEL_PARAMS.dailyGatewayCap, 'Capacidad instalada máxima.', '#,##0'],
    [15, 'Umbral de alerta de uso del tope', EXCEL_PARAMS.alertThreshold, 'Días con uso >= umbral se marcan como Alto.', '0%'],
    [17, 'Tasa esperada de contacto efectivo', EXCEL_PARAMS.expectedEffectiveRate, 'Editable para estimar contactos efectivos.', '0%'],
    [18, 'Presupuesto máximo diario total (COP)', EXCEL_PARAMS.dailyBudgetCop, 'Máximo $1.500.000 diarios entre todos los canales.', COP_FMT],
    [19, 'Costo por llamada de agente IA (COP)', EXCEL_PARAMS.vapiCostPerCallCop, 'Tarifa por minuto x 1,95 min facturados.', COP_FMT],
    [20, 'Llamadas IA diarias con agente IA (premisa)', EXCEL_PARAMS.dailyOperationalCap, 'Premisa diaria SADI.', '#,##0'],
    [21, 'Llamadas diarias disponibles (tope operativo)', EXCEL_PARAMS.dailyOperationalCap, 'Usado por la hoja Campañas para % tope y derivación.', '#,##0'],
    [22, 'Canal de respaldo para llamadas sin cupo', EXCEL_PARAMS.backupChannel, 'Reemplazo automático por excedente.', '@'],
    [23, 'Costo por contacto del canal de respaldo (COP)', EXCEL_PARAMS.backupCostCop, 'Tarifa por SMS.', COP_FMT],
  ];
  paramRows.forEach(([r, label, val, note, fmt]) => {
    wsPar.getCell(r, 1).value = label;
    wsPar.getCell(r, 1).border = THIN_BORDER;
    const vc = wsPar.getCell(r, 2);
    vc.value = val;
    vc.numFmt = fmt;
    vc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.EDIT_BG_ARGB } };
    vc.font = { name: 'Calibri', size: 9, color: { argb: EXCEL_PALETTE.EDIT_FG_ARGB } };
    vc.border = THIN_BORDER;
    wsPar.getCell(r, 3).value = note;
    wsPar.getCell(r, 3).border = THIN_BORDER;
  });
  wsPar.getColumn(1).width = 48;
  wsPar.getColumn(2).width = 16;
  wsPar.getColumn(3).width = 56;

  // 5. Festivos (A4..A60 exactas)
  const wsFest = wb.addWorksheet('Festivos');
  wsFest.getCell('A1').value = 'Festivos de Colombia';
  wsFest.getCell('A1').font = { name: 'Calibri', size: 14, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  wsFest.getCell('A2').value = 'No se programan llamadas en estos días.';
  wsFest.getCell('A3').value = 'Fecha';
  wsFest.getCell('B3').value = 'Festivo';
  [1, 2].forEach((ci) => {
    const c = wsFest.getCell(3, ci);
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    c.border = THIN_BORDER;
  });
  COLOMBIA_HOLIDAYS.forEach((h, i) => {
    const r = 4 + i;
    const dc = wsFest.getCell(r, 1);
    dc.value = new Date(`${h.date}T00:00:00Z`);
    dc.numFmt = 'dd/mm/yyyy';
    dc.border = THIN_BORDER;
    const nc = wsFest.getCell(r, 2);
    nc.value = h.name;
    nc.border = THIN_BORDER;
  });
  wsFest.getColumn(1).width = 14;
  wsFest.getColumn(2).width = 30;
}

/**
 * Construye el workbook ExcelJS completo con la hoja principal "Campañas" (A..AJ)
 * y opcionalmente una hoja adicional "Trazabilidad_Respuestas" si se pasan filas
 * de auditoría paciente-a-paciente.
 */
export async function buildCampaignsExcelWorkbook({
  campaigns = [],
  traceabilityRows = [],
  traceabilitySheetTitle = null,
  splitMultiChannel = true,
  totalCapacityRows = 100,
} = {}) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SADI · Demanda Inducida Res. 3280';
  wb.created = new Date();
  wb.calcProperties.fullCalcOnLoad = true;

  const ws = wb.addWorksheet('Campañas');
  ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 5 }];

  // R1..R3 idénticas a documents/Tablero_SADI_Campanas.xlsx
  ws.getCell('A1').value = 'Registro de campañas de inducción a la demanda';
  ws.getCell('A1').font = { name: 'Calibri', size: 16, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
  ws.getRow(1).height = 26;

  ws.getCell('A2').value =
    'Diligencie las columnas A a K, T y AJ (fondo amarillo). Las demás se calculan automáticamente. Capacidad: 100 campañas (filas 6 a 105).';
  ws.getCell('A2').font = { name: 'Calibri', size: 9, color: { argb: EXCEL_PALETTE.SUBTITLE_ARGB } };
  ws.getRow(2).height = 16;

  ws.getCell('I3').value =
    'Columna J opcional: si la deja vacía se aplican los contactos sugeridos por la regla elegida en la columna T (hoja Frecuencias de contacto).';
  ws.getCell('I3').font = { name: 'Calibri', size: 8.5, italic: true, color: { argb: EXCEL_PALETTE.SUBTITLE_ARGB } };
  ws.getRow(3).height = 15;
  ws.getRow(4).height = 6;

  // R5: Cabeceras exactas A..AJ (#1F3A5F editables, #0F7C8C calculadas)
  const headerRow = ws.getRow(5);
  headerRow.height = 46;
  CAMPAIGNS_EXCEL_COLUMNS.forEach((def, idx) => {
    const cIdx = idx + 1;
    ws.getColumn(cIdx).width = def.width;
    const cell = ws.getCell(5, cIdx);
    cell.value = def.header;
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: def.editable ? EXCEL_PALETTE.NAVY_ARGB : EXCEL_PALETTE.TEAL_ARGB },
    };
    cell.font = { name: 'Calibri', size: 9.5, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = THIN_BORDER;
  });

  const normalizedRows = expandCampaignsToExcelRows(campaigns, { splitMultiChannel });
  const rowCount = Math.max(totalCapacityRows, normalizedRows.length);

  for (let i = 0; i < rowCount; i += 1) {
    const r = 6 + i;
    const item = normalizedRows[i] || null;
    const excelRow = ws.getRow(r);
    excelRow.height = item ? 21 : 18;

    // Celdas editables (fondo amarillo #FFF7D6, texto azul #0000FF)
    const styleEditable = (cell, align = 'left', numFmt = null) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.EDIT_BG_ARGB } };
      cell.font = { name: 'Calibri', size: 9, color: { argb: EXCEL_PALETTE.EDIT_FG_ARGB } };
      cell.alignment = { horizontal: align, vertical: 'middle', wrapText: false };
      cell.border = THIN_BORDER;
      if (numFmt) cell.numFmt = numFmt;
    };

    const styleCalc = (cell, align = 'center', numFmt = null) => {
      cell.font = { name: 'Calibri', size: 9, color: { argb: 'FF1E293B' } };
      cell.alignment = { horizontal: align, vertical: 'middle' };
      cell.border = THIN_BORDER;
      if (i % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.ZEBRA_ARGB } };
      }
      if (numFmt) cell.numFmt = numFmt;
    };

    // A..K
    ws.getCell(r, 1).value = item ? item.id : null;
    styleEditable(ws.getCell(r, 1), 'center');

    ws.getCell(r, 2).value = item ? item.nombre : null;
    styleEditable(ws.getCell(r, 2), 'left');

    ws.getCell(r, 3).value = item ? item.cursoVida : null;
    styleEditable(ws.getCell(r, 3), 'left');

    ws.getCell(r, 4).value = item ? item.grupoRiesgo : null;
    styleEditable(ws.getCell(r, 4), 'left');

    ws.getCell(r, 5).value = item ? item.intervencion : null;
    styleEditable(ws.getCell(r, 5), 'left');

    ws.getCell(r, 6).value = item ? item.canal : null;
    styleEditable(ws.getCell(r, 6), 'left');

    ws.getCell(r, 7).value = item?.fechaInicio ? new Date(`${item.fechaInicio}T00:00:00Z`) : null;
    styleEditable(ws.getCell(r, 7), 'center', 'dd/mm/yyyy');

    ws.getCell(r, 8).value = item?.fechaFin ? new Date(`${item.fechaFin}T00:00:00Z`) : null;
    styleEditable(ws.getCell(r, 8), 'center', 'dd/mm/yyyy');

    ws.getCell(r, 9).value = item ? item.poblacion : null;
    styleEditable(ws.getCell(r, 9), 'right', '#,##0');

    ws.getCell(r, 10).value = item?.contactosManual != null ? item.contactosManual : null;
    styleEditable(ws.getCell(r, 10), 'center', '0');

    ws.getCell(r, 11).value = item ? item.estado : null;
    styleEditable(ws.getCell(r, 11), 'center');

    // L: Usa gateway
    ws.getCell(r, 12).value = {
      formula: `IF(F${r}="","",IFERROR(INDEX(Catálogos!$F$5:$F$20,MATCH(F${r},Catálogos!$E$5:$E$20,0)),"No"))`,
      result: item ? item.usaGateway : '',
    };
    styleCalc(ws.getCell(r, 12), 'center');

    // M: Días de contacto (lun-sáb) excl. festivos Colombia
    ws.getCell(r, 13).value = {
      formula: `IF(OR(G${r}="",H${r}=""),"",(NETWORKDAYS(G${r},H${r},Festivos!$A$4:$A$60)+INT((WEEKDAY(G${r}-7)+H${r}-G${r})/7)-SUMPRODUCT((Festivos!$A$4:$A$60>=G${r})*(Festivos!$A$4:$A$60<=H${r})*(WEEKDAY(Festivos!$A$4:$A$60)=7))))`,
      result: item ? item.diasContacto : '',
    };
    styleCalc(ws.getCell(r, 13), 'center', '0');

    // N: Llamadas totales por gateway
    ws.getCell(r, 14).value = {
      formula: `IF(L${r}="Sí",N(I${r})*X${r},0)`,
      result: item ? item.llamadasGateway : 0,
    };
    styleCalc(ws.getCell(r, 14), 'right', '#,##0');

    // O: Llamadas por día requeridas
    ws.getCell(r, 15).value = {
      formula: `IF(AND(L${r}="Sí",N(M${r})>0,K${r}<>"Suspendida"),N${r}/M${r},0)`,
      result: item ? Number(item.llamadasDia.toFixed(2)) : 0,
    };
    styleCalc(ws.getCell(r, 15), 'right', '#,##0.0');

    // P: % del tope diario
    ws.getCell(r, 16).value = {
      formula: `IF(O${r}=0,"",O${r}/Parámetros!$B$21)`,
      result: item && item.pctTope != null ? Number(item.pctTope.toFixed(4)) : '',
    };
    styleCalc(ws.getCell(r, 16), 'right', '0.0%');

    // Q: Contactos efectivos esperados
    ws.getCell(r, 17).value = {
      formula: `IF(I${r}="","",ROUND(I${r}*Parámetros!$B$17,0))`,
      result: item ? item.efectivosEsperados : '',
    };
    styleCalc(ws.getCell(r, 17), 'right', '#,##0');

    // R: Duración (días calendario)
    ws.getCell(r, 18).value = {
      formula: `IF(OR(G${r}="",H${r}=""),"",H${r}-G${r}+1)`,
      result: item ? item.duracionDias : '',
    };
    styleCalc(ws.getCell(r, 18), 'center', '0');

    // S: Validación
    ws.getCell(r, 19).value = {
      formula: `IF(B${r}="","",IF(OR(G${r}="",H${r}=""),"Faltan fechas",IF(H${r}<G${r},"Fecha fin anterior al inicio",IF(T${r}="","Falta regla de contacto",IF(AJ${r}="","Falta tipo de campaña",IF(ISERROR(SEARCH(F${r},IFERROR(INDEX('Frecuencias de contacto'!$H$6:$H$27,MATCH(T${r},'Frecuencias de contacto'!$A$6:$A$27,0)),""))),"Canal no permitido por la regla",IF(O${r}>Parámetros!$B$21,"Pide más llamadas que las disponibles: el excedente se deriva","OK")))))))`,
      result: item ? item.validacion : '',
    };
    styleCalc(ws.getCell(r, 19), 'left');

    // T: Regla y motivo de contacto (editable amarillo)
    ws.getCell(r, 20).value = item ? item.reglaClave : null;
    styleEditable(ws.getCell(r, 20), 'left');

    // U: Regla
    ws.getCell(r, 21).value = {
      formula: `IF(T${r}="","",LEFT(T${r},2))`,
      result: item ? item.reglaCodigo : '',
    };
    styleCalc(ws.getCell(r, 21), 'center');

    // V: Tipo de frecuencia
    ws.getCell(r, 22).value = {
      formula: `IF(T${r}="","",IFERROR(INDEX('Frecuencias de contacto'!$E$6:$E$27,MATCH(T${r},'Frecuencias de contacto'!$A$6:$A$27,0)),""))`,
      result: item ? item.tipoFrecuencia : '',
    };
    styleCalc(ws.getCell(r, 22), 'center');

    // W: Contactos sugeridos por persona
    ws.getCell(r, 23).value = {
      formula: `IF(T${r}="","",IFERROR(IF(INDEX('Frecuencias de contacto'!$F$6:$F$27,MATCH(T${r},'Frecuencias de contacto'!$A$6:$A$27,0))="",INDEX('Frecuencias de contacto'!$G$6:$G$27,MATCH(T${r},'Frecuencias de contacto'!$A$6:$A$27,0)),IF(INDEX('Frecuencias de contacto'!$G$6:$G$27,MATCH(T${r},'Frecuencias de contacto'!$A$6:$A$27,0))="",MAX(1,ROUNDUP(N(R${r})/INDEX('Frecuencias de contacto'!$F$6:$F$27,MATCH(T${r},'Frecuencias de contacto'!$A$6:$A$27,0)),0)),MIN(INDEX('Frecuencias de contacto'!$G$6:$G$27,MATCH(T${r},'Frecuencias de contacto'!$A$6:$A$27,0)),MAX(1,ROUNDUP(N(R${r})/INDEX('Frecuencias de contacto'!$F$6:$F$27,MATCH(T${r},'Frecuencias de contacto'!$A$6:$A$27,0)),0))))),""))`,
      result: item ? item.contactosSugeridos : '',
    };
    styleCalc(ws.getCell(r, 23), 'center', '0');

    // X: Contactos aplicados por persona
    ws.getCell(r, 24).value = {
      formula: `IF(J${r}<>"",J${r},N(W${r}))`,
      result: item ? item.contactosAplicados : 0,
    };
    styleCalc(ws.getCell(r, 24), 'center', '0');

    // Y: Contactos totales (todos los canales)
    ws.getCell(r, 25).value = {
      formula: `IF(I${r}="","",I${r}*X${r})`,
      result: item ? item.contactosTotales : '',
    };
    styleCalc(ws.getCell(r, 25), 'right', '#,##0');

    // Z: Prioridad en gateway
    ws.getCell(r, 26).value = {
      formula: `IF(L${r}<>"Sí","",IFERROR(INDEX('Frecuencias de contacto'!$J$6:$J$27,MATCH(T${r},'Frecuencias de contacto'!$A$6:$A$27,0)),""))`,
      result: item ? item.prioridad : '',
    };
    styleCalc(ws.getCell(r, 26), 'center');

    // AA: Contactos por día (todos los canales)
    ws.getCell(r, 27).value = {
      formula: `IF(AND(N(M${r})>0,K${r}<>"Suspendida",N(Y${r})>0),Y${r}/M${r},0)`,
      result: item ? Math.round(item.contactosDia) : 0,
    };
    styleCalc(ws.getCell(r, 27), 'right', '#,##0');

    // AB: Costo por contacto (COP)
    ws.getCell(r, 28).value = {
      formula: `IF(F${r}="",0,IFERROR(INDEX(Costos!$E$5:$E$10,MATCH(F${r},Costos!$A$5:$A$10,0)),0))`,
      result: item ? item.costoUnit : 0,
    };
    styleCalc(ws.getCell(r, 28), 'right', COP_FMT);

    // AC: Costo variable total campaña (COP)
    ws.getCell(r, 29).value = {
      formula: `IF(OR(B${r}="",K${r}="Suspendida"),0,N(Y${r})*AB${r})`,
      result: item ? item.costoVariable : 0,
    };
    styleCalc(ws.getCell(r, 29), 'right', COP_FMT);

    // AD: Llamadas asignadas (con tope operativo diario de 500 llamadas)
    ws.getCell(r, 30).value = {
      formula: `IF(OR(L${r}<>"Sí",Z${r}="",K${r}="Suspendida"),"",MIN(N${r},ROUND(Parámetros!$B$21*M${r},0)))`,
      result: item && item.llamadasAsignadas != null ? item.llamadasAsignadas : '',
    };
    styleCalc(ws.getCell(r, 30), 'right', '#,##0');

    // AE: Llamadas derivadas a respaldo
    ws.getCell(r, 31).value = {
      formula: `IF(AD${r}="","",MAX(0,N${r}-AD${r}))`,
      result: item && item.llamadasDerivadas != null ? item.llamadasDerivadas : '',
    };
    styleCalc(ws.getCell(r, 31), 'right', '#,##0');

    // AF: Costo canal propio ajustado (COP)
    ws.getCell(r, 32).value = {
      formula: `IF(B${r}="",0,IF(L${r}="Sí",N(AD${r})*AB${r},AC${r}))`,
      result: item ? item.costoPropioAjustado : 0,
    };
    styleCalc(ws.getCell(r, 32), 'right', COP_FMT);

    // AG: Costo canal de respaldo (COP)
    ws.getCell(r, 33).value = {
      formula: `IF(L${r}="Sí",N(AE${r})*Parámetros!$B$23,0)`,
      result: item ? item.costoRespaldo : 0,
    };
    styleCalc(ws.getCell(r, 33), 'right', COP_FMT);

    // AH: Costo total ajustado (COP)
    ws.getCell(r, 34).value = {
      formula: `AF${r}+AG${r}`,
      result: item ? item.costoTotalAjustado : 0,
    };
    styleCalc(ws.getCell(r, 34), 'right', COP_FMT);

    // AI: SMS de víspera por día
    ws.getCell(r, 35).value = {
      formula: `IF(AND(LEFT(T${r},5)="R1-02",K${r}<>"Suspendida",N(X${r})>0),AA${r}/X${r},0)`,
      result: item ? Number(item.smsVisperaDia.toFixed(2)) : 0,
    };
    styleCalc(ws.getCell(r, 35), 'right', '#,##0.0');

    // AJ: Tipo de campaña (editable amarillo)
    ws.getCell(r, 36).value = item ? item.tipoCampana : null;
    styleEditable(ws.getCell(r, 36), 'left');

    // Validaciones de lista desplegable idénticas al Excel
    ws.getCell(r, 3).dataValidation = { type: 'list', allowBlank: true, formulae: ['Catálogos!$A$5:$A$11'] };
    ws.getCell(r, 4).dataValidation = { type: 'list', allowBlank: true, formulae: ['Catálogos!$C$5:$C$14'] };
    ws.getCell(r, 6).dataValidation = { type: 'list', allowBlank: true, formulae: ['Catálogos!$E$5:$E$10'] };
    ws.getCell(r, 11).dataValidation = { type: 'list', allowBlank: true, formulae: ['Catálogos!$I$5:$I$8'] };
    ws.getCell(r, 20).dataValidation = { type: 'list', allowBlank: true, formulae: ["'Frecuencias de contacto'!$A$6:$A$27"] };
    ws.getCell(r, 36).dataValidation = { type: 'list', allowBlank: true, formulae: ['Catálogos!$K$5:$K$6'] };
  }

  // Hoja opcional de trazabilidad paciente-a-paciente si se invoca desde paneles de respuesta
  if (Array.isArray(traceabilityRows) && traceabilityRows.length > 0) {
    const wsTr = wb.addWorksheet('Trazabilidad_Respuestas');
    wsTr.getCell('A1').value = traceabilitySheetTitle || 'Trazabilidad de Respuestas por Paciente';
    wsTr.getCell('A1').font = { name: 'Calibri', size: 13, bold: true, color: { argb: EXCEL_PALETTE.NAVY_ARGB } };
    const keys = Object.keys(traceabilityRows[0]);
    keys.forEach((k, i) => {
      const c = wsTr.getCell(3, i + 1);
      c.value = k;
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: EXCEL_PALETTE.NAVY_ARGB } };
      c.font = { name: 'Calibri', size: 9, bold: true, color: { argb: EXCEL_PALETTE.WHITE_ARGB } };
      c.border = THIN_BORDER;
      wsTr.getColumn(i + 1).width = Math.min(38, Math.max(14, k.length + 4));
    });
    traceabilityRows.forEach((tr, ri) => {
      keys.forEach((k, ci) => {
        const c = wsTr.getCell(4 + ri, ci + 1);
        c.value = tr[k] ?? '';
        c.font = { name: 'Calibri', size: 9 };
        c.border = THIN_BORDER;
      });
    });
  }

  // Agregar hojas de soporte para que TODAS las fórmulas de Excel evalúen sin #REF!
  addSupportSheets(wb);

  return { workbook: wb, rowCount: normalizedRows.length };
}

/**
 * Genera y descarga el archivo `.xlsx` de Campañas en el formato exacto de
 * la hoja "Campañas" de `documents/Tablero_SADI_Campanas.xlsx`.
 */
export async function exportCampaignsTemplateExcel({
  campaigns = [],
  traceabilityRows = [],
  traceabilitySheetTitle = null,
  filePrefix = 'SADI_Campanas_Tablero',
  splitMultiChannel = true,
} = {}) {
  const { workbook, rowCount } = await buildCampaignsExcelWorkbook({
    campaigns,
    traceabilityRows,
    traceabilitySheetTitle,
    splitMultiChannel,
  });

  sanitizeExcelJsWorkbook(workbook);
  const buffer = await workbook.xlsx.writeBuffer();
  const stamp = getColombiaTodayIso();
  const fileName = `${filePrefix}_${stamp}.xlsx`;

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  return { ok: true, fileName, rowCount, buffer };
}
