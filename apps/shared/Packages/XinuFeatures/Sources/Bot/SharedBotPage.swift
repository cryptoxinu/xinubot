import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// A bot that somebody shared: from its link or its file, over a look at all of it, to a talk with it.
struct SharedBotPage: View {
  let workspace: Workspace
  let stage: Stage
  /// The new bot takes the place of this page.
  let open: (Place) -> Void
  @State private var model: SharedBotModel
  @State private var picksFile = false

  init(
    _ source: SharedBotSource?, workspace: Workspace, stage: Stage,
    open: @escaping (Place) -> Void
  ) {
    self.workspace = workspace
    self.stage = stage
    self.open = open
    _model = State(initialValue: SharedBotModel(source, workspace))
  }

  var body: some View {
    SidePage("Shared bot", id: "shared_bot") {
      content.padding(.top, Space.l)
    } buttons: {
      if let offer = model.offer { add(offer.bot) } else { choose }
    }
    .rereads(workspace, stage) { await model.start() }
    .onChange(of: stage.signing != nil) { _, isSigning in
      guard !isSigning else { return }
      Task { if let place = await model.finish() { open(place) } }
    }
    .fileImporter(isPresented: $picksFile, allowedContentTypes: [.sharedBot, .json]) { picked in
      guard case .success(let url) = picked else { return }
      Task { await model.take(.file(url)) }
    }
  }

  @ViewBuilder private var content: some View {
    if let offer = model.offer {
      found(offer)
    } else if model.isReading {
      Hero(.app, state: .working, title: Text("Looking at it"), line: Text("Nothing is added yet."))
        .accessibilityIdentifier("shared_bot.reading")
    } else {
      Hero(.app, title: Text("Add a shared bot"), line: Text(opening))
        .accessibilityIdentifier("shared_bot.choose")
    }
  }

  private var opening: String {
    if !workspace.link.isLive {
      return model.waits
        ? "Your Mac cannot be reached. It looks at this bot when it is back."
        : "Your Mac cannot be reached. You can add a bot when it is back."
    }
    return "Paste the link or the message that you got, or choose the file. "
      + "You see all of it before it is added."
  }

  // MARK: Where it comes from

  @ViewBuilder private var choose: some View {
    note
    PasteButton(payloadType: String.self) { words in
      guard let text = words.first else { return }
      Task { @MainActor in await model.take(text) }
    }
    .pasteLook().disabled(isHeldUp).accessibilityIdentifier("shared_bot.paste")
    Pill("Choose a file", .pale, size: .large, id: "shared_bot.file") { picksFile = true }
      .disabled(isHeldUp)
  }

  private var isHeldUp: Bool { model.isReading || !workspace.link.isLive }

  // MARK: What it is

  private func found(_ offer: SharedBotPreviewAnswer) -> some View {
    VStack(alignment: .leading, spacing: Space.l) {
      VStack(spacing: Space.s) {
        Avatar(offer.bot.face, size: Size.Avatar.page)
        TextField("Its name", text: $model.wish.name).textFieldStyle(.plain).heroLetters()
          .multilineTextAlignment(.center).submitLabel(.done).disabled(model.isBusy)
          .accessibilityIdentifier("shared_bot.name")
        if !offer.bot.role.isEmpty {
          Text(MarkedText.attributed(offer.bot.role)).exactly().font(Letters.message)
            .foregroundStyle(Tint.text2).multilineTextAlignment(.center)
        }
        place
      }
      .frame(maxWidth: .infinity).padding(.horizontal, Space.page)
      VStack(alignment: .leading, spacing: 0) {
        ForEach(Array(offer.warnings.enumerated()), id: \.offset) { _, words in
          SheetWarning(marked: words)
        }
      }
      .padding(.horizontal, Space.page)
      .accessibilityElement(children: .contain).accessibilityIdentifier("shared_bot.warnings")
      SharedBotDetails(bot: offer.bot)
    }
  }

  private var place: some View {
    Sentence(alignment: .center) {
      Text("It works in")
      InlinePill(NewBotWords.spaces(model.wish.spaces), id: "shared_bot.spaces") {
        ForEach(Maker.places, id: \.self) { spaces in
          Button(NewBotWords.spaces(spaces)) { model.wish.spaces = spaces }
        }
      }
    }
    .font(Letters.message).disabled(model.isBusy)
  }

  // MARK: The one tap

  @ViewBuilder private func add(_ bot: SharedBot) -> some View {
    note
    if let free = model.freeName {
      Pill(.pale, size: .large, id: "shared_bot.other_name") {
        model.wish.name = free
      } words: {
        Text("Call it \(free)")
      }
    }
    Pill(model.isBusy ? "One moment" : "Add bot", size: .large, id: "shared_bot.add") {
      Task {
        guard let body = await model.ask() else { return }
        await stage.perform(.sign(.owner(body)), card: nil)
      }
    }
    .disabled(!model.canAdd || !workspace.link.isLive || stage.signing != nil)
    WordButton("Choose another", id: "shared_bot.another") { model.forget() }
      .disabled(model.isBusy || stage.signing != nil)
  }

  @ViewBuilder private var note: some View {
    if let words = noteWords {
      Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
        .accessibilityIdentifier("shared_bot.note")
    }
  }

  private var noteWords: String? {
    if model.offer != nil {
      if !workspace.link.isLive {
        return "Your Mac cannot be reached. The bot can be added when it is back."
      }
      if model.nameIsTooLong {
        return "This name is too long. It can have \(SharedBotModel.longestName) letters."
      }
    }
    return model.problem
  }
}
