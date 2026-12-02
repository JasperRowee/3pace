import SwiftUI

@main
struct ThreePaceApp: App {
    @StateObject private var store = AppStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .tint(Theme.ink)
                .onAppear { store.start() }
        }
    }
}

struct RootView: View {
    @EnvironmentObject private var store: AppStore

    var body: some View {
        ZStack {
            Theme.canvas.ignoresSafeArea()

            if store.showingHostSetup {
                ConnectView(
                    error: store.connectionError,
                    canCancel: store.snapshot != nil,
                    onCancel: { store.showingHostSetup = false }
                )
            } else if let snap = store.snapshot {
                if snap.me.onboardedAt == nil {
                    OnboardingView()
                } else {
                    MobileWebShellView(
                        serverURL: store.normalizedServerURL,
                        onLoadFailure: { message in
                            store.openHostSetup(reason: message)
                        }
                    )
                    .ignoresSafeArea()
                    .background(Theme.canvas)
                }
            } else if let error = store.connectionError {
                ConnectView(error: error, canCancel: false, onCancel: nil)
            } else {
                VStack(spacing: 14) {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(Theme.accent)
                        .frame(width: 48, height: 48)
                        .overlay(
                            Text("3")
                                .font(.system(size: 22, weight: .bold))
                                .foregroundStyle(Theme.accentInk)
                        )
                    ProgressView()
                        .tint(Theme.ink)
                    Text("正在连接 3pace…")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(Theme.ink3)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Theme.canvas)
            }
        }
        .animation(.easeOut(duration: 0.2), value: store.snapshot == nil)
        .animation(.easeOut(duration: 0.2), value: store.showingHostSetup)
    }
}

/// Clean monochrome connection setup & host IP switcher when Mac host is offline or changing IP.
private struct ConnectView: View {
    @EnvironmentObject private var store: AppStore
    var error: String?
    var canCancel: Bool
    var onCancel: (() -> Void)?
    @State private var address = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("3pace")
                    .font(.system(size: 20, weight: .bold))
                    .tracking(-0.5)
                    .foregroundStyle(Theme.ink)
                Spacer()
                if canCancel, let onCancel {
                    Button("返回", action: onCancel)
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(Theme.ink2)
                }
            }
            .padding(.top, 12)

            Spacer()

            VStack(alignment: .leading, spacing: 14) {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(Theme.accent)
                    .frame(width: 52, height: 52)
                    .overlay(
                        Image(systemName: "desktopcomputer")
                            .font(.system(size: 22, weight: .medium))
                            .foregroundStyle(Theme.accentInk)
                    )

                Text("连接你的电脑宿主机")
                    .font(.system(size: 24, weight: .bold))
                    .tracking(-0.4)
                    .foregroundStyle(Theme.ink)

                Text(error ?? "输入同一局域网下 Mac 运行的 3pace 地址（默认端口 19300），即可实时同步所有会话与工作台。")
                    .font(.system(size: 14.5))
                    .lineSpacing(3)
                    .foregroundStyle(Theme.ink3)

                VStack(alignment: .leading, spacing: 8) {
                    Text("宿主机地址")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(Theme.ink3)

                    TextField("http://192.168.1.x:19300", text: $address)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .font(.system(size: 15.5, design: .monospaced))
                        .foregroundStyle(Theme.ink)
                        .padding(.horizontal, 16)
                        .frame(height: 50)
                        .background(
                            RoundedRectangle(cornerRadius: 15, style: .continuous)
                                .fill(Theme.field)
                        )
                }
                .padding(.top, 6)

                HStack(spacing: 8) {
                    presetPill(title: "本机模拟器 127.0.0.1", value: "http://127.0.0.1:19300")
                    presetPill(title: "localhost:19300", value: "http://localhost:19300")
                }

                Button {
                    store.updateServerURL(address)
                } label: {
                    Text("连接并进入 3pace")
                        .font(.system(size: 15.5, weight: .semibold))
                        .foregroundStyle(Theme.accentInk)
                        .frame(maxWidth: .infinity)
                        .frame(height: 50)
                        .background(Capsule().fill(Theme.accent))
                }
                .buttonStyle(PressStyle())
                .padding(.top, 10)
            }

            Spacer()

            Text("点对点加密 · 数据始终留在你的个人电脑")
                .font(.system(size: 12))
                .foregroundStyle(Theme.ink3)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.bottom, 12)
        }
        .padding(.horizontal, 24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.canvas)
        .onAppear {
            address = store.normalizedServerURL
        }
    }

    private func presetPill(title: String, value: String) -> some View {
        Button {
            address = value
        } label: {
            Text(title)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(address == value ? Theme.accentInk : Theme.ink2)
                .padding(.horizontal, 11)
                .frame(height: 30)
                .background(
                    Capsule().fill(address == value ? Theme.accent : Theme.field)
                )
        }
        .buttonStyle(PressStyle())
    }
}
