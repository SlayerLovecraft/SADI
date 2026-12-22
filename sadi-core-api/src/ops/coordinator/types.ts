export type AutonomyMode = "observador" | "supervisado" | "autonomo_con_guardrails";

export type QaChannel = "call_ia" | "sms" | "email" | "whatsapp";

export type PromptScope =
  | "voice_res3280"
  | "voice_campaign"
  | "sms_res3280_fallback"
  | "sms_campaign_default"
  | "email_campaign_default"
  | "whatsapp_default";

export type PromptVersionStatus = "draft" | "active" | "rolled_back" | "archived" | "rejected";

export interface CoordinatorConfig {
  id: number;
  enabled: boolean;
  llm_provider: "gemini" | "openai";
  audit_model: string;
  optimizer_model: string;
  mode_voice: AutonomyMode;
  mode_sms: AutonomyMode;
  mode_email: AutonomyMode;
  mode_whatsapp: AutonomyMode;
  hard_max_call_duration_sec: number;
  target_res3280_duration_sec: number;
  target_campaign_duration_sec: number;
  allow_safe_auto_remediation: boolean;
  remediation_cooldown_minutes: number;
  log_watch_interval_minutes: number;
  optimize_every_n_samples: number;
  rollback_duration_regression_pct: number;
  rollback_success_drop_pct: number;
  daily_llm_budget_calls: number;
  forbidden_phrases: string[];
  updated_by: string | null;
  updated_at: string;
}

export interface PromptVersionRow {
  id: string;
  scope: PromptScope;
  channel: QaChannel;
  version_number: number;
  status: PromptVersionStatus;
  title: string;
  content: string;
  diff_summary: string | null;
  rationale: string | null;
  guardrail_passed: boolean;
  guardrail_report: GuardrailResult;
  parent_version_id: string | null;
  promoted_from_mode: string | null;
  sample_count: number;
  avg_duration_sec: number | null;
  success_rate: number | null;
  avg_qa_score: number | null;
  created_by: string;
  approved_by: string | null;
  activated_at: string | null;
  rolled_back_at: string | null;
  rollback_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface GuardrailResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  checksRun: number;
  charLength: number;
  smsSegments?: number;
}

export interface QaDefect {
  code: string;
  severity: "low" | "medium" | "high" | "critical";
  category: "brevity" | "language" | "phonetics" | "clinical_flow" | "formatting" | "deliverability" | "infrastructure";
  message: string;
  excerpt?: string;
}

export interface QaEvaluationDraft {
  qualityScore: number;
  brevityScore: number;
  durationSeconds: number;
  estimatedSaveableSeconds: number;
  exceededHardLimit: boolean;
  outcomeSuccess: boolean;
  failureDomain: "none" | "script" | "infrastructure" | "patient" | "mixed";
  severity: "low" | "medium" | "high" | "critical";
  engineUsed: string;
  summary: string;
  defects: QaDefect[];
  suggestedFixes: string[];
  metrics: Record<string, unknown>;
}

export const SCOPE_TO_CHANNEL: Record<PromptScope, QaChannel> = {
  voice_res3280: "call_ia",
  voice_campaign: "call_ia",
  sms_res3280_fallback: "sms",
  sms_campaign_default: "sms",
  email_campaign_default: "email",
  whatsapp_default: "whatsapp",
};

export const HARD_CALL_DURATION_CEILING_SEC = 180;
