import SwiftUI

struct ChatView: View {
    @EnvironmentObject private var store: AppStore
    var thread: ThreadSummary
    @State private var draft = ""
    @FocusState private var typing: Bool

    private var messages: [Message] { store.snapshot?.messagesByThread[thread.id] ?? [] }
    private var isAssistant: Bool { store.snapshot?.assistantThread?.id == thread.id }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 18) {
                    if messages.isEmpty {
                        VStack(spacing: 12) {
                            ThreadFace(thread: thread, size: 64)
                            Text("和 \(thread.title) 说点什么").font(.system(size: 14.5)).foregroundStyle(Theme.ink3)
                        }
                        .padding(.top, 90)
                    }
                    ForEach(messages) { MessageRow(message: $0).id($0.id) }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 16).padding(.top, 8).padding(.bottom, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.canvas)
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
            .onChange(of: messages.count) { withAnimation(.easeOut(duration: 0.25)) { proxy.scrollTo("end", anchor: .bottom) } }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 8) {
                    if isAssistant { NeedsYouStack() }
                    composer
                }
                .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 6)
                .background(Theme.canvas.opacity(0.94))
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                HStack(spacing: 8) {
                    ThreadFace(thread: thread, size: 26)
                    Text(thread.title).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                }
            }
        }
        .task { await store.markRead(thread.id) }
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField(thread.kind == "group" ? "给 \(thread.title) 发消息——用 @ 叫成员加入" : "给 \(thread.title) 发消息", text: $draft, axis: .vertical)
                .lineLimit(1...6)
                .font(.system(size: 16))
                .focused($typing)
                .padding(.vertical, 10).padding(.leading, 16)
            Button {
                let text = draft
                draft = ""
                Task { await store.send(text, to: thread.id) }
            } label: {
                Image(systemName: "arrow.up").font(.system(size: 16, weight: .bold))
                    .foregroundStyle(Theme.accentInk)
                    .frame(width: 34, height: 34)
                    .background(Circle().fill(Theme.accent))
                    .opacity(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.3 : 1)
            }
            .buttonStyle(PressStyle())
            .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityLabel("发送")
            .padding(.trailing, 6).padding(.bottom, 6)
        }
        .background(RoundedRectangle(cornerRadius: 23, style: .continuous).fill(Theme.canvas))
        .overlay(RoundedRectangle(cornerRadius: 23, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
        .shadow(color: .black.opacity(0.06), radius: 12, y: 4)
    }
}

private struct MessageRow: View {
    @EnvironmentObject private var store: AppStore
    var message: Message

    var body: some View {
        switch message.role {
        case "user":
            HStack {
                Spacer(minLength: 48)
                Text(message.text)
                    .font(.system(size: 16)).lineSpacing(3)
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 15).padding(.vertical, 10)
                    .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.bubbleUser))
                    .textSelection(.enabled)
            }
        case "system":
            Text(message.text).font(.system(size: 12.5)).foregroundStyle(Theme.ink3)
                .padding(.horizontal, 12).padding(.vertical, 5)
                .background(Capsule().fill(Theme.card))
        default:
            let bot = store.snapshot?.bot(message.senderBotId)
            VStack(alignment: .leading, spacing: 6) {
                Text(message.senderName ?? bot?.name ?? "AI").font(.system(size: 13)).foregroundStyle(Theme.ink3)
                    .padding(.leading, 38)
                HStack(alignment: .bottom, spacing: 8) {
                    BotFace(bot: bot, size: 30)
                    VStack(alignment: .leading, spacing: 8) {
                        if !message.text.isEmpty {
                            Text(markdown(message.text))
                                .font(.system(size: 16)).lineSpacing(4)
                                .foregroundStyle(Theme.ink)
                                .padding(.horizontal, 15).padding(.vertical, 11)
                                .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.canvas))
                                .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
                                .textSelection(.enabled)
                        }
                        if let card = message.actionCard { ActionCardView(card: card) }
                    }
                    Spacer(minLength: 24)
                }
            }
        }
    }

    private func markdown(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }
}

private struct ActionCardView: View {
    @EnvironmentObject private var store: AppStore
    var card: ActionCard

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(card.targetName).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink)
            Text(card.actionSummary).font(.system(size: 14)).foregroundStyle(Theme.ink2)
            if card.status == "pending" {
                DecisionButtons(cardId: card.id, login: card.kind == "login_required")
            } else {
                Text(statusLabel).font(.system(size: 13)).foregroundStyle(Theme.ink3)
            }
        }
        .padding(14)
        .frame(maxWidth: 320, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Theme.card))
    }

    private var statusLabel: String {
        switch card.status {
        case "approved_once": "已允许一次"
        case "approved_always": "已一直允许"
        case "signed_in": "已登录"
        case "denied": "已拒绝"
        default: card.status
        }
    }
}

struct DecisionButtons: View {
    @EnvironmentObject private var store: AppStore
    var cardId: String
    var login: Bool

    var body: some View {
        HStack(spacing: 6) {
            if login {
                pill("已登录，继续", primary: true) { await store.resolve(card: cardId, "signed_in") }
            } else {
                pill("允许这一次", primary: true) { await store.resolve(card: cardId, "approved_once") }
                pill("一直允许", primary: false) { await store.resolve(card: cardId, "approved_always") }
                pill("拒绝", primary: false) { await store.resolve(card: cardId, "denied") }
            }
        }
    }

    private func pill(_ title: String, primary: Bool, action: @escaping () async -> Void) -> some View {
        Button { Task { await action() } } label: {
            Text(title).font(.system(size: 13.5, weight: .medium))
                .foregroundStyle(primary ? Theme.accentInk : Theme.ink)
                .padding(.horizontal, 12).frame(height: 32)
                .background(Capsule().fill(primary ? Theme.accent : Theme.raised))
        }
        .buttonStyle(PressStyle())
    }
}

/// What waits on you, gathered in your assistant's chat above the composer.
private struct NeedsYouStack: View {
    @EnvironmentObject private var store: AppStore

    var body: some View {
        if let items = store.snapshot?.needsYou.sorted(by: { $0.createdAt > $1.createdAt }), !items.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("等你拍板 · \(items.count)").font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.ink2).padding(.leading, 4)
                ForEach(items) { item in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 10) {
                            BotFace(bot: store.snapshot?.bot(item.botId), size: 26)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.summary).font(.system(size: 14)).foregroundStyle(Theme.ink).lineLimit(2)
                                Text([item.botName, item.threadTitle].compactMap { $0 }.joined(separator: " · "))
                                    .font(.system(size: 12)).foregroundStyle(Theme.ink3).lineLimit(1)
                            }
                        }
                        if let card = item.actionCardId, item.kind != "routine_error" {
                            DecisionButtons(cardId: card, login: item.kind == "login")
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Theme.card))
                }
            }
        }
    }
}
