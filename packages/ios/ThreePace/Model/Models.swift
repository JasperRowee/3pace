import Foundation

// Full native Swift models aligned with @3pace/shared (v0.1.4).
// All optional fields decode safely so the iOS app stays forward-compatible with desktop server updates.

struct Snapshot: Decodable {
    var me: Me
    var bots: [Bot] = []
    var groups: [ChatGroup] = []
    var friends: [Friend] = []
    var projects: [Project] = []
    var threads: [ThreadSummary] = []
    var messagesByThread: [String: [Message]] = [:]
    var needsYou: [NeedsYouItem] = []
    var taskLines: [TaskLineItem] = []
    var reviewDiffs: [ReviewDiffItem] = []
    var artifacts: [ArtifactItem] = []
    var docs: [DocItem] = []
    var miniApps: [MiniAppItem] = []
    var routines: [RoutineItem] = []
    var skills: [SkillItem] = []

    enum CodingKeys: String, CodingKey {
        case me, bots, groups, friends, projects, threads, messagesByThread
        case needsYou, taskLines, reviewDiffs, artifacts, docs, miniApps, routines, skills
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        me = try c.decode(Me.self, forKey: .me)
        bots = (try? c.decode([Bot].self, forKey: .bots)) ?? []
        groups = (try? c.decode([ChatGroup].self, forKey: .groups)) ?? []
        friends = (try? c.decode([Friend].self, forKey: .friends)) ?? []
        projects = (try? c.decode([Project].self, forKey: .projects)) ?? []
        threads = (try? c.decode([ThreadSummary].self, forKey: .threads)) ?? []
        messagesByThread = (try? c.decode([String: [Message]].self, forKey: .messagesByThread)) ?? [:]
        needsYou = (try? c.decode([NeedsYouItem].self, forKey: .needsYou)) ?? []
        taskLines = (try? c.decode([TaskLineItem].self, forKey: .taskLines)) ?? []
        reviewDiffs = (try? c.decode([ReviewDiffItem].self, forKey: .reviewDiffs)) ?? []
        artifacts = (try? c.decode([ArtifactItem].self, forKey: .artifacts)) ?? []
        docs = (try? c.decode([DocItem].self, forKey: .docs)) ?? []
        miniApps = (try? c.decode([MiniAppItem].self, forKey: .miniApps)) ?? []
        routines = (try? c.decode([RoutineItem].self, forKey: .routines)) ?? []
        skills = (try? c.decode([SkillItem].self, forKey: .skills)) ?? []
    }

    var assistant: Bot? { bots.first { $0.id == me.assistantBotId } }
    var assistantThread: ThreadSummary? {
        guard let a = assistant else { return nil }
        return threads.first { $0.id == a.dmThreadId }
    }

    var visibleThreads: [ThreadSummary] {
        threads
            .filter { !$0.hidden }
            .sorted { ($0.pinned ? 1 : 0, $0.lastMessageAt) > ($1.pinned ? 1 : 0, $1.lastMessageAt) }
    }

    var totalUnread: Int {
        visibleThreads.reduce(0) { $0 + $1.unreadCount } + needsYou.count
    }

    func bot(_ id: String?) -> Bot? { bots.first { $0.id == id } }
    func group(for thread: ThreadSummary) -> ChatGroup? { groups.first { $0.id == thread.targetId } }
    func friend(for thread: ThreadSummary) -> Friend? { friends.first { $0.id == thread.targetId } }
    func project(_ id: String?) -> Project? { projects.first { $0.id == id } }

    func memberBots(of thread: ThreadSummary) -> [Bot] {
        if thread.kind == "bot_dm", let b = bot(thread.targetId) { return [b] }
        return (group(for: thread)?.memberBotIds ?? []).compactMap { bot($0) }
    }

    func memberFriends(of thread: ThreadSummary) -> [Friend] {
        if thread.kind == "friend_dm", let f = friend(for: thread) { return [f] }
        return (group(for: thread)?.memberFriendIds ?? []).compactMap { id in friends.first { $0.id == id } }
    }

    func activeBots(in thread: ThreadSummary) -> [Bot] {
        memberBots(of: thread).filter { $0.isWorking }
    }
}

struct PairedDevice: Decodable, Identifiable {
    var id: String
    var name: String
    var platform: String
    var online: Bool
    var lastSeenAt: Double?
}

