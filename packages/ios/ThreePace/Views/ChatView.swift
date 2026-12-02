import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct ChatView: View {
    @EnvironmentObject private var store: AppStore
    var thread: ThreadSummary

    @State private var draft = ""
    @State private var replyingTo: Message?
    @State private var pendingAttachments: [ChatAttachment] = []
    @State private var uploadingAttachment = false
    @State private var showingInspector = false
    @State private var showingFileImporter = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var previewImageURL: URL?
    @FocusState private var typing: Bool

    private var liveThread: ThreadSummary {
        store.snapshot?.threads.first(where: { $0.id == thread.id }) ?? thread
    }

    private var messages: [Message] {
        store.snapshot?.messagesByThread[thread.id] ?? []
    }

    private var isAssistant: Bool {
        store.snapshot?.assistantThread?.id == thread.id
    }

    private var activeBots: [Bot] {
        store.snapshot?.activeBots(in: liveThread) ?? []
    }

    private var isBusy: Bool {
        !activeBots.isEmpty || store.streamingThreadIds.contains(thread.id)
    }

    private var activeTaskCount: Int {
        (store.snapshot?.taskLines ?? []).filter { $0.threadId == thread.id && ($0.status == "running" || $0.status == "waiting_user") }.count
    }

    /// Canonical `@` mention candidates (Bots + P2P Friends in this thread).
    private var mentionCandidates: [(id: String, name: String, subtitle: String, isBot: Bool, bot: Bot?)] {
        guard let snap = store.snapshot else { return [] }
        let bots = snap.memberBots(of: liveThread).map {
            (id: "bot-\($0.id)", name: $0.name, subtitle: $0.model ?? "AI", isBot: true, bot: Optional($0))
        }
        let friends = snap.memberFriends(of: liveThread).map {
            (id: "friend-\($0.id)", name: $0.name, subtitle: "好友", isBot: false, bot: Optional<Bot>.none)
        }
        return bots + friends
    }

    /// Active `@query` at the end of draft, if any.
    private var activeMentionQuery: String? {
        guard let atIdx = draft.lastIndex(of: "@") else { return nil }
        let after = String(draft[draft.index(after: atIdx)...])
        if after.contains(" ") || after.contains("\n") { return nil }
        if atIdx > draft.startIndex {
            let prev = draft[draft.index(before: atIdx)]
            if !prev.isWhitespace && prev != "\n" { return nil }
        }
        return after
    }

    private var filteredMentions: [(id: String, name: String, subtitle: String, isBot: Bool, bot: Bot?)] {
        guard let q = activeMentionQuery else { return [] }
        if q.isEmpty { return mentionCandidates }
        return mentionCandidates.filter { $0.name.localizedCaseInsensitiveContains(q) }
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 16) {
                    if messages.isEmpty {
                        emptyState
                    }
                    ForEach(messages) { msg in
                        let quoted = msg.replyToId.flatMap { rid in messages.first(where: { $0.id == rid }) }
                        MessageRow(
                            message: msg,
                            quoted: quoted,
                            streamingOverride: store.streamingTextByMessageId[msg.id],
                            onReply: { replyingTo = msg; typing = true },
                            onPreviewImage: { previewImageURL = $0 }
                        )
                        .id(msg.id)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 16)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(Theme.canvas)
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
            .onChange(of: messages.count) {
                withAnimation(.easeOut(duration: 0.22)) { proxy.scrollTo("end", anchor: .bottom) }
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 8) {
                    if isAssistant { NeedsYouStack() }
                    if !filteredMentions.isEmpty { mentionPickerBar }
                    if let replyingTo { replyBanner(replyingTo) }
                    if !pendingAttachments.isEmpty || uploadingAttachment { pendingAttachmentsBar }
                    composer
                }
                .padding(.horizontal, 12)
                .padding(.top, 8)
                .padding(.bottom, 8)
                .background(.ultraThinMaterial)
                .overlay(alignment: .top) { Divider().opacity(0.45) }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Button { showingInspector = true } label: {
                    HStack(spacing: 8) {
                        ThreadFace(thread: liveThread, size: 28, showWorkingRing: true)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(liveThread.title)
                                .font(.system(size: 15.5, weight: .semibold))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                            if let firstBusy = activeBots.first {
                                HStack(spacing: 4) {
                                    Circle().fill(Theme.online).frame(width: 6, height: 6)
                                    Text("\(firstBusy.name) · \(firstBusy.statusText)")
                                        .font(.system(size: 11))
                                        .foregroundStyle(Theme.online)
                                        .lineLimit(1)
                                }
                            } else if let proj = liveThread.projectName, !proj.isEmpty {
                                Text(proj)
                                    .font(.system(size: 11))
                                    .foregroundStyle(Theme.ink3)
                                    .lineLimit(1)
                            }
                        }
                    }
                }
                .buttonStyle(.plain)
            }

            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    Haptics.light()
                    showingInspector = true
                } label: {
                    ZStack(alignment: .topTrailing) {
                        Image(systemName: "sidebar.right")
                            .font(.system(size: 16, weight: .medium))
                            .foregroundStyle(Theme.ink)
                        if activeTaskCount > 0 {
                            Circle()
                                .fill(Theme.online)
                                .frame(width: 7, height: 7)
                                .offset(x: 3, y: -2)
                        }
                    }
                }
                .accessibilityLabel("房间详情与任务")
            }
        }
        .sheet(isPresented: $showingInspector) {
            RoomDetailSheet(thread: liveThread)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .sheet(item: Binding(
            get: { previewImageURL.map { IdentifiableURL(url: $0) } },
            set: { previewImageURL = $0?.url }
        )) { item in
            ImageLightboxSheet(url: item.url)
        }
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: [.item],
            allowsMultipleSelection: false
        ) { result in
            guard case .success(let urls) = result, let url = urls.first else { return }
            Task { await handleImportedFile(url) }
        }
        .onChange(of: selectedPhotoItem) { _, newItem in
            guard let newItem else { return }
            selectedPhotoItem = nil
            Task { await handleSelectedPhoto(newItem) }
        }
        .task { await store.markRead(thread.id) }
    }

    // MARK: - Subviews

    private var emptyState: some View {
        VStack(spacing: 12) {
            ThreadFace(thread: liveThread, size: 68)
            Text(liveThread.title)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Theme.ink)
            Text(liveThread.kind == "group" ? "用 @ 呼叫群内 AI 或 P2P 好友开始协作" : "随时开始对话，数据始终保存在你的电脑")
                .font(.system(size: 14))
                .foregroundStyle(Theme.ink3)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 24)
        }
        .padding(.top, 80)
    }

    private var mentionPickerBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(filteredMentions, id: \.id) { item in
                    Button {
                        insertCanonicalMention(name: item.name)
                    } label: {
                        HStack(spacing: 6) {
                            if item.isBot {
                                BotFace(bot: item.bot, size: 20)
                            } else {
                                PersonFace(name: item.name, size: 20)
                            }
                            Text("@\(item.name)")
                                .font(.system(size: 13.5, weight: .medium))
                                .foregroundStyle(Theme.ink)
                            Text(item.subtitle)
                                .font(.system(size: 11))
                                .foregroundStyle(Theme.ink3)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Capsule().fill(Theme.panel))
                        .overlay(Capsule().stroke(Theme.border, lineWidth: 1))
                    }
                    .buttonStyle(PressStyle())
                }
            }
            .padding(.horizontal, 2)
        }
    }

    private func replyBanner(_ msg: Message) -> some View {
        HStack(spacing: 8) {
            Rectangle().fill(Theme.accent).frame(width: 2.5, height: 28).clipShape(Capsule())
            VStack(alignment: .leading, spacing: 1) {
                Text("回复 \(msg.senderName ?? (msg.role == "user" ? "我" : "AI"))")
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(Theme.ink2)
                Text(msg.parsedPresentation().bodyText.isEmpty ? msg.text : msg.parsedPresentation().bodyText)
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.ink3)
                    .lineLimit(1)
            }
            Spacer()
            Button { replyingTo = nil } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.system(size: 16))
                    .foregroundStyle(Theme.muted)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.card))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
    }

    private var pendingAttachmentsBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                if uploadingAttachment {
                    HStack(spacing: 6) {
                        ProgressView().scaleEffect(0.75)
                        Text("上传中…").font(.system(size: 12)).foregroundStyle(Theme.ink3)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.card))
                }
                ForEach(pendingAttachments) { att in
                    HStack(spacing: 6) {
                        Image(systemName: att.kind == "image" ? "photo.fill" : "doc.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(Theme.ink2)
                        Text(att.name)
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(Theme.ink)
                            .lineLimit(1)
                            .frame(maxWidth: 120)
                        Button {
                            pendingAttachments.removeAll { $0.id == att.id }
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 14))
                                .foregroundStyle(Theme.muted)
                        }
                    }
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Theme.card))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
                }
            }
        }
    }

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            Menu {
                PhotosPicker(selection: $selectedPhotoItem, matching: .images) {
                    Label("从相册选择图片", systemImage: "photo.on.rectangle")
                }
                Button {
                    showingFileImporter = true
                } label: {
                    Label("选择本地文件", systemImage: "folder")
                }
                if !mentionCandidates.isEmpty {
                    Button {
                        if !draft.isEmpty && !draft.hasSuffix(" ") { draft += " " }
                        draft += "@"
                        typing = true
                    } label: {
                        Label("提及成员 (@)", systemImage: "at")
                    }
                }
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.ink2)
                    .frame(width: 34, height: 34)
                    .background(Circle().fill(Theme.field))
            }
            .padding(.leading, 6)
            .padding(.bottom, 5)

            TextField(
                liveThread.kind == "group" ? "发消息，用 @ 呼叫成员…" : "给 \(liveThread.title) 发消息…",
                text: $draft,
                axis: .vertical
            )
            .lineLimit(1...6)
            .font(.system(size: 15.5))
            .focused($typing)
            .padding(.vertical, 10)

            // v0.1.4 Distinct Stop UI when bots are running in this thread
            if isBusy {
                Button {
                    Task { await store.stopThread(thread.id) }
                } label: {
                    Image(systemName: "stop.fill")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 34, height: 34)
                        .background(Circle().fill(Theme.danger))
                }
                .buttonStyle(PressStyle())
                .accessibilityLabel("停止生成")
                .padding(.bottom, 5)
            }

            let canSend = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !pendingAttachments.isEmpty
            Button {
                let text = draft
                let replyId = replyingTo?.id
                let atts = pendingAttachments
                draft = ""
                replyingTo = nil
                pendingAttachments = []
                Task { await store.send(text, to: thread.id, replyToId: replyId, attachments: atts) }
            } label: {
                Image(systemName: "arrow.up")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(Theme.accentInk)
                    .frame(width: 34, height: 34)
                    .background(Circle().fill(Theme.accent))
                    .opacity(canSend ? 1 : 0.28)
            }
            .buttonStyle(PressStyle())
            .disabled(!canSend)
            .accessibilityLabel("发送")
            .padding(.trailing, 6)
            .padding(.bottom, 5)
        }
        .background(RoundedRectangle(cornerRadius: 23, style: .continuous).fill(Theme.canvas))
        .overlay(RoundedRectangle(cornerRadius: 23, style: .continuous).stroke(Theme.border, lineWidth: 1))
        .shadow(color: .black.opacity(0.05), radius: 10, y: 3)
    }

    // MARK: - Helpers

    /// Inserts `@Name ` cleanly, replacing the partial `@query` so `@@` never occurs (v0.1.3).
    private func insertCanonicalMention(name: String) {
        Haptics.light()
        if let atIdx = draft.lastIndex(of: "@") {
            draft = String(draft[..<atIdx]) + "@\(name) "
        } else {
            draft += "@\(name) "
        }
    }

    private func handleSelectedPhoto(_ item: PhotosPickerItem) async {
        uploadingAttachment = true
        defer { uploadingAttachment = false }
        if let data = try? await item.loadTransferable(type: Data.self) {
            let name = "IMG_\(Int(Date().timeIntervalSince1970)).jpg"
            if let att = await store.uploadAttachment(name: name, mimeType: "image/jpeg", data: data) {
                pendingAttachments.append(att)
                Haptics.light()
            }
        }
    }

    private func handleImportedFile(_ url: URL) async {
        uploadingAttachment = true
        defer { uploadingAttachment = false }
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
        if let data = try? Data(contentsOf: url) {
            let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            if let att = await store.uploadAttachment(name: url.lastPathComponent, mimeType: mime, data: data) {
                pendingAttachments.append(att)
                Haptics.light()
            }
        }
    }
}

