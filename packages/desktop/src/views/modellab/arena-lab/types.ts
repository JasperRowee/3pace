import type { BotAvatarSource } from "@3pace/ui";

export type ScoreboardDomainId = "overall" | "frontend" | "backend" | "mobile" | "debug" | "docs";
export type TierRoutingDomainId = "default" | "frontend" | "backend" | "mobile" | "debug" | "docs";
export type TierId = "flagship" | "sub_flagship" | "mainstream" | "value";

export interface ModelBenchmarkEntry {
  id: string;
  engine: string;
  model: string;
  displayName: string;
  aaIntelligence: number | null;
  aaCoding?: number;
  pricePer1MUsd?: number;
  priceTier?: string | null;
  aaCostToRunUsd?: number | null;
  aaTimeMin?: number | null;
  contextWindow?: string | null;
  vendor?: string | null;
  effortTier?: string | null;
  localTasksCount?: number;
  localApprovalRate?: number;
  connected?: boolean;
}

export interface ModelDomainPrefs {
  customOrder?: Partial<Record<ScoreboardDomainId, string[]>>;
}

export interface TierSlot {
  id: string;
  engine: string;
  model: string;
  label: string;
  accountProfileId?: string | null;
  fiveHourMinPct?: number | null;
  sevenDayMinPct?: number | null;
}

export interface TierRoutingConfig {
  defaultThresholds?: {
    fiveHourMinPct?: number;
    sevenDayMinPct?: number;
  };
  domains: Record<string, Partial<Record<TierId, TierSlot[]>>>;
  updatedAt?: number;
}

export interface ArenaContestant {
  id: string;
  codename: string;
  avatarColor?: string;
  avatarShape?: string;
  engine: string;
  model: string;
  effortLevel?: string;
}

export interface ArenaRunResult {
  contestantId: string;
  status: string;
  startedAt?: number;
  completedAt?: number;
  durationMs?: number;
  tokens?: number;
  estimatedUsd?: number;
  title?: string;
  outputText?: string;
  mediaKind?: string;
}

export interface ArenaSessionScore {
  judgeId: string;
  contestantId: string;
  score: number;
  comment?: string;
  scoredAt?: number;
}

export interface ArenaSession {
  id: string;
  prompt: string;
  mediaKind?: string;
  phase: string;
  createdAt: number;
  updatedAt: number;
  contestants: ArenaContestant[];
  runs: Record<string, ArenaRunResult>;
  scores?: ArenaSessionScore[];
  excludeFromRanking?: boolean;
}

export interface LiveBot extends BotAvatarSource {
  id: string;
  name: string;
  title?: string;
  engine?: string;
  model?: string;
}

export type ArenaMode = "comprehensive" | "solve";

export interface SolveChallengeItem {
  id: string;
  title: string;
  source?: string;
  category: string;
  difficulty: "beginner" | "intermediate" | "advanced" | string;
  codebaseMeta: string;
  passCriteria?: string;
  verifyCommand: string;
  targetFile?: string;
  starterCode?: string;
  prompt: string;
}

export interface SolveVerifyResult {
  ok: boolean;
  passed: boolean;
  exitCode: number;
  passCount: number;
  failCount: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface SolveRoundRecord {
  round: number;
  passed: boolean;
  passCount: number;
  failCount: number;
  durationMs: number;
  outputText: string;
  stderr: string;
  stdout: string;
}

export interface PromptBankItem {
  id: string;
  title: string;
  category: string;
  source?: string;
  difficulty: "beginner" | "intermediate" | "advanced" | string;
  prompt: string;
  isBuiltin?: boolean;
  createdAt?: number;
}

export interface SkillSummary {
  id: string;
  name: string;
  description?: string | null;
  category?: string | null;
}

export type EffortLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type WorkflowEffortLevel = "low" | "medium" | "high" | "max";
export type WorkMode = "auto" | "solo" | "parallel" | "self_claim" | "blind";
export type ExecutionStyle = "auto" | "direct" | "tdd" | "verify_as_you_go";
export type VerificationMode = "auto" | "off" | "basic" | "full";

export interface ArenaWorkflowConfig {
  workMode: WorkMode;
  specEnabled: boolean;
  approvalRequired: boolean;
  executionStyle: ExecutionStyle;
  verificationMode: VerificationMode;
  dispatchEffort: WorkflowEffortLevel;
  skillIds: string[];
}

export interface ArenaInitialSnapshot {
  bots?: LiveBot[];
  models?: ModelBenchmarkEntry[];
  skills?: SkillSummary[];
  modelDomainPrefs?: ModelDomainPrefs;
}

export interface ArenaHubData {
  connected: boolean;
  bots: LiveBot[];
  models: ModelBenchmarkEntry[];
  domainPrefs: ModelDomainPrefs;
  tierRouting: TierRoutingConfig;
  sessions: ArenaSession[];
  promptBank: PromptBankItem[];
  solveChallenges: SolveChallengeItem[];
  skills: SkillSummary[];
}
