import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol

/// A set-up that is done once: one sentence and one button at a time, on whichever device the owner is (rule 14).
struct GuidePage: View {
  let flow: ConnectionFlow

  var body: some View {
    if let at = flow.row?.step, let guide = flow.service?.guide, guide.steps.indices ~= at.n - 1 {
      GuideStepPage(flow: flow, at: at, step: guide.steps[at.n - 1]).id(at.n)
    } else {
      WaitingPageForGuide(flow: flow)
    }
  }
}

/// The step is on its way, or this build does not know the guide.
private struct WaitingPageForGuide: View {
  let flow: ConnectionFlow

  var body: some View {
    AskSheet {
      Avatar(.app, state: .working, size: Size.Avatar.sheet)
      Say("One moment.")
    } buttons: {
      WordButton("Not now", id: "guide.later") { flow.close() }
    }
  }
}

private struct GuideStepPage: View {
  let flow: ConnectionFlow
  let at: ConnectionStep
  let step: GuideStep
  /// The owner was at the page, or has copied the words.
  @State private var hasActed = false
  @State private var choosesFile = false

  var body: some View {
    AskSheet {
      VaultFace(service: flow.name)
      ProgressBar(Double(at.n - 1) / Double(max(1, at.of)))
      VStack(spacing: Space.xs) {
        Text("Step \(at.n) of \(at.of)").font(Letters.second).foregroundStyle(Tint.text2)
        Say(say, font: Letters.lead, colour: Tint.ink)
      }
      .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
      .accessibilityLabel(Text(verbatim: ConnectionWords.step(at.n, at.of, say)))
      // The owner's Telegram may be on their phone.
      if step.kind == .open, let page = flow.ownPage, !Compat.isPhone {
        CodePicture(text: page.absoluteString)
      }
      if let missing = flow.missing { Say(missing, colour: Tint.danger) }
      if let found = flow.found { Say(found, colour: Tint.ink) }
    } buttons: {
      buttons
      WordButton("Not now", id: "guide.later") { flow.close() }
    }
    .fileImporter(isPresented: $choosesFile, allowedContentTypes: [.json]) { take($0) }
    .onChange(of: flow.row?.rev) { if looksItself { Task { await flow.lookAgain() } } }
    .task(id: looksItself) {
      if looksItself { await Compat.eachReturn { await flow.lookAgain() } }
    }
  }

  /// The Mac hears of it when the owner has done this step, or can ask the service.
  private var looksItself: Bool {
    switch step.kind {
    case .open: flow.ownPage != nil
    case .check: flow.found != nil || (hasActed && (step.url ?? place?.absoluteString) != nil)
    default: false
    }
  }

  /// Where the page of this one set-up led, without what was good for one use.
  private var place: URL? {
    var parts = flow.ownPage.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false) }
    parts?.query = nil
    return parts?.url
  }

  private var say: String {
    step.say.isEmpty && step.kind == .admin ? ConnectionWords.administrator : step.say
  }

  @ViewBuilder private var buttons: some View {
    switch step.kind {
    case .open:
      if let page = step.url.flatMap({ URL(string: $0) }) ?? flow.ownPage {
        acting("Open \(flow.name)", id: "guide.open") { await flow.browse(page) }
      } else {
        // It goes on at the page that is open already.
        BigPill("Done", id: "guide.done") { await flow.check() }
      }
    case .copy: acting("Copy", id: "guide.copy") { Compat.copy(step.text ?? "") }
    case .admin: acting("Copy request", id: "guide.request") { Compat.copy(step.text ?? "") }
    case .enter where step.fromFile != nil:
      BigPill("Choose file", id: "guide.file") { choosesFile = true }
    case .enter:
      EntryBox(entries: [
        ServiceEntry(name: step.entry ?? "", label: "", secret: step.secret ?? true)
      ]) {
        await flow.enter($0)
      }
    case .sign:
      BigPill("Review", id: "guide.sign") { await flow.signStep(step.key) }
    case .check where step.url == nil && place != nil:
      acting("Open \(flow.name)", id: "guide.open") { await flow.browse(place) }
    case .check, .unknown:
      BigPill("Check", id: "guide.check") { await flow.check() }
      if let page = step.url.flatMap({ URL(string: $0) }) {
        BigPill("Open \(flow.name)", .pale, id: "guide.open") {
          hasActed = true
          await flow.browse(page)
        }
      }
    }
  }

  /// Something that happens elsewhere. The owner says when it is done.
  @ViewBuilder private func acting(
    _ title: String, id: String, _ act: @escaping () async -> Void
  ) -> some View {
    let go = {
      await act()
      hasActed = true
    }
    if hasActed {
      BigPill("Done", id: "guide.done") { await flow.check() }
      BigPill(title, .pale, id: id, action: go)
    } else {
      BigPill(title, id: id, action: go)
    }
  }

  private func take(_ picked: Result<URL, any Error>) {
    guard case .success(let file) = picked else { return }
    let isOpen = file.startAccessingSecurityScopedResource()
    defer { if isOpen { file.stopAccessingSecurityScopedResource() } }
    switch ClientFile.read(try? Data(contentsOf: file)) {
    case .success(let values): Task { await flow.enter(values) }
    case .failure(let why): flow.miss(why.sentence)
    }
  }
}

extension ServiceGuide {
  func kind(at step: ConnectionStep) -> GuideStep.Kind? {
    steps.indices ~= step.n - 1 ? steps[step.n - 1].kind : nil
  }
}

/// The file that Google offers for a program of the owner's own. Neither of its two values is shown.
enum ClientFile {
  enum Wrong: Error {
    case another, web
    var sentence: String {
      switch self {
      case .another: "That is another file. Choose the one that Google just offered to download."
      case .web: "That one is for a website. Make it once more and pick “Desktop app” as its type."
      }
    }
  }

  static func read(_ data: Data?) -> Result<[String: String], Wrong> {
    guard let data, data.count < 100_000,
      let file = try? JSONDecoder().decode([String: [String: JSONValue]].self, from: data)
    else { return .failure(.another) }
    if file["web"] != nil { return .failure(.web) }
    guard case .string(let id) = file["installed"]?["client_id"],
      case .string(let secret) = file["installed"]?["client_secret"], !id.isEmpty, !secret.isEmpty
    else { return .failure(.another) }
    return .success(["client_id": id, "client_secret": secret])
  }
}
