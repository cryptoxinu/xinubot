import Look
import SwiftUI
import XinuCompat

/// Help, "Keyboard Shortcuts": every key of the app, with the reason where one does nothing at the moment. It names no bot
/// and no talk, so it can stand open behind the lock.
public struct KeySheet: View {
  public nonisolated static let window = "keys"
  public nonisolated static var title: String { String(localized: "Keyboard Shortcuts") }

  private let desk: Desk
  private let options: MacOptions
  private let isOpen: Bool

  public init(desk: Desk, options: MacOptions, isOpen: Bool) {
    (self.desk, self.options, self.isOpen) = (desk, options, isOpen)
  }

  public var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: Space.l) {
        ForEach(MacCommand.Menu.allCases, id: \.self) { menu in
          group(Text(menu.title)) {
            ForEach(menu.commands) { command in
              if let key = command.key {
                row(Text(command.title), key.words, why: reason(against: command))
              }
            }
            if menu == .go {
              row(
                Text("A bot, in the order of the sidebar"),
                "\(MacCommand.bot(0).words) – \(MacCommand.bot(MacCommand.mostBots - 1).words)")
            }
          }
        }
        group(Text("From any app")) {
          row(Text("Quick question"), options.hotKey.words, why: options.hotKeyProblem)
        }
        group(Text("In a quick question")) {
          ForEach(QuickKey.allCases) { row(Text($0.title), $0.key.words) }
          row(Text("Send"), "↩")
          row(Text("New line"), "⇧↩")
          row(Text("Put it away. Your words stay."), "esc")
        }
      }
      .padding(Space.xl)
    }
    .frame(width: Size.Mac.keys.width, height: Size.Mac.keys.height)
    .background(Tint.canvas)
    .accessibilityElement(children: .contain).accessibilityIdentifier("keys")
  }

  private func reason(against command: MacCommand) -> String? {
    guard isOpen || !command.needsOpenApp else { return String(localized: "Xinu Bot is locked") }
    return desk.reason(against: command).map { String(localized: $0) }
  }

  private func group(_ title: Text, @ViewBuilder rows: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      title.font(Letters.small.medium).foregroundStyle(Tint.text2)
        .accessibilityAddTraits(.isHeader)
      rows()
    }
  }

  private func row(_ name: Text, _ key: String, why: String? = nil) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.m) {
      VStack(alignment: .leading, spacing: 0) {
        name.font(Letters.row).foregroundStyle(why == nil ? Tint.ink : Tint.text2)
        if let why {
          Text(verbatim: why).font(Letters.small).foregroundStyle(Tint.text2)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      KeyWords(key)
    }
    .accessibilityElement(children: .combine)
  }
}

/// A key as the menus write it.
struct KeyWords: View {
  private let key: String

  init(_ key: String) { self.key = key }

  var body: some View {
    Text(verbatim: key).font(Letters.second).foregroundStyle(Tint.text2).fixedSize()
  }
}
