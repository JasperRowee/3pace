import SwiftUI
import UIKit

/// Pure crisp monochrome 3pace palette (#FFFFFF / #0B0D0E) matching @3pace/mobile.
enum Theme {
    static let canvas = dynamic(light: 0xFFFFFF, dark: 0x0B0D0E)
    static let panel = dynamic(light: 0xFFFFFF, dark: 0x121518)
    static let raised = dynamic(light: 0xECEEF1, dark: 0x22262D)
    static let card = dynamic(light: 0xFAFAFA, dark: 0x14171C)
    static let field = dynamic(light: 0xF3F4F6, dark: 0x1A1D22)
    static let bubbleUser = dynamic(light: 0xF2F3F5, dark: 0x1D2127)
    static let ink = dynamic(light: 0x111315, dark: 0xF5F6F8)
    static let ink2 = dynamic(light: 0x4A4F57, dark: 0xC0C5CE)
    static let ink3 = dynamic(light: 0x8A8F98, dark: 0x8A8F98)
    static let muted = dynamic(light: 0xA6ACB5, dark: 0x5D636D)
    static let hairline = dynamicAlpha(light: (0x000000, 0.07), dark: (0xFFFFFF, 0.08))
    static let accent = dynamic(light: 0x0B0D0E, dark: 0xFFFFFF)
    static let accentInk = dynamic(light: 0xFFFFFF, dark: 0x0B0D0E)
    static let danger = dynamic(light: 0x111315, dark: 0xF5F6F8)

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

/// Tactile press settle animation matching @3pace/mobile.
struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.spring(response: 0.24, dampingFraction: 0.72), value: configuration.isPressed)
    }
}
