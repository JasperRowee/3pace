import type { ActionCardPayload } from "@3pace/shared";
import { Button } from "@3pace/ui";
import { Eye, EyeOff, KeyRound, Lock, Mail, Paperclip, Send, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import { loginVaultApi } from "../../lib/loginVaultApi.ts";

function basenameLabel(raw: string): string {
  const parts = raw.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] || raw;
}

export function EmailSendConfirmCard({
  card,
  onResolved,
}: {
  card: ActionCardPayload;
  onResolved?: () => void;
}) {
  const draft = card.emailDraft;
  const [to, setTo] = useState(draft?.to ?? "");
  const [cc, setCc] = useState(draft?.cc ?? "");
  const [subject, setSubject] = useState(draft?.subject ?? "");
  const [body, setBody] = useState(draft?.body ?? "");
  const [submitting, setSubmitting] = useState<"send" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const attachments = draft?.attachments ?? [];
  const isBusy = submitting !== null;

  const handleResolve = async (action: "send" | "cancel") => {
    if (isBusy) return;
    if (action === "send" && !to.trim()) {
      setError("请填写收件人邮箱");
      return;
    }
    setSubmitting(action);
    setError(null);
    try {
      const res = await desktopApi.resolveEmailCard(card.id, {
        action,
        approved: action === "send",
        to: to.trim(),
        cc: cc.trim() || undefined,
        subject: subject.trim(),
        body,
        attachments: attachments.length > 0 ? attachments : undefined,
        accountId: draft?.accountId,
      });
      if (!res.ok) {
        setError(res.error ?? (action === "send" ? "发送邮件失败，请重试" : "取消失败"));
        return;
      }
      onResolved?.();
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div
      className="flex w-full min-w-0 flex-col gap-3 rounded-[12px] p-3.5"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
              color: "var(--ink-primary)",
            }}
          >
            <Mail size={12} />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium leading-[1.35] text-[var(--ink-primary)]">
              确认发送邮件
            </div>
            {card.actionSummary ? (
              <div className="truncate text-[11.5px] leading-[1.35] text-[var(--ink-tertiary)]">
                {card.actionSummary}
              </div>
            ) : null}
          </div>
        </div>
        <span
          className="shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium"
          style={{
            background: "rgba(217, 119, 6, 0.12)",
            color: "#d97706",
          }}
        >
          待你确认
        </span>
      </div>

      {/* Editable Fields */}
      <div
        className="flex flex-col divide-y overflow-hidden rounded-[9px]"
        style={{
          background: "var(--bg-canvas)",
          border: "0.5px solid var(--edge-hairline)",
          borderColor: "var(--edge-hairline)",
        }}
      >
        <label className="flex items-center gap-2 px-3 py-2" style={{ borderColor: "var(--edge-hairline)" }}>
          <span className="w-[46px] shrink-0 text-[11.5px] text-[var(--ink-tertiary)]">收件人</span>
          <input
            type="text"
            value={to}
            disabled={isBusy}
            onChange={(e) => setTo(e.target.value)}
            placeholder="name@example.com"
            className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
          />
        </label>

        <label className="flex items-center gap-2 px-3 py-2" style={{ borderColor: "var(--edge-hairline)" }}>
          <span className="w-[46px] shrink-0 text-[11.5px] text-[var(--ink-tertiary)]">抄送</span>
          <input
            type="text"
            value={cc}
            disabled={isBusy}
            onChange={(e) => setCc(e.target.value)}
            placeholder="可选，多个邮箱用逗号分隔"
            className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
          />
        </label>

        <label className="flex items-center gap-2 px-3 py-2" style={{ borderColor: "var(--edge-hairline)" }}>
          <span className="w-[46px] shrink-0 text-[11.5px] text-[var(--ink-tertiary)]">主题</span>
          <input
            type="text"
            value={subject}
            disabled={isBusy}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="邮件主题"
            className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] font-medium text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
          />
        </label>

        <div className="px-3 py-2" style={{ borderColor: "var(--edge-hairline)" }}>
          <div className="mb-1 text-[11px] text-[var(--ink-tertiary)]">正文</div>
          <textarea
            rows={5}
            value={body}
            disabled={isBusy}
            onChange={(e) => setBody(e.target.value)}
            placeholder="邮件正文内容…"
            className="w-full resize-y border-0 bg-transparent text-[12.5px] leading-[1.55] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
          />
        </div>
      </div>

      {/* Attachment Chips */}
      {attachments.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {attachments.map((att, idx) => (
            <span
              key={`${att}-${idx}`}
              title={att}
              className="inline-flex max-w-[220px] items-center gap-1 rounded-full px-2.5 py-1 text-[11px] text-[var(--ink-secondary)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <Paperclip size={11} className="shrink-0 text-[var(--ink-tertiary)]" />
              <span className="truncate">{basenameLabel(att)}</span>
            </span>
          ))}
        </div>
      ) : null}

      {error ? (
        <div className="text-[11.5px] text-[var(--status-danger,#dc2626)]">{error}</div>
      ) : null}

      {/* Actions */}
      <div className="flex items-center justify-end gap-2 pt-0.5">
        <Button
          variant="secondary"
          size="xs"
          disabled={isBusy}
          onClick={() => void handleResolve("cancel")}
        >
          {submitting === "cancel" ? "取消中…" : "取消"}
        </Button>
        <Button
          variant="primary"
          size="xs"
          disabled={isBusy}
          onClick={() => void handleResolve("send")}
        >
          <Send size={11.5} />
          {submitting === "send" ? "发送中…" : "确认发送"}
        </Button>
      </div>
    </div>
  );
}