// MARK: - Message Row (v0.1.4 Tool-Call Capsule, Stopped Pill, Attachments, Context Menu)

private struct MessageRow: View {
    @EnvironmentObject private var store: AppStore
    var message: Message
    var quoted: Message?
    var streamingOverride: String?
    var onReply: () -> Void
    var onPreviewImage: (URL) -> Void

    private var effectiveMessage: Message {
        guard let streamingOverride, !streamingOverride.isEmpty else { return message }
        var copy = message
        copy.text = streamingOverride
        return copy
    }

    var body: some View {
        switch message.role {
        case "user":
            userBubble
        case "system":
            systemPill
        default:
            botBubble
        }
    }

    private var userBubble: some View {
        HStack {
            Spacer(minLength: 48)
            VStack(alignment: .trailing, spacing: 6) {
                if let quoted {
                    quotedSnippet(quoted, onDark: true)
                }
                if let atts = message.attachments, !atts.isEmpty {
                    AttachmentsGrid(attachments: atts, onPreviewImage: onPreviewImage)
                }
                if !message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(message.text)
                        .font(.system(size: 15.5))
                        .lineSpacing(3)
                        .foregroundStyle(Theme.bubbleUserInk)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Theme.bubbleUser))
                        .textSelection(.enabled)
                        .contextMenu { messageContextMenu }
                }
                HStack(spacing: 4) {
                    if message.pinned == true {
                        Image(systemName: "pin.fill").font(.system(size: 9)).foregroundStyle(Theme.ink3)
                    }
                    Text(TimeFormat.messageTime(message.createdAt))
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.muted)
                }
            }
        }
    }

    private var systemPill: some View {
        Text(message.text)
            .font(.system(size: 12))
            .foregroundStyle(Theme.ink3)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12)
            .padding(.vertical, 5)
            .background(Capsule().fill(Theme.card))
            .frame(maxWidth: .infinity)
    }

    private var botBubble: some View {
        let bot = store.snapshot?.bot(message.senderBotId)
        let presentation = effectiveMessage.parsedPresentation()

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(message.senderName ?? bot?.name ?? "AI")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(Theme.ink3)
                if let model = bot?.model, !model.isEmpty {
                    Text(model)
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.muted)
                        .lineLimit(1)
                }
                Spacer()
                if message.pinned == true {
                    Image(systemName: "pin.fill").font(.system(size: 9)).foregroundStyle(Theme.ink3)
                }
                Text(TimeFormat.messageTime(message.createdAt))
                    .font(.system(size: 10.5))
                    .foregroundStyle(Theme.muted)
            }
            .padding(.leading, 38)

            HStack(alignment: .top, spacing: 8) {
                BotFace(bot: bot, size: 30)
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 8) {
                    if let quoted {
                        quotedSnippet(quoted, onDark: false)
                    }

                    // v0.1.4 Tool-Call Capsule
                    if !presentation.toolCalls.isEmpty {
                        ToolCallCapsuleView(toolCalls: presentation.toolCalls)
                    }

                    // v0.1.4 Attachments
                    if let atts = message.attachments, !atts.isEmpty {
                        AttachmentsGrid(attachments: atts, onPreviewImage: onPreviewImage)
                    }

                    if !presentation.bodyText.isEmpty {
                        Text(markdown(presentation.bodyText))
                            .font(.system(size: 15.5))
                            .lineSpacing(4)
                            .foregroundStyle(Theme.ink)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 11)
                            .background(RoundedRectangle(cornerRadius: 19, style: .continuous).fill(Theme.bubbleBot))
                            .overlay(RoundedRectangle(cornerRadius: 19, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
                            .textSelection(.enabled)
                            .contextMenu { messageContextMenu }
                    }

                    // v0.1.4 Distinct Stopped Pill
                    if presentation.isStopped {
                        HStack(spacing: 5) {
                            Image(systemName: "stop.circle.fill")
                                .font(.system(size: 11))
                                .foregroundStyle(Theme.ink3)
                            Text("已手动停止生成")
                                .font(.system(size: 12, weight: .medium))
                                .foregroundStyle(Theme.ink3)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Capsule().fill(Theme.field))
                    }

                    if let card = message.actionCard {
                        ActionCardView(card: card)
                    }

                    if let skill = message.skillShare {
                        SkillShareCardView(skill: skill)
                    }
                }
                Spacer(minLength: 20)
            }
        }
    }

    @ViewBuilder
    private var messageContextMenu: some View {
        Button { onReply() } label: { Label("回复", systemImage: "arrowshape.turn.up.left") }
        Button {
            UIPasteboard.general.string = message.parsedPresentation().bodyText
            Haptics.light()
        } label: { Label("复制文本", systemImage: "doc.on.doc") }
        Button {
            Task { await store.togglePinMessage(threadId: message.threadId, messageId: message.id, pinned: !(message.pinned ?? false)) }
        } label: {
            Label(message.pinned == true ? "取消置顶" : "置顶消息", systemImage: message.pinned == true ? "pin.slash" : "pin")
        }
        Button {
            Task { await store.retryMessage(threadId: message.threadId, messageId: message.id) }
        } label: { Label("重新生成", systemImage: "arrow.clockwise") }
        Divider()
        Button(role: .destructive) {
            Task { await store.deleteMessage(threadId: message.threadId, messageId: message.id) }
        } label: { Label("删除消息", systemImage: "trash") }
    }

    private func quotedSnippet(_ q: Message, onDark: Bool) -> some View {
        HStack(spacing: 6) {
            Rectangle()
                .fill(onDark ? Theme.accent.opacity(0.6) : Theme.ink3)
                .frame(width: 2)
                .clipShape(Capsule())
            Text("\(q.senderName ?? (q.role == "user" ? "我" : "AI"))：\(q.parsedPresentation().bodyText)")
                .font(.system(size: 12))
                .foregroundStyle(Theme.ink3)
                .lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(Theme.field.opacity(0.8)))
    }

    private func markdown(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(text)
    }
}

