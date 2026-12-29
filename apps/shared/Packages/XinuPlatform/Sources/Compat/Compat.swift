import ImageIO
import SwiftUI
import Synchronization
import UniformTypeIdentifiers

#if canImport(UIKit)
  import UIKit
#else
  import AppKit
#endif

/// What differs between iPhone and Mac and is too small for a seam.
public enum Compat {
  /// iOS can reclaim storage for an important download. On Mac use the space free on the destination volume.
  public static func availableForDownload(at place: URL) -> Int64? {
    #if os(macOS)
      let key = URLResourceKey.volumeAvailableCapacityKey
      return (try? place.resourceValues(forKeys: [key]))?.volumeAvailableCapacity.map(Int64.init)
    #else
      let key = URLResourceKey.volumeAvailableCapacityForImportantUsageKey
      return (try? place.resourceValues(forKeys: [key]))?.volumeAvailableCapacityForImportantUsage
    #endif
  }

  /// A picture from bytes this device already has, decoded and made smaller beside the main actor, so that a large
  /// photo does not hold up the scrolling. Nil when they are no picture.
  @concurrent nonisolated public static func picture(_ data: Data, longest: Int) async -> Image? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: longest,
    ]
    return CGImageSourceCreateWithData(data as CFData, nil)
      .flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }
      .map { Image(decorative: $0, scale: 1) }
  }

  /// Told when another app comes to the front, on the Mac. The phone tells it by its session, with more than this.
  public static let leftFront: Notification.Name? = {
    #if canImport(UIKit)
      nil
    #else
      NSApplication.didResignActiveNotification
    #endif
  }()

  public static func symbolExists(_ name: String) -> Bool {
    #if canImport(UIKit)
      UIImage(systemName: name) != nil
    #else
      NSImage(systemSymbolName: name, accessibilityDescription: nil) != nil
    #endif
  }

  public static func copy(_ text: String) {
    #if canImport(UIKit)
      UIPasteboard.general.string = text
    #else
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    #endif
  }

  /// The same for a key. Other devices do not get it, the phone forgets it after two minutes, and programs that keep
  /// what was copied leave it out.
  public static func copySecret(_ text: String) {
    #if canImport(UIKit)
      UIPasteboard.general.setItems(
        [[UTType.utf8PlainText.identifier: text]],
        options: [.localOnly: true, .expirationDate: Date(timeIntervalSinceNow: 120)])
    #else
      let board = NSPasteboard.general
      board.prepareForNewContents(with: .currentHostOnly)
      board.setString(text, forType: .string)
      board.setString("", forType: NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType"))
    #endif
  }

  /// Runs `work` each time that the app comes back from behind another one, until its task is cancelled. A Mac lets an
  /// app go on behind the others, so nothing has to be done there.
  @MainActor public static func eachReturn(_ work: () async -> Void) async {
    #if canImport(UIKit)
      let returns = NotificationCenter.default.notifications(
        named: UIApplication.willEnterForegroundNotification
      ).map { _ in }
      for await _ in returns { await work() }
    #endif
  }

  /// "This phone" and "This Mac": each app names itself.
  public static let deviceWord: String = {
    #if canImport(UIKit)
      "phone"
    #else
      "Mac"
    #endif
  }()

  @MainActor public static var deviceName: String {
    #if canImport(UIKit)
      UIDevice.current.name
    #else
      Host.current().localizedName ?? "Mac"
    #endif
  }

  /// Which of the two apps this is, for the few sizes that differ between them.
  public static let isPhone: Bool = {
    #if canImport(UIKit)
      true
    #else
      false
    #endif
  }()

  /// Whether the owner asked the system for less movement, for what is no view and has no environment.
  @MainActor public static var reducesMotion: Bool {
    #if canImport(UIKit)
      UIAccessibility.isReduceMotionEnabled
    #else
      NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    #endif
  }

  /// A font of a text style at a size of its own, which still grows with the text size of the system.
  public static func letters(_ style: Font.TextStyle, phone: CGFloat, mac: CGFloat) -> Font {
    let wanted = isPhone ? phone : grown(mac)
    let usual = usualSize(style)
    let font = Font.system(style)
    return wanted == usual ? font : font.scaled(by: wanted / usual)
  }

  private static func usualSize(_ style: Font.TextStyle) -> CGFloat {
    switch style {
    case .largeTitle: isPhone ? 34 : 26
    case .title: isPhone ? 28 : 22
    case .title2: isPhone ? 22 : 17
    case .title3: isPhone ? 20 : 15
    case .headline, .body: isPhone ? 17 : 13
    case .callout: isPhone ? 16 : 12
    case .subheadline: isPhone ? 15 : 11
    case .footnote: isPhone ? 13 : 10
    case .caption: isPhone ? 12 : 10
    case .caption2: isPhone ? 11 : 10
    default: isPhone ? 17 : 13
    }
  }

  #if DEBUG
    /// More contrast for a demo and for tests of the Mac. Only the system can make an appearance that has it, and then
    /// for the whole Mac.
    public static let showsMoreContrast = Mutex(false)
  #endif

  private static var isStrongAnyway: Bool {
    #if DEBUG
      showsMoreContrast.withLock { $0 }
    #else
      false
    #endif
  }

  /// A colour with one value for light and one for dark, each `0xRRGGBB`, and with how much of it is seen in each.
  /// `contrast` holds the two parts for the owner who asked the system for more contrast.
  public static func colour(
    light: UInt32, dark: UInt32, opacity: (light: Double, dark: Double) = (1, 1),
    contrast: (light: Double, dark: Double)? = nil
  ) -> Color {
    let strong = contrast ?? opacity
    #if canImport(UIKit)
      return Color(
        uiColor: UIColor { traits in
          let part = traits.accessibilityContrast == .high ? strong : opacity
          return traits.userInterfaceStyle == .dark ? rgb(dark, part.dark) : rgb(light, part.light)
        })
    #else
      return Color(
        nsColor: NSColor(name: nil) { appearance in
          let match = appearance.bestMatch(from: [
            .aqua, .darkAqua, .accessibilityHighContrastAqua, .accessibilityHighContrastDarkAqua,
          ])
          let part = isStrongAnyway ? strong : opacity
          return switch match {
          case .darkAqua: rgb(dark, part.dark)
          case .accessibilityHighContrastAqua: rgb(light, strong.light)
          case .accessibilityHighContrastDarkAqua: rgb(dark, strong.dark)
          default: rgb(light, part.light)
          }
        })
    #endif
  }

  #if canImport(UIKit)
    private static func rgb(_ value: UInt32, _ opacity: Double) -> UIColor {
      UIColor(
        red: part(value, 16), green: part(value, 8), blue: part(value, 0), alpha: opacity)
    }
  #else
    private static func rgb(_ value: UInt32, _ opacity: Double) -> NSColor {
      NSColor(
        srgbRed: part(value, 16), green: part(value, 8), blue: part(value, 0), alpha: opacity)
    }
  #endif

  private static func part(_ value: UInt32, _ shift: UInt32) -> CGFloat {
    CGFloat((value >> shift) & 0xFF) / 255
  }
}

