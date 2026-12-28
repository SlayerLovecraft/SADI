// ==============================================================================
// res3280Catalog.ts - CATÁLOGO OFICIAL RESOLUCIÓN 3280 DE 2018 (CUADROS 1 A 6)
// Fuente oficial: "Lo que nos compete de la Resolución 3280 de 2018" (págs. 49-77)
// - Primera Infancia (Cuadro 1: 0 a 5 años)
// - Infancia (Cuadro 2: 6 a 11 años)
// - Adolescencia (Cuadro 3: 12 a 17 años)
// - Juventud (Cuadro 4: 18 a 28 años)
// - Adultez (Cuadro 5: 29 a 59 años)
// - Vejez (Cuadro 6: 60+ años)
//
// Reglas clínicas exactas:
// 1. Filtra por CURSO DE VIDA, EDAD exacta (y sub-etapas) y SEXO ('all' | 'M' | 'F').
// 2. Procedimientos exclusivos de mujer se OMITEN automáticamente para hombres;
//    procedimientos exclusivos de hombre (ej. Vasectomía, PSA/Próstata) se OMITEN para mujeres.
// 3. Memoria persistente:
//    - 'once_per_stage' / 'once_lifetime': si ya fue marcado 'completed', se OMITE en futuras llamadas.
//    - 'periodic' (con periodMonths, ej. 24 meses odontología en juventud, 12 meses profilaxis):
//      se omite mientras `now < next_due_at`, y vuelve a ser exigible cuando vence la periodicidad.
// ==============================================================================

export type Res3280CursoVida =
  | "primera_infancia"
  | "infancia"
  | "adolescencia"
  | "juventud"
  | "adultez"
  | "vejez";

export type Res3280Sex = "all" | "M" | "F";
export type Res3280Recurrence = "once_per_stage" | "once_lifetime" | "periodic" | "on_demand";
export type Res3280Priority = "obligatorio" | "por_demanda";
export type Res3280SpecialtyHint =
  | "medicina_general"
  | "odontologia"
  | "enfermeria"
  | "pediatria"
  | "ginecologia"
  | "urologia"
  | "geriatria"
  | "tamizaje";

export interface Res3280ProcedureDef {
  code: string;
  cursoVida: Res3280CursoVida;
  stageKey: string;
  name: string;
  spokenName: string;
  cups: string;
  minAgeYears: number;
  maxAgeYears: number;
  sex: Res3280Sex;
  recurrenceType: Res3280Recurrence;
  periodMonths: number | null;
  frequencyLabel: string;
  priority: Res3280Priority;
  specialtyHint: Res3280SpecialtyHint;
  questionPrompt: string;
  /**
   * Las vacunaciones del Esquema PAI 2026 (30 dosis) se gestionan de forma DIRECTIVA
   * exclusivamente por SMS y Correo Electrónico (asumiendo hitos previos aplicados),
   * nunca preguntando "¿tiene vigente su esquema?" durante una llamada de voz.
   */
  handledByDirectivePai?: boolean;
}

export interface PatientRes3280MemoryRow {
  patient_id?: string | null;
  patient_document?: string | null;
  curso_vida?: string | null;
  stage_key: string;
  procedure_code: string;
  procedure_name?: string | null;
  cups?: string | null;
  recurrence_type?: string | null;
  period_months?: number | null;
  status: "completed" | "pending" | "scheduled" | "declined" | "not_applicable";
  completed_at?: string | null;
  next_due_at?: string | null;
  appointment_id?: string | null;
  source_call_id?: string | null;
  notes?: string | null;
  updated_at?: string | null;
}

export const CURSO_VIDA_LABELS: Record<Res3280CursoVida, string> = {
  primera_infancia: "Primera Infancia (0 a 5 años)",
  infancia: "Infancia (6 a 11 años)",
  adolescencia: "Adolescencia (12 a 17 años)",
  juventud: "Juventud (18 a 28 años)",
  adultez: "Adultez (29 a 59 años)",
  vejez: "Vejez (60 años o más)",
};

