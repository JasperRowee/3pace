import type { RemoteDebugPolicy, UserProfile } from "@3pace/shared";
import { cn } from "@3pace/ui";

export interface RemoteDebugPolicyOption {
  value: RemoteDebugPolicy;
  label: string;
  description: string;
}

export const REMOTE_DEBUG_POLICY_OPTIONS: ReadonlyArray<RemoteDebugPolicyOption> = [
  {
    value: "off",
    label: "关闭",
    description: "已关闭：禁止对方查看本机 Bot 终端日志或执行远程调试操作",
  },
  {
    value: "readonly",
    label: "只读",
    description: "只读：允许查看终端日志、运行进程与服务状态，不可执行命令或停止任务",
  },
  {
    value: "write_approve",
    label: "写入审批",
    description: "写入审批：查看日志直接放行；执行诊断命令、停止任务或重置会话需你审批",
  },
  {
    value: "rw_approve",
    label: "读写审批",
    description: "读写审批：查看日志与执行远程调试操作均需经你审批确认",
  },
  {
    value: "full",
    label: "完全访问",
    description: "完全访问：允许直接查看日志、执行诊断命令、管理进程、停止任务与重置会话",
  },
];

export function resolveFriendRemoteDebugPolicy(
  me: Pick<UserProfile, "remoteDebugPolicies" | "remoteDebugAllowedFriendIds"> | null | undefined,
  friendId: string,
): RemoteDebugPolicy {
  if (!me || !friendId) return "off";
  const explicit = me.remoteDebugPolicies?.[friendId];
  if (
    explicit === "off" ||
    explicit === "readonly" ||
    explicit === "write_approve" ||
    explicit === "rw_approve" ||
    explicit === "full"
  ) {
    return explicit;
  }
  return me.remoteDebugAllowedFriendIds?.includes(friendId) ? "full" : "off";
}

export function getRemoteDebugPolicyOption(policy: RemoteDebugPolicy): RemoteDebugPolicyOption {
  return (
    REMOTE_DEBUG_POLICY_OPTIONS.find((opt) => opt.value === policy) ??
    REMOTE_DEBUG_POLICY_OPTIONS[0]!
  );
}

export interface RemoteDebugPolicySelectorProps {
  value: RemoteDebugPolicy;
  onChange: (policy: RemoteDebugPolicy) => void;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
}

export function RemoteDebugPolicySelector({
  value,
  onChange,
  disabled = false,
  compact = false,
  className,
}: RemoteDebugPolicySelectorProps) {
  return (
    <div
      role="radiogroup"
      aria-label="远程调试权限级别"
      className={cn(
        "inline-flex flex-wrap items-center rounded-[9px] p-[2px]",
        disabled && "pointer-events-none opacity-60",
        className,
      )}
      style={{
        background: "var(--bg-subtle)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      {REMOTE_DEBUG_POLICY_OPTIONS.map((opt) => {
        const selected = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            title={opt.description}
            onClick={() => {
              if (!disabled && opt.value !== value) {
                onChange(opt.value);
              }
            }}
            className={cn(
              "rounded-[7px] border-0 cursor-pointer whitespace-nowrap transition-colors outline-none",
              compact ? "h-[22px] px-2 text-[11px]" : "h-[24px] px-2.5 text-[11.5px]",
              selected
                ? "bg-[var(--bg-elevated)] font-medium text-[var(--ink-primary)] shadow-[var(--shadow-xs)]"
                : "bg-transparent text-[var(--ink-tertiary)] hover:text-[var(--ink-primary)]",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
