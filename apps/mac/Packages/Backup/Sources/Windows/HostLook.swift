import CoreImage.CIFilterBuiltins
import SwiftUI

/// The look of `docs/design/DESIGN.md` for the windows of this package: ink on canvas, one black pill, grey words for the
/// rest. The package `Look` of the chat apps takes its place once it is there.
enum Ink {
  static let canvas = Color(light: 0xFFFFFF, dark: 0x101010)
  static let ink = Color(light: 0x1C1C1C, dark: 0xF5F5F5)
  static let onInk = Color(light: 0xFFFFFF, dark: 0x1C1C1C)
  static let danger = Color(light: 0xC8242F, dark: 0xFF6B6B)
  static let text2 = Color(quiet)
  static let quiet = Tone(light: 0x1C1C1C, dark: 0xF5F5F5, alpha: (0.66, 0.64), strong: 0.78)
  static let fill = Color(light: 0x1C1C1C, dark: 0xF5F5F5, alpha: (0.08, 0.12))
  static let fillSoft = Color(light: 0x1C1C1C, dark: 0xF5F5F5, alpha: (0.045, 0.07))
}

struct Tone: Sendable {
  static var appearances: [NSAppearance.Name] {
    [.aqua, .darkAqua, .accessibilityHighContrastAqua, .accessibilityHighContrastDarkAqua]
  }
  let light: UInt32
  let dark: UInt32
  var alpha: (light: CGFloat, dark: CGFloat) = (1, 1)
  /// In place of `alpha` with Increase Contrast.
  var strong: CGFloat?

  /// `name`: one of `appearances`.
  func colour(in name: NSAppearance.Name?) -> NSColor {
    let isDark = name == .darkAqua || name == .accessibilityHighContrastDarkAqua
    let isStrong =
      name == .accessibilityHighContrastAqua || name == .accessibilityHighContrastDarkAqua
    let hex = isDark ? dark : light
    let part = { (shift: UInt32) in CGFloat(hex >> shift & 255) / 255 }
    let usual = isDark ? alpha.dark : alpha.light
    return NSColor(
      srgbRed: part(16), green: part(8), blue: part(0),
      alpha: isStrong ? strong ?? usual : usual)
  }
}

extension Color {
  fileprivate init(light: UInt32, dark: UInt32, alpha: (light: CGFloat, dark: CGFloat) = (1, 1)) {
    self.init(Tone(light: light, dark: dark, alpha: alpha))
  }
  fileprivate init(_ tone: Tone) {
    self.init(
      nsColor: NSColor(name: nil) { tone.colour(in: $0.bestMatch(from: Tone.appearances)) })
  }
}

struct PillStyle: ButtonStyle {
  enum Kind { case main, pale }
  var kind = Kind.main
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.body.weight(.medium))
      .foregroundStyle(kind == .main ? Ink.onInk : Ink.ink)
      .padding(.horizontal, 20)
      .frame(minHeight: 44)
      .background(kind == .main ? Ink.ink : Ink.fill, in: .capsule)
      .opacity(!isEnabled ? 0.36 : configuration.isPressed ? 0.8 : 1)
      .contentShape(.capsule)
  }
}

/// A plain word that acts.
struct WordStyle: ButtonStyle {
  var colour = Ink.text2
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.subheadline.weight(.medium))
      .foregroundStyle(colour)
      .frame(minHeight: 44)
      .opacity(configuration.isPressed ? 0.6 : 1)
      .contentShape(.rect)
  }
}

/// A question or a state, a line under it, what belongs to it, and what to do. What is seldom needed stands below.
struct Page<Content: View, Actions: View, Rest: View>: View {
  let title: String
  var line: String?
  var fault: String?
  @ViewBuilder let content: Content
  @ViewBuilder let actions: Actions
  @ViewBuilder let rest: Rest

  var body: some View {
    VStack(alignment: .leading, spacing: 20) {
      VStack(alignment: .leading, spacing: 6) {
        Text(title).font(.title.weight(.semibold)).accessibilityAddTraits(.isHeader)
        if let line { Text(line).foregroundStyle(Ink.text2) }
      }
      content
      if let fault {
        Label(fault, systemImage: "exclamationmark.triangle").foregroundStyle(Ink.danger)
      }
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 20) { actions }
        HStack(spacing: 20) { rest }
      }
    }
    .font(.body)
    .foregroundStyle(Ink.ink)
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    // One page takes the place of another without a new window, so it says so.
    .onChange(of: title, initial: true) { Self.say(title) }
    .onChange(of: fault) { if let fault { Self.say(fault) } }
  }

  private static func say(_ text: String) { AccessibilityNotification.Announcement(text).post() }
}

extension Page where Rest == EmptyView {
  init(
    title: String, line: String? = nil, fault: String? = nil,
    @ViewBuilder content: () -> Content, @ViewBuilder actions: () -> Actions
  ) {
    self.init(
      title: title, line: line, fault: fault, content: content, actions: actions, rest: {})
  }
}

/// Asks to be left out of screen captures and recordings. macOS does not promise it any more, so the page before the key
/// asks its reader to end them.
struct UnseenWindow: NSViewRepresentable {
  final class Marker: NSView {
    override func viewWillMove(toWindow window: NSWindow?) {
      super.viewWillMove(toWindow: window)
      window?.sharingType = .none
    }
  }
  func makeNSView(context: Context) -> Marker { Marker() }
  func updateNSView(_ view: Marker, context: Context) {}
}

enum Code {
  static func picture(_ text: String) -> CGImage? {
    let filter = CIFilter.qrCodeGenerator()
    filter.message = Data(text.utf8)
    filter.correctionLevel = "M"
    return filter.outputImage.flatMap { CIContext().createCGImage($0, from: $0.extent) }
  }
}