export const RES_3280_CATALOG: Res3280ProcedureDef[] = [
  // ============================================================================
  // CUADRO 1: PRIMERA INFANCIA (0 a 5 años)
  // ============================================================================
  {
    code: "pi_medicina_general",
    cursoVida: "primera_infancia",
    stageKey: "pi_0_5",
    name: "Atención en salud por medicina general, pediatría o medicina familiar",
    spokenName: "control médico de crecimiento y desarrollo por medicina general o pediatría",
    cups: "890201",
    minAgeYears: 0,
    maxAgeYears: 5,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 12,
    frequencyLabel: "Según hitos de edad (1M, 4-5M, 12-18M, 24-29M, 3A, 5A)",
    priority: "obligatorio",
    specialtyHint: "pediatria",
    questionPrompt: "¿El menor ya tuvo su control de crecimiento y desarrollo por medicina general o pediatría correspondiente a su edad?",
  },
  {
    code: "pi_enfermeria",
    cursoVida: "primera_infancia",
    stageKey: "pi_0_5",
    name: "Atención en salud por profesional de enfermería",
    spokenName: "valoración integral por enfermería en primera infancia",
    cups: "890205",
    minAgeYears: 0,
    maxAgeYears: 5,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 12,
    frequencyLabel: "Según hitos de edad (2-3M, 6-8M, 9-11M, 18-23M, 30-35M, 4A)",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    questionPrompt: "¿Ya se realizó el control de crecimiento por enfermería correspondiente a su edad?",
  },
  {
    code: "pi_odontologia",
    cursoVida: "primera_infancia",
    stageKey: "pi_0_5",
    name: "Atención en salud bucal por profesional de odontología",
    spokenName: "valoración de salud bucal por odontología",
    cups: "890203",
    minAgeYears: 1,
    maxAgeYears: 5,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 12,
    frequencyLabel: "Una vez al año a partir de los 6 meses de edad",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿El menor ha tenido consulta de odontología en el último año?",
  },
  {
    code: "pi_fluor_profilaxis",
    cursoVida: "primera_infancia",
    stageKey: "pi_0_5",
    name: "Aplicación de barniz de flúor y profilaxis dental",
    spokenName: "aplicación de barniz de flúor y limpieza dental semestral",
    cups: "997106/997310",
    minAgeYears: 1,
    maxAgeYears: 5,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 6,
    frequencyLabel: "Semestral a partir del año de edad",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿Al menor le han aplicado barniz de flúor y profilaxis dental en los últimos seis meses?",
  },
  {
    code: "pi_vacunacion",
    cursoVida: "primera_infancia",
    stageKey: "pi_0_5",
    name: "Vacunación esquema nacional PAI",
    spokenName: "esquema de vacunación infantil al día",
    cups: "993",
    minAgeYears: 0,
    maxAgeYears: 5,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 6,
    frequencyLabel: "Según esquema nacional PAI vigente",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    handledByDirectivePai: true,
    questionPrompt: "¿El menor tiene al día su esquema de vacunación para su edad?",
  },
  {
    code: "pi_desparasitacion",
    cursoVida: "primera_infancia",
    stageKey: "pi_0_5",
    name: "Desparasitación intestinal y suplementación con micronutrientes",
    spokenName: "desparasitación intestinal y suplementación con micronutrientes",
    cups: "P02CA0301",
    minAgeYears: 1,
    maxAgeYears: 5,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 6,
    frequencyLabel: "Dos veces al año a partir del año de edad",
    priority: "por_demanda",
    specialtyHint: "enfermeria",
    questionPrompt: "¿El menor ha recibido su desparasitación intestinal y micronutrientes en los últimos seis meses?",
  },

  // ============================================================================
  // CUADRO 2: INFANCIA (6 a 11 años)
  // ============================================================================
  {
    code: "inf_medicina_general",
    cursoVida: "infancia",
    stageKey: "inf_6_11",
    name: "Atención en salud por medicina general, pediatría o medicina familiar",
    spokenName: "valoración integral por medicina general o pediatría",
    cups: "890201",
    minAgeYears: 6,
    maxAgeYears: 11,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "A los 6, 8 y 10 años",
    priority: "obligatorio",
    specialtyHint: "pediatria",
    questionPrompt: "¿El menor ya tuvo su valoración médica integral de infancia correspondiente a su edad?",
  },
  {
    code: "inf_enfermeria",
    cursoVida: "infancia",
    stageKey: "inf_6_11",
    name: "Atención en salud por profesional de enfermería",
    spokenName: "control de crecimiento y desarrollo por enfermería",
    cups: "890205",
    minAgeYears: 6,
    maxAgeYears: 11,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "A los 7, 9 y 11 años",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    questionPrompt: "¿El menor ya tuvo su control de salud por enfermería correspondiente a su edad?",
  },
  {
    code: "inf_odontologia",
    cursoVida: "infancia",
    stageKey: "inf_6_11",
    name: "Atención en salud bucal por profesional de odontología",
    spokenName: "consulta de odontología anual",
    cups: "890203",
    minAgeYears: 6,
    maxAgeYears: 11,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 12,
    frequencyLabel: "Una vez al año",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿El menor ha tenido consulta de odontología en el último año?",
  },
  {
    code: "inf_fluor_profilaxis",
    cursoVida: "infancia",
    stageKey: "inf_6_11",
    name: "Aplicación de barniz de flúor y profilaxis",
    spokenName: "barniz de flúor y profilaxis dental semestral",
    cups: "997106/997310",
    minAgeYears: 6,
    maxAgeYears: 11,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 6,
    frequencyLabel: "Dos veces al año (1 por semestre)",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿El menor se realizó barniz de flúor y profilaxis dental en los últimos seis meses?",
  },
  {
    code: "inf_tamizaje_anemia_f",
    cursoVida: "infancia",
    stageKey: "inf_10_13",
    name: "Tamizaje para anemia (Hemoglobina y hematocrito)",
    spokenName: "examen de tamizaje para anemia de hemoglobina y hematocrito",
    cups: "902211/902213",
    minAgeYears: 10,
    maxAgeYears: 11,
    sex: "F",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Una vez entre los 10 y 13 años (solo mujeres)",
    priority: "obligatorio",
    specialtyHint: "tamizaje",
    questionPrompt: "¿A la niña ya le realizaron el examen de hemoglobina y hematocrito para tamizaje de anemia entre los 10 y 13 años?",
  },
  {
    code: "inf_vacunacion",
    cursoVida: "infancia",
    stageKey: "inf_6_11",
    name: "Vacunación según esquema vigente (incluye VPH desde los 9 años)",
    spokenName: "vacunación del esquema vigente",
    cups: "993",
    minAgeYears: 9,
    maxAgeYears: 11,
    sex: "all",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Según esquema PAI vigente (9 a 11 años)",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    handledByDirectivePai: true,
    questionPrompt: "¿El menor ya cuenta con su esquema de vacunación vigente entre los 9 y 11 años?",
  },

  // ============================================================================
  // CUADRO 3: ADOLESCENCIA (12 a 17 años)
  // ============================================================================
  {
    code: "ado_medicina_general",
    cursoVida: "adolescencia",
    stageKey: "ado_12_17",
    name: "Atención en salud por medicina general o medicina familiar",
    spokenName: "consulta de valoración integral por medicina general o familiar",
    cups: "890201",
    minAgeYears: 12,
    maxAgeYears: 17,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "A los 12, 14 y 16 años",
    priority: "obligatorio",
    specialtyHint: "medicina_general",
    questionPrompt: "¿El adolescente ya realizó su valoración médica integral correspondiente a su edad?",
  },
  {
    code: "ado_enfermeria",
    cursoVida: "adolescencia",
    stageKey: "ado_12_17",
    name: "Atención en salud por profesional de enfermería",
    spokenName: "valoración de salud por enfermería en adolescencia",
    cups: "890205",
    minAgeYears: 12,
    maxAgeYears: 17,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "A los 13, 15 y 17 años",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    questionPrompt: "¿Ya realizó su control de adolescencia por enfermería?",
  },
  {
    code: "ado_odontologia",
    cursoVida: "adolescencia",
    stageKey: "ado_12_17",
    name: "Atención en salud bucal por profesional de odontología",
    spokenName: "valoración de odontología anual",
    cups: "890203",
    minAgeYears: 12,
    maxAgeYears: 17,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 12,
    frequencyLabel: "Una vez al año",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿El adolescente ha tenido consulta de odontología en el último año?",
  },
  {
    code: "ado_fluor_profilaxis",
    cursoVida: "adolescencia",
    stageKey: "ado_12_17",
    name: "Aplicación de barniz de flúor y profilaxis",
    spokenName: "barniz de flúor y limpieza dental semestral",
    cups: "997106/997310",
    minAgeYears: 12,
    maxAgeYears: 17,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 6,
    frequencyLabel: "Dos veces al año (1 por semestre)",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿Se realizó profilaxis dental y aplicación de flúor en los últimos seis meses?",
  },
  {
    code: "ado_tamizaje_anemia_f_12_13",
    cursoVida: "adolescencia",
    stageKey: "ado_12_13",
    name: "Tamizaje para anemia (Hemoglobina y hematocrito)",
    spokenName: "tamizaje para anemia de hemoglobina y hematocrito",
    cups: "902211/902213",
    minAgeYears: 12,
    maxAgeYears: 13,
    sex: "F",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Una vez entre los 10 y 13 años (solo mujeres)",
    priority: "obligatorio",
    specialtyHint: "tamizaje",
    questionPrompt: "¿Ya se realizó el tamizaje de anemia entre los 10 y 13 años?",
  },
  {
    code: "ado_tamizaje_anemia_f_14_17",
    cursoVida: "adolescencia",
    stageKey: "ado_14_17",
    name: "Tamizaje para anemia (Hemoglobina y hematocrito)",
    spokenName: "tamizaje para anemia de hemoglobina y hematocrito",
    cups: "902211/902213",
    minAgeYears: 14,
    maxAgeYears: 17,
    sex: "F",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Una vez entre los 14 y 17 años (solo mujeres)",
    priority: "obligatorio",
    specialtyHint: "tamizaje",
    questionPrompt: "¿Ya se realizó el examen de hemoglobina y hematocrito para tamizaje de anemia en la etapa de 14 a 17 años?",
  },
  {
    code: "ado_vacunacion",
    cursoVida: "adolescencia",
    stageKey: "ado_12_17",
    name: "Vacunación según esquema vigente",
    spokenName: "vacunación del esquema vigente en adolescencia",
    cups: "993",
    minAgeYears: 12,
    maxAgeYears: 17,
    sex: "all",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Según esquema vigente",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    handledByDirectivePai: true,
    questionPrompt: "¿Tiene al día su esquema de vacunación vigente para la adolescencia?",
  },
  {
    code: "ado_anticoncepcion_f",
    cursoVida: "adolescencia",
    stageKey: "ado_14_17",
    name: "Asesoría y provisión de anticoncepción femenina (DIU, subdérmico, oral/inyectable)",
    spokenName: "asesoría en planificación familiar y métodos anticonceptivos",
    cups: "890201/697100/861801",
    minAgeYears: 14,
    maxAgeYears: 17,
    sex: "F",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Por demanda (14 a 17 años)",
    priority: "por_demanda",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Desea asesoría en planificación familiar o anticoncepción?",
  },
  {
    code: "ado_preservativos",
    cursoVida: "adolescencia",
    stageKey: "ado_14_17",
    name: "Asesoría en anticoncepción y suministro de preservativos",
    spokenName: "asesoría en salud sexual y suministro de preservativos",
    cups: "890201",
    minAgeYears: 14,
    maxAgeYears: 17,
    sex: "all",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Por demanda (14 a 17 años)",
    priority: "por_demanda",
    specialtyHint: "enfermeria",
    questionPrompt: "¿Desea orientación en salud sexual o suministro de preservativos?",
  },

  // ============================================================================
  // CUADRO 4: JUVENTUD (18 a 28 años) — EXACTAMENTE LAS 4 IMÁGENES (PÁGS. 57-62)
  // ============================================================================
  {
    code: "juv_medicina_general_18_23",
    cursoVida: "juventud",
    stageKey: "juv_18_23",
    name: "Atención en salud por medicina general o medicina familiar (etapa 18 a 23 años)",
    spokenName: "valoración integral por medicina general o medicina familiar de los 18 a los 23 años",
    cups: "890201",
    minAgeYears: 18,
    maxAgeYears: 23,
    sex: "all",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Una vez entre los 18 y 23 años",
    priority: "obligatorio",
    specialtyHint: "medicina_general",
    questionPrompt: "¿Ya se realizó su consulta de valoración integral por medicina general o medicina familiar en la etapa de 18 a 23 años?",
  },
  {
    code: "juv_medicina_general_24_28",
    cursoVida: "juventud",
    stageKey: "juv_24_28",
    name: "Atención en salud por medicina general o medicina familiar (etapa 24 a 28 años)",
    spokenName: "valoración integral por medicina general o medicina familiar correspondiente a la etapa de 24 a 28 años",
    cups: "890201",
    minAgeYears: 24,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Una vez entre los 24 y 28 años",
    priority: "obligatorio",
    specialtyHint: "medicina_general",
    questionPrompt: "¿Ya se realizó su consulta de valoración integral por medicina general o medicina familiar de la etapa de 24 a 28 años?",
  },
  {
    code: "juv_odontologia",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Atención en salud bucal por profesional de odontología",
    spokenName: "atención en salud bucal por odontología, que se realiza cada dos años",
    cups: "890203",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "Una vez cada dos años hasta los 28 años",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿Se ha realizado su consulta de salud bucal por odontología en los últimos dos años?",
  },
  {
    code: "juv_profilaxis",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Profilaxis y remoción de placa bacteriana",
    spokenName: "profilaxis y limpieza dental anual",
    cups: "997310",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 12,
    frequencyLabel: "1 vez cada año",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿Se realizó profilaxis y limpieza de placa bacteriana durante el último año?",
  },
  {
    code: "juv_vacunacion",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Vacunación según esquema vigente (PAI)",
    spokenName: "esquema de vacunación vigente",
    cups: "993",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Según esquema vigente",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    handledByDirectivePai: true,
    questionPrompt: "¿Cuenta con su esquema de vacunación vigente al día?",
  },
  {
    code: "juv_tamizaje_rcv",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Tamizaje de riesgo cardiovascular (glicemia basal, perfil lipídico, creatinina, uroanálisis)",
    spokenName: "exámenes de tamizaje de riesgo cardiovascular, glicemia y perfil lipídico",
    cups: "907106/903841/903895/903868/903818/903815/903816",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "Según clasificación del riesgo",
    priority: "obligatorio",
    specialtyHint: "medicina_general",
    questionPrompt: "¿Se ha realizado exámenes de tamizaje cardiovascular como glicemia, perfil lipídico y creatinina recientemente?",
  },
  {
    code: "juv_citologia_f",
    cursoVida: "juventud",
    stageKey: "juv_25_28",
    name: "Tamizaje de cáncer de cuello uterino (citología)",
    spokenName: "tamizaje de cáncer de cuello uterino o citología",
    cups: "892901",
    minAgeYears: 20,
    maxAgeYears: 28,
    sex: "F",
    recurrenceType: "periodic",
    periodMonths: 36,
    frequencyLabel: "Tamización de oportunidad (20-24) / Esquema 1-3-3 desde los 25 años (solo mujeres)",
    priority: "obligatorio",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Se ha realizado su citología de tamizaje de cáncer de cuello uterino?",
  },
  {
    code: "juv_prueba_embarazo_f",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Prueba de embarazo",
    spokenName: "prueba de embarazo en caso de retraso menstrual o sospecha",
    cups: "904508",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "F",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "En caso de retraso menstrual u otros síntomas (solo mujeres)",
    priority: "por_demanda",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Requiere prueba de embarazo por sospecha o retraso menstrual?",
  },
  {
    code: "juv_colposcopia_biopsia_f",
    cursoVida: "juventud",
    stageKey: "juv_20_28",
    name: "Colposcopia cervico uterina y biopsia cervicouterina",
    spokenName: "colposcopia o biopsia cervicouterina según hallazgos",
    cups: "702201/898101",
    minAgeYears: 20,
    maxAgeYears: 28,
    sex: "F",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Según hallazgos de tamización (solo mujeres)",
    priority: "por_demanda",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Tiene orden de colposcopia o biopsia cervicouterina por hallazgos previos?",
  },
  {
    code: "juv_anticoncepcion_subdermico_f",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Inserción de anticonceptivos subdérmicos",
    spokenName: "inserción de anticonceptivo subdérmico",
    cups: "861801",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "F",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Por demanda (solo mujeres)",
    priority: "por_demanda",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Le interesa el implante anticonceptivo subdérmico?",
  },
  {
    code: "juv_anticoncepcion_diu_f",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Inserción de dispositivo intrauterino anticonceptivo [DIU] sod",
    spokenName: "inserción de dispositivo intrauterino DIU",
    cups: "697100",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "F",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Por demanda (solo mujeres)",
    priority: "por_demanda",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Le interesa la inserción de dispositivo intrauterino?",
  },
  {
    code: "juv_anticoncepcion_oral_iny_f",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Suministro de anticoncepción oral ciclo e inyectable",
    spokenName: "suministro de anticoncepción oral o inyectable",
    cups: "No aplica",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "F",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Por demanda (solo mujeres)",
    priority: "por_demanda",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Requiere suministro de anticoncepción oral o inyectable?",
  },
  {
    code: "juv_esterilizacion_f",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Sección o ligadura de trompas de Falopio / Esterilización femenina",
    spokenName: "esterilización femenina o ligadura de trompas",
    cups: "663100/663910",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "F",
    recurrenceType: "once_lifetime",
    periodMonths: null,
    frequencyLabel: "Por demanda (solo mujeres)",
    priority: "por_demanda",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Le interesa información sobre esterilización femenina?",
  },
  {
    code: "juv_pruebas_its",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Pruebas rápidas de ITS (Treponémica sífilis, VIH con asesoría pre/pos test y Hepatitis B)",
    spokenName: "pruebas rápidas de sífilis, VIH y hepatitis B",
    cups: "906039/906249",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Según exposición al riesgo (relaciones sexuales sin protección)",
    priority: "por_demanda",
    specialtyHint: "enfermeria",
    questionPrompt: "¿Le gustaría realizarse pruebas rápidas preventivas de sífilis, VIH o hepatitis B?",
  },
  {
    code: "juv_hepatitis_c",
    cursoVida: "juventud",
    stageKey: "juv_22_28",
    name: "Prueba rápida para Hepatitis C",
    spokenName: "prueba rápida de hepatitis C",
    cups: "No aplica",
    minAgeYears: 22,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Una vez entre 22 y 28 años si tuvo transfusiones de sangre antes de 1996",
    priority: "por_demanda",
    specialtyHint: "enfermeria",
    questionPrompt: "¿Ha tenido antecedentes de transfusión de sangre antes de 1996 para realizar la prueba rápida de hepatitis C?",
  },
  {
    code: "juv_asesoria_anticoncepcion",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Atención en salud para asesoría y control en anticoncepción y suministro de preservativos",
    spokenName: "asesoría en planificación familiar y suministro de preservativos",
    cups: "890201/890301/890205/890305",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Por demanda",
    priority: "por_demanda",
    specialtyHint: "medicina_general",
    questionPrompt: "¿Desea asesoría en anticoncepción o suministro de preservativos?",
  },
  {
    code: "juv_vasectomia_m",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Vasectomía SOD",
    spokenName: "asesoría o procedimiento de vasectomía",
    cups: "637300",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "M",
    recurrenceType: "once_lifetime",
    periodMonths: null,
    frequencyLabel: "Por demanda (solo hombres)",
    priority: "por_demanda",
    specialtyHint: "urologia",
    questionPrompt: "¿Le interesa información o cita para vasectomía?",
  },
  {
    code: "juv_detartraje",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Detartraje supragingival",
    spokenName: "detartraje supragingival en odontología",
    cups: "997301",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Según necesidad",
    priority: "por_demanda",
    specialtyHint: "odontologia",
    questionPrompt: "¿Requiere detartraje supragingival por necesidad odontológica?",
  },
  {
    code: "juv_educacion_salud",
    cursoVida: "juventud",
    stageKey: "juv_18_28",
    name: "Educación para la salud (individual, familiar y grupal)",
    spokenName: "sesiones educativas para la salud individual o grupal",
    cups: "9902/9901",
    minAgeYears: 18,
    maxAgeYears: 28,
    sex: "all",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Según valoración profesional (mínimo 2 ciclos grupales)",
    priority: "por_demanda",
    specialtyHint: "enfermeria",
    questionPrompt: "¿Le interesa participar en ciclos de educación para la salud?",
  },

  // ============================================================================
  // CUADRO 5: ADULTEZ (29 a 59 años)
  // ============================================================================
  {
    code: "adu_medicina_general",
    cursoVida: "adultez",
    stageKey: "adu_stage",
    name: "Atención en salud por medicina general o medicina familiar",
    spokenName: "consulta de valoración integral por medicina general o familiar",
    cups: "890201",
    minAgeYears: 29,
    maxAgeYears: 59,
    sex: "all",
    recurrenceType: "once_per_stage",
    periodMonths: null,
    frequencyLabel: "Una vez por franja de edad (29-34, 35-39, 40-44, 45-49, 50-52, 53-55, 56-59)",
    priority: "obligatorio",
    specialtyHint: "medicina_general",
    questionPrompt: "¿Ya se realizó su valoración integral por medicina general o familiar en su franja de edad actual?",
  },
  {
    code: "adu_odontologia",
    cursoVida: "adultez",
    stageKey: "adu_29_59",
    name: "Atención en salud bucal por profesional de odontología",
    spokenName: "consulta de salud bucal por odontología cada dos años",
    cups: "890203",
    minAgeYears: 29,
    maxAgeYears: 59,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "Una vez cada dos años",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿Ha tenido consulta de odontología en los últimos dos años?",
  },
  {
    code: "adu_profilaxis",
    cursoVida: "adultez",
    stageKey: "adu_29_59",
    name: "Profilaxis y remoción de placa bacteriana",
    spokenName: "profilaxis y limpieza dental cada dos años",
    cups: "997310",
    minAgeYears: 29,
    maxAgeYears: 59,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "1 vez cada dos años",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿Se ha realizado profilaxis y remoción de placa bacteriana en los últimos dos años?",
  },
  {
    code: "adu_tamizaje_rcv",
    cursoVida: "adultez",
    stageKey: "adu_29_59",
    name: "Tamizaje de riesgo cardiovascular y metabólico (glicemia, perfil lipídico, creatinina, uroanálisis)",
    spokenName: "tamizaje cardiovascular y metabólico cada cinco años",
    cups: "907106/903841/903895/903868/903818/903815/903816",
    minAgeYears: 29,
    maxAgeYears: 59,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 60,
    frequencyLabel: "Quinquenal (cada 5 años)",
    priority: "obligatorio",
    specialtyHint: "medicina_general",
    questionPrompt: "¿Se ha realizado exámenes de tamizaje cardiovascular como glicemia, colesterol y creatinina en los últimos cinco años?",
  },
  {
    code: "adu_cuello_uterino_f",
    cursoVida: "adultez",
    stageKey: "adu_29_59",
    name: "Tamizaje de cáncer de cuello uterino (ADN VPH / Citología)",
    spokenName: "tamizaje de cáncer de cuello uterino con ADN VPH o citología",
    cups: "908436/892901",
    minAgeYears: 29,
    maxAgeYears: 59,
    sex: "F",
    recurrenceType: "periodic",
    periodMonths: 60,
    frequencyLabel: "Según procedimiento vigente (cada 5 años ADN VPH / cada 3 años citología · solo mujeres)",
    priority: "obligatorio",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Tiene al día su tamizaje de cáncer de cuello uterino (ADN VPH o citología)?",
  },
  {
    code: "adu_examen_mama_f",
    cursoVida: "adultez",
    stageKey: "adu_40_59",
    name: "Tamizaje de cáncer de mama (valoración clínica de la mama)",
    spokenName: "valoración clínica anual de la mama",
    cups: "890201",
    minAgeYears: 40,
    maxAgeYears: 59,
    sex: "F",
    recurrenceType: "periodic",
    periodMonths: 12,
    frequencyLabel: "Anual a partir de los 40 años (solo mujeres)",
    priority: "obligatorio",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Se realizó su valoración clínica de la mama durante el último año?",
  },
  {
    code: "adu_mamografia_f",
    cursoVida: "adultez",
    stageKey: "adu_50_59",
    name: "Tamizaje para cáncer de mama (Mamografía)",
    spokenName: "mamografía cada dos años",
    cups: "876802",
    minAgeYears: 50,
    maxAgeYears: 59,
    sex: "F",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "Cada dos años a partir de los 50 años (solo mujeres)",
    priority: "obligatorio",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Se realizó su mamografía preventiva en los últimos dos años?",
  },
  {
    code: "adu_prostata_m",
    cursoVida: "adultez",
    stageKey: "adu_50_59",
    name: "Tamizaje para cáncer de próstata (PSA y tacto rectal)",
    spokenName: "tamizaje de próstata con examen de PSA y valoración médica",
    cups: "906611",
    minAgeYears: 50,
    maxAgeYears: 59,
    sex: "M",
    recurrenceType: "periodic",
    periodMonths: 60,
    frequencyLabel: "Cada 5 años a partir de los 50 años (solo hombres)",
    priority: "obligatorio",
    specialtyHint: "urologia",
    questionPrompt: "¿Se ha realizado su examen de PSA y tamizaje de próstata en los últimos cinco años?",
  },
  {
    code: "adu_colon",
    cursoVida: "adultez",
    stageKey: "adu_50_59",
    name: "Tamizaje para cáncer de colon (Sangre oculta en materia fecal)",
    spokenName: "examen de sangre oculta en materia fecal para tamizaje de colon",
    cups: "907009",
    minAgeYears: 50,
    maxAgeYears: 59,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "Cada 2 años a partir de los 50 años",
    priority: "obligatorio",
    specialtyHint: "tamizaje",
    questionPrompt: "¿Se ha realizado la prueba de sangre oculta en materia fecal para tamizaje de colon en los últimos dos años?",
  },
  {
    code: "adu_hepatitis_c_50",
    cursoVida: "adultez",
    stageKey: "adu_50_plus",
    name: "Prueba rápida para Hepatitis C",
    spokenName: "prueba rápida de hepatitis C una vez en la vida",
    cups: "No aplica",
    minAgeYears: 50,
    maxAgeYears: 59,
    sex: "all",
    recurrenceType: "once_lifetime",
    periodMonths: null,
    frequencyLabel: "A partir de los 50 años una vez en la vida",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    questionPrompt: "¿Ya se realizó alguna vez en su vida la prueba rápida de hepatitis C a partir de los 50 años?",
  },
  {
    code: "adu_vasectomia_m",
    cursoVida: "adultez",
    stageKey: "adu_29_59",
    name: "Vasectomía SOD",
    spokenName: "vasectomía por demanda",
    cups: "637300",
    minAgeYears: 29,
    maxAgeYears: 59,
    sex: "M",
    recurrenceType: "once_lifetime",
    periodMonths: null,
    frequencyLabel: "Por demanda (solo hombres)",
    priority: "por_demanda",
    specialtyHint: "urologia",
    questionPrompt: "¿Le interesa información o cita para vasectomía?",
  },
  {
    code: "adu_anticoncepcion_f",
    cursoVida: "adultez",
    stageKey: "adu_29_49",
    name: "Anticoncepción femenina (DIU, subdérmico, oral/inyectable, ligadura)",
    spokenName: "métodos anticonceptivos femeninos",
    cups: "697100/861801/663100",
    minAgeYears: 29,
    maxAgeYears: 49,
    sex: "F",
    recurrenceType: "on_demand",
    periodMonths: null,
    frequencyLabel: "Por demanda (29 a 49 años · solo mujeres)",
    priority: "por_demanda",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Desea asesoría o método de anticoncepción femenina?",
  },

  // ============================================================================
  // CUADRO 6: VEJEZ (60 años o más)
  // ============================================================================
  {
    code: "vej_medicina_general",
    cursoVida: "vejez",
    stageKey: "vej_60_plus",
    name: "Atención en salud por medicina general o medicina familiar",
    spokenName: "valoración integral por medicina general o familiar en la vejez",
    cups: "890201",
    minAgeYears: 60,
    maxAgeYears: 130,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 36,
    frequencyLabel: "Una vez cada tres años",
    priority: "obligatorio",
    specialtyHint: "geriatria",
    questionPrompt: "¿Se realizó su valoración integral por medicina general o familiar en los últimos tres años?",
  },
  {
    code: "vej_odontologia",
    cursoVida: "vejez",
    stageKey: "vej_60_plus",
    name: "Atención en salud bucal por profesional de odontología",
    spokenName: "consulta de odontología cada dos años",
    cups: "890203",
    minAgeYears: 60,
    maxAgeYears: 130,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "Una vez cada dos años",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿Ha tenido consulta de odontología en los últimos dos años?",
  },
  {
    code: "vej_profilaxis",
    cursoVida: "vejez",
    stageKey: "vej_60_plus",
    name: "Profilaxis y remoción de placa bacteriana",
    spokenName: "profilaxis y limpieza dental cada dos años",
    cups: "997310",
    minAgeYears: 60,
    maxAgeYears: 130,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "1 vez cada dos años",
    priority: "obligatorio",
    specialtyHint: "odontologia",
    questionPrompt: "¿Se realizó profilaxis dental en los últimos dos años?",
  },
  {
    code: "vej_tamizaje_rcv",
    cursoVida: "vejez",
    stageKey: "vej_60_plus",
    name: "Tamizaje de riesgo cardiovascular (glicemia, perfil lipídico, creatinina, uroanálisis)",
    spokenName: "exámenes de tamizaje cardiovascular cada cinco años",
    cups: "907106/903841/903895/903868/903818/903815/903816",
    minAgeYears: 60,
    maxAgeYears: 130,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 60,
    frequencyLabel: "Quinquenal (cada 5 años)",
    priority: "obligatorio",
    specialtyHint: "geriatria",
    questionPrompt: "¿Se realizó exámenes de riesgo cardiovascular como glicemia, perfil lipídico y creatinina en los últimos cinco años?",
  },
  {
    code: "vej_cuello_uterino_f",
    cursoVida: "vejez",
    stageKey: "vej_60_65",
    name: "Tamizaje para cáncer de cuello uterino (ADN VPH / Citología)",
    spokenName: "tamizaje de cáncer de cuello uterino",
    cups: "908436/892901",
    minAgeYears: 60,
    maxAgeYears: 65,
    sex: "F",
    recurrenceType: "periodic",
    periodMonths: 60,
    frequencyLabel: "Hasta los 65 años (solo mujeres)",
    priority: "obligatorio",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Tiene al día su tamizaje de cáncer de cuello uterino?",
  },
  {
    code: "vej_mamografia_f",
    cursoVida: "vejez",
    stageKey: "vej_60_69",
    name: "Tamizaje para cáncer de mama (Mamografía y valoración clínica)",
    spokenName: "mamografía y valoración clínica de mama hasta los 69 años",
    cups: "876802",
    minAgeYears: 60,
    maxAgeYears: 69,
    sex: "F",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "Cada dos años hasta los 69 años (solo mujeres)",
    priority: "obligatorio",
    specialtyHint: "ginecologia",
    questionPrompt: "¿Se realizó su mamografía en los últimos dos años?",
  },
  {
    code: "vej_prostata_m",
    cursoVida: "vejez",
    stageKey: "vej_60_75",
    name: "Tamizaje para cáncer de próstata (PSA y tacto rectal)",
    spokenName: "tamizaje de próstata con PSA cada cinco años hasta los 75 años",
    cups: "906611",
    minAgeYears: 60,
    maxAgeYears: 75,
    sex: "M",
    recurrenceType: "periodic",
    periodMonths: 60,
    frequencyLabel: "Cada 5 años hasta los 75 años (solo hombres)",
    priority: "obligatorio",
    specialtyHint: "urologia",
    questionPrompt: "¿Se realizó su tamizaje de próstata con examen de PSA en los últimos cinco años?",
  },
  {
    code: "vej_colon",
    cursoVida: "vejez",
    stageKey: "vej_60_75",
    name: "Tamizaje para cáncer de colon (Sangre oculta en materia fecal)",
    spokenName: "prueba de sangre oculta en materia fecal para tamizaje de colon",
    cups: "907009",
    minAgeYears: 60,
    maxAgeYears: 75,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 24,
    frequencyLabel: "Cada 2 años hasta los 75 años",
    priority: "obligatorio",
    specialtyHint: "tamizaje",
    questionPrompt: "¿Se realizó su examen de sangre oculta en materia fecal en los últimos dos años?",
  },
  {
    code: "vej_hepatitis_c",
    cursoVida: "vejez",
    stageKey: "adu_50_plus",
    name: "Prueba rápida para Hepatitis C",
    spokenName: "prueba rápida de hepatitis C una vez en la vida",
    cups: "No aplica",
    minAgeYears: 60,
    maxAgeYears: 130,
    sex: "all",
    recurrenceType: "once_lifetime",
    periodMonths: null,
    frequencyLabel: "A partir de los 50 años una vez en la vida",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    questionPrompt: "¿Ya se realizó alguna vez en la vida la prueba rápida de hepatitis C?",
  },
  {
    code: "vej_vacunacion",
    cursoVida: "vejez",
    stageKey: "vej_60_plus",
    name: "Vacunación según esquema vigente (influenza anual / neumococo)",
    spokenName: "vacunación vigente para adultos mayores",
    cups: "993",
    minAgeYears: 60,
    maxAgeYears: 130,
    sex: "all",
    recurrenceType: "periodic",
    periodMonths: 12,
    frequencyLabel: "Según esquema vigente",
    priority: "obligatorio",
    specialtyHint: "enfermeria",
    handledByDirectivePai: true,
    questionPrompt: "¿Tiene al día su vacunación anual vigente para adultos mayores?",
  },
];

