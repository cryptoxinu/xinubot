import CoreGraphics

// Gives a machine without a real screen the sharpest mode that has room for the window of the app. Only for pictures on a
// runner: it changes the screen until the end of the session.
let screen = CGMainDisplayID()
let options = [kCGDisplayShowDuplicateLowResolutionModes: true] as CFDictionary
let modes = (CGDisplayCopyAllDisplayModes(screen, options) as? [CGDisplayMode] ?? [])
  .filter { $0.isUsableForDesktopGUI() && $0.width >= 1280 && $0.height >= 900 }
let best = modes.max {
  ($0.pixelWidth / $0.width, $0.pixelWidth) < ($1.pixelWidth / $1.width, $1.pixelWidth)
}
if let best {
  var change: CGDisplayConfigRef?
  CGBeginDisplayConfiguration(&change)
  CGConfigureDisplayWithDisplayMode(change, screen, best, nil)
  let answer = CGCompleteDisplayConfiguration(change, .forSession)
  print("\(best.width) by \(best.height), \(best.pixelWidth) pixels wide: \(answer == .success)")
} else {
  print("no mode of this screen has room for the window")
}
