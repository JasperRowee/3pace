import SwiftUI
import WebKit

/// A bot's mascot rendered from the desktop's self-hosted avatar engine (`GET /api/avatar.svg`),
/// with optional animated presence ring when the bot is actively working (`queued` / `starting` / `thinking`).
struct BotFace: View {
    @EnvironmentObject private var store: AppStore
    var seed: String
    var shape: String?
    var color: String?
    var size: CGFloat
    var working: Bool = false

    @State private var pulse = false

    init(bot: Bot?, size: CGFloat, showWorkingRing: Bool = false) {
        self.seed = bot?.id ?? "bot"
        self.shape = bot?.avatarShape
        self.color = bot?.avatarColor
        self.size = size
        self.working = showWorkingRing && (bot?.isWorking == true)
    }

    init(seed: String, shape: String?, color: String?, size: CGFloat) {
        self.seed = seed
        self.shape = shape
        self.color = color
        self.size = size
        self.working = false
    }

    var body: some View {
        let drawn = (size * 1.32).rounded()
        ZStack {
            if working {
                Circle()
                    .stroke(Theme.online.opacity(pulse ? 0.25 : 0.75), lineWidth: 2)
                    .frame(width: size + 6, height: size + 6)
                    .scaleEffect(pulse ? 1.08 : 0.98)
                    .animation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true), value: pulse)
                    .onAppear { pulse = true }
            }
            SVGView(url: store.avatarURL(seed: seed, shape: shape, color: color, size: Int(drawn)))
                .frame(width: drawn, height: drawn)
                .frame(width: size, height: size)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// A group: its first bots overlapping cleanly, back to front.
struct GroupFace: View {
    var bots: [Bot]
    var size: CGFloat

    var body: some View {
        let shown = Array(bots.prefix(3))
        ZStack {
            if shown.isEmpty {
                RoundedRectangle(cornerRadius: size * 0.32, style: .continuous).fill(Theme.raised)
                Image(systemName: "person.2.fill").font(.system(size: size * 0.38)).foregroundStyle(Theme.ink3)
            } else if shown.count == 1 {
                BotFace(bot: shown[0], size: size)
            } else {
                let face = size * 0.62
                ForEach(Array(shown.enumerated()), id: \.offset) { i, bot in
                    BotFace(bot: bot, size: face)
                        .offset(offset(i, of: shown.count, face: face))
                }
            }
        }
        .frame(width: size, height: size)
    }

    private func offset(_ i: Int, of n: Int, face: CGFloat) -> CGSize {
        let far = (size - face) / 2
        if n == 2 { return i == 0 ? CGSize(width: -far, height: -far) : CGSize(width: far, height: far) }
        return [CGSize(width: -far, height: -far), CGSize(width: far, height: -far), CGSize(width: 0, height: far)][i]
    }
}

/// A person: crisp initials on a quiet squircle with live online indicator.
struct PersonFace: View {
    var name: String
    var size: CGFloat
    var online = false
    var inverted = false

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.32, style: .continuous)
            .fill(inverted ? Theme.accent : Theme.raised)
            .frame(width: size, height: size)
            .overlay(
                Text(String(name.trimmingCharacters(in: .whitespaces).prefix(2)).uppercased())
                    .font(.system(size: size * 0.35, weight: .semibold))
                    .foregroundStyle(inverted ? Theme.accentInk : Theme.ink2)
            )
            .overlay(alignment: .bottomTrailing) {
                if online {
                    Circle().fill(Theme.online).frame(width: size * 0.24, height: size * 0.24)
                        .overlay(Circle().stroke(Theme.canvas, lineWidth: 2))
                        .offset(x: 1, y: 1)
                }
            }
    }
}

/// The face of any chat thread.
struct ThreadFace: View {
    @EnvironmentObject private var store: AppStore
    var thread: ThreadSummary
    var size: CGFloat
    var showWorkingRing: Bool = false

    var body: some View {
        if let snap = store.snapshot {
            switch thread.kind {
            case "group":
                GroupFace(bots: snap.memberBots(of: thread), size: size)
            case "bot_dm":
                BotFace(bot: snap.bot(thread.targetId), size: size, showWorkingRing: showWorkingRing)
            default:
                let f = snap.friend(for: thread)
                PersonFace(name: f?.name ?? thread.title, size: size, online: f?.status == "online")
            }
        }
    }
}

/// Lightweight transparent WKWebView sharing a single process pool for crisp vector avatars.
private struct SVGView: UIViewRepresentable {
    var url: URL
    private static let pool = WKProcessPool()

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.processPool = Self.pool
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.isUserInteractionEnabled = false
        load(url, into: view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        if view.accessibilityIdentifier != url.absoluteString { load(url, into: view) }
    }

    private func load(_ url: URL, into view: WKWebView) {
        view.accessibilityIdentifier = url.absoluteString
        let html = """
        <html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
        <body style="margin:0;background:transparent"><img src="\(url.absoluteString)" style="width:100vw;height:100vh;display:block"></body></html>
        """
        view.loadHTMLString(html, baseURL: url.deletingLastPathComponent())
    }
}
