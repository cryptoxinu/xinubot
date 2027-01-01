import Look
import SwiftUI
import UIKit

/// A host can become active before protected files are available, or the other way round.
/// Hide the hosted view synchronously, before the system can take a picture of it.
@MainActor public final class SharePrivacy: NSObject {
  private let page: UIView
  private let curtain: UIView
  private let canOpen: () -> Bool
  private var active = true
  private var locked = false
  public private(set) var canSave = false

  public init(
    context: NSExtensionContext, page: UIView, curtain: UIView,
    center: NotificationCenter = .default, canOpen: @escaping () -> Bool
  ) {
    self.page = page
    self.curtain = curtain
    self.canOpen = canOpen
    super.init()
    let host: [Notification.Name] = [
      .NSExtensionHostWillResignActive, .NSExtensionHostDidEnterBackground,
      .NSExtensionHostDidBecomeActive,
    ]
    for name in host {
      center.addObserver(self, selector: #selector(changed), name: name, object: context)
    }
    for name in [
      UIApplication.protectedDataWillBecomeUnavailableNotification,
      UIApplication.protectedDataDidBecomeAvailableNotification,
    ] {
      center.addObserver(self, selector: #selector(changed), name: name, object: nil)
    }
    update()
  }

  @objc private func changed(_ note: Notification) {
    switch note.name {
    case .NSExtensionHostWillResignActive, .NSExtensionHostDidEnterBackground: active = false
    case .NSExtensionHostDidBecomeActive: active = true
    case UIApplication.protectedDataWillBecomeUnavailableNotification: locked = true
    case UIApplication.protectedDataDidBecomeAvailableNotification: locked = false
    default: return
    }
    update()
  }

  private func update() {
    canSave = active && !locked && canOpen()
    if !canSave { page.endEditing(true) }
    page.isUserInteractionEnabled = canSave
    page.accessibilityElementsHidden = !canSave
    page.isHidden = !canSave
    curtain.isHidden = canSave
  }
}

/// The only line shown in place of any step, even a failure.
public struct ShareCurtain: View {
  public init() {}

  public var body: some View {
    Text("Unlock your iPhone to continue.")
      .font(Letters.lead).foregroundStyle(Tint.ink).multilineTextAlignment(.center)
      .padding(.horizontal, Space.xxl)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(Tint.canvas.ignoresSafeArea())
      .unredacted()
  }
}

/// How far the share sheet is.
public enum ShareStep: Equatable, Sendable {
  case reading
  case ready
  /// It goes into the vault. Which part of it is still asked.
  case place
  case saved
  /// Kept for the vault, and for nobody else.
  case locked
  /// Nothing can be taken now, for this reason.
  case failed(String)
}

/// What the owner taps on the way into the vault. `keep`: the space that it goes to.
public enum ShareToVault: Equatable, Sendable {
  case ask
  case back
  case keep(String)
}

/// The page in the share menu. It looks like the end of a talk: what goes along, and a field for a few words about it.
/// Which bot gets it is asked in the app, behind its lock.
public struct SharePage: View {
  private let step: ShareStep
  private let items: [SharedItem]
  /// Why something could not be taken along.
  private let left: [String]
  @Binding private var comment: String
  private let save: () -> Void
  /// Nil: nothing can go into the vault from here.
  private let vault: ((ShareToVault) -> Void)?
  private let close: () -> Void
  @FocusState private var isWriting: Bool
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(\.redactionReasons) private var redaction
  /// So long the last line stands there before the sheet closes by itself.
  private static let farewell: Duration = .seconds(2)

  /// `close` also gives up what was not saved.
  public init(
    step: ShareStep, items: [SharedItem], left: [String], comment: Binding<String>,
    save: @escaping () -> Void, vault: ((ShareToVault) -> Void)? = nil,
    close: @escaping () -> Void
  ) {
    self.step = step
    self.items = items
    self.left = left
    _comment = comment
    self.save = save
    self.vault = vault
    self.close = close
  }

  public var body: some View {
    if redaction.isEmpty {
      page.privacySensitive()
    } else {
      ShareCurtain()
    }
  }

  private var page: some View {
    Group {
      switch step {
      case .reading:
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
          .accessibilityLabel("Reading what you share")
      case .ready: ready
      case .place: place
      case .saved: closing("checkmark.circle.fill", Self.saved)
      case .locked: closing("lock.circle.fill", Self.locked)
      case .failed(let why): end("exclamationmark.circle", why)
      }
    }
    .safeAreaInset(edge: .top, spacing: 0) {
      HStack {
        RoundButton(
          step == .ready || step == .place ? "Cancel" : "Close", "xmark", id: "share.close",
          action: close)
        Spacer(minLength: 0)
      }
      .padding(.horizontal, Space.l).padding(.vertical, Space.m)
    }
    .background(Tint.canvas.ignoresSafeArea())
    .tint(Tint.ink)
    .onChange(of: Self.said(step, left: left), initial: true) { old, new in
      // At the start both are the same, and nothing of it was said yet.
      Self.announce(old == new ? new : Self.news(from: old, to: new))
    }
  }

  private static let saved = "Saved. Open the app to send it."
  private static let locked = "Locked. It goes into your vault as soon as you open the app."

  /// What the page says now beside what goes along. Whoever does not see the page has to hear it.
  static func said(_ step: ShareStep, left: [String]) -> [String] {
    switch step {
    case .reading, .place: []
    case .ready: left
    case .saved: [saved]
    case .locked: [locked]
    case .failed(let why): [why]
    }
  }

  static func news(from old: [String], to new: [String]) -> [String] {
    new.filter { !old.contains($0) }
  }

  private static func announce(_ words: [String]) {
    guard !words.isEmpty else { return }
    var all = AttributedString(words.joined(separator: " "))
    // Else the first thing on the page, which is read when it appears, would cut it off.
    all.accessibilitySpeechAnnouncementPriority = .high
    AccessibilityNotification.Announcement(all).post()
  }

  private func closing(_ symbol: String, _ words: String) -> some View {
    end(symbol, words)
      .task {
        try? await Task.sleep(for: Self.farewell)
        close()
      }
  }

  private func end(_ symbol: String, _ words: String) -> some View {
    VStack(spacing: Space.l) {
      Image(systemName: symbol).font(Letters.sheetSymbol).accessibilityHidden(true)
      Text(words).font(Letters.lead).multilineTextAlignment(.center)
        .accessibilityIdentifier("share.said")
    }
    .foregroundStyle(Tint.ink).padding(.horizontal, Space.xxl)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }

  private var ready: some View {
    ScrollView {
      VStack(alignment: .trailing, spacing: Space.s) {
        SharedThings(items)
        ForEach(Array(left.enumerated()), id: \.offset) { _, why in
          Text(why).font(Letters.small).foregroundStyle(Tint.text2)
        }
      }
      .padding(.horizontal, Space.chatSide).padding(.bottom, Space.m)
    }
    .defaultScrollAnchor(.bottom)
    .scrollBounceBehavior(.basedOnSize)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: Space.s) {
        Text("It waits in Xinu Bot until you send it.").font(Letters.small)
          .foregroundStyle(Tint.text2).multilineTextAlignment(.center)
        if let vault {
          Pill("Put into the vault", .pale, size: .large, id: "share.vault") { vault(.ask) }
        }
        field
      }
      .padding(.horizontal, Space.l).padding(.bottom, Space.s)
      .background(Tint.canvas)
    }
    .onAppear { isWriting = true }
  }