// MARK: - v0.1.4 Tool-Call Capsule

private struct ToolCallCapsuleView: View {
    var toolCalls: [RecordedToolCall]
    @State private var expanded = false

    private var runningTool: RecordedToolCall? {
        toolCalls.last(where: { $0.status == "running" })
    }

    private var collapsedLabel: String {
        if let running = runningTool {
            if let summary = running.summary, summary.hasPrefix("正在") { return summary }
            return "正在调用工具: \(running.name)…"
        }
        var seen = Set<String>()
        let unique = toolCalls.map(\.name).filter { seen.insert($0).inserted }
        let preview = unique.count <= 3
            ? unique.joined(separator: " / ")
            : "\(unique.prefix(3).joined(separator: " / ")) +\(unique.count - 3)"
        return "已调用 \(toolCalls.count) 个工具 · \(preview)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                Haptics.light()
                withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) { expanded.toggle() }
            } label: {
                HStack(spacing: 6) {
                    if runningTool != nil {
                        Circle().fill(Theme.online).frame(width: 7, height: 7)
                    } else {
                        Image(systemName: "wrench.and.screwdriver")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(Theme.ink3)
                    }
                    Text(collapsedLabel)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.ink2)
                        .lineLimit(1)
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Theme.muted)
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 6)
                .background(Capsule().fill(Theme.field))
                .overlay(Capsule().stroke(Theme.hairline, lineWidth: 1))
            }
            .buttonStyle(PressStyle())

            if expanded {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(toolCalls) { step in
                        HStack(spacing: 8) {
                            Image(systemName: step.status == "running" ? "clock.arrow.circlepath" : "checkmark.circle.fill")
                                .font(.system(size: 11.5))
                                .foregroundStyle(step.status == "running" ? Theme.warning : Theme.online)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(step.name)
                                    .font(.system(size: 12, weight: .semibold, design: .monospaced))
                                    .foregroundStyle(Theme.ink)
                                if let summary = step.summary, !summary.isEmpty {
                                    Text(summary)
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(Theme.ink3)
                                        .lineLimit(2)
                                }
                            }
                        }
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.card))
                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
                .transition(.opacity.combined(with: .scale(scale: 0.98, anchor: .topLeading)))
            }
        }
    }
}

