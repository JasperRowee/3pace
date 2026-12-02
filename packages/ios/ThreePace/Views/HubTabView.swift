import SwiftUI
import WebKit

/// Native Workspace (`工作台`) tab: NeedsYou approvals, Docs/Sheets viewer & editor, MiniApps, and Routines.
struct HubTabView: View {
    @EnvironmentObject private var store: AppStore
    @State private var segment = 0
    @State private var activeDoc: DocItem?
    @State private var activeMiniApp: MiniAppItem?

    private var snap: Snapshot? { store.snapshot }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("", selection: $segment) {
                    Text("拍板(\(snap?.needsYou.count ?? 0))").tag(0)
                    Text("文档").tag(1)
                    Text("小程序").tag(2)
                    Text("定时").tag(3)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)

                ScrollView {
                    VStack(spacing: 12) {
                        switch segment {
                        case 0: needsYouList
                        case 1: docsList
                        case 2: miniAppsList
                        default: routinesList
                        }
                    }
                    .padding(16)
                }
                .refreshable { await store.reload() }
            }
            .background(Theme.canvas)
            .navigationTitle("工作台")
            .navigationBarTitleDisplayMode(.large)
            .sheet(item: $activeDoc) { doc in
                DocViewerSheet(doc: doc)
            }
            .sheet(item: $activeMiniApp) { app in
                MiniAppWebSheet(app: app)
            }
        }
    }

    // MARK: - 1. NeedsYou

    @ViewBuilder
    private var needsYouList: some View {
        let items = snap?.needsYou ?? []
        if items.isEmpty {
            emptyState(icon: "checkmark.seal", title: "全部搞定", subtitle: "当前没有需要你拍板的权限确认或登录请求。")
        } else {
            ForEach(items) { item in
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 10) {
                        BotFace(bot: snap?.bot(item.botId), size: 32)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.summary)
                                .font(.system(size: 14.5, weight: .semibold))
                                .foregroundStyle(Theme.ink)
                            Text([item.botName, item.threadTitle].compactMap { $0 }.joined(separator: " · "))
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.ink3)
                        }
                        Spacer()
                    }
                    if let cardId = item.actionCardId, item.kind != "routine_error" {
                        DecisionButtons(cardId: cardId, login: item.kind == "login")
                    }
                }
                .padding(14)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.border, lineWidth: 1))
            }
        }
    }

    // MARK: - 2. Docs & Sheets

    @ViewBuilder
    private var docsList: some View {
        let docs = (snap?.docs ?? []).sorted { $0.updatedAt > $1.updatedAt }
        if docs.isEmpty {
            emptyState(icon: "doc.text", title: "还没有协作文档", subtitle: "在桌面端或对话中创建的文档、表格与代码将自动同步到这里。")
        } else {
            ForEach(docs) { doc in
                Button {
                    Haptics.light()
                    activeDoc = doc
                } label: {
                    HStack(spacing: 12) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 11, style: .continuous)
                                .fill(Theme.field)
                                .frame(width: 40, height: 40)
                            Image(systemName: docIcon(doc.kind))
                                .font(.system(size: 17))
                                .foregroundStyle(Theme.ink2)
                        }
                        VStack(alignment: .leading, spacing: 3) {
                            Text(doc.title)
                                .font(.system(size: 15.5, weight: .semibold))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                            HStack(spacing: 6) {
                                Text(doc.kind.uppercased())
                                    .font(.system(size: 10.5, weight: .semibold))
                                    .foregroundStyle(Theme.ink3)
                                Text("·")
                                    .foregroundStyle(Theme.muted)
                                Text(TimeFormat.short(doc.updatedAt))
                                    .font(.system(size: 12))
                                    .foregroundStyle(Theme.ink3)
                            }
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(Theme.muted)
                    }
                    .padding(13)
                    .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card))
                    .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
                }
                .buttonStyle(PressStyle())
            }
        }
    }

    private func docIcon(_ kind: String) -> String {
        switch kind {
        case "sheet": "tablecells"
        case "code": "chevron.left.forwardslash.chevron.right"
        case "board": "rectangle.3.group"
        case "slide": "play.rectangle"
        default: "doc.text"
        }
    }

    // MARK: - 3. MiniApps

    @ViewBuilder
    private var miniAppsList: some View {
        let apps = snap?.miniApps ?? []
        if apps.isEmpty {
            emptyState(icon: "square.grid.2x2", title: "暂无小程序", subtitle: "你在桌面端配置的网页应用与自动化小程序会显示在这里。")
        } else {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12) {
                ForEach(apps) { app in
                    Button {
                        Haptics.light()
                        activeMiniApp = app
                    } label: {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack {
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .fill(Theme.accent)
                                    .frame(width: 36, height: 36)
                                    .overlay(
                                        Text(String(app.name.prefix(1)).uppercased())
                                            .font(.system(size: 15, weight: .bold))
                                            .foregroundStyle(Theme.accentInk)
                                    )
                                Spacer()
                                Image(systemName: "arrow.up.right")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(Theme.muted)
                            }
                            Text(app.name)
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                            Text(app.description ?? "网页应用")
                                .font(.system(size: 12))
                                .foregroundStyle(Theme.ink3)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Theme.card))
                        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
                    }
                    .buttonStyle(PressStyle())
                }
            }
        }
    }

    // MARK: - 4. Routines

    @ViewBuilder
    private var routinesList: some View {
        let routines = snap?.routines ?? []
        if routines.isEmpty {
            emptyState(icon: "clock.arrow.2.circlepath", title: "暂无定时任务", subtitle: "在桌面端创建定时自动化后，可随时在这里启停或手动触发。")
        } else {
            ForEach(routines) { item in
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.name)
                                .font(.system(size: 15.5, weight: .semibold))
                                .foregroundStyle(Theme.ink)
                            Text(item.scheduleLabel ?? item.cronExpr ?? "手动触发")
                                .font(.system(size: 12.5))
                                .foregroundStyle(Theme.ink3)
                        }
                        Spacer()
                        Toggle("", isOn: Binding(
                            get: { item.enabled },
                            set: { next in Task { await store.toggleRoutine(item.id, enabled: next) } }
                        ))
                        .labelsHidden()
                        .tint(Theme.accent)
                    }

                    if let summary = item.lastSummary, !summary.isEmpty {
                        Text(summary)
                            .font(.system(size: 12.5))
                            .foregroundStyle(Theme.ink2)
                            .lineLimit(2)
                    }

                    HStack {
                        if let lastRun = item.lastRunAt {
                            Text("上次运行：\(TimeFormat.short(lastRun))")
                                .font(.system(size: 11.5))
                                .foregroundStyle(Theme.muted)
                        }
                        Spacer()
                        Button {
                            Task { await store.runRoutine(item.id) }
                        } label: {
                            Label("立即运行", systemImage: "play.fill")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(Theme.accentInk)
                                .padding(.horizontal, 12)
                                .frame(height: 28)
                                .background(Capsule().fill(Theme.accent))
                        }
                        .buttonStyle(PressStyle())
                    }
                }
                .padding(14)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.card))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Theme.hairline, lineWidth: 1))
            }
        }
    }

    private func emptyState(icon: String, title: String, subtitle: String) -> some View {
        VStack(spacing: 10) {
            Image(systemName: icon).font(.system(size: 30)).foregroundStyle(Theme.muted)
            Text(title).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.ink2)
            Text(subtitle).font(.system(size: 13.5)).foregroundStyle(Theme.ink3).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 56)
        .padding(.horizontal, 24)
    }
}