  /// Neither a bot nor an AI model gets it, so nothing else is asked here.
  private var place: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: Space.m) {
        Text("Where in your vault?").font(Letters.question).foregroundStyle(Tint.ink)
          .accessibilityAddTraits(.isHeader)
        Text("Your Mac sorts and locks it. No AI model sees it.").font(Letters.small)
          .foregroundStyle(Tint.text2)
      }
      .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, Space.page)
    }
    .scrollBounceBehavior(.basedOnSize)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: Space.s) {
        ForEach(SharesToVault.spaces, id: \.slug) { space in
          Pill(LocalizedStringKey(space.name), size: .large, id: "share.vault.\(space.slug)") {
            vault?(.keep(space.slug))
          }
        }
        Pill("Back", .pale, size: .large, id: "share.back") { vault?(.back) }
      }
      .padding(.horizontal, Space.l).padding(.bottom, Space.s).background(Tint.canvas)
    }
  }

  private var field: some View {
    HStack(alignment: .bottom, spacing: Space.xs) {
      TextField(
        textSize.isAccessibilitySize ? "Add a note" : "Say something about it", text: $comment,
        axis: .vertical
      )
      .font(Letters.entry).lineLimit(1...Size.fieldLines).focused($isWriting)
      .padding(.vertical, Space.ten)
      .frame(minHeight: textSize.isAccessibilitySize ? Size.fieldLargest : Size.field)
      .accessibilityIdentifier("share.comment")
      Button(action: save) {
        ComposerButton(.send).accessibilityLabel("Keep for Xinu Bot")
      }
      .buttonStyle(.plain).accessibilityIdentifier("share.save")
      .padding(.bottom, rim)
    }
    .padding(.leading, Corner.menu).padding(.trailing, rim)
    .floating(.field)
  }

  /// Between the round button and the edge of the field, as in the composer of the app.
  private var rim: CGFloat {
    textSize.isAccessibilitySize
      ? (Size.fieldLargest - Size.fieldButtonLargest) / 2 : (Size.field - Size.fieldButton) / 2
  }
}