export function normalizeSex(raw: unknown): "M" | "F" | "unknown" {
  const s = String(raw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
  if (!s) return "unknown";
  if (s === "m" || s.startsWith("masc") || s.startsWith("homb") || s === "male") return "M";
  if (s === "f" || s.startsWith("fem") || s.startsWith("muj") || s === "female") return "F";
  return "unknown";
}

export function resolveAdultezStageKey(ageYears: number): string {
  if (ageYears <= 34) return "adu_29_34";
  if (ageYears <= 39) return "adu_35_39";
  if (ageYears <= 44) return "adu_40_44";
  if (ageYears <= 49) return "adu_45_49";
  if (ageYears <= 52) return "adu_50_52";
  if (ageYears <= 55) return "adu_53_55";
  return "adu_56_59";
}

export function resolveEffectiveStageKey(proc: Res3280ProcedureDef, ageYears: number): string {
  if (proc.code === "adu_medicina_general") {
    return resolveAdultezStageKey(ageYears);
  }
  return proc.stageKey;
}

export function calculateAgeDetails(birthdate: unknown, now = new Date()) {
  const raw = String(birthdate || "").trim();
  const parsed = raw ? new Date(`${raw.slice(0, 10)}T12:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) {
    return {
      ageYears: null as number | null,
      turningAge: null as number | null,
      nextBirthdayIso: null as string | null,
      daysToNextBirthday: null as number | null,
    };
  }

  const nowY = now.getUTCFullYear();
  const nowM = now.getUTCMonth();
  const nowD = now.getUTCDate();
  const bY = parsed.getUTCFullYear();
  const bM = parsed.getUTCMonth();
  const bD = parsed.getUTCDate();

  let ageYears = nowY - bY;
  if (nowM < bM || (nowM === bM && nowD < bD)) {
    ageYears -= 1;
  }
  ageYears = Math.max(0, ageYears);

  let nextBday = new Date(Date.UTC(nowY, bM, bD, 12, 0, 0));
  const todayMid = new Date(Date.UTC(nowY, nowM, nowD, 12, 0, 0));
  if (nextBday.getTime() < todayMid.getTime()) {
    nextBday = new Date(Date.UTC(nowY + 1, bM, bD, 12, 0, 0));
  }
  const daysToNextBirthday = Math.round((nextBday.getTime() - todayMid.getTime()) / 86400000);
  const nextBirthdayIso = nextBday.toISOString().slice(0, 10);

  return {
    ageYears,
    turningAge: ageYears + 1,
    nextBirthdayIso,
    daysToNextBirthday,
  };
}

export function resolveCursoVidaFromAge(
  ageYears: number | null,
  fallbackCursoRaw?: unknown,
): Res3280CursoVida {
  if (ageYears !== null && Number.isFinite(ageYears)) {
    if (ageYears <= 5) return "primera_infancia";
    if (ageYears <= 11) return "infancia";
    if (ageYears <= 17) return "adolescencia";
    if (ageYears <= 28) return "juventud";
    if (ageYears <= 59) return "adultez";
    return "vejez";
  }
  const c = String(fallbackCursoRaw || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
  if (c.includes("primera")) return "primera_infancia";
  if (c.includes("infancia")) return "infancia";
  if (c.includes("adolesc")) return "adolescencia";
  if (c.includes("juvent")) return "juventud";
  if (c.includes("vejez") || c.includes("mayor")) return "vejez";
  return "adultez";
}

export function computeNextDueAtIso(
  proc: Res3280ProcedureDef,
  completedAt = new Date(),
): string | null {
  if (proc.recurrenceType !== "periodic" || !proc.periodMonths || proc.periodMonths <= 0) {
    return null;
  }
  const d = new Date(completedAt.getTime());
  d.setUTCMonth(d.getUTCMonth() + proc.periodMonths);
  return d.toISOString();
}

export function isMemoryRecordStillValid(
  proc: Res3280ProcedureDef,
  mem: PatientRes3280MemoryRow | undefined,
  now = new Date(),
): boolean {
  if (!mem) return false;
  if (mem.status === "not_applicable") return true;
  if (mem.status !== "completed" && mem.status !== "scheduled") return false;

  if (proc.recurrenceType === "once_lifetime" || proc.recurrenceType === "once_per_stage") {
    return true;
  }

  if (proc.recurrenceType === "periodic") {
    if (mem.next_due_at) {
      const nextDueMs = Date.parse(mem.next_due_at);
      if (Number.isFinite(nextDueMs)) {
        return nextDueMs > now.getTime();
      }
    }
    if (mem.completed_at && proc.periodMonths) {
      const comp = new Date(mem.completed_at);
      if (!Number.isNaN(comp.getTime())) {
        comp.setUTCMonth(comp.getUTCMonth() + proc.periodMonths);
        return comp.getTime() > now.getTime();
      }
    }
  }
  return mem.status === "scheduled";
}

export function evaluatePatientRes3280Plan(params: {
  birthdate?: unknown;
  sex?: unknown;
  cursoVida?: unknown;
  memoryRows?: PatientRes3280MemoryRow[];
  now?: Date;
}) {
  const now = params.now || new Date();
  const ageDetails = calculateAgeDetails(params.birthdate, now);
  const cursoVida = resolveCursoVidaFromAge(ageDetails.ageYears, params.cursoVida);
  const sexNormalized = normalizeSex(params.sex);
  const effectiveAge = ageDetails.ageYears ?? (
    cursoVida === "primera_infancia" ? 3
      : cursoVida === "infancia" ? 8
        : cursoVida === "adolescencia" ? 15
          : cursoVida === "juventud" ? 24
            : cursoVida === "adultez" ? 40
              : 65
  );

  const memoryByKey = new Map<string, PatientRes3280MemoryRow>();
  for (const row of params.memoryRows || []) {
    const key = `${row.procedure_code}::${row.stage_key}`;
    memoryByKey.set(key, row);
    // Fallback por procedure_code para once_lifetime
    if (!memoryByKey.has(row.procedure_code)) {
      memoryByKey.set(row.procedure_code, row);
    }
  }

  const courseProcedures = RES_3280_CATALOG.filter((p) => p.cursoVida === cursoVida);
  const pendingMandatory: Array<Res3280ProcedureDef & { effectiveStageKey: string }> = [];
  const pendingOptionalOnDemand: Array<Res3280ProcedureDef & { effectiveStageKey: string }> = [];
  const completedValid: Array<{ procedure: Res3280ProcedureDef; memory: PatientRes3280MemoryRow }> = [];
  const omittedBySexOrAge: Array<{ procedure: Res3280ProcedureDef; reason: string }> = [];

  for (const proc of courseProcedures) {
    // 0. Vacunaciones PAI 2026: NUNCA se preguntan por voz ("¿tiene vigente?");
    // se emiten de forma directiva por SMS y Correo Electrónico desde el motor PAI de 30 dosis.
    if (proc.handledByDirectivePai) {
      omittedBySexOrAge.push({
        procedure: proc,
        reason: "Gestionado de forma directiva por SMS y Correo en el motor PAI 2026 (30 dosis)",
      });
      continue;
    }

    // 1. Filtro estricto por SEXO
    if (proc.sex !== "all" && sexNormalized !== "unknown" && proc.sex !== sexNormalized) {
      omittedBySexOrAge.push({
        procedure: proc,
        reason: proc.sex === "F" ? "Aplica solo para sexo Femenino" : "Aplica solo para sexo Masculino",
      });
      continue;
    }

    // 2. Filtro estricto por EDAD (considerando etapa actual; si cumple años en <= 45 días también contempla su hito próximo)
    const inAgeNow = effectiveAge >= proc.minAgeYears && effectiveAge <= proc.maxAgeYears;
    if (!inAgeNow) {
      omittedBySexOrAge.push({
        procedure: proc,
        reason: `Rango de edad ${proc.minAgeYears}-${proc.maxAgeYears} años (paciente tiene ${effectiveAge})`,
      });
      continue;
    }

    // 3. Memoria persistente (Núcleo SADI)
    const effectiveStageKey = resolveEffectiveStageKey(proc, effectiveAge);
    const mem =
      memoryByKey.get(`${proc.code}::${effectiveStageKey}`) ||
      (proc.recurrenceType === "once_lifetime" ? memoryByKey.get(proc.code) : undefined);

    if (isMemoryRecordStillValid(proc, mem, now) && mem) {
      completedValid.push({ procedure: proc, memory: mem });
      continue;
    }

    const enriched = { ...proc, effectiveStageKey };
    if (proc.priority === "obligatorio") {
      pendingMandatory.push(enriched);
    } else {
      pendingOptionalOnDemand.push(enriched);
    }
  }

  const upcomingBirthdayNote =
    ageDetails.daysToNextBirthday !== null &&
      ageDetails.daysToNextBirthday >= 0 &&
      ageDetails.daysToNextBirthday <= 45 &&
      ageDetails.turningAge !== null &&
      ageDetails.nextBirthdayIso
      ? `Próximo cumpleaños en ${ageDetails.daysToNextBirthday} días: cumple ${ageDetails.turningAge} años el ${ageDetails.nextBirthdayIso}.`
      : null;

  return {
    cursoVida,
    cursoLabel: CURSO_VIDA_LABELS[cursoVida],
    sexNormalized,
    sexLabel: sexNormalized === "M" ? "Masculino" : sexNormalized === "F" ? "Femenino" : "No especificado",
    effectiveAge,
    ageDetails,
    upcomingBirthdayNote,
    pendingMandatory,
    pendingOptionalOnDemand,
    completedValid,
    omittedBySexOrAge,
  };
}

export function findCatalogProcedureByCodeOrName(
  codeOrName: string,
  cursoVida?: Res3280CursoVida | null,
): Res3280ProcedureDef | null {
  const raw = String(codeOrName || "").trim();
  if (!raw) return null;
  const exact = RES_3280_CATALOG.find((p) => p.code.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;

  const norm = raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

  const pool = cursoVida
    ? RES_3280_CATALOG.filter((p) => p.cursoVida === cursoVida)
    : RES_3280_CATALOG;

  const byText = pool.find((p) => {
    const n1 = p.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const n2 = p.spokenName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    return n1.includes(norm) || norm.includes(n1) || n2.includes(norm) || norm.includes(n2);
  });
  if (byText) return byText;

  // Coincidencia por palabras clave clínicas comunes dichas por voz
  if (norm.includes("odont") || norm.includes("bucal") || norm.includes("dient")) {
    return pool.find((p) => p.code.includes("odontologia")) || null;
  }
  if (norm.includes("profilax") || norm.includes("limpieza") || norm.includes("placa")) {
    return pool.find((p) => p.code.includes("profilaxis") || p.code.includes("fluor")) || null;
  }
  if (norm.includes("medicina") || norm.includes("general") || norm.includes("familiar") || norm.includes("valoracion")) {
    return pool.find((p) => p.code.includes("medicina_general")) || null;
  }
  if (norm.includes("vacun")) {
    return pool.find((p) => p.code.includes("vacunacion")) || null;
  }
  if (norm.includes("cardio") || norm.includes("glicemia") || norm.includes("colesterol") || norm.includes("lipid")) {
    return pool.find((p) => p.code.includes("tamizaje_rcv")) || null;
  }
  if (norm.includes("citolog") || norm.includes("cuello")) {
    return pool.find((p) => p.code.includes("citologia") || p.code.includes("cuello_uterino")) || null;
  }
  if (norm.includes("vih") || norm.includes("sifil") || norm.includes("its") || norm.includes("hepatitis b")) {
    return pool.find((p) => p.code.includes("pruebas_its")) || null;
  }
  if (norm.includes("anticoncep") || norm.includes("preservativ") || norm.includes("planific")) {
    return pool.find((p) => p.code.includes("asesoria_anticoncepcion")) || null;
  }
  if (norm.includes("vasectom")) {
    return pool.find((p) => p.code.includes("vasectomia")) || null;
  }
  return null;
}