// MARK: - Native Doc & Sheet Viewer

struct DocViewerSheet: View {
    @EnvironmentObject private var store: AppStore
    @Environment(\.dismiss) private var dismiss
    var doc: DocItem

    @State private var editing = false
    @State private var draftContent = ""
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Group {
                if doc.kind == "sheet", let sheets = doc.sheets, let first = sheets.first {
                    ScrollView([.horizontal, .vertical]) {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(first.rows.enumerated()), id: \.offset) { rIdx, row in
                                HStack(spacing: 0) {
                                    ForEach(Array(row.enumerated()), id: \.offset) { _, cell in
                                        Text(cell.raw)
                                            .font(.system(size: 13, weight: (rIdx == 0 || cell.bold == true) ? .semibold : .regular))
                                            .foregroundStyle(Theme.ink)
                                            .frame(width: 120, alignment: .leading)
                                            .padding(.horizontal, 10)
                                            .padding(.vertical, 8)
                                            .background(rIdx == 0 ? Theme.field : Theme.canvas)
                                            .overlay(Rectangle().stroke(Theme.hairline, lineWidth: 0.5))
                                    }
                                }
                            }
                        }
                        .padding(16)
                    }
                } else if editing {
                    TextEditor(text: $draftContent)
                        .font(doc.kind == "code" ? .system(size: 13.5, design: .monospaced) : .system(size: 15.5))
                        .padding(12)
                        .background(Theme.canvas)
                } else {
                    ScrollView {
                        Text(doc.content.isEmpty ? "（空文档）" : doc.content)
                            .font(doc.kind == "code" ? .system(size: 13.5, design: .monospaced) : .system(size: 15.5))
                            .lineSpacing(4)
                            .foregroundStyle(Theme.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                            .padding(18)
                    }
                }
            }
            .background(Theme.canvas)
            .navigationTitle(doc.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
                if doc.kind != "sheet" {
                    ToolbarItem(placement: .topBarTrailing) {
                        if editing {
                            Button(saving ? "保存中…" : "保存") {
                                saving = true
                                Task {
                                    await store.saveDoc(doc.id, content: draftContent)
                                    saving = false
                                    editing = false
                                }
                            }
                            .font(.system(size: 15, weight: .semibold))
                            .disabled(saving)
                        } else {
                            Button("编辑") {
                                draftContent = doc.content
                                editing = true
                            }
                        }
                    }
                }
            }
        }
    }
}

// MARK: - Native MiniApp Sheet

struct MiniAppWebSheet: View {
    @Environment(\.dismiss) private var dismiss
    var app: MiniAppItem

    var body: some View {
        NavigationStack {
            MiniAppWebView(urlString: app.url, html: app.htmlContent)
                .ignoresSafeArea(edges: .bottom)
                .navigationTitle(app.name)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("完成") { dismiss() }.font(.system(size: 15, weight: .semibold))
                    }
                }
        }
    }
}

private struct MiniAppWebView: UIViewRepresentable {
    var urlString: String?
    var html: String?

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView()
        if let u = urlString, let url = URL(string: u) {
            view.load(URLRequest(url: url))
        } else if let html {
            view.loadHTMLString(html, baseURL: nil)
        }
        return view
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}
}
