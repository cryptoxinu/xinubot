import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// A bot in the list: its face and name, its last words, the time and what waits.
struct BotRow: View {
  let entry: RosterModel.Entry
  let model: RosterModel
  let isPinned: Bool
  let open: () -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    Button(action: open) {
      Group {
        if typeSize.isAccessibilitySize {
          VStack(alignment: .leading, spacing: Space.s) {
            HStack(spacing: Space.m) {
              Avatar(entry.face, size: Size.Avatar.row)
              name
              Spacer(minLength: 0)
              mark
            }
            status.font(Letters.second).lineLimit(3)
            if let time { Text(time).font(Letters.second).foregroundStyle(Tint.text2) }
          }
        } else {
          HStack(spacing: Space.m) {
            Avatar(entry.face, size: Size.Avatar.row)
            VStack(alignment: .leading, spacing: Space.hair) {
              HStack(alignment: .firstTextBaseline, spacing: Space.xs) {
                name
                Spacer(minLength: Space.s)
                if let time { Text(time).font(Letters.second).foregroundStyle(Tint.text2) }
              }
              HStack(alignment: .top, spacing: Space.s) {
                status.font(Letters.second).lineLimit(2, reservesSpace: true)
                  .frame(maxWidth: .infinity, alignment: .leading)
                mark
              }
            }
          }
        }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("bot.\(entry.id)")
  }

  private var name: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.xs) {
      Text(entry.face.name).font(Letters.message.semibold).lineLimit(
        typeSize.isAccessibilitySize ? 2 : 1)
      if isPinned {
        Image(systemName: "pin.fill").font(Letters.caption).foregroundStyle(Tint.text2)
          .accessibilityLabel("Pinned")
      }
    }
  }

  /// How many cards wait for the owner, or a dot for what was not read yet.
  @ViewBuilder private var mark: some View {
    if entry.waiting > 0 {
      Text(entry.waiting, format: .number).font(Letters.tiny).monospacedDigit()
        .foregroundStyle(Tint.onInk)
        .padding(.horizontal, Space.s).padding(.vertical, Space.hair)
        .background(Tint.ink, in: .capsule)
        .accessibilityLabel("\(entry.waiting) waiting for you")
    } else if entry.isUnread {
      Circle().fill(Tint.ink).frame(width: Space.s, height: Space.s)
        .padding(.top, Space.xs)
        .accessibilityLabel("Unread")
    }
  }

  private var status: Text {
    if let run = entry.working, model.workspace.link.isLive {
      return Text(WorkingLine.words(run)).foregroundStyle(Tint.text2)
    }
    guard let last = entry.toOpen?.last else {
      return Text("Write a message to begin").foregroundStyle(Tint.text2)
    }
    let words = Self.preview(last)
    return Text(last.role == .owner ? "You: \(words)" : words).foregroundStyle(Tint.text2)
  }

  /// The first words, without the signs of Markdown.
  static func preview(_ message: MessageRecord) -> String {
    for block in message.blocks {
      switch block {
      case .text(let text):
        let line = Markdown.blocks(text.text).lazy.compactMap(plain).first ?? ""
        if !line.isEmpty { return line }
      case .attachment(let file): return file.name
      default: continue
      }
    }
    return "Sent a card"
  }

  private static func plain(_ block: Markdown.Block) -> String? {
    switch block {
    case .paragraph(let text), .heading(_, let text), .item(_, _, let text), .quote(let text):
      String(Markdown.inline(text).characters).replacingOccurrences(of: "\n", with: " ")
    case .code: "Code"
    case .table: "A table"
    case .rule: nil
    }
  }

  private var time: String? {
    guard let last = entry.toOpen?.last else { return nil }
    let date = Date(millis: last.createdAt)
    let now = model.workspace.now()
    let calendar = Calendar.current
    if calendar.isDate(date, inSameDayAs: now) {
      return date.formatted(date: .omitted, time: .shortened)
    }
    if now.timeIntervalSince(date) < 6 * 24 * 60 * 60 {
      return date.formatted(.dateTime.weekday(.wide))
    }
    return date.formatted(date: .numeric, time: .omitted)
  }
}
