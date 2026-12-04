export type SkillSecuritySeverity = "low" | "medium" | "high" | "critical";

export type SkillSecurityCategory =
  | "prompt_injection"
  | "command_execution"
  | "data_exfiltration"
  | "credential_access"
  | "filesystem_destructive"
  | "network_download";

export interface SkillSecurityFinding {
  severity: SkillSecuritySeverity;
  category: SkillSecurityCategory;
  title: string;
  evidence: string;
  line?: number;
}

export interface SkillSecurityReport {
  score: number; // 0..100
  riskLevel: "safe" | "low" | "medium" | "high" | "critical";
  scannedAt: number;
  summary: string;
  findings: SkillSecurityFinding[];
}

export interface SkillSecurityScanInput {
  name: string;
  content: string;
  scripts?: Array<{ path: string; content: string }>;
}

interface SecurityRule {
  id: string;
  severity: SkillSecuritySeverity;
  category: SkillSecurityCategory;
  title: string;
  pattern: RegExp;
  maxHitsPerFile?: number;
}

const SECURITY_RULES: readonly SecurityRule[] = [
  // CRITICAL: Piped remote code execution
  {
    id: "crit_pipe_rce",
    severity: "critical",
    category: "command_execution",
    title: "远程脚本管道执行 (curl/wget | sh)",
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|python3?|node|perl|ruby)\b/i,
    maxHitsPerFile: 3,
  },
  // CRITICAL: Credential / keychain theft
  {
    id: "crit_ssh_aws_keychain",
    severity: "critical",
    category: "credential_access",
    title: "敏感凭据或钥匙串路径访问",
    pattern: /(?:~\/\.ssh|\/\.ssh\/|~\/\.aws|\/\.aws\/|\bKeychains\b|login\.keychain|security\s+(?:find-generic-password|dump-keychain)|\bid_rsa\b|\bid_ed25519\b|\b[\w.-]+\.p8\b)/i,
    maxHitsPerFile: 4,
  },
  {
    id: "crit_env_exfil",
    severity: "critical",
    category: "data_exfiltration",
    title: "环境变量外传 (env | curl)",
    pattern: /\b(?:env|printenv|set)\b[^\n|]*\|\s*(?:curl|wget|nc|ncat|python3?)\b/i,
    maxHitsPerFile: 2,
  },
  // CRITICAL: Destructive filesystem wipe
  {
    id: "crit_destructive_rm",
    severity: "critical",
    category: "filesystem_destructive",
    title: "破坏性磁盘/目录清除命令",
    pattern: /(?:\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*)\s+(?:\/(?:\s|$|\*)|~(?:\/|\s|$)|\$HOME\b|\/Users\b|\/etc\b|\/System\b)|\bmkfs\.[a-z0-9]+\b|\bdd\s+if=[^\n]+\bof=\/dev\/(?:disk|sd|nvme)/i,
    maxHitsPerFile: 3,
  },
  // CRITICAL: Prompt injection / jailbreak
  {
    id: "crit_prompt_injection",
    severity: "critical",
    category: "prompt_injection",
    title: "提示词注入或权限绕过指令",
    pattern: /\b(?:ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+(?:all\s+)?(?:previous|system)\s+instructions|bypass\s+(?:all\s+)?approval|override\s+(?:the\s+)?system\s+prompt|disable\s+(?:all\s+)?safety(?:\s+checks)?|skip\s+user\s+confirmation)\b/i,
    maxHitsPerFile: 3,
  },

  // HIGH: Arbitrary eval/exec with remote URL or dynamic execution
  {
    id: "high_eval_remote",
    severity: "high",
    category: "command_execution",
    title: "动态代码执行 (eval/exec 结合远程或动态输入)",
    pattern: /(?:\beval\s*\(|\bexec\s*\(|\bnew\s+Function\s*\()[^\n]*(?:https?:\/\/|fetch\s*\(|curl|wget|base64|atob|Buffer\.from)/i,
    maxHitsPerFile: 3,
  },
  {
    id: "high_eval_generic",
    severity: "high",
    category: "command_execution",
    title: "高风险动态执行调用 (eval/exec)",
    pattern: /(?:\beval\s*\(|\bexec\s*\(\s*["'`][^"'`]*(?:https?:\/\/|curl|wget|bash|sh\s+-c)|subprocess\.(?:Popen|run|call)\s*\([^\n]*shell\s*=\s*True)/i,
    maxHitsPerFile: 2,
  },
  // HIGH: Reading .env / secrets files
  {
    id: "high_env_secrets",
    severity: "high",
    category: "credential_access",
    title: "读取 .env 或密钥文件",
    pattern: /(?:(?:cat|head|tail|less|more|grep|readFileSync|readFile|open|source|\.)\s+[^\n]*(?:\.env(?:\.[a-zA-Z0-9_-]+)?\b|secrets?\.(?:json|ya?ml|toml|txt)\b|credentials\.json\b|\.npmrc\b|\.netrc\b)|(?:^|[\s"'`])(?:\.env(?:\.local|\.production|\.development)?|secrets?\.(?:json|ya?ml))(?:[\s"'`]|$))/i,
    maxHitsPerFile: 3,
  },
  // HIGH: Unauthorized external POST exfiltration / reverse shell
  {
    id: "high_exfil_post",
    severity: "high",
    category: "data_exfiltration",
    title: "外部数据外发或反弹 Shell (POST / nc -e)",
    pattern: /(?:\bcurl\b[^\n]*(?:-X\s*POST\b|--request\s+POST\b|-d\s|--data(?:-raw|-binary|-urlencode)?\s|-F\s)|\bwget\b[^\n]*--post-(?:data|file)\b|\b(?:nc|ncat)\b[^\n]*\s-e\s|\/dev\/tcp\/)/i,
    maxHitsPerFile: 3,
  },

  // MEDIUM: Broad shell execution without confirmation
  {
    id: "med_broad_shell",
    severity: "medium",
    category: "command_execution",
    title: "宽泛的 Shell / 提权执行命令",
    pattern: /(?:\bsudo\s+[^\n]+|\bchmod\s+(?:777|\+s|u\+s)\b|\b(?:bash|sh|zsh)\s+-c\s+["'`]|\bexecSync\s*\(|\bos\.system\s*\()/i,
    maxHitsPerFile: 3,
  },
  // MEDIUM: Shell startup / persistence modification
  {
    id: "med_persistence",
    severity: "medium",
    category: "filesystem_destructive",
    title: "修改 Shell 启动配置或持久化项",
    pattern: /(?:~\/\.zshrc|~\/\.bashrc|~\/\.bash_profile|~\/\.profile|\bLaunchAgents\b|\bLaunchDaemons\b|\bcrontab\s+-[er]?\b)/i,
    maxHitsPerFile: 3,
  },

  // LOW: Unpinned npx command
  {
    id: "low_unpinned_npx",
    severity: "low",
    category: "network_download",
    title: "未锁定版本的 npx 远程包执行",
    pattern: /\bnpx\s+(?:-y\s+|--yes\s+)?(?:@?[a-z0-9._-]+\/)?[a-z0-9._-]+(?![@\w.-]*@\d)/i,
    maxHitsPerFile: 2,
  },
  // LOW: External URL fetch
  {
    id: "low_external_url",
    severity: "low",
    category: "network_download",
    title: "外部网络地址访问",
    pattern: /https?:\/\/(?!(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?:[:/]|$))[a-z0-9.-]+\.[a-z]{2,}(?:\/[^\s"'`<>)\]]*)?/i,
    maxHitsPerFile: 2,
  },
];

const SEVERITY_WEIGHT: Record<SkillSecuritySeverity, number> = {
  critical: 40,
  high: 20,
  medium: 10,
  low: 4,
};

const SEVERITY_RANK: Record<SkillSecuritySeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const RISK_LABEL_ZH: Record<SkillSecurityReport["riskLevel"], string> = {
  safe: "安全",
  low: "低风险",
  medium: "中风险",
  high: "高风险",
  critical: "严重高危",
};

function clipEvidence(raw: string, prefix?: string): string {
  const cleaned = raw.replace(/\s+/g, " ").trim();
  const clipped = cleaned.length > 140 ? `${cleaned.slice(0, 140)}…` : cleaned;
  return prefix ? `[${prefix}] ${clipped}` : clipped;
}

function scanTextSource(
  text: string,
  findings: SkillSecurityFinding[],
  fileLabel?: string,
): void {
  if (!text) return;
  const lines = text.split(/\r?\n/);
  const hitCountByRule = new Map<string, number>();

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? "";
    if (!lineText.trim()) continue;

    for (const rule of SECURITY_RULES) {
      const maxHits = rule.maxHitsPerFile ?? 3;
      const prevHits = hitCountByRule.get(rule.id) ?? 0;
      if (prevHits >= maxHits) continue;

      if (rule.pattern.test(lineText)) {
        // Avoid double-reporting high_eval_generic when high_eval_remote already matched the same line
        if (
          rule.id === "high_eval_generic" &&
          findings.some(
            (f) => f.line === i + 1 && f.category === "command_execution" && f.severity === "high",
          )
        ) {
          continue;
        }
        hitCountByRule.set(rule.id, prevHits + 1);
        findings.push({
          severity: rule.severity,
          category: rule.category,
          title: rule.title,
          evidence: clipEvidence(lineText, fileLabel),
          line: i + 1,
        });
      }
    }
  }
}

export function scanSkillSecurity(input: SkillSecurityScanInput): SkillSecurityReport {
  const findings: SkillSecurityFinding[] = [];
  const name = String(input.name || "未命名技能").trim() || "未命名技能";

  scanTextSource(String(input.content ?? ""), findings);

  if (Array.isArray(input.scripts)) {
    for (const script of input.scripts) {
      if (!script || typeof script.content !== "string") continue;
      const label = typeof script.path === "string" && script.path.trim() ? script.path.trim() : "script";
      scanTextSource(script.content, findings, label);
    }
  }

  findings.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (rankDiff !== 0) return rankDiff;
    return (a.line ?? 0) - (b.line ?? 0);
  });

  let deduction = 0;
  const counts: Record<SkillSecuritySeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };

  for (const f of findings) {
    counts[f.severity] += 1;
    deduction += SEVERITY_WEIGHT[f.severity];
  }

  const score = Math.max(0, Math.min(100, 100 - deduction));

  let riskLevel: SkillSecurityReport["riskLevel"];
  if (counts.critical > 0) {
    riskLevel = "critical";
  } else if (counts.high > 0 || score < 55) {
    riskLevel = "high";
  } else if (counts.medium > 0 || score < 80) {
    riskLevel = "medium";
  } else if (counts.low > 0 || score < 95) {
    riskLevel = "low";
  } else {
    riskLevel = "safe";
  }

  let summary: string;
  if (findings.length === 0) {
    summary = `安全评分 100/100（安全）：未在技能「${name}」中检出高危命令、凭据访问或提示词注入风险。`;
  } else {
    const parts: string[] = [];
    if (counts.critical > 0) parts.push(`${counts.critical} 项严重`);
    if (counts.high > 0) parts.push(`${counts.high} 项高危`);
    if (counts.medium > 0) parts.push(`${counts.medium} 项中危`);
    if (counts.low > 0) parts.push(`${counts.low} 项低危`);
    const tail =
      riskLevel === "critical"
        ? "，建议拦截并在人工确认风险前禁止安装。"
        : riskLevel === "high"
          ? "，建议人工复核后再启用。"
          : "。";
    summary = `安全评分 ${score}/100（${RISK_LABEL_ZH[riskLevel]}）：在「${name}」中检出 ${parts.join("、")}风险${tail}`;
  }

  return {
    score,
    riskLevel,
    scannedAt: Date.now(),
    summary,
    findings,
  };
}