// MARK: - Attachments Grid & Lightbox

private struct AttachmentsGrid: View {
    @EnvironmentObject private var store: AppStore
    var attachments: [ChatAttachment]
    var onPreviewImage: (URL) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(attachments) { att in
                if att.kind == "image", let url = store.resolveURL(att.url) {
                    Button { onPreviewImage(url) } label: {
                        AsyncImage(url: url) { phase in
                            switch phase {
                            case .success(let image):
                                image
                                    .resizable()
                                    .scaledToFill()
                                    .frame(maxWidth: 220, maxHeight: 220)
                                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                                    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
                            case .failure:
                                fileChip(att)
                            default:
                                RoundedRectangle(cornerRadius: 16, style: .continuous)
                                    .fill(Theme.field)
                                    .frame(width: 180, height: 120)
                                    .overlay(ProgressView())
                            }
                        }
                    }
                    .buttonStyle(PressStyle())
                } else {
                    fileChip(att)
                }
            }
        }
    }

    private func fileChip(_ att: ChatAttachment) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "doc.text.fill")
                .font(.system(size: 16))
                .foregroundStyle(Theme.ink2)
            VStack(alignment: .leading, spacing: 1) {
                Text(att.name)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                Text(att.formattedSize)
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.ink3)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.card))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
    }
}

