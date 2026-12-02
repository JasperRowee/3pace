import SwiftUI

/// v0.1.4 4-Tool RoomDetail & Inspector Sheet:
/// 1. 任务 (Collapsible TaskLine checklist & subagents)
/// 2. 变更与产物 (ReviewDiffs with Accept/Revert + Artifacts)
/// 3. 成员 (P2P Group Invite / Remove Friends & Bots)
/// 4. 设置 (Pin, Compact, Clear, Project info)
struct RoomDetailSheet: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var thread: ThreadSummary

    @State private var selectedTab = 0
    @State private var expandedTaskIds: Set<String> = []
    @State private var showingMemberEditor = false
    @State private var confirmClear = false

    private var snap: Snapshot? { store.snapshot }
    private var group: ChatGroup? { snap?.group(for: thread) }
    private var threadTasks: [TaskLineItem] {
        (snap?.taskLines ?? []).filter { $0.threadId == thread.id }
    }
    private var threadDiffs: [ReviewDiffItem] {
        (snap?.reviewDiffs ?? []).filter { $0.threadId == thread.id }
    }
    private var threadArtifacts: [ArtifactItem] {
        (snap?.artifacts ?? []).filter { $0.threadId == thread.id }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("", selection: $selectedTab) {
                    Text("任务").tag(0)
                    Text("变更").tag(1)
                    Text("成员").tag(2)
                    Text("设置").tag(3)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)

                Divider().opacity(0.5)

                ScrollView {
                    VStack(alignment: .leading, spacing: 14) {
                        switch selectedTab {
                        case 0: tasksSection
                        case 1: diffsAndArtifactsSection
                        case 2: membersSection
                        default: settingsSection
                        }
                    }
                    .padding(16)
                }
            }
            .background(Theme.canvas)
            .navigationTitle(thread.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("完成") { dismiss() }
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Theme.ink)
                }
            }
            .sheet(isPresented: $showingMemberEditor) {
                if let group {
                    GroupMemberEditorSheet(group: group)
                        .presentationDetents([.medium, .large])
                }
            }
            .confirmationDialog("清空当前会话记录？", isPresented: $confirmClear, titleVisibility: .visible) {
                Button("确认清空", role: .destructive) {
                    Task {
                        await store.clearThread(thread.id)
                        dismiss()
                    }
                }
                Button("取消", role: .cancel) {}
            }
        }
    }

    // MARK: - 1. Collapsible Tasks

    @ViewBuilder
    private var tasksSection: some View {
        if threadTasks.isEmpty {
            emptyPlaceholder(icon: "checklist", title: "暂无进行中的任务", subtitle: "当 AI 在本会话拆解多步任务时，会在这里实时展示进度与子智能体。")
        } else {
            ForEach(threadTasks) { task in
                let isExpanded = expandedTaskIds.contains(task.id) || task.status == "running"
                VStack(alignment: .leading, spacing: 10) {
                    Button {
                        Haptics.light()
                        withAnimation(.spring(response: 0.25, dampingFraction: 0.84)) {
                            if expandedTaskIds.contains(task.id) { expandedTaskIds.remove(task.id) }
                            else { expandedTaskIds.insert(task.id) }
                        }
                    } label: {
                        HStack(spacing: 10) {
                            taskStatusBadge(task.status)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(task.title)
                                    .font(.system(size: 15, weight: .semibold))
                                    .foregroundStyle(Theme.ink)
                                    .multilineTextAlignment(.leading)
                                if let pct = task.progressPct {
                                    Text("\(Int(pct))% 完成")
                                        .font(.system(size: 12))
                                        .foregroundStyle(Theme.ink3)
                                }
                            }
                            Spacer()
                            Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(Theme.muted)
                        }
                    }
                    .buttonStyle(.plain)

                    if let pct = task.progressPct {
                        ProgressView(value: min(max(pct, 0), 100), total: 100)
                            .tint(task.status == "done" ? Theme.online : Theme.accent)
                    }

                    if isExpanded {
                        if let steps = task.steps, !steps.isEmpty {
                            VStack(alignment: .leading, spacing: 7) {
                                ForEach(steps) { step in
                                    HStack(spacing: 8) {
                                        stepIcon(step.status)
                                        Text(step.title)
                                            .font(.system(size: 13.5))
                                            .foregroundStyle(step.status == "done" ? Theme.ink3 : Theme.ink)
                                            .strikethrough(step.status == "done")
                                        Spacer()
                                        if let who = step.assigneeName {
                                            Text(who).font(.system(size: 11.5)).foregroundStyle(Theme.ink3)
                                        }
                                    }
                                }
                            }
                            .padding(.top, 4)
                        }
                        if let subs = task.subagents, !subs.isEmpty {
                            Divider().opacity(0.4)
                            ForEach(subs) { sub in
                                HStack(spacing: 8) {
                                    Image(systemName: "cpu").font(.system(size: 12)).foregroundStyle(Theme.ink3)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(sub.role).font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Theme.ink)
                                        Text(sub.summary).font(.system(size: 11.5)).foregroundStyle(Theme.ink3).lineLimit(2)
                                    }
                                }
                            }
                        }
                    }
                }
                .padding(14)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
            }
        }
    }

    private func taskStatusBadge(_ status: String) -> some View {
        let color: Color = switch status {
        case "running": Theme.online
        case "waiting_user": Theme.warning
        case "failed": Theme.danger
        default: Theme.ink3
        }
        return Circle().fill(color).frame(width: 9, height: 9)
    }

    private func stepIcon(_ status: String) -> some View {
        switch status {
        case "done":
            Image(systemName: "checkmark.circle.fill").font(.system(size: 13)).foregroundStyle(Theme.online)
        case "running":
            Image(systemName: "circle.dotted").font(.system(size: 13)).foregroundStyle(Theme.info)
        case "blocked":
            Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 13)).foregroundStyle(Theme.warning)
        default:
            Image(systemName: "circle").font(.system(size: 13)).foregroundStyle(Theme.muted)
        }
    }

    // MARK: - 2. Diffs & Artifacts

    @ViewBuilder
    private var diffsAndArtifactsSection: some View {
        if threadDiffs.isEmpty && threadArtifacts.isEmpty {
            emptyPlaceholder(icon: "doc.text.magnifyingglass", title: "暂无代码变更或产物", subtitle: "AI 修改文档、代码或生成产物后，可在此一键审阅与回滚。")
        } else {
            if !threadDiffs.isEmpty {
                Text("待审阅变更").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Theme.ink3)
                ForEach(threadDiffs) { diff in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            Text(diff.targetTitle)
                                .font(.system(size: 14.5, weight: .semibold))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                            Spacer()
                            Text("+\(diff.additions)")
                                .font(.system(size: 12, weight: .semibold, design: .monospaced))
                                .foregroundStyle(Theme.online)
                            Text("-\(diff.deletions)")
                                .font(.system(size: 12, weight: .semibold, design: .monospaced))
                                .foregroundStyle(Theme.danger)
                        }
                        Text("\(diff.botName) · \(diff.summary)")
                            .font(.system(size: 12.5))
                            .foregroundStyle(Theme.ink2)

                        if diff.status == "pending" {
                            HStack(spacing: 8) {
                                Button {
                                    Task { await store.resolveReview(diff.id, decision: "accepted") }
                                } label: {
                                    Text("接受改动")
                                        .font(.system(size: 13, weight: .semibold))
                                        .foregroundStyle(Theme.accentInk)
                                        .padding(.horizontal, 12).frame(height: 30)
                                        .background(Capsule().fill(Theme.accent))
                                }
                                .buttonStyle(PressStyle())

                                Button {
                                    Task { await store.resolveReview(diff.id, decision: "reverted") }
                                } label: {
                                    Text("回滚")
                                        .font(.system(size: 13, weight: .medium))
                                        .foregroundStyle(Theme.danger)
                                        .padding(.horizontal, 12).frame(height: 30)
                                        .background(Capsule().fill(Theme.raised))
                                }
                                .buttonStyle(PressStyle())
                            }
                        } else {
                            Text(diff.status == "accepted" ? "✓ 已接受" : "↺ 已回滚")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(Theme.ink3)
                        }
                    }
                    .padding(14)
                    .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card))
                    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
                }
            }

            if !threadArtifacts.isEmpty {
                Text("已固定产物").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Theme.ink3).padding(.top, 4)
                ForEach(threadArtifacts) { art in
                    HStack(spacing: 10) {
                        Image(systemName: "doc.richtext").font(.system(size: 16)).foregroundStyle(Theme.ink2)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(art.title).font(.system(size: 14.5, weight: .medium)).foregroundStyle(Theme.ink)
                            Text("\(art.kind.uppercased()) · \(art.createdByName)").font(.system(size: 12)).foregroundStyle(Theme.ink3)
                        }
                        Spacer()
                    }
                    .padding(12)
                    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.card))
                }
            }
        }
    }

    // MARK: - 3. Members & P2P Invite/Remove (v0.1.4)

    @ViewBuilder
    private var membersSection: some View {
        let bots = snap?.memberBots(of: thread) ?? []
        let friends = snap?.memberFriends(of: thread) ?? []

        if group != nil {
            Button {
                showingMemberEditor = true
            } label: {
                HStack {
                    Image(systemName: "person.badge.plus")
                        .font(.system(size: 15, weight: .semibold))
                    Text("管理群成员（邀请 / 移除好友与 AI）")
                        .font(.system(size: 14.5, weight: .semibold))
                    Spacer()
                    Image(systemName: "chevron.right").font(.system(size: 12))
                }
                .foregroundStyle(Theme.accentInk)
                .padding(.horizontal, 16)
                .frame(height: 46)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.accent))
            }
            .buttonStyle(PressStyle())
        }

        if !bots.isEmpty {
            Text("AI 成员 (\(bots.count))").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Theme.ink3)
            ForEach(bots) { bot in
                HStack(spacing: 12) {
                    BotFace(bot: bot, size: 38, showWorkingRing: true)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(bot.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink)
                            if bot.isRemoteFriendBot == true {
                                Text("好友 Bot")
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(Theme.info)
                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(Capsule().fill(Theme.info.opacity(0.12)))
                            }
                        }
                        Text(bot.isWorking ? bot.statusText : (bot.model ?? bot.title ?? "AI 助手"))
                            .font(.system(size: 12.5))
                            .foregroundStyle(bot.isWorking ? Theme.online : Theme.ink3)
                    }
                    Spacer()
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.card))
            }
        }

        if !friends.isEmpty {
            Text("P2P 好友 (\(friends.count))").font(.system(size: 12.5, weight: .semibold)).foregroundStyle(Theme.ink3).padding(.top, 4)
            ForEach(friends) { friend in
                HStack(spacing: 12) {
                    PersonFace(name: friend.name, size: 38, online: friend.status == "online")
                    VStack(alignment: .leading, spacing: 2) {
                        Text(friend.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink)
                        Text(friend.status == "online" ? "P2P 在线" : "离线")
                            .font(.system(size: 12.5))
                            .foregroundStyle(friend.status == "online" ? Theme.online : Theme.ink3)
                    }
                    Spacer()
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.card))
            }
        }
    }

    // MARK: - 4. Settings

    private var settingsSection: some View {
        VStack(spacing: 10) {
            actionRow(
                icon: thread.pinned ? "pin.slash" : "pin",
                title: thread.pinned ? "取消置顶" : "置顶该对话",
                tint: Theme.ink
            ) {
                Task { await store.patchThread(thread.id, pinned: !thread.pinned) }
            }

            actionRow(
                icon: "arrow.triangle.2.circlepath",
                title: "压缩上下文（保留摘要）",
                tint: Theme.ink
            ) {
                Task { await store.compactThread(thread.id); dismiss() }
            }

            actionRow(
                icon: "trash",
                title: "清空对话消息",
                tint: Theme.danger
            ) {
                confirmClear = true
            }
        }
    }

    private func actionRow(icon: String, title: String, tint: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon).font(.system(size: 15)).foregroundStyle(tint).frame(width: 24)
                Text(title).font(.system(size: 15, weight: .medium)).foregroundStyle(tint)
                Spacer()
                Image(systemName: "chevron.right").font(.system(size: 12)).foregroundStyle(Theme.muted)
            }
            .padding(14)
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.card))
        }
        .buttonStyle(PressStyle())
    }

    private func emptyPlaceholder(icon: String, title: String, subtitle: String) -> some View {
        VStack(spacing: 10) {
            Image(systemName: icon).font(.system(size: 28)).foregroundStyle(Theme.muted)
            Text(title).font(.system(size: 15.5, weight: .semibold)).foregroundStyle(Theme.ink2)
            Text(subtitle).font(.system(size: 13)).foregroundStyle(Theme.ink3).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 48)
        .padding(.horizontal, 20)
    }
}

