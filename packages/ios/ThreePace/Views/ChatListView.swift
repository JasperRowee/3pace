import SwiftUI

/// Your assistant alone at the top, then every other chat in one list.
struct ChatListView: View {
    @EnvironmentObject private var store: AppStore
    @Binding var path: [ThreadSummary]

    var body: some View {
        ScrollView {
            if let snap = store.snapshot {
                VStack(alignment: .leading, spacing: 0) {
                    if let assistant = snap.assistant, let thread = snap.assistantThread {
                        Button { path.append(thread) } label: {
                            HStack(spacing: 14) {
                                BotFace(bot: assistant, size: 52)
                                    .overlay(alignment: .topTrailing) {
                                        if !snap.needsYou.isEmpty {
                                            Text("\(snap.needsYou.count)")
                                                .font(.system(size: 11, weight: .semibold)).monospacedDigit()
                                                .foregroundStyle(.white)
                                                .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18)
                                                .background(Capsule().fill(Theme.danger))
                                                .overlay(Capsule().stroke(Theme.canvas, lineWidth: 2))
                                                .offset(x: 6, y: -4)
                                        }
                                    }
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(assistant.name).font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.ink)
                                    Text(snap.needsYou.isEmpty ? (assistant.busy == true ? "正在忙" : "我的助理") : "\(snap.needsYou.count) 件事等你拍板")
                                        .font(.system(size: 13.5)).foregroundStyle(snap.needsYou.isEmpty ? Theme.ink3 : Theme.danger)
                                }
                                Spacer()
                                Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.muted)
                            }
                            .padding(14)
                            .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.card))
                        }
                        .buttonStyle(PressStyle())
                        .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 18)
                    }

                    Text("最近消息").font(.system(size: 13)).foregroundStyle(Theme.ink3)
                        .padding(.horizontal, 20).padding(.bottom, 4)

                    if snap.listThreads.isEmpty {
                        Text("你的群、Bot 和好友会出现在这里。现在先在电脑上新建。")
                            .font(.system(size: 14)).foregroundStyle(Theme.ink3)
                            .padding(.horizontal, 20).padding(.vertical, 16)
                    }

                    LazyVStack(spacing: 0) {
                        ForEach(snap.listThreads) { thread in
                            Button { path.append(thread) } label: { ThreadRow(thread: thread) }
                                .buttonStyle(PressStyle())
                        }
                    }
                }
                .padding(.bottom, 24)
            }
        }
        .background(Theme.canvas)
        .refreshable { await store.reload() }
        .navigationTitle("消息")
        .toolbarTitleDisplayMode(.inlineLarge)
    }
}

private struct ThreadRow: View {
    var thread: ThreadSummary

    var body: some View {
        HStack(spacing: 13) {
            ThreadFace(thread: thread, size: 48)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    Text(thread.title).font(.system(size: 16, weight: thread.unreadCount > 0 ? .semibold : .medium)).foregroundStyle(Theme.ink).lineLimit(1)
                    if thread.pinned { Image(systemName: "pin.fill").font(.system(size: 10)).foregroundStyle(Theme.muted) }
                }
                Text(thread.lastMessagePreview.isEmpty ? "还没有消息" : thread.lastMessagePreview)
                    .font(.system(size: 14)).foregroundStyle(Theme.ink3).lineLimit(1)
            }
            Spacer(minLength: 8)
            if thread.unreadCount > 0 {
                Text(thread.unreadCount > 99 ? "99+" : "\(thread.unreadCount)")
                    .font(.system(size: 11.5, weight: .semibold)).monospacedDigit()
                    .foregroundStyle(Theme.accentInk)
                    .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 20)
                    .background(Capsule().fill(Theme.accent))
            }
        }
        .padding(.horizontal, 20).padding(.vertical, 9)
        .contentShape(Rectangle())
    }
}
