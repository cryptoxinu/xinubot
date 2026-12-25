import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// A bot in the list: its avatar, its name, the time and one line.
struct BotRow: View {
  let entry: RosterModel.Entry
  let model: RosterModel
  let open: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let state = model.state(entry)
    let line = model.line(entry)
    Button(action: open) {
      HStack(spacing: Space.card) {
        Avatar(entry.face, state: state, size: Size.Avatar.row)
        if textSize.isAccessibilitySize {
          VStack(alignment: .leading, spacing: Space.hair) {
            name
            time
            LineOfBot(line: line, lines: 2)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        } else {
          VStack(alignment: .leading, spacing: Space.hair) {
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
              name.frame(maxWidth: .infinity, alignment: .leading)
              time
            }
            LineOfBot(line: line)
          }
        }
      }
      .padding(.horizontal, Space.page)
      .padding(.vertical, textSize.isAccessibilitySize ? Space.m : 0)
      .frame(minHeight: Size.rosterRow)
      .contentShape(.rect)
    }
    .buttonStyle(RowStyle())
    .botLabel(entry, state: state, line: line, time: when)
  }

  private var name: some View {
    Text(verbatim: entry.face.name).font(Letters.message.medium).foregroundStyle(Tint.ink)
      .nameLines()
  }

  @ViewBuilder private var time: some View {
    if let when {
      Text(verbatim: when).font(Letters.small).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: true, vertical: false)
    }
  }

  private var when: String? {
    entry.newest?.last.map {
      Words.when(Date(millis: $0.createdAt), now: model.workspace.now())
    }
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

  nonisolated static func plain(_ block: Markdown.Block) -> String? {
    switch block {
    case .paragraph(let text), .heading(_, let text), .item(_, _, let text), .quote(let text):
      String(Markdown.inline(text).characters).replacingOccurrences(of: "\n", with: " ")
    case .code: "Code"
    case .table: "A table"
    case .rule: nil
    }
  }
}

/// A pinned bot, large on top of the list.
struct PinnedBot: View {
  let entry: RosterModel.Entry
  let model: RosterModel
  let open: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let state = model.state(entry)
    let line = model.line(entry)
    Button(action: open) {
      VStack(spacing: Space.ten) {
        Avatar(entry.face, state: state, size: Size.Avatar.pin)
        VStack(spacing: Space.xs) {
          Text(verbatim: entry.face.name).font(Letters.small.medium).foregroundStyle(Tint.ink)
            .minimumScaleFactor(textSize.isAccessibilitySize ? Fade.shrinkName : 1)
            .lineLimit(lines).exactly()
          LineOfBot(line: line, font: Letters.caption, lines: lines)
        }
        .multilineTextAlignment(.center)
      }
      .frame(maxWidth: .infinity)
      .contentShape(.rect)
    }
    .buttonStyle(RowStyle())
    .botLabel(entry, state: state, line: line, time: nil)
  }

  private var lines: Int { textSize > .large ? 2 : 1 }
}

private struct LineOfBot: View {
  let line: RosterModel.Line
  var font = Letters.second
  var lines = 1

  var body: some View {
    Text(verbatim: line.words).exactly()
      .font(line.rank == .needs ? font.semibold : font)
      .foregroundStyle(line.rank == .plain ? Tint.text2 : Tint.ink)
      // What needs the owner gets a second line, and what an address stands in as many as it takes.
      .lineLimit(line.isWhole ? nil : line.rank == .needs ? max(lines, 2) : lines)
      .fixedSize(horizontal: false, vertical: line.isWhole)
      .contentTransition(.opacity)
  }
}

extension View {
  /// "Mara, needs you: Pay 18.40 EUR?, 9:12"
  fileprivate func botLabel(
    _ entry: RosterModel.Entry, state: AvatarState, line: RosterModel.Line, time: String?
  ) -> some View {
    let lead = [entry.face.name, state.word].compactMap(\.self).joined(separator: ", ")
    let unread = line.rank == .unread ? "unread" : nil
    return accessibilityElement(children: .ignore)
      .accessibilityLabel(
        ["\(lead): \(line.words)", unread, time].compactMap(\.self).joined(separator: ", ")
      )
      .accessibilityAddTraits(.isButton)
      .accessibilityIdentifier("bot.\(entry.id)")
  }
}