private struct IdentifiableURL: Identifiable {
    let id = UUID()
    let url: URL
}

private struct ImageLightboxSheet: View {
    @Environment(\.dismiss) private var dismiss
    var url: URL

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                AsyncImage(url: url) { phase in
                    if case .success(let img) = phase {
                        img.resizable().scaledToFit()
                    } else {
                        ProgressView().tint(.white)
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("完成") { dismiss() }.foregroundStyle(.white)
                }
            }
        }
    }
}

// MARK: - Action Card, Skill Share, NeedsYou

private struct ActionCardView: View {
    @EnvironmentObject private var store: AppStore
    var card: ActionCard

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: card.kind == "login_required" ? "key.fill" : "shield.lefthalf.filled")
                    .font(.system(size: 13))
                    .foregroundStyle(card.status == "pending" ? Theme.warning : Theme.ink3)
                Text(card.targetName)
                    .font(.system(size: 14.5, weight: .semibold))
                    .foregroundStyle(Theme.ink)
            }
            Text(card.actionSummary)
                .font(.system(size: 13.5))
                .foregroundStyle(Theme.ink2)
                .lineSpacing(2)

            if card.status == "pending" {
                DecisionButtons(cardId: card.id, login: card.kind == "login_required")
            } else {
                Text(statusLabel)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(Theme.ink3)
            }
        }
        .padding(14)
        .frame(maxWidth: 320, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Theme.card))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Theme.border, lineWidth: 1))
    }

    private var statusLabel: String {
        switch card.status {
        case "approved_once": "✓ 已允许一次"
        case "approved_always": "✓ 已一直允许"
        case "signed_in": "✓ 已登录继续"
        case "denied": "✕ 已拒绝"
        default: card.status
        }
    }
}

