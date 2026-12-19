import { t } from "./i18n";

export type ErrorCode = "invalid_input" | "state_unavailable" | "newer_schema" | "backup_review_required"
  | "instance_busy" | "unsupported_platform" | "account_mismatch" | "credentials_unavailable"
  | "not_implemented" | "invalid_transition" | "needs_reconciliation" | "login_required" | "authorization_failed" | "share_access_required" | "output_required" | "output_unavailable";

const SAFE_DETAIL = /^[a-z0-9_.:-]{1,64}$/;

export class AppError extends Error {
  readonly detail?: string;
  constructor(readonly code: ErrorCode, detail?: string) {
    super(t().errors[code]);
    this.name = "AppError";
    if (detail && SAFE_DETAIL.test(detail)) this.detail = detail;
  }
}

export function publicError(error: unknown): string {
  // 按输出时的语言取文字：错误可能在确定语言之前创建。
  return error instanceof AppError ? t().errors[error.code] : t().hiddenError;
}