#if os(macOS)
  extension EnvironmentValues {
    /// The native composer and the SwiftUI controls leave the same part of the window.
    @Entry var entryEscape: (@MainActor () -> Void)?
  }
#endif

extension View {
  /// Titles in the bar on the iPhone; a Mac window has its own.
  @ViewBuilder public func inlineTitle() -> some View {
    #if os(iOS)
      navigationBarTitleDisplayMode(.inline)
    #else
      self
    #endif
  }

  /// Addresses, codes and names must not be corrected.
  @ViewBuilder public func plainEntry() -> some View {
    #if os(iOS)
      autocorrectionDisabled().textInputAutocapitalization(.never)
    #else
      autocorrectionDisabled()
    #endif
  }

  /// The corners of the system's focus ring, which only a Mac draws.
  @ViewBuilder public func focusShape(_ shape: some Shape) -> some View {
    #if os(iOS)
      self
    #else
      contentShape(.focusEffect, shape)
    #endif
  }

  /// The Escape key of a Mac.
  @ViewBuilder public func onEscape(_ act: @escaping @MainActor () -> Void) -> some View {
    #if os(iOS)
      self
    #else
      onExitCommand { act() }.environment(\.entryEscape, act)
    #endif
  }

  /// Escape is for this first as long as it has something to end, also while a field has the keyboard. Otherwise it goes on
  /// to whoever is around it.
  @ViewBuilder public func onEscape(
    while isWanted: Bool, _ act: @escaping @MainActor () -> Void
  ) -> some View {
    #if os(iOS)
      self
    #else
      onExitCommand(perform: isWanted ? { act() } : nil)
        .transformEnvironment(\.entryEscape) { if isWanted { $0 = act } }
    #endif
  }

