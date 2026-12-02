import SwiftUI

/// Preset avatar looks (shape + colour; aligned with desktop onboarding).
let presetLooks: [(String, String)] = [
    ("blob", "magenta"), ("star", "gold"), ("pebble", "cyan"), ("hex", "green"), ("pebble", "indigo"), ("teardrop", "coral"),
    ("shield", "red"), ("egg", "orange"), ("pebble", "teal"), ("dome", "magenta"), ("egg", "brown"), ("house", "lavender"),
    ("squircle", "rose"), ("wedge", "yellow"), ("dome", "yellow"), ("tablet", "orange"), ("shield", "cyan"), ("wedge", "green"),
    ("cloud", "blue"), ("shield", "teal"), ("shield", "black"), ("gem", "red"), ("bean", "green"), ("wedge", "red"),
    ("sparkle", "orange"), ("gem", "rose"), ("blob", "cyan"), ("dome", "blue"), ("teardrop", "magenta"), ("square", "orange"),
    ("capsule", "violet"), ("sparkle", "red"), ("blob", "teal"), ("blob", "sky"), ("blob", "amber"),
]

struct OnboardingView: View {
    @EnvironmentObject private var store: AppStore
    @State private var step = 0
    @State private var myName = ""
    @State private var assistantName = ""
    @State private var look = 0
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                if step == 0 { you.transition(.opacity.combined(with: .move(edge: .leading))) }
                else { assistant.transition(.opacity.combined(with: .move(edge: .trailing))) }
            }
            .padding(.horizontal, 24).padding(.vertical, 40)
            .animation(.spring(response: 0.4, dampingFraction: 0.86), value: step)
        }
        .background(Theme.canvas)
        .scrollDismissesKeyboard(.interactively)
    }

    private var you: some View {
        VStack(spacing: 0) {
            RoundedRectangle(cornerRadius: 22, style: .continuous).fill(Theme.accent).frame(width: 64, height: 64)
                .overlay(Text("3").font(.system(size: 28, weight: .semibold)).foregroundStyle(Theme.accentInk))
                .padding(.top, 60).padding(.bottom, 28)
            Text("先认识一下").font(.system(size: 30, weight: .semibold)).tracking(-0.4).foregroundStyle(Theme.ink)
            Text("3pace 只在你的电脑上跑，东西都留在本地。").font(.system(size: 15)).foregroundStyle(Theme.ink3)
                .multilineTextAlignment(.center).padding(.top, 10).padding(.bottom, 36)
            field("你叫什么", text: $myName, placeholder: "比如 Alex")
            primary("下一步", enabled: !myName.trimmingCharacters(in: .whitespaces).isEmpty) { step = 1 }
                .padding(.top, 24)
        }
    }

    private var assistant: some View {
        VStack(spacing: 0) {
            HStack {
                Button { step = 0 } label: { Label("返回", systemImage: "chevron.left").font(.system(size: 15)).foregroundStyle(Theme.ink3) }
                Spacer()
            }
            BotFace(seed: "onboarding-\(look)", shape: presetLooks[look].0, color: presetLooks[look].1, size: 96)
                .padding(.vertical, 20)
            Text("你的助理").font(.system(size: 30, weight: .semibold)).tracking(-0.4).foregroundStyle(Theme.ink)
            Text("只为 \(myName.trimmingCharacters(in: .whitespaces)) 一个人做事。要你拍板的事都会先交到这里。")
                .font(.system(size: 15)).foregroundStyle(Theme.ink3).multilineTextAlignment(.center)
                .padding(.top, 10).padding(.bottom, 28)
            field("叫什么名字", text: $assistantName, placeholder: "比如 Celine")
            VStack(alignment: .leading, spacing: 10) {
                Text("挑一个样子").font(.system(size: 13.5)).foregroundStyle(Theme.ink3)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 6), spacing: 6) {
                    ForEach(presetLooks.indices, id: \.self) { i in
                        Button { look = i } label: {
                            BotFace(seed: "look-\(i)", shape: presetLooks[i].0, color: presetLooks[i].1, size: 32)
                                .frame(maxWidth: .infinity).aspectRatio(1, contentMode: .fit)
                                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(look == i ? Theme.raised : .clear))
                                .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(look == i ? Theme.ink : .clear, lineWidth: 1.5))
                        }
                        .buttonStyle(PressStyle())
                        .accessibilityLabel("\(presetLooks[i].0) \(presetLooks[i].1)")
                    }
                }
            }
            .padding(.top, 24)
            if let error { Text(error).font(.system(size: 13.5)).foregroundStyle(Theme.danger).padding(.top, 14) }
            primary(busy ? "正在准备…" : "开始", enabled: !assistantName.trimmingCharacters(in: .whitespaces).isEmpty && !busy) {
                busy = true
                Task {
                    error = await store.onboard(myName: myName.trimmingCharacters(in: .whitespaces),
                                                assistantName: assistantName.trimmingCharacters(in: .whitespaces),
                                                shape: presetLooks[look].0, color: presetLooks[look].1)
                    busy = false
                }
            }
            .padding(.top, 28)
        }
    }

    private func field(_ label: String, text: Binding<String>, placeholder: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(label).font(.system(size: 13.5)).foregroundStyle(Theme.ink3)
            TextField(placeholder, text: text)
                .font(.system(size: 17))
                .padding(.horizontal, 16).frame(height: 52)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(Theme.field))
        }
    }

    private func primary(_ title: String, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.accentInk)
                .frame(maxWidth: .infinity).frame(height: 52)
                .background(Capsule().fill(Theme.accent))
                .opacity(enabled ? 1 : 0.35)
        }
        .buttonStyle(PressStyle())
        .disabled(!enabled)
    }
}
