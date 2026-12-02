import SwiftUI

enum ChatFilterKind: String, CaseIterable, Identifiable {
    case all = "全部"
    case bot = "AI 成员"
    case group = "群聊"
    case friend = "好友"
    var id: String { rawValue }
}

/// Native iOS Messages tab with search, filter pills, NeedsYou spotlight, swipe actions, and new group creation.
struct ChatListView: View {
    @EnvironmentObject private var store: AppStore
    @Binding var path: [ThreadSummary]

    @State private var searchText = ""
    @State private var filter: ChatFilterKind = .all
    @State private var selectedProjectId: String? = nil
    @State private var showingNewGroup = false
    @State private var showingAddFriend = false

    private var snap: Snapshot? { store.snapshot }

    private var filteredThreads: [ThreadSummary] {
        guard let snap else { return [] }
        return snap.visibleThreads.filter { t in
            if let pid = selectedProjectId, t.projectId != pid { return false }
            switch filter {
            case .all: break
            case .bot: if t.kind != "bot_dm" { return false }
            case .group: if t.kind != "group" { return false }
            case .friend: if t.kind != "friend_dm" { return false }
            }
            let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
            if !q.isEmpty {
                let matchTitle = t.title.localizedCaseInsensitiveContains(q)
                let matchPreview = t.cleanPreview.localizedCaseInsensitiveContains(q)
                let matchProject = (t.projectName ?? "").localizedCaseInsensitiveContains(q)
                if !matchTitle && !matchPreview && !matchProject { return false }
            }
            return true
        }
    }

    var body: some View {
        List {
            // Search & Filter header
            Section {
                VStack(spacing: 10) {
                    searchBar
                    filterStrip
                    if let snap, !snap.needsYou.isEmpty {
                        needsYouBanner(snap)
                    }
                }
                .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 8, trailing: 16))
                .listRowBackground(Theme.canvas)
                .listRowSeparator(.hidden)
            }

