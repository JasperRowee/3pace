import SwiftUI

/// Native Contacts (`通讯录`) tab: AI Bots, Projects (with v0.1.4 P2P member management), and P2P Friends.
struct ContactsTabView: View {
    @EnvironmentObject private var store: AppStore
    var onOpenThread: (ThreadSummary) -> Void

    @State private var showingAddFriend = false
    @State private var editingProject: Project?

    private var snap: Snapshot? { store.snapshot }

    var body: some View {
        NavigationStack {
            List {
                // 1. AI Bots
                Section("AI 成员 (\(snap?.bots.count ?? 0))") {
                    ForEach(snap?.bots ?? []) { bot in
                        Button {
                            if let t = snap?.threads.first(where: { $0.id == bot.dmThreadId }) {
                                Haptics.light()
                                onOpenThread(t)
                            }
                        } label: {
                            HStack(spacing: 12) {
                                BotFace(bot: bot, size: 42, showWorkingRing: true)
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack(spacing: 6) {
                                        Text(bot.name)
                                            .font(.system(size: 15.5, weight: .semibold))
                                            .foregroundStyle(Theme.ink)
                                        if bot.id == snap?.me.assistantBotId {
                                            Text("主助理")
                                                .font(.system(size: 10.5, weight: .semibold))
                                                .foregroundStyle(Theme.accentInk)
                                                .padding(.horizontal, 6).padding(.vertical, 2)
                                                .background(Capsule().fill(Theme.accent))
                                        }
                                    }
                                    Text(bot.isWorking ? bot.statusText : [bot.engine, bot.model].compactMap { $0 }.joined(separator: " · "))
                                        .font(.system(size: 12.5))
                                        .foregroundStyle(bot.isWorking ? Theme.online : Theme.ink3)
                                        .lineLimit(1)
                                }
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(Theme.muted)
                            }
                            .padding(.vertical, 4)
                        }
                        .listRowBackground(Theme.canvas)
                    }
                }

                // 2. Projects
                Section("项目空间 (\(snap?.projects.count ?? 0))") {
                    if (snap?.projects ?? []).isEmpty {
                        Text("暂无项目空间").font(.system(size: 14)).foregroundStyle(Theme.ink3)
                            .listRowBackground(Theme.canvas)
                    } else {
                        ForEach(snap?.projects ?? []) { project in
                            Button {
                                Haptics.light()
                                editingProject = project
                            } label: {
                                HStack(spacing: 12) {
                                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                                        .fill(Theme.field)
                                        .frame(width: 40, height: 40)
                                        .overlay(
                                            Image(systemName: "folder.fill")
                                                .font(.system(size: 17))
                                                .foregroundStyle(Theme.ink2)
                                        )
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(project.name)
                                            .font(.system(size: 15.5, weight: .semibold))
                                            .foregroundStyle(Theme.ink)
                                        let botCount = project.botIds?.count ?? 0
                                        let friendCount = project.memberFriendIds?.count ?? 0
                                        Text("\(botCount) 个 AI · \(friendCount) 位好友")
                                            .font(.system(size: 12.5))
                                            .foregroundStyle(Theme.ink3)
                                    }
                                    Spacer()
                                    Text("管理成员")
                                        .font(.system(size: 12, weight: .medium))
                                        .foregroundStyle(Theme.ink3)
                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 11, weight: .semibold))
                                        .foregroundStyle(Theme.muted)
                                }
                                .padding(.vertical, 4)
                            }
                            .listRowBackground(Theme.canvas)
                        }
                    }
                }

                // 3. P2P Friends
                Section("P2P 好友 (\(snap?.friends.count ?? 0))") {
                    if (snap?.friends ?? []).isEmpty {
                        Text("点击右上角 + 添加 P2P 好友").font(.system(size: 14)).foregroundStyle(Theme.ink3)
                            .listRowBackground(Theme.canvas)
                    } else {
                        ForEach(snap?.friends ?? []) { friend in
                            Button {
                                if let tid = friend.dmThreadId,
                                   let t = snap?.threads.first(where: { $0.id == tid }) {
                                    Haptics.light()
                                    onOpenThread(t)
                                }
                            } label: {
                                HStack(spacing: 12) {
                                    PersonFace(name: friend.name, size: 40, online: friend.status == "online")
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(friend.name)
                                            .font(.system(size: 15.5, weight: .semibold))
                                            .foregroundStyle(Theme.ink)
                                        Text(friendStatusLabel(friend.status))
                                            .font(.system(size: 12.5))
                                            .foregroundStyle(friend.status == "online" ? Theme.online : Theme.ink3)
                                    }
                                    Spacer()
                                    Image(systemName: "chevron.right")
                                        .font(.system(size: 12, weight: .semibold))
                                        .foregroundStyle(Theme.muted)
                                }
                                .padding(.vertical, 4)
                            }
                            .listRowBackground(Theme.canvas)
                        }
                    }
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .background(Theme.surface)
            .refreshable { await store.reload() }
            .navigationTitle("通讯录")
            .navigationBarTitleDisplayMode(.large)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        Haptics.light()
                        showingAddFriend = true
                    } label: {
                        Image(systemName: "person.badge.plus")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundStyle(Theme.ink)
                    }
                }
            }
            .sheet(isPresented: $showingAddFriend) {
                AddFriendSheet().presentationDetents([.medium])
            }
            .sheet(item: $editingProject) { proj in
                ProjectMemberEditorSheet(project: proj).presentationDetents([.medium, .large])
            }
        }
    }

    private func friendStatusLabel(_ status: String?) -> String {
        switch status {
        case "online": "P2P 在线"
        case "pending_in": "待接受好友请求"
        case "pending_out": "已发送好友请求"
        default: "离线"
        }
    }
}

