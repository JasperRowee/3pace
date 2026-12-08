import CoreGraphics
import Foundation
import ApplicationServices

// Usage:
//   3pace-input-helper click <x> <y> <left|right|double>
//   3pace-input-helper scroll <dx> <dy> [x y]
//   3pace-input-helper key <virtualKeyCode> <modifierFlagsRaw>

func usage() -> Never {
    fputs("Usage: 3pace-input-helper <click x y button | scroll dx dy [x y] | key keycode flags>\n", stderr)
    exit(2)
}

let args = CommandLine.arguments
guard args.count >= 2 else { usage() }

if !AXIsProcessTrusted() {
    fputs("ACCESSIBILITY_DENIED\n", stderr)
    exit(13)
}

let cmd = args[1]

func postMouse(_ type: CGEventType, at pt: CGPoint, button: CGMouseButton, clickState: Int64 = 1) {
    guard let ev = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: pt, mouseButton: button) else {
        return
    }
    if clickState > 1 {
        ev.setIntegerValueField(.mouseEventClickState, value: clickState)
    }
    ev.post(tap: .cghidEventTap)
}

switch cmd {
case "click":
    guard args.count >= 5,
          let x = Double(args[2]),
          let y = Double(args[3]) else { usage() }
    let btn = args[4]
    let pt = CGPoint(x: x, y: y)

    CGWarpMouseCursorPosition(pt)
    postMouse(.mouseMoved, at: pt, button: .left)
    usleep(22_000)

    if btn == "right" {
        postMouse(.rightMouseDown, at: pt, button: .right)
        usleep(30_000)
        postMouse(.rightMouseUp, at: pt, button: .right)
    } else if btn == "double" {
        postMouse(.leftMouseDown, at: pt, button: .left, clickState: 1)
        usleep(25_000)
        postMouse(.leftMouseUp, at: pt, button: .left, clickState: 1)
        usleep(45_000)
        postMouse(.leftMouseDown, at: pt, button: .left, clickState: 2)
        usleep(25_000)
        postMouse(.leftMouseUp, at: pt, button: .left, clickState: 2)
    } else {
        postMouse(.leftMouseDown, at: pt, button: .left, clickState: 1)
        usleep(30_000)
        postMouse(.leftMouseUp, at: pt, button: .left, clickState: 1)
    }

case "scroll":
    guard args.count >= 4,
          let dx = Int32(args[2]),
          let dy = Int32(args[3]) else { usage() }
    if args.count >= 6,
       let x = Double(args[4]),
       let y = Double(args[5]) {
        let pt = CGPoint(x: x, y: y)
        CGWarpMouseCursorPosition(pt)
        postMouse(.mouseMoved, at: pt, button: .left)
        usleep(12_000)
    }
    func pxToLines(_ px: Int32) -> Int32 {
        if px == 0 { return 0 }
        let scaled = Int32(round(Double(px) / 14.0))
        if px > 0 { return max(1, min(18, scaled)) }
        return min(-1, max(-18, scaled))
    }
    let lineY = pxToLines(dy)
    let lineX = pxToLines(dx)
    if let ev = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: lineY, wheel2: lineX, wheel3: 0) {
        ev.setIntegerValueField(.scrollWheelEventIsContinuous, value: 0)
        ev.post(tap: .cghidEventTap)
    }

case "key":
    guard args.count >= 4,
          let keyCode = UInt16(args[2]),
          let flagsRaw = UInt64(args[3]) else { usage() }
    let flags = CGEventFlags(rawValue: flagsRaw)
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(keyCode), keyDown: true),
       let up = CGEvent(keyboardEventSource: nil, virtualKey: CGKeyCode(keyCode), keyDown: false) {
        if flagsRaw != 0 {
            down.flags = flags
            up.flags = flags
        }
        down.post(tap: .cghidEventTap)
        usleep(20_000)
        up.post(tap: .cghidEventTap)
    }

default:
    usage()
}
