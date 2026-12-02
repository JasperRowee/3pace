import SwiftUI
import UIKit

/// Refined monochrome 3pace iOS design system (#FFFFFF / #0B0D0E) with semantic status accents.
enum Theme {
    static let canvas = dynamic(light: 0xFFFFFF, dark: 0x0B0D0E)
    static let surface = dynamic(light: 0xF7F8FA, dark: 0x13161B)
    static let panel = dynamic(light: 0xFFFFFF, dark: 0x121518)
    static let raised = dynamic(light: 0xECEEF1, dark: 0x22262D)
    static let card = dynamic(light: 0xF9FAFB, dark: 0x15181E)
    static let field = dynamic(light: 0xF2F4F7, dark: 0x1B1F26)
    static let bubbleUser = dynamic(light: 0x111315, dark: 0xF5F6F8)
    static let bubbleUserInk = dynamic(light: 0xFFFFFF, dark: 0x0B0D0E)
    static let bubbleBot = dynamic(light: 0xF7F8FA, dark: 0x161920)

    static let ink = dynamic(light: 0x111315, dark: 0xF5F6F8)
    static let ink2 = dynamic(light: 0x4A4F57, dark: 0xC0C5CE)
    static let ink3 = dynamic(light: 0x8A8F98, dark: 0x8A8F98)
    static let muted = dynamic(light: 0xA6ACB5, dark: 0x5D636D)

    static let hairline = dynamicAlpha(light: (0x000000, 0.07), dark: (0xFFFFFF, 0.08))
    static let border = dynamicAlpha(light: (0x000000, 0.11), dark: (0xFFFFFF, 0.13))

    static let accent = dynamic(light: 0x0B0D0E, dark: 0xFFFFFF)
    static let accentInk = dynamic(light: 0xFFFFFF, dark: 0x0B0D0E)

    // Semantic accents
    static let online = dynamic(light: 0x16A34A, dark: 0x22C55E)
    static let warning = dynamic(light: 0xD97706, dark: 0xF59E0B)
    static let danger = dynamic(light: 0xDC2626, dark: 0xEF4444)
    static let info = dynamic(light: 0x2563EB, dark: 0x60A5FA)

    static var uiCanvas: UIColor {
        UIColor { $0.userInterfaceStyle == .dark ? rgb(0x0B0D0E) : rgb(0xFFFFFF) }
    }

    private static func rgb(_ hex: Int, _ alpha: CGFloat = 1) -> UIColor {
        UIColor(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }

    private static func dynamic(light: Int, dark: Int) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) })
    }

    private static func dynamicAlpha(light: (Int, CGFloat), dark: (Int, CGFloat)) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? rgb(dark.0, dark.1) : rgb(light.0, light.1) })
    }
}

/// Tactile press settle animation matching native iOS spring feel.
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.965 : 1)
            .opacity(configuration.isPressed ? 0.92 : 1)
            .animation(.spring(response: 0.22, dampingFraction: 0.76), value: configuration.isPressed)
    }
}

/// Relative timestamp formatter matching desktop/WeChat style (`01:12`, `昨天`, `12/1`).
enum TimeFormat {
    static func short(_ ms: Double) -> String {
        guard ms > 0 else { return "" }
        let date = Date(timeIntervalSince1970: ms / 1000)
        let cal = Calendar.current
        let fmt = DateFormatter()
        if cal.isDateInToday(date) {
            fmt.dateFormat = "HH:mm"
            return fmt.string(from: date)
        } else if cal.isDateInYesterday(date) {
            return "昨天"
        } else if cal.component(.year, from: date) == cal.component(.year, from: Date()) {
            fmt.dateFormat = "M/d"
            return fmt.string(from: date)
        } else {
            fmt.dateFormat = "yy/M/d"
            return fmt.string(from: date)
        }
    }

    static func messageTime(_ ms: Double) -> String {
        guard ms > 0 else { return "" }
        let date = Date(timeIntervalSince1970: ms / 1000)
        let fmt = DateFormatter()
        fmt.dateFormat = "HH:mm"
        return fmt.string(from: date)
    }
}
