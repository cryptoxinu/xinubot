import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The head says what it is, how far it is, how long and how much. The app writes it from the figures of the daemon. A
/// tap shows the line of each part, which the bot wrote.
struct LongWorkRow: View {
  let work: LongWork
  let model: ThreadModel
  @State private var isOpen = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    TalkSide(isOwner: false) {
      VStack(alignment: .leading, spacing: Space.ten) {
        HStack(alignment: .top, spacing: Space.ten) {
          Button {
            withAnimation(Motion.unless(reduceMotion, Motion.move)) { isOpen.toggle() }
          } label: {
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
              TimelineView(.periodic(from: .now, by: 30)) { _ in
                CardHead(
                  Text(MarkedText.attributed(Self.title(work))),
                  line: Text(verbatim: Self.line(work, now: model.workspace.now())))
              }
              Image(systemName: "chevron.down").font(Letters.chevron).foregroundStyle(Tint.text2)
                .rotationEffect(.degrees(isOpen ? 180 : 0)).accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
          }
          .buttonStyle(RowStyle())
          .accessibilityHint(isOpen ? "Hides its parts" : "Shows its parts")
          .accessibilityIdentifier("work.head")
          // One word that ends it is enough: while a card asks, that card has it.
          if work.state != .over, !work.isAsked, model.offersStop, !model.isStopping {
            QuietAction(.stop, words: "End the job", id: "work.stop") {
              Task { await model.stop() }
            }
          }
        }
        if isOpen { parts }
      }
      .padding(Space.card)
      .ground(.card)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("work.row")
  }

  private var parts: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Hairline()
      ForEach(Array(work.parts.enumerated()), id: \.offset) { _, part in
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
          Text(verbatim: "\(part.leg)").monospacedDigit().foregroundStyle(Tint.text2)
          Text(MarkedText.attributed(part.line)).foregroundStyle(Tint.ink)
            .fixedSize(horizontal: false, vertical: true)
        }
        .font(Letters.second)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(Text("Part \(part.leg): \(part.line)"))
      }
    }
    .accessibilityIdentifier("work.parts")
  }

  static func title(_ work: LongWork) -> String {
    let task = work.parts.last?.task ?? ""
    return task.isEmpty ? "Long work" : task
  }

  /// "Part 3 · 1h 20m · $1.20 of $5.00". What is over has a number of parts and stands still.
  static func line(_ work: LongWork, now: Date) -> String {
    let isOver = work.state == .over
    let end = isOver ? Date(millis: work.toldAt) : now
    let time = Duration.seconds(max(60, end.timeIntervalSince(Date(millis: work.startedAt))))
      .formatted(.units(allowed: [.days, .hours, .minutes], width: .narrow, maximumUnitCount: 2))
    let count = isOver ? (work.part == 1 ? "1 part" : "\(work.part) parts") : "Part \(work.part)"
    let money = work.parts.last.map {
      "\(OwnerWords.money($0.spentMicro)) of \(OwnerWords.money($0.limitMicro))"
    }
    return [count, time, money].compactMap(\.self).joined(separator: " · ")
  }
}