struct Me: Decodable {
    var id: String
    var name: String
    var avatarUrl: String?
    var irohNodeId: String?
    var deviceName: String?
    var p2pOnline: Bool?
    var pairedDevices: [PairedDevice]?
    var assistantBotId: String?
    var onboardedAt: Double?
}

struct Bot: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var title: String?
    var ownerName: String?
    var isRemoteFriendBot: Bool?
    var avatarShape: String?
    var avatarColor: String?
    var engine: String?
    var model: String?
    var exclusiveProjectId: String?
    var busy: Bool?
    var turnPhase: String? // "idle" | "queued" | "starting" | "thinking"
    var activeSurface: String?
    var currentActivity: String?
    var dmThreadId: String

    var isWorking: Bool {
        if busy == true { return true }
        if let phase = turnPhase, phase != "idle" && !phase.isEmpty { return true }
        return false
    }

    var statusText: String {
        if let act = currentActivity, !act.isEmpty { return act }
        switch turnPhase {
        case "queued": return "排队中…"
        case "starting": return "启动中…"
        case "thinking": return "思考中…"
        default: return busy == true ? "处理中…" : (title ?? "AI 助手")
        }
    }
}

struct Project: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var description: String?
    var sharedMarkdown: String?
    var memberFriendIds: [String]?
    var botIds: [String]?
    var memberBotIds: [String]?
}

struct ChatGroup: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var projectId: String?
    var memberFriendIds: [String]?
    var memberBotIds: [String]
    var recipientRouting: String?
    var threadId: String
}

struct Friend: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var note: String?
    var avatarUrl: String?
    var irohNodeId: String?
    var status: String? // "online" | "offline" | "pending_in" | "pending_out"
    var dmThreadId: String?
}

struct ThreadSummary: Decodable, Identifiable, Hashable {
    var id: String
    var kind: String // "group" | "bot_dm" | "friend_dm"
    var targetId: String
    var title: String
    var subtitle: String?
    var projectId: String?
    var projectName: String?
    var pinned: Bool
    var hidden: Bool
    var unreadCount: Int
    var lastMessagePreview: String
    var lastMessageAt: Double

    /// Clean preview text without raw `[digest] · tools: ...` prefix.
    var cleanPreview: String {
        let trimmed = lastMessagePreview.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "还没有消息" }
        if trimmed.lowercased().hasPrefix("[digest]") {
            if let range = trimmed.range(of: "\n") {
                let rest = String(trimmed[range.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
                return rest.isEmpty ? "使用了工具" : rest
            }
            return "使用了工具"
        }
        return trimmed
    }
}

struct RecordedToolCall: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var summary: String?
    var status: String // "running" | "done"
    var startedAt: Double?
    var finishedAt: Double?
}

struct ChatAttachment: Codable, Identifiable, Hashable {
    var id: String
    var name: String
    var mimeType: String
    var sizeBytes: Int
    var kind: String // "image" | "file"
    var url: String
    var localPath: String?
    var textPreview: String?

    var formattedSize: String {
        ByteCountFormatter.string(fromByteCount: Int64(sizeBytes), countStyle: .file)
    }
}

struct ActionCard: Decodable, Hashable {
    var id: String
    var kind: String // "permission_confirm" | "login_required"
    var status: String // "pending" | "approved_once" | "approved_always" | "denied" | "signed_in"
    var botId: String?
    var botName: String
    var surface: String?
    var targetName: String
    var actionSummary: String
}

struct SkillShare: Decodable, Hashable {
    var skillId: String
    var name: String
    var slug: String
    var description: String
    var version: String
    var author: String
}

struct Message: Decodable, Identifiable {
    var id: String
    var threadId: String
    var role: String // "user" | "bot" | "system"
    var senderUserId: String?
    var senderName: String?
    var senderBotId: String?
    var kind: String?
    var text: String
    var replyToId: String?
    var pinned: Bool?
    var editedAt: Double?
    var attachments: [ChatAttachment]?
    var toolCalls: [RecordedToolCall]?
    var actionCard: ActionCard?
    var skillShare: SkillShare?
    var createdAt: Double