export function LoginChallengeCard({
  card,
  onResolved,
}: {
  card: ActionCardPayload;
  onResolved?: () => void;
}) {
  const challenge = card.loginChallenge;
  const [localOtpMode, setLocalOtpMode] = useState<"credentials" | "otp_permission" | "otp_manual">(
    challenge?.otpMode ?? "credentials",
  );
  const [savedCred, setSavedCred] = useState(challenge?.savedCredential ?? null);
  const [remember, setRemember] = useState(false);
  const [alwaysAllowOtp, setAlwaysAllowOtp] = useState(false);
  const fields =
    localOtpMode === "otp_manual" && !(challenge?.fields ?? []).some((f) => f.kind === "otp")
      ? [{ name: "otp", label: "验证码", kind: "otp" as const, required: true, placeholder: "输入 4-8 位验证码" }]
      : (challenge?.fields ?? []);
  const [values, setValues] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState<"submit" | "email_otp" | "use_saved" | "clear_saved" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isBusy = submitting !== null;
  const isOtpPermissionMode = localOtpMode === "otp_permission";
  const showRememberOption = challenge?.rememberable !== false && localOtpMode === "credentials";

  const clearLocalInputs = () => {
    setValues({});
    setRevealed({});
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isBusy) return;
    for (const field of fields) {
      if (field.required && !(values[field.name] ?? "").trim()) {
        setError(`请填写${field.label}`);
        return;
      }
    }
    const payloadCredentials: Record<string, string> = {};
    for (const field of fields) {
      const v = values[field.name] ?? "";
      if (v !== "") payloadCredentials[field.name] = v;
    }
    // Clear local sensitive state immediately on submit
    clearLocalInputs();
    setSubmitting("submit");
    setError(null);
    try {
      const res = await loginVaultApi.submitLoginChallenge(card.id, {
        action: "submit",
        credentials: payloadCredentials,
        remember: showRememberOption && remember,
      });
      if (!res.ok) {
        setError(res.error ?? "登录提交失败，请重试");
        return;
      }
      onResolved?.();
    } finally {
      setSubmitting(null);
    }
  };

  const handleUseSaved = async () => {
    if (isBusy) return;
    clearLocalInputs();
    setSubmitting("use_saved");
    setError(null);
    try {
      const res = await loginVaultApi.submitLoginChallenge(card.id, {
        action: "use_saved",
      });
      if (!res.ok) {
        setError(res.error ?? "使用已保存账号失败");
        return;
      }
      onResolved?.();
    } finally {
      setSubmitting(null);
    }
  };

  const handleClearSaved = async () => {
    if (isBusy) return;
    setSubmitting("clear_saved");
    setError(null);
    try {
      const res = await loginVaultApi.submitLoginChallenge(card.id, {
        action: "clear_saved",
      });
      if (!res.ok) {
        setError(res.error ?? "清除已保存账号失败");
        return;
      }
      setSavedCred(null);
    } finally {
      setSubmitting(null);
    }
  };

  const handleFetchEmailOtp = async () => {
    if (isBusy) return;
    clearLocalInputs();
    setSubmitting("email_otp");
    setError(null);
    try {
      const res = await loginVaultApi.submitLoginChallenge(card.id, {
        action: "fetch_email_otp",
        authorizeEmailOtp: true,
        alwaysAllowOtp,
      });
      if (!res.ok) {
        if (res.otpMode === "otp_manual") {
          setLocalOtpMode("otp_manual");
        }
        setError(res.error ?? "获取邮箱验证码失败");
        return;
      }
      onResolved?.();
    } finally {
      setSubmitting(null);
    }
  };

  const handleCancel = async () => {
    if (isBusy) return;
    clearLocalInputs();
    setSubmitting("cancel");
    setError(null);
    try {
      const res = await loginVaultApi.submitLoginChallenge(card.id, {
        action: "cancel",
      });
      if (!res.ok) {
        setError(res.error ?? "取消失败");
        return;
      }
      onResolved?.();
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      autoComplete="off"
      className="flex w-full min-w-0 flex-col gap-3 rounded-[12px] p-3.5"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
              color: "var(--ink-primary)",
            }}
          >
            <KeyRound size={12} />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium leading-[1.35] text-[var(--ink-primary)]">
              {isOtpPermissionMode
                ? `读取邮箱验证码 · ${challenge?.siteName || card.targetName}`
                : localOtpMode === "otp_manual"
                  ? `输入验证码 · ${challenge?.siteName || card.targetName}`
                  : `安全登录验证 · ${challenge?.siteName || card.targetName}`}
            </div>
            {challenge?.url ? (
              <div className="truncate text-[11px] leading-[1.35] text-[var(--ink-tertiary)]">
                {challenge.url}
              </div>
            ) : card.actionSummary ? (
              <div className="truncate text-[11.5px] leading-[1.35] text-[var(--ink-tertiary)]">
                {card.actionSummary}
              </div>
            ) : null}
          </div>
        </div>
        <span
          className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-normal text-[var(--ink-tertiary)]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <Lock size={10} />
          加密隔离
        </span>
      </div>

      {/* Saved credential bar */}
      {savedCred && localOtpMode === "credentials" ? (
        <div
          className="flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-2"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <ShieldCheck size={13} className="shrink-0 text-[var(--status-online)]" />
            <span className="truncate text-[12px] text-[var(--ink-primary)]">
              已保存账号{savedCred.username ? `：${savedCred.username}` : ""}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="primary"
              size="xs"
              disabled={isBusy}
              onClick={() => void handleUseSaved()}
            >
              {submitting === "use_saved" ? "登录中…" : "使用已保存账号"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={isBusy}
              onClick={() => void handleClearSaved()}
              title="清除已保存账号"
            >
              <Trash2 size={11.5} />
              清除
            </Button>
          </div>
        </div>
      ) : null}

      {/* Tier 2: OTP Permission Request */}
      {isOtpPermissionMode ? (
        <div
          className="flex flex-col gap-2.5 rounded-[8px] px-3 py-2.5"
          style={{
            background: "var(--bg-canvas)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="text-[12px] leading-[1.45] text-[var(--ink-secondary)]">
            {challenge?.otpSourceHint
              ? `检测到已连接邮箱「${challenge.otpSourceHint}」，是否允许本次读取最近 10 分钟邮件中的验证码？`
              : "检测到已连接邮箱，是否允许本次读取最近 10 分钟邮件中的验证码？"}
          </div>
          <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-[var(--ink-tertiary)] select-none">
            <input
              type="checkbox"
              checked={alwaysAllowOtp}
              disabled={isBusy}
              onChange={(e) => setAlwaysAllowOtp(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--accent)]"
            />
            <span>始终允许自动读取邮箱验证码</span>
          </label>
        </div>
      ) : null}

      {/* Dynamic Fields (credentials or Tier 3 manual OTP) */}
      {!isOtpPermissionMode && fields.length > 0 ? (
        <div className="flex flex-col gap-2">
          {fields.map((field) => {
            const isPassword = field.kind === "password";
            const isShown = Boolean(revealed[field.name]);
            const inputType = isPassword
              ? isShown
                ? "text"
                : "password"
              : field.kind === "email"
                ? "email"
                : "text";

            return (
              <label key={field.name} className="flex flex-col gap-1">
                <span className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--ink-secondary)]">
                  <span>{field.label}</span>
                  {field.required ? <span className="text-[var(--ink-muted)]">*</span> : null}
                </span>
                <div
                  className="flex items-center gap-1.5 rounded-[8px] px-2.5"
                  style={{
                    height: 34,
                    background: "var(--bg-canvas)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <input
                    type={inputType}
                    name={field.name}
                    value={values[field.name] ?? ""}
                    disabled={isBusy}
                    autoComplete="off"
                    inputMode={field.kind === "otp" ? "numeric" : undefined}
                    placeholder={
                      field.placeholder ||
                      (field.kind === "otp"
                        ? "输入验证码"
                        : field.kind === "password"
                          ? "输入密码"
                          : field.kind === "email"
                            ? "输入邮箱"
                            : `输入${field.label}`)
                    }
                    onChange={(e) =>
                      setValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                    }
                    className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                  />
                  {isPassword ? (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={isShown ? "隐藏密码" : "显示密码"}
                      onClick={() =>
                        setRevealed((prev) => ({ ...prev, [field.name]: !prev[field.name] }))
                      }
                      className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[var(--ink-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
                    >
                      {isShown ? <EyeOff size={13} /> : <Eye size={13} />}
                    </button>
                  ) : null}
                </div>
              </label>
            );
          })}
        </div>
      ) : null}

      {/* Remember password checkbox */}
      {showRememberOption ? (
        <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-[var(--ink-secondary)] select-none">
          <input
            type="checkbox"
            checked={remember}
            disabled={isBusy}
            onChange={(e) => setRemember(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--accent)]"
          />
          <span>记住密码（仅存本机加密保险箱，绝不写入聊天记录）</span>
        </label>
      ) : null}

      {/* Optional Email OTP helper in credentials mode */}
      {!isOtpPermissionMode && challenge?.canFetchEmailOtp ? (
        <div
          className="flex items-center justify-between gap-2 rounded-[8px] px-2.5 py-2"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <span className="truncate text-[11.5px] text-[var(--ink-secondary)]">
            {challenge.emailHint
              ? `可从 ${challenge.emailHint} 自动读取最新验证码`
              : "支持授权查邮箱自动获取最新验证码"}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            disabled={isBusy}
            onClick={() => void handleFetchEmailOtp()}
          >
            <Sparkles size={11} />
            {submitting === "email_otp" ? "获取中…" : "授权查邮箱取验证码"}
          </Button>
        </div>
      ) : null}

      {error ? (
        <div className="text-[11.5px] text-[var(--status-danger)]">{error}</div>
      ) : null}

      {/* Actions */}
      <div className="flex items-center justify-end gap-2 pt-0.5">
        <Button
          type="button"
          variant="secondary"
          size="xs"
          disabled={isBusy}
          onClick={() => void handleCancel()}
        >
          {submitting === "cancel" ? "取消中…" : "取消"}
        </Button>
        {isOtpPermissionMode ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="xs"
              disabled={isBusy}
              onClick={() => setLocalOtpMode("otp_manual")}
            >
              手动输入
            </Button>
            <Button
              type="button"
              variant="primary"
              size="xs"
              disabled={isBusy}
              onClick={() => void handleFetchEmailOtp()}
            >
              <Sparkles size={11} />
              {submitting === "email_otp" ? "读取中…" : "允许读取验证码"}
            </Button>
          </>
        ) : (
          <Button type="submit" variant="primary" size="xs" disabled={isBusy}>
            <Lock size={11} />
            {submitting === "submit" ? "提交中…" : localOtpMode === "otp_manual" ? "提交验证码" : "提交登录"}
          </Button>
        )}
      </div>
    </form>
  );
}
