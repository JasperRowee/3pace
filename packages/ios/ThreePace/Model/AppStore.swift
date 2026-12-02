import Foundation
import SwiftUI
import UIKit

/// Talks to the 3pace server on the Mac. Loads bootstrap state, follows real-time SSE streams
/// (including token-by-token `stream_delta`), and exposes all v0.1.4 mutations.
@MainActor
final class AppStore: ObservableObject {
    @Published private(set) var snapshot: Snapshot?
    @Published private(set) var connectionError: String?
    @Published private(set) var isConnected: Bool = false
    @Published var showingHostSetup: Bool = false
    /// Live token streaming buffer keyed by messageId for smooth real-time rendering.
    @Published private(set) var streamingTextByMessageId: [String: String] = [:]
    @Published private(set) var streamingThreadIds: Set<String> = []

    @AppStorage("serverURL") var serverURL: String = "http://127.0.0.1:19300"
    @AppStorage("appearanceMode") var appearanceMode: String = "system" // "system" | "light" | "dark"

    private var eventsTask: Task<Void, Never>?
    private var reloadTask: Task<Void, Never>?

    var preferredColorScheme: ColorScheme? {
        switch appearanceMode {
        case "light": return .light
        case "dark": return .dark
        default: return nil
        }
    }

    var normalizedServerURL: String {
        let trimmed = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if trimmed.isEmpty { return "http://127.0.0.1:19300" }
        if trimmed.hasPrefix("http://") || trimmed.hasPrefix("https://") {
            return trimmed
        }
        return "http://\(trimmed)"
    }

    var base: URL {
        URL(string: normalizedServerURL) ?? URL(string: "http://127.0.0.1:19300")!
    }

    func resolveURL(_ raw: String) -> URL? {
        if raw.hasPrefix("http://") || raw.hasPrefix("https://") {
            return URL(string: raw)
        }
        let cleaned = raw.hasPrefix("/") ? String(raw.dropFirst()) : raw
        return base.appending(path: cleaned)
    }

    func start() {
        connectionError = nil
        showingHostSetup = false
        Task { await reload() }
        eventsTask?.cancel()
        eventsTask = Task { [weak self] in await self?.followEvents() }
    }

    func updateServerURL(_ next: String) {
        let cleaned = next.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if !cleaned.isEmpty {
            serverURL = (cleaned.hasPrefix("http://") || cleaned.hasPrefix("https://")) ? cleaned : "http://\(cleaned)"
        }
        snapshot = nil
        isConnected = false
        start()
    }

    func openHostSetup(reason: String? = nil) {
        if let reason { connectionError = reason }
        showingHostSetup = true
    }

