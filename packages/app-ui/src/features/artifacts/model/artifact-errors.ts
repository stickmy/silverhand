import { ApiError } from "@/lib/api";
import { describeApiError, parseApiErrorBody } from "@/lib/api-error-message";
import { t } from "@/lib/i18n";

export function describeArtifactActionError(err: unknown, actionLabel: string): string {
  return describeApiError(err, {
    backendUnreachableMessage: t("common.unreachable"),
    fallbackMessage: t("common.somethingWrong"),
    actionLabel,
  });
}

export function describeArtifactErrorDetail(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.kind === "backend_unreachable") {
      return t("common.unreachable");
    }
    const parsed = parseApiErrorBody(err.body);
    if (parsed.detail) {
      return parsed.code ? `${parsed.detail} (${parsed.code})` : parsed.detail;
    }
    const statusText = err.statusText.trim();
    return statusText ? `HTTP ${err.status} ${statusText}` : `HTTP ${err.status}`;
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message.trim();
  }
  return t("common.somethingWrong");
}