private struct SkillShareCardView: View {
    @EnvironmentObject private var store: AppStore
    var skill: SkillShare

    private var isInstalled: Bool {
        store.snapshot?.skills.first(where: { $0.id == skill.skillId })?.installed == true
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Image(systemName: "sparkles").foregroundStyle(Theme.ink2)
                Text(skill.name).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(Theme.ink)
                Spacer()
                Text("v\(skill.version)").font(.system(size: 11)).foregroundStyle(Theme.ink3)
            }
            Text(skill.description).font(.system(size: 13)).foregroundStyle(Theme.ink2)
            Button {
                Task { await store.installSkill(skill.skillId) }
            } label: {
                Text(isInstalled ? "已安装" : "安装 Skill")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(isInstalled ? Theme.ink3 : Theme.accentInk)
                    .padding(.horizontal, 14).frame(height: 32)
                    .background(Capsule().fill(isInstalled ? Theme.raised : Theme.accent))
            }
            .buttonStyle(PressStyle())
            .disabled(isInstalled)
        }
        .padding(14)
        .frame(maxWidth: 300, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Theme.card))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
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
            Text(title)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(primary ? Theme.accentInk : Theme.ink)
                .padding(.horizontal, 12)
                .frame(height: 32)
                .background(Capsule().fill(primary ? Theme.accent : Theme.raised))
        }
        .buttonStyle(PressStyle())
    }
}

/// Floating NeedsYou queue shown above the assistant's composer.
private struct NeedsYouStack: View {
    @EnvironmentObject private var store: AppStore

    var body: some View {
        if let items = store.snapshot?.needsYou.sorted(by: { $0.createdAt > $1.createdAt }), !items.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 5) {
                    Circle().fill(Theme.warning).frame(width: 7, height: 7)
                    Text("等你拍板 · \(items.count)")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(Theme.ink2)
                }
                .padding(.leading, 4)

                ForEach(items.prefix(2)) { item in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 10) {
                            BotFace(bot: store.snapshot?.bot(item.botId), size: 26)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(item.summary).font(.system(size: 13.5, weight: .medium)).foregroundStyle(Theme.ink).lineLimit(2)
                                Text([item.botName, item.threadTitle].compactMap { $0 }.joined(separator: " · "))
                                    .font(.system(size: 11.5)).foregroundStyle(Theme.ink3).lineLimit(1)
                            }
                        }
                        if let card = item.actionCardId, item.kind != "routine_error" {
                            DecisionButtons(cardId: card, login: item.kind == "login")
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card))
                    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.border, lineWidth: 1))
                }
            }
        }
    }
}
