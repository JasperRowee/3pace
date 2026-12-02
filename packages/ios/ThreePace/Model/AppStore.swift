import Foundation
import SwiftUI

/// Talks to the 3pace server on the Mac. Loads bootstrap state, follows SSE updates,
/// and surfaces clean connection setup fallback when offline or changing host IP.
@MainActor
final class AppStore: ObservableObject {
    @Published private(set) var snapshot: Snapshot?
    @Published private(set) var connectionError: String?
    @Published var showingHostSetup: Bool = false
    @AppStorage("serverURL") var serverURL: String = "http://127.0.0.1:19300"

    private var eventsTask: Task<Void, Never>?
    private var reloadTask: Task<Void, Never>?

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
        start()
    }

    func openHostSetup(reason: String? = nil) {
        if let reason {
            connectionError = reason
        }
        showingHostSetup = true
    }

    func reload() async {
        do {
            var request = URLRequest(url: base.appending(path: "api/bootstrap"))
            request.timeoutInterval = 6
            let (data, response) = try await URLSession.shared.data(for: request)
            if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                throw URLError(.badServerResponse)
            }
            snapshot = try JSONDecoder().decode(Snapshot.self, from: data)
            connectionError = nil
        } catch {
            if snapshot == nil {
                connectionError = "无法连接到 \(normalizedServerURL)"
            }
        }
    }

    /// Server-sent events: coalesce rapid bursts and reload snapshot.
    private func followEvents() async {
        while !Task.isCancelled {
            do {
                var request = URLRequest(url: base.appending(path: "api/events"))
                request.timeoutInterval = 3600
                let (bytes, _) = try await URLSession.shared.bytes(for: request)
                for try await line in bytes.lines where line.hasPrefix("data:") {
                    scheduleReload()
                }
            } catch {}
            try? await Task.sleep(for: .seconds(2))
        }
    }

    private func scheduleReload() {
        reloadTask?.cancel()
        reloadTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled else { return }
            await self?.reload()
        }
    }

    // MARK: Actions

    func send(_ text: String, to threadId: String) async {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        _ = try? await post("api/threads/\(threadId)/messages", ["text": trimmed])
        await reload()
    }

    func resolve(card cardId: String, _ decision: String) async {
        _ = try? await post("api/action-cards/\(cardId)/resolve", ["resolution": decision])
        await reload()
    }

    func markRead(_ threadId: String) async {
        var request = URLRequest(url: base.appending(path: "api/threads/\(threadId)"))
        request.httpMethod = "PATCH"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["markRead": true])
        _ = try? await URLSession.shared.data(for: request)
    }

    /// First-run setup, matching desktop onboarding.
    func onboard(myName: String, assistantName: String, shape: String, color: String) async -> String? {
        do {
            let (data, response) = try await post("api/onboarding", [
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

    private func post(_ path: String, _ body: [String: Any]) async throws -> (Data, URLResponse) {
        var request = URLRequest(url: base.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return try await URLSession.shared.data(for: request)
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
