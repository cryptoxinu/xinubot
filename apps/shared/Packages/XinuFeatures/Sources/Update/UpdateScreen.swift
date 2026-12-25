import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// The page about the version at the Mac: what is there, how it goes, and the way back.
enum UpdateSurface: Surface {
  static let id = "update"
  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    UpdateScreen(stage: context.stage)
  }
}

@MainActor @Observable
final class UpdateModel {
  private(set) var status: UpdateStatus?
  private(set) var problem: String?
  @ObservationIgnored private let stage: Stage

  init(stage: Stage) { self.stage = stage }

  var look: UpdateLook {
    .now(status, stage.host.link, releases: Self.releases, isPhone: Compat.deviceWord == "phone")
  }

  /// Where the newest Mac app lies. A build that was not told has no button for it.
  static let releases: URL? = {
    guard let place = Bundle.main.object(forInfoDictionaryKey: "XinuRepository") as? String,
      place.wholeMatch(of: /[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+/) != nil
    else { return nil }
    return URL(string: "https://github.com/\(place)/releases/latest")
  }()

  /// What it said last stays while the Mac is away: during an update that is most of the time.
  func read() async {
    if let now = try? await stage.host.updateStatus() { status = now }
  }

  /// Runs while the page is open.
  func follow() async {
    while !Task.isCancelled {
      await read()
      try? await Task.sleep(for: .seconds(3))
    }
  }

  func take(_ step: UpdateLook.Step) async {
    switch step {
    case .install(let offer):
      await sign(
        .release(
          OwnerRelease(
            expiresAt: 0, epoch: 0, deviceId: "", nonce: "", version: offer.version,
            commit: offer.commit, digest: offer.digest)))
    case .back(let previous):
      await sign(
        .rollback(
          OwnerRollback(
            expiresAt: 0, epoch: 0, deviceId: "", nonce: "", version: previous.version,
            dataFrom: previous.dataFrom)))
    case .release(let url): _ = await stage.host.browse(url)
    }
  }

  /// The owner has said yes to it. What went wrong is said on the page.
  func delete(_ aside: UpdateLook.Aside) async {
    problem = nil
    do {
      _ = try await stage.host.now(
        Mutation(kind: .other, route: "DELETE /update/aside/\(aside.id)"))
      await read()
    } catch { problem = Words.problem(error) }
  }

  private func sign(_ body: OwnerBody) async {
    await stage.perform(.sign(.owner(body)), card: nil)
  }
}

struct UpdateScreen: View {
  @State private var model: UpdateModel
  @State private var goes: UpdateLook.Aside?
  private let stage: Stage

  init(stage: Stage) {
    self.stage = stage
    _model = State(initialValue: UpdateModel(stage: stage))
  }

  var body: some View {
    let look = model.look
    NavigationStack {
      Steps {
        if look.isBusy {
          ProgressView().controlSize(.large)
        } else {
          StepMark(symbol: look.symbol, tint: Self.tint(look.tone))
        }
        StepTitle("\(look.title)")
        if let text = look.text { Text(text).foregroundStyle(Tint.quiet) }
        if let notes = look.notes {
          VStack(alignment: .leading, spacing: Space.s) {
            Text("What is new").font(Letters.label).foregroundStyle(Tint.quiet)
            Text(MarkedText.attributed(notes)).multilineTextAlignment(.leading)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(Space.l)
          .ground(.notice)
          .accessibilityIdentifier("update.notes")
        }
        if let foot = look.foot {
          Text(foot).font(Letters.label).foregroundStyle(Tint.quiet)
            .accessibilityIdentifier("update.foot")
        }
        if let added = look.added {
          Text(added).font(Letters.label).foregroundStyle(Tint.quiet)
            .accessibilityIdentifier("update.added")
        }
        ForEach(look.asides) { aside in
          VStack(alignment: .leading, spacing: Space.s) {
            Text(aside.title).font(Letters.label).foregroundStyle(Tint.quiet)
            Text(aside.text).multilineTextAlignment(.leading)
            QuietButton("Delete it", role: .destructive, id: "update.aside.delete") { goes = aside }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(Space.l)
          .ground(.notice)
          .accessibilityElement(children: .contain).accessibilityIdentifier("update.aside")
        }
        if let problem = model.problem {
          Text(problem).foregroundStyle(Tint.warn).accessibilityIdentifier("update.problem")
        }
      } buttons: {
        if let step = look.step {
          MainButton(Self.words(step), id: "update.step") { Task { await model.take(step) } }
        }
        if let other = look.other {
          QuietButton("Go back to \(other.version)", id: "update.back") {
            Task { await model.take(.back(other)) }
          }
        }
      }
      .confirmationDialog(
        "Delete what was put aside?",
        isPresented: Binding(get: { goes != nil }, set: { if !$0 { goes = nil } }),
        titleVisibility: .visible, presenting: goes
      ) { aside in
        Button("Delete it", role: .destructive) { Task { await model.delete(aside) } }
      } message: { _ in
        Text("What came in between the update and your way back is then gone for good.")
      }
      .navigationTitle("Update")
      .inlineTitle()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") { stage.surface = nil }.accessibilityIdentifier("update.done")
        }
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("update")
    .task { await model.follow() }
  }

  private static func tint(_ tone: UpdateLook.Tone) -> Color {
    switch tone {
    case .quiet: Tint.accent
    case .good: Tint.good
    case .warn: Tint.warn
    }
  }

  private static func words(_ step: UpdateLook.Step) -> LocalizedStringKey {
    switch step {
    case .install(let offer): "Update to \(offer.version)"
    case .back(let previous): "Go back to \(previous.version)"
    case .release: "Open the download"
    }
  }
}
