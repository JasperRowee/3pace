import Foundation

// The parts of the server's AppBootstrapSnapshot (packages/shared/src/models.ts) the phone shows.
// Unknown keys are ignored, and every field the server may leave out is optional, so the app keeps working as the
// desktop grows.

struct Snapshot: Decodable {
    var me: Me
    var bots: [Bot]
    var groups: [ChatGroup]
    var friends: [Friend]
    var threads: [ThreadSummary]
    var messagesByThread: [String: [Message]]
    var needsYou: [NeedsYouItem]

    var assistant: Bot? { bots.first { $0.id == me.assistantBotId } }
    var assistantThread: ThreadSummary? {
        guard let a = assistant else { return nil }
        return threads.first { $0.id == a.dmThreadId }
    }

    /** Everyone but the assistant, in one list: pinned first, then newest. */
    var listThreads: [ThreadSummary] {
        threads
            .filter { $0.id != assistantThread?.id && !$0.hidden }
            .sorted { ($0.pinned ? 1 : 0, $0.lastMessageAt) > ($1.pinned ? 1 : 0, $1.lastMessageAt) }
    }

    func bot(_ id: String?) -> Bot? { bots.first { $0.id == id } }
    func group(for thread: ThreadSummary) -> ChatGroup? { groups.first { $0.id == thread.targetId } }
    func friend(for thread: ThreadSummary) -> Friend? { friends.first { $0.id == thread.targetId } }
    func memberBots(of thread: ThreadSummary) -> [Bot] {
        (group(for: thread)?.memberBotIds ?? []).compactMap { bot($0) }
    }
}

struct Me: Decodable {
    var id: String
    var name: String
    var avatarUrl: String?
    var assistantBotId: String?
    var onboardedAt: Double?
}

struct Bot: Decodable, Identifiable {
    var id: String
    var name: String
    var title: String?
    var avatarShape: String?
    var avatarColor: String?
    var busy: Bool?
    var model: String?
    var dmThreadId: String
}

struct ChatGroup: Decodable, Identifiable {
    var id: String
    var name: String
    var memberBotIds: [String]
    var threadId: String
}

struct Friend: Decodable, Identifiable {
    var id: String
    var name: String
    var status: String?
    var avatarUrl: String?
}

struct ThreadSummary: Decodable, Identifiable, Hashable {
    var id: String
    var kind: String // "group" | "bot_dm" | "friend_dm"
    var targetId: String
    var title: String
    var pinned: Bool
    var hidden: Bool
    var unreadCount: Int
    var lastMessagePreview: String
    var lastMessageAt: Double
}

struct ActionCard: Decodable {
    var id: String
    var kind: String // "permission_confirm" | "login_required"
    var status: String
    var botName: String
    var targetName: String
    var actionSummary: String
}

struct Message: Decodable, Identifiable {
    var id: String
    var threadId: String
    var role: String // "user" | "bot" | "system"
    var senderName: String?
    var senderBotId: String?
    var text: String
    var createdAt: Double
    var actionCard: ActionCard?
}

struct NeedsYouItem: Decodable, Identifiable {
    var id: String
    var threadId: String
    var threadTitle: String
    var actionCardId: String?
    var kind: String // "permission" | "login" | "routine_error"
    var botId: String?
    var botName: String?
    var summary: String
    var createdAt: Double
}
