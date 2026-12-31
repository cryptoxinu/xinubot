import Foundation
import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// "Who tried": wrong PINs, strangers, and what the owner said was not them. It is there without a lock too.
enum AttemptsSurface: Surface {
  static let id = "attempts"
  static let opensAsPage = true
  static var page: SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    if let workspace = context.stage.host as? Workspace {
      AttemptsPage(workspace: workspace, stage: context.stage)
    }
  }
}

/// Short requests need no extra button. The full text stays beside the person who sent it.
struct AttemptWords: View {
  let words: String
  @State var isWhole = false
  @State private var isCut = false

  var body: some View {
    let quote = Text(MarkedText.attributed("“\(words)”")).exactly().font(Letters.second)
    VStack(alignment: .leading, spacing: Space.xs) {
      quote.lineLimit(isWhole ? nil : 4).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background {
          // A line limit can leave out whole paragraphs without an ellipsis on the last line.
          if !isWhole {
            GeometryReader { preview in
              let height = preview.size.height
              quote.lineLimit(nil).fixedSize(horizontal: false, vertical: true).hidden()
                .onGeometryChange(for: Bool.self) {
                  $0.size.height > height
                } action: {
                  isCut = $0
                }
            }
          }
        }
        .accessibilityIdentifier("attempts.request")
      if isCut || isWhole {
        WordButton(isWhole ? "Show less" : "Show all", id: "attempts.words") { isWhole.toggle() }
      }
    }
  }
}

struct AttemptsPage: View {
  let workspace: Workspace
  let stage: Stage
  @State private var attempts: [Attempt]?
  @State private var problem: String?
  @State private var busy: String?
  @State private var isPaused = false
  @State private var removal: DeviceRemoval?
  @Environment(\.botFaces) private var faces

  var body: some View {
    SidePage("Who tried", id: "attempts", isList: true) {
      VStack(alignment: .leading, spacing: 0) {
        if let problem, attempts != nil {
          NoteLine(
            symbol: "exclamationmark.triangle", text: Text(verbatim: problem), tint: Tint.danger
          )
          .padding(.horizontal, Space.page).accessibilityIdentifier("attempts.problem")
        }
        if let attempts {
          if attempts.isEmpty {
            Hero(
              .app, state: .done, title: Text("Nobody tried anything"),
              line: Text(
                "Wrong PINs, strangers who write as if they were you, and the like stand here.")
            )
            .padding(.top, Space.xxl)
          }
          LazyVStack(alignment: .leading, spacing: Space.s) {
            ForEach(attempts, id: \.id) { row($0) }
          }
        } else if problem != nil || !workspace.link.isLive {
          Hero(
            .app, state: .asleep, title: Text("Not known right now"),
            line: Text(verbatim: problem ?? "Your Mac cannot be reached.")
          )
          .padding(.top, Space.xxl)
        } else {
          ComingRows("Loading who tried")
        }
      }
    } buttons: {
      if attempts?.contains(where: { $0.next.contains(.stop) }) == true {
        Pill(
          isPaused ? "Everything is paused" : "Pause everything", .pale, size: .large,
          id: "attempts.stop", action: pause
        )
        .disabled(isPaused || busy != nil || !workspace.link.isLive)
      }
    }
    .refreshable { await load() }
    .rereads(workspace, stage, on: workspace.news.devices) { await load() }
    .asksToRemoveDevice($removal) { bot in faces.first { $0.slug == bot } }
  }

  private func row(_ attempt: Attempt) -> some View {
    HStack(alignment: .top, spacing: Space.card) {
      Tile(LockWords.symbol(attempt.kind))
      VStack(alignment: .leading, spacing: Space.xs) {
        Text(verbatim: LockWords.title(attempt.kind)).font(Letters.message.medium)
          .foregroundStyle(Tint.ink)
        Text(MarkedText.attributed(attempt.who)).exactly().font(Letters.second)
          .foregroundStyle(Tint.ink)
        Text(verbatim: when(attempt)).font(Letters.second).foregroundStyle(Tint.text2)
        if let asked = attempt.asked, !asked.isEmpty {
          AttemptWords(words: asked)
        }
        if !attempt.done.isEmpty {
          Text(MarkedText.attributed(attempt.done)).exactly().font(Letters.second)
            .foregroundStyle(Tint.text2)
        }
        acts(attempt)
      }
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    .accessibilityElement(children: .contain).accessibilityIdentifier("attempts.\(attempt.id)")
  }

  private func when(_ attempt: Attempt) -> String {
    let last =
      "\(LockWords.way(attempt.way)) \(Words.at(Date(millis: attempt.at), now: workspace.now()))"
    return attempt.count > 1 ? "\(last), \(attempt.count) times" : last
  }

  /// This device is the one that the owner holds now, so it is not offered to be removed from here.
  @ViewBuilder private func acts(_ attempt: Attempt) -> some View {
    Sentence(gap: Space.l, line: 0) {
      if attempt.next.contains(.iKnowThem) {
        WordButton("I know them", .ink, id: "attempts.known") { known(attempt, true) }
      }
      if attempt.next.contains(.iDoNotKnowThem) {
        WordButton("I don’t know them", .ink, id: "attempts.unknown") { known(attempt, false) }
      }
      if attempt.next.contains(.block) {
        WordButton("Block", .danger, id: "attempts.block") { block(attempt, true) }
      }
      if attempt.next.contains(.unblock) {
        WordButton("Unblock", .ink, id: "attempts.unblock") { block(attempt, false) }
      }
      if attempt.next.contains(.revoke), let device = attempt.deviceId,
        device != workspace.deviceId
      {
        WordButton("Remove the device", .danger, id: "attempts.remove") { remove(device) }
      }
      if attempt.next.contains(.changePin), workspace.lock?.isOn == true {
        WordButton("Change the PIN", .ink, id: "attempts.pin") {
          let page = PinSurface.page
          Task { await stage.perform(.open(surface: page.surface, page.parameters), card: nil) }
        }
      }
    }
    .disabled(busy != nil || !workspace.link.isLive)
  }

  // MARK: Acting

  private func load() async {
    do {
      attempts = try await workspace.attempts()
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  private func act(_ name: String, _ work: @escaping @MainActor () async throws -> Void) {
    guard busy == nil else { return }
    busy = name
    Task {
      defer { busy = nil }
      do {
        try await work()
        problem = nil
      } catch { problem = Words.problem(error) }
    }
  }

  private func block(_ attempt: Attempt, _ isBlocked: Bool) {
    act(attempt.id) {
      try await workspace.block(attempt, isBlocked)
      attempts = try await workspace.attempts()
    }
  }

  private func known(_ attempt: Attempt, _ isKnown: Bool) {
    act(attempt.id) {
      try await workspace.setKnown(attempt, isKnown)
      attempts = try await workspace.attempts()
    }
  }

  private func pause() {
    act("pause") {
      try await workspace.pause()
      isPaused = true
    }
  }

  private func remove(_ device: DeviceId) {
    act(device) {
      let answer: DevicesAnswer = try await workspace.load("/devices")
      guard let record = answer.devices.first(where: { $0.id == device && $0.state == .enrolled })
      else {
        // It is out already, and the row does not know it yet.
        attempts = try await workspace.attempts()
        return
      }
      removal = DeviceRemoval(record, workspace: workspace)
    }
  }
}