// MARK: - P2P Group Member Editor Sheet (Invite & Remove)

struct GroupMemberEditorSheet: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var group: ChatGroup

    @State private var selectedBotIds: Set<String> = []
    @State private var selectedFriendIds: Set<String> = []
    @State private var saving = false

    var body: some View {
        NavigationStack {
            List {
                Section("AI 成员") {
                    ForEach(store.snapshot?.bots ?? []) { bot in
                        let selected = selectedBotIds.contains(bot.id)
                        Button {
                            Haptics.light()
                            if selected { selectedBotIds.remove(bot.id) } else { selectedBotIds.insert(bot.id) }
                        } label: {
                            HStack(spacing: 12) {
                                BotFace(bot: bot, size: 32)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(bot.name).foregroundStyle(Theme.ink).font(.system(size: 15, weight: .medium))
                                    Text(bot.model ?? "AI").foregroundStyle(Theme.ink3).font(.system(size: 12))
                                }
                                Spacer()
                                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(selected ? Theme.accent : Theme.muted)
                                    .font(.system(size: 20))
                            }
                        }
                    }
                }

                Section("P2P 好友（变更将自动同步通知对方）") {
                    if (store.snapshot?.friends ?? []).isEmpty {
                        Text("暂无 P2P 好友，可在通讯录中添加").font(.system(size: 13.5)).foregroundStyle(Theme.ink3)
                    } else {
                        ForEach(store.snapshot?.friends ?? []) { friend in
                            let selected = selectedFriendIds.contains(friend.id)
                            Button {
                                Haptics.light()
                                if selected { selectedFriendIds.remove(friend.id) } else { selectedFriendIds.insert(friend.id) }
                            } label: {
                                HStack(spacing: 12) {
                                    PersonFace(name: friend.name, size: 32, online: friend.status == "online")
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(friend.name).foregroundStyle(Theme.ink).font(.system(size: 15, weight: .medium))
                                        Text(friend.status == "online" ? "在线" : "离线").foregroundStyle(Theme.ink3).font(.system(size: 12))
                                    }
                                    Spacer()
                                    Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(selected ? Theme.accent : Theme.muted)
                                        .font(.system(size: 20))
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("管理群成员")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button(saving ? "保存中…" : "保存") {
                        saving = true
                        Task {
                            await store.updateGroupMembers(
                                groupId: group.id,
                                memberFriendIds: Array(selectedFriendIds),
                                memberBotIds: Array(selectedBotIds)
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
                selectedBotIds = Set(group.memberBotIds)
                selectedFriendIds = Set(group.memberFriendIds ?? [])
            }
        }
    }
}