// MARK: - Add P2P Friend Sheet

struct AddFriendSheet: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss

    @State private var name = ""
    @State private var nodeId = ""
    @State private var note = ""
    @State private var submitting = false

    var body: some View {
        NavigationStack {
            Form {
                Section("好友信息") {
                    TextField("好友昵称", text: $name)
                    TextField("Iroh Node ID", text: $nodeId)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.system(size: 14, design: .monospaced))
                    TextField("备注（可选）", text: $note)
                }
            }
            .navigationTitle("添加 P2P 好友")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(submitting ? "发送中…" : "添加") {
                        submitting = true
                        Task {
                            let ok = await store.addFriend(
                                name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                                irohNodeId: nodeId.trimmingCharacters(in: .whitespacesAndNewlines),
                                note: note.trimmingCharacters(in: .whitespacesAndNewlines)
                            )
                            submitting = false
                            if ok { dismiss() }
                        }
                    }
                    .font(.system(size: 15, weight: .semibold))
                    .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty || nodeId.trimmingCharacters(in: .whitespaces).isEmpty || submitting)
                }
            }
        }
    }
}

// MARK: - Project Member Editor Sheet (v0.1.4 P2P Project Invite/Remove)

struct ProjectMemberEditorSheet: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var project: Project

    @State private var selectedBots: Set<String> = []
    @State private var selectedFriends: Set<String> = []
    @State private var saving = false

    var body: some View {
        NavigationStack {
            List {
                Section("项目 AI 成员") {
                    ForEach(store.snapshot?.bots ?? []) { bot in
                        let on = selectedBots.contains(bot.id)
                        Button {
                            if on { selectedBots.remove(bot.id) } else { selectedBots.insert(bot.id) }
                        } label: {
                            HStack(spacing: 10) {
                                BotFace(bot: bot, size: 30)
                                Text(bot.name).foregroundStyle(Theme.ink)
                                Spacer()
                                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(on ? Theme.accent : Theme.muted)
                            }
                        }
                    }
                }

                Section("项目 P2P 好友") {
                    ForEach(store.snapshot?.friends ?? []) { friend in
                        let on = selectedFriends.contains(friend.id)
                        Button {
                            if on { selectedFriends.remove(friend.id) } else { selectedFriends.insert(friend.id) }
                        } label: {
                            HStack(spacing: 10) {
                                PersonFace(name: friend.name, size: 30, online: friend.status == "online")
                                Text(friend.name).foregroundStyle(Theme.ink)
                                Spacer()
                                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(on ? Theme.accent : Theme.muted)
                            }
                        }
                    }
                }
            }
            .navigationTitle(project.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(saving ? "保存中…" : "保存") {
                        saving = true
                        Task {
                            await store.updateProjectMembers(
                                projectId: project.id,
                                memberFriendIds: Array(selectedFriends),
                                botIds: Array(selectedBots)
                            )
                            saving = false
                            dismiss()
                        }
                    }
                    .font(.system(size: 15, weight: .semibold))
                    .disabled(saving)
                }
            }
            .onAppear {
                selectedBots = Set(project.botIds ?? [])
                selectedFriends = Set(project.memberFriendIds ?? [])
            }
        }
    }
}