            // Thread rows
            Section {
                if filteredThreads.isEmpty {
                    VStack(spacing: 8) {
                        Image(systemName: "bubble.left.and.bubble.right")
                            .font(.system(size: 28))
                            .foregroundStyle(Theme.muted)
                        Text(searchText.isEmpty ? "暂无对话" : "没有匹配的对话")
                            .font(.system(size: 14.5, weight: .medium))
                            .foregroundStyle(Theme.ink3)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 48)
                    .listRowBackground(Theme.canvas)
                    .listRowSeparator(.hidden)
                } else {
                    ForEach(filteredThreads) { thread in
                        Button {
                            Haptics.light()
                            path.append(thread)
                        } label: {
                            ThreadRow(thread: thread)
                        }
                        .buttonStyle(.plain)
                        .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 0, trailing: 16))
                        .listRowBackground(Theme.canvas)
                        .listRowSeparatorTint(Theme.hairline)
                        .swipeActions(edge: .leading, allowsFullSwipe: true) {
                            Button {
                                Task { await store.patchThread(thread.id, pinned: !thread.pinned) }
                            } label: {
                                Label(thread.pinned ? "取消置顶" : "置顶", systemImage: thread.pinned ? "pin.slash" : "pin")
                            }
                            .tint(Theme.ink2)
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                            Button(role: .destructive) {
                                Task { await store.patchThread(thread.id, hidden: true) }
                            } label: {
                                Label("隐藏", systemImage: "eye.slash")
                            }
                        }
                    }
                }
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .background(Theme.canvas)
        .refreshable { await store.reload() }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarLeading) {
                HStack(spacing: 8) {
                    Text("3pace")
                        .font(.system(size: 22, weight: .bold, design: .rounded))
                        .tracking(-0.6)
                        .foregroundStyle(Theme.ink)
                    Circle()
                        .fill(store.isConnected ? Theme.online : Theme.warning)
                        .frame(width: 7, height: 7)
                }
            }

            ToolbarItem(placement: .topBarTrailing) {
                HStack(spacing: 10) {
                    if let projects = snap?.projects, !projects.isEmpty {
                        Menu {
                            Button {
                                selectedProjectId = nil
                            } label: {
                                Label("全部对话", systemImage: selectedProjectId == nil ? "checkmark" : "")
                            }
                            Divider()
                            ForEach(projects) { proj in
                                Button {
                                    selectedProjectId = proj.id
                                } label: {
                                    Label(proj.name, systemImage: selectedProjectId == proj.id ? "checkmark" : "folder")
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Text(selectedProjectId.flatMap { snap?.project($0)?.name } ?? "全部")
                                    .font(.system(size: 13, weight: .medium))
                                    .foregroundStyle(Theme.ink2)
                                Image(systemName: "chevron.down")
                                    .font(.system(size: 10, weight: .semibold))
                                    .foregroundStyle(Theme.ink3)
                            }
                            .padding(.horizontal, 10)
                            .frame(height: 30)
                            .background(Capsule().fill(Theme.field))
                        }
                    }

                    Menu {
                        Button { showingNewGroup = true } label: {
                            Label("新建协作群聊", systemImage: "person.3")
                        }
                        Button { showingAddFriend = true } label: {
                            Label("添加 P2P 好友", systemImage: "person.badge.plus")
                        }
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Theme.ink)
                            .frame(width: 30, height: 30)
                            .background(Circle().fill(Theme.field))
                    }
                }
            }
        }
        .sheet(isPresented: $showingNewGroup) {
            NewGroupSheet()
                .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $showingAddFriend) {
            AddFriendSheet()
                .presentationDetents([.medium])
        }
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(Theme.ink3)
            TextField("搜索对话、项目、AI 成员或好友…", text: $searchText)
                .font(.system(size: 15))
                .foregroundStyle(Theme.ink)
            if !searchText.isEmpty {
                Button { searchText = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.muted)
                }
            }
        }
        .padding(.horizontal, 12)
        .frame(height: 40)
        .background(RoundedRectangle(cornerRadius: 13, style: .continuous).fill(Theme.field))
    }

    private var filterStrip: some View {
        HStack(spacing: 6) {
            ForEach(ChatFilterKind.allCases) { item in
                let active = filter == item
                Button {
                    Haptics.light()
                    withAnimation(.spring(response: 0.24, dampingFraction: 0.85)) { filter = item }
                } label: {
                    Text(item.rawValue)
                        .font(.system(size: 13, weight: active ? .semibold : .medium))
                        .foregroundStyle(active ? Theme.accentInk : Theme.ink2)
                        .padding(.horizontal, 13)
                        .frame(height: 30)
                        .background(Capsule().fill(active ? Theme.accent : Theme.field))
                }
                .buttonStyle(.plain)
            }
            Spacer()
        }
    }

    private func needsYouBanner(_ snap: Snapshot) -> some View {
        Button {
            Haptics.light()
            if let first = snap.needsYou.first,
               let target = snap.threads.first(where: { $0.id == first.threadId }) ?? snap.assistantThread {
                path.append(target)
            }
        } label: {
            HStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Theme.warning.opacity(0.15))
                        .frame(width: 38, height: 38)
                    Image(systemName: "hand.raised.fill")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Theme.warning)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("有 \(snap.needsYou.count) 件事等你拍板")
                        .font(.system(size: 14.5, weight: .semibold))
                        .foregroundStyle(Theme.ink)
                    Text(snap.needsYou.first?.summary ?? "点击查看权限与确认卡片")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.ink3)
                        .lineLimit(1)
                }
                Spacer()
                Image(systemName: "chevron.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.muted)
            }
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.warning.opacity(0.35), lineWidth: 1))
        }
        .buttonStyle(PressStyle())
    }
}

private struct ThreadRow: View {
    @EnvironmentObject private var store: AppStore
    var thread: ThreadSummary

