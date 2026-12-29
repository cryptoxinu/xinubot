import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// There for as long as this Mac listens to a meeting: since when, what goes wrong, and the end.
struct MeetingBar: View {
  let desk: MeetingDesk
  /// Opens the talk that the notes belong to, where the owner says what they want of them.
  let open: (ThreadId) -> Void
  @State private var isEnding = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    if let now = desk.now {
      VStack(alignment: .leading, spacing: Space.s) {
        HStack(spacing: Space.s) {
          Image(systemName: now.needsResume ? "pause.circle" : "record.circle").font(
            Letters.fieldSymbol
          ).foregroundStyle(Tint.danger)
            .symbolEffect(.pulse, isActive: now.isListening && !reduceMotion)
            .accessibilityHidden(true)
          VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: now.meeting.title.isEmpty ? MeetingWords.sign : now.meeting.title)
              .font(Letters.row).lineLimit(1)
            if now.needsResume {
              Text("Recording paused").font(Letters.small).foregroundStyle(Tint.text2)
            } else {
              Text(timerInterval: now.meeting.startedAt...Date.distantFuture, countsDown: false)
                .font(Letters.small.monospacedDigit()).foregroundStyle(Tint.text2)
            }
          }
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(
            Text(
              verbatim:
                "\(now.needsResume ? "Recording paused" : MeetingWords.sign), \(now.meeting.title)")
          )
          Spacer(minLength: 0)
        }
        if let trouble = now.trouble {
          Text(verbatim: MeetingWords.trouble(trouble)).font(Letters.small)
            .foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("meeting.trouble")
        }
        Text(verbatim: MeetingWords.reminder).font(Letters.small).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("meeting.reminder")
        HStack(spacing: Space.l) {
          if now.needsResume {
            WordButton("Resume", .ink, id: "meeting.resume") {
              Task { await desk.resumeRecording(now.meeting.id) }
            }
          } else if let talk = now.meeting.threadId {
            WordButton("Say what matters", .ink, id: "meeting.talk") { open(talk) }
          }
          Spacer(minLength: 0)
          Pill("End", size: .small, id: "meeting.end") {
            isEnding = true
            Task {
              await desk.end()
              isEnding = false
            }
          }
          .disabled(isEnding)
        }
      }
      .foregroundStyle(Tint.ink)
      .padding(Space.m).frame(maxWidth: .infinity, alignment: .leading).ground(.marked)
      .accessibilityElement(children: .contain).accessibilityIdentifier("meeting.bar")
    }
  }
}