    func reload() async {
        do {
            var request = URLRequest(url: base.appending(path: "api/bootstrap"))
            request.timeoutInterval = 8
            let (data, response) = try await URLSession.shared.data(for: request)
            if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                throw URLError(.badServerResponse)
            }
            snapshot = try JSONDecoder().decode(Snapshot.self, from: data)
            connectionError = nil
            isConnected = true
        } catch {
            isConnected = false
            if snapshot == nil {
                connectionError = "无法连接到 \(normalizedServerURL)"
            }
        }
    }

    /// Server-sent events: applies `stream_delta` in real time and coalesces full snapshot reloads.
    private func followEvents() async {
        let decoder = JSONDecoder()
        while !Task.isCancelled {
            do {
                var request = URLRequest(url: base.appending(path: "api/events"))
                request.timeoutInterval = 3600
                let (bytes, _) = try await URLSession.shared.bytes(for: request)
                isConnected = true
                for try await line in bytes.lines where line.hasPrefix("data:") {
                    let payload = String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
                    if let data = payload.data(using: .utf8),
                       let event = try? decoder.decode(SSEEnvelope.self, from: data) {
                        handleSSE(event)
                    } else {
                        scheduleReload()
                    }
                }
            } catch {
                isConnected = false
            }
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private func handleSSE(_ event: SSEEnvelope) {
        switch event.type {
        case "stream_delta":
            if let msgId = event.messageId, let delta = event.delta {
                streamingTextByMessageId[msgId, default: ""] += delta
                if let tid = event.threadId { streamingThreadIds.insert(tid) }
            }
        case "stream_done":
            if let msgId = event.messageId {
                streamingTextByMessageId.removeValue(forKey: msgId)
            }
            if let tid = event.threadId {
                streamingThreadIds.remove(tid)
            }
            scheduleReload(delayMs: 80)
        default:
            scheduleReload(delayMs: 180)
        }
    }

    private func scheduleReload(delayMs: Int = 180) {
        reloadTask?.cancel()
        reloadTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(delayMs))
            guard !Task.isCancelled else { return }
            await self?.reload()
        }
    }

    // MARK: - Messaging & v0.1.4 Controls

    func send(
        _ text: String,
        to threadId: String,
        replyToId: String? = nil,
        attachments: [ChatAttachment] = []
    ) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty else { return }
        Haptics.light()
        var body: [String: Any] = ["text": trimmed]
        if let replyToId { body["replyToId"] = replyToId }
        if !attachments.isEmpty,
           let encoded = try? JSONEncoder().encode(attachments),
           let jsonArray = try? JSONSerialization.jsonObject(with: encoded) {
            body["attachments"] = jsonArray
        }
        _ = try? await request("POST", "api/threads/\(threadId)/messages", body)
        await reload()
    }

    func stopThread(_ threadId: String, botId: String? = nil) async {
        Haptics.medium()
        var body: [String: Any] = [:]
        if let botId { body["botId"] = botId }
        streamingThreadIds.remove(threadId)
        _ = try? await request("POST", "api/threads/\(threadId)/stop", body)
        await reload()
    }

    func uploadAttachment(name: String, mimeType: String, data: Data) async -> ChatAttachment? {
        let body: [String: Any] = [
            "name": name,
            "mimeType": mimeType,
            "dataBase64": data.base64EncodedString(),
        ]
        guard let (respData, _) = try? await request("POST", "api/attachments", body) else { return nil }
        struct UploadResp: Decodable { var attachment: ChatAttachment }
        return try? JSONDecoder().decode(UploadResp.self, from: respData).attachment
    }

    func deleteMessage(threadId: String, messageId: String) async {
        Haptics.light()
        _ = try? await request("DELETE", "api/threads/\(threadId)/messages/\(messageId)", nil)
        await reload()
    }

    func retryMessage(threadId: String, messageId: String) async {
        Haptics.light()
        _ = try? await request("POST", "api/threads/\(threadId)/messages/\(messageId)/retry", [:])
        await reload()
    }

    func togglePinMessage(threadId: String, messageId: String, pinned: Bool) async {
        Haptics.light()
        _ = try? await request("PATCH", "api/threads/\(threadId)/messages/\(messageId)", ["pinned": pinned])
        await reload()
    }

    func clearThread(_ threadId: String) async {
        Haptics.medium()
        _ = try? await request("POST", "api/threads/\(threadId)/clear", [:])
        await reload()
    }

    func compactThread(_ threadId: String) async {
        Haptics.light()
        _ = try? await request("POST", "api/threads/\(threadId)/compact", [:])
        await reload()
    }

    func markRead(_ threadId: String) async {
        _ = try? await request("PATCH", "api/threads/\(threadId)", ["markRead": true])
    }

    func patchThread(_ threadId: String, pinned: Bool? = nil, hidden: Bool? = nil) async {
        var body: [String: Any] = [:]
        if let pinned { body["pinned"] = pinned }
        if let hidden { body["hidden"] = hidden }
        guard !body.isEmpty else { return }
        Haptics.light()
        _ = try? await request("PATCH", "api/threads/\(threadId)", body)
        await reload()
    }

    // MARK: - Action Cards, Reviews, Skills

    func resolve(card cardId: String, _ decision: String) async {
        Haptics.success()
        _ = try? await request("POST", "api/action-cards/\(cardId)/resolve", ["resolution": decision])
        await reload()
    }

    func resolveReview(_ reviewId: String, decision: String) async {
        Haptics.success()
        _ = try? await request("POST", "api/reviews/\(reviewId)/resolve", ["decision": decision])
        await reload()
    }

    func installSkill(_ skillId: String) async {
        Haptics.success()
        _ = try? await request("POST", "api/skills/\(skillId)/install", [:])
        await reload()
    }

    // MARK: - P2P Groups, Projects, Friends (v0.1.4 Invite/Remove)

    func updateGroupMembers(groupId: String, memberFriendIds: [String], memberBotIds: [String]) async {
        Haptics.success()
        _ = try? await request("PATCH", "api/groups/\(groupId)", [
            "memberFriendIds": memberFriendIds,
            "memberBotIds": memberBotIds,
        ])
        await reload()
    }

    func createGroup(name: String, projectId: String? = nil, memberBotIds: [String], memberFriendIds: [String]) async -> Bool {
        var body: [String: Any] = [
            "name": name,
            "memberBotIds": memberBotIds,
            "memberFriendIds": memberFriendIds,
        ]
        if let projectId { body["projectId"] = projectId }
        guard let (_, resp) = try? await request("POST", "api/groups", body),
              let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            return false
        }
        Haptics.success()
        await reload()
        return true
    }

    func addFriend(name: String, irohNodeId: String, note: String = "") async -> Bool {
        guard let (_, resp) = try? await request("POST", "api/friends", [
            "name": name,
            "irohNodeId": irohNodeId,
            "note": note,
        ]), let http = resp as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            return false
        }
        Haptics.success()
        await reload()
        return true
    }

    func updateProjectMembers(projectId: String, memberFriendIds: [String], botIds: [String]) async {
        Haptics.success()
        _ = try? await request("PATCH", "api/projects/\(projectId)", [
            "memberFriendIds": memberFriendIds,
            "botIds": botIds,
        ])
        await reload()
    }

    // MARK: - Docs & Routines

    func saveDoc(_ docId: String, content: String) async {
        Haptics.success()
        _ = try? await request("PATCH", "api/docs/\(docId)", ["content": content])
        await reload()
    }

    func toggleRoutine(_ routineId: String, enabled: Bool) async {
        Haptics.light()
        _ = try? await request("PATCH", "api/routines/\(routineId)", ["enabled": enabled])
        await reload()
    }

    func runRoutine(_ routineId: String) async {
        Haptics.medium()
        _ = try? await request("POST", "api/routines/\(routineId)/run", [:])
        await reload()
    }

    // MARK: - Onboarding

    func onboard(myName: String, assistantName: String, shape: String, color: String) async -> String? {
        do {
            let (data, response) = try await request("POST", "api/onboarding", [
                "myName": myName,
                "assistant": ["name": assistantName, "avatarShape": shape, "avatarColor": color],
            ])
            await reload()
            if (response as? HTTPURLResponse)?.statusCode == 200 { return nil }
            let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            return body?["error"] as? String ?? "没能保存，再试一次。"
        } catch {
            return "无法连接到 \(normalizedServerURL)"
        }
    }

    // MARK: - HTTP & Avatar Helpers

    private func request(_ method: String, _ path: String, _ body: [String: Any]?) async throws -> (Data, URLResponse) {
        var req = URLRequest(url: base.appending(path: path))
        req.httpMethod = method
        req.timeoutInterval = 15
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return try await URLSession.shared.data(for: req)
    }

    func avatarURL(seed: String, shape: String?, color: String?, size: Int) -> URL {
        var c = URLComponents(url: base.appending(path: "api/avatar.svg"), resolvingAgainstBaseURL: false)!
        c.queryItems = [
            URLQueryItem(name: "seed", value: seed),
            URLQueryItem(name: "size", value: String(size)),
        ] + (shape.map { [URLQueryItem(name: "shape", value: $0)] } ?? [])
            + (color.map { [URLQueryItem(name: "color", value: $0)] } ?? [])
        return c.url!
    }
}

enum Haptics {
    static func light() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    static func medium() { UIImpactFeedbackGenerator(style: .medium).impactOccurred() }
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
}