    private var activeBots: [Bot] {
        store.snapshot?.activeBots(in: thread) ?? []
    }

    var body: some View {
        HStack(spacing: 13) {
            ThreadFace(thread: thread, size: 50, showWorkingRing: true)

            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(thread.title)
                        .font(.system(size: 16, weight: thread.unreadCount > 0 ? .bold : .semibold))
                        .foregroundStyle(Theme.ink)
                        .lineLimit(1)

                    if let proj = thread.projectName, !proj.isEmpty {
                        Text(proj)
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(Theme.ink2)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(Theme.field))
                            .lineLimit(1)
                    }

                    if thread.pinned {
                        Image(systemName: "pin.fill")
                            .font(.system(size: 9.5))
                            .foregroundStyle(Theme.muted)
                    }

                    Spacer(minLength: 4)

                    Text(TimeFormat.short(thread.lastMessageAt))
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.muted)
                }

                HStack(spacing: 8) {
                    if let working = activeBots.first {
                        HStack(spacing: 4) {
                            Circle().fill(Theme.online).frame(width: 6, height: 6)
                            Text("\(working.name) \(working.statusText)")
                                .font(.system(size: 13.5, weight: .medium))
                                .foregroundStyle(Theme.online)
                                .lineLimit(1)
                        }
                    } else {
                        Text(thread.cleanPreview)
                            .font(.system(size: 14))
                            .foregroundStyle(Theme.ink3)
                            .lineLimit(1)
                    }

                    Spacer(minLength: 4)

                    if thread.unreadCount > 0 {
                        Text(thread.unreadCount > 99 ? "99+" : "\(thread.unreadCount)")
                            .font(.system(size: 11, weight: .bold))
                            .monospacedDigit()
                            .foregroundStyle(Theme.accentInk)
                            .padding(.horizontal, 6)
                            .frame(minWidth: 20, minHeight: 20)
                            .background(Capsule().fill(Theme.accent))
                    }
                }
            }
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

// MARK: - New Group Sheet

struct NewGroupSheet: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var selectedBots: Set<String> = []
    @State private var selectedFriends: Set<String> = []
    @State private var creating = false

    var body: some View {
        NavigationStack {
            Form {
                Section("群聊名称") {
                    TextField("例如：产品冲刺群", text: $name)
                }

                Section("选择 AI 成员") {
                    ForEach(store.snapshot?.bots ?? []) { bot in
                        let on = selectedBots.contains(bot.id)
                        Button {
                            if on { selectedBots.remove(bot.id) } else { selectedBots.insert(bot.id) }
                        } label: {
                            HStack(spacing: 10) {
                                BotFace(bot: bot, size: 28)
                                Text(bot.name).foregroundStyle(Theme.ink)
                                Spacer()
                                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(on ? Theme.accent : Theme.muted)
                            }
                        }
                    }
                }

                if !(store.snapshot?.friends ?? []).isEmpty {
                    Section("邀请 P2P 好友") {
                        ForEach(store.snapshot?.friends ?? []) { friend in
                            let on = selectedFriends.contains(friend.id)
                            Button {
                                if on { selectedFriends.remove(friend.id) } else { selectedFriends.insert(friend.id) }
                            } label: {
                                HStack(spacing: 10) {
                                    PersonFace(name: friend.name, size: 28, online: friend.status == "online")
                                    Text(friend.name).foregroundStyle(Theme.ink)
                                    Spacer()
                                    Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(on ? Theme.accent : Theme.muted)
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("新建协作群聊")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(creating ? "创建中…" : "创建") {
                        creating = true
                        Task {
                            let ok = await store.createGroup(
                                name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                                memberBotIds: Array(selectedBots),
                                memberFriendIds: Array(selectedFriends)
                            )
                            creating = false
                            if ok { dismiss() }
                        }
                    }
                    .font(.system(size: 15, weight: .semibold))
                    .disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || creating)
                }
            }
        }
    }
}