  /// Moves the window of a Mac, as its title bar would.
  @ViewBuilder public func dragsWindow() -> some View {
    #if os(iOS)
      self
    #else
      gesture(WindowDragGesture())
    #endif
  }

  /// A key or a password that goes to the Mac. The system neither offers to keep it nor fills one in, and no picture
  /// of the screen has it.
  @ViewBuilder public func secretEntry() -> some View {
    #if os(iOS)
      plainEntry().textContentType(.oneTimeCode).keyboardType(.asciiCapable).privacySensitive()
    #else
      plainEntry().privacySensitive()
    #endif
  }

  /// The PIN of the owner: digits and nothing else. The system neither keeps it nor fills one in.
  @ViewBuilder public func pinEntry() -> some View {
    #if os(iOS)
      plainEntry().textContentType(.oneTimeCode).keyboardType(.numberPad).privacySensitive()
    #else
      plainEntry().privacySensitive()
    #endif
  }

  /// One field of a login for a site. The system may fill it from the passwords of the owner, and learns nothing of what
  /// is typed. No recording of the screen has it: a password and a code are dots, and for a name there is `LoginNameField`.
  @ViewBuilder public func loginEntry(_ kind: LoginEntry) -> some View {
    #if os(iOS)
      switch kind {
      case .username:
        plainEntry().textContentType(.username).keyboardType(.emailAddress).privacySensitive()
      case .password: plainEntry().textContentType(.password).privacySensitive()
      case .code:
        plainEntry().textContentType(.oneTimeCode).keyboardType(.asciiCapable).privacySensitive()
      }
    #else
      switch kind {
      case .username: plainEntry().textContentType(.username).privacySensitive()
      case .password: plainEntry().textContentType(.password).privacySensitive()
      case .code: plainEntry().textContentType(.oneTimeCode).privacySensitive()
      }
    #endif
  }

  /// Keeps the window that shows this out of screen captures and recordings, for as long as it is there. The iPhone has no
  /// such thing for a page.
  @ViewBuilder public func leftOutOfCaptures() -> some View {
    #if os(iOS)
      self
    #else
      background(PrivateWindow())
    #endif
  }

  /// An amount of money.
  @ViewBuilder public func amountEntry() -> some View {
    #if os(iOS)
      keyboardType(.decimalPad)
    #else
      self
    #endif
  }

  /// The keys for digits, where the keys are on the screen.
  @ViewBuilder public func numberEntry() -> some View {
    #if os(iOS)
      keyboardType(.numbersAndPunctuation)
    #else
      self
    #endif
  }

  /// Over everything on the iPhone; a sheet of its own on the Mac, which fits into the smallest window.
  @ViewBuilder public func cover<Item: Identifiable, Content: View>(
    item: Binding<Item?>, @ViewBuilder content: @escaping (Item) -> Content
  ) -> some View {
    #if os(iOS)
      fullScreenCover(item: item, content: content)
    #else
      sheet(item: item) { content($0).frame(width: 520, height: 540) }
    #endif
  }
}

extension View {
  /// A page that draws its own header. The swipe from the edge still leads back.
  @ViewBuilder public func withoutBars() -> some View {
    #if os(iOS)
      toolbar(.hidden, for: .navigationBar).background { SwipeBack().accessibilityHidden(true) }
    #else
      self
    #endif
  }
}

/// What a site asks for of a login.
public enum LoginEntry: Sendable { case username, password, code }