    /// Parses desktop v0.1.4 presentation: extracts tool-call capsule & distinct stopped state.
    func parsedPresentation() -> (toolCalls: [RecordedToolCall], bodyText: String, isStopped: Bool) {
        let recorded = (toolCalls ?? []).filter { !$0.name.trimmingCharacters(in: .whitespaces).isEmpty }
        var stripped = text
        var digestTools: [RecordedToolCall] = []

        // Match `^[digest] · tools: a, b, c\n`
        if let regex = try? NSRegularExpression(
            pattern: #"^\s*\[digest\]\s*[·•|/-]?\s*tools?\s*[:：]\s*([^\n]+)(?:\r?\n+|$)"#,
            options: [.caseInsensitive]
        ) {
            let ns = text as NSString
            if let match = regex.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)) {
                let rawList = ns.substring(with: match.range(at: 1))
                stripped = ns.substring(from: match.range.upperBound)
                let names = rawList
                    .components(separatedBy: CharacterSet(charactersIn: ",，/·•|"))
                    .map { $0.trimmingCharacters(in: .whitespaces) }
                    .filter { !$0.isEmpty }
                digestTools = names.enumerated().map { idx, name in
                    RecordedToolCall(id: "digest-\(idx)-\(name)", name: name, summary: "已调用 \(name)", status: "done")
                }
            }
        }

        let marker = "（已手动停止生成）"
        let trimmed = stripped.trimmingCharacters(in: .whitespacesAndNewlines)
        var isStopped = false
        var body = stripped
        if trimmed == marker {
            isStopped = true
            body = ""
        } else if trimmed.hasSuffix(marker) {
            isStopped = true
            body = String(trimmed.dropLast(marker.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        }

        return (recorded.isEmpty ? digestTools : recorded, body, isStopped)
    }
}

struct NeedsYouItem: Decodable, Identifiable, Hashable {
    var id: String
    var threadId: String
    var threadTitle: String
    var actionCardId: String?
    var routineId: String?
    var kind: String // "permission" | "login" | "routine_error"
    var botId: String?
    var botName: String?
    var summary: String
    var createdAt: Double
}

struct TaskStep: Decodable, Identifiable, Hashable {
    var id: String
    var title: String
    var status: String // "pending" | "running" | "done" | "blocked"
    var assigneeName: String?
}

struct SubagentRun: Decodable, Identifiable, Hashable {
    var id: String
    var role: String
    var botId: String
    var status: String // "running" | "done" | "failed"
    var summary: String
    var startedAt: Double
}

struct TaskLineItem: Decodable, Identifiable, Hashable {
    var id: String
    var threadId: String
    var title: String
    var status: String // "running" | "waiting_user" | "done" | "failed"
    var leadBotId: String?
    var steps: [TaskStep]?
    var subagents: [SubagentRun]?
    var progressPct: Double?
    var updatedAt: Double?
}

struct ReviewDiffItem: Decodable, Identifiable, Hashable {
    var id: String
    var threadId: String
    var docId: String?
    var localFilePath: String?
    var targetTitle: String
    var kind: String
    var botId: String?
    var botName: String
    var summary: String
    var additions: Int
    var deletions: Int
    var beforeText: String
    var afterText: String
    var status: String // "pending" | "accepted" | "reverted"
    var createdAt: Double
}

struct ArtifactItem: Decodable, Identifiable, Hashable {
    var id: String
    var threadId: String
    var docId: String?
    var localFilePath: String?
    var title: String
    var kind: String
    var createdByName: String
    var pinnedAt: Double
}

struct SheetCell: Decodable, Hashable {
    var raw: String
    var bold: Bool?
}

struct SheetTab: Decodable, Identifiable, Hashable {
    var id: String
    var title: String
    var rows: [[SheetCell]]
}

struct DocItem: Decodable, Identifiable, Hashable {
    var id: String
    var title: String
    var kind: String // "doc" | "sheet" | "board" | "slide" | "design" | "code"
    var ownerName: String?
    var projectId: String?
    var visibility: String?
    var content: String
    var sheets: [SheetTab]?
    var updatedAt: Double
}

struct MiniAppItem: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var description: String?
    var kind: String // "url" | "html"
    var url: String?
    var htmlContent: String?
    var sessionSignedIn: Bool?
}

struct RoutineItem: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var botId: String?
    var scheduleLabel: String?
    var cronExpr: String?
    var prompt: String?
    var enabled: Bool
    var lastRunAt: Double?
    var lastStatus: String?
    var lastSummary: String?
}

struct SkillItem: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    var slug: String
    var description: String?
    var version: String?
    var author: String?
    var installed: Bool
}

// MARK: - SSE Events

struct SSEEnvelope: Decodable {
    var type: String
    var threadId: String?
    var messageId: String?
    var botId: String?
    var delta: String?
    var text: String?
}
