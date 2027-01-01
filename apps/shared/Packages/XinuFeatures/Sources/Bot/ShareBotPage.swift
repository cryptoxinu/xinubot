import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// A bot for somebody else: what they get, what stays here, and the ways to send it. Nothing leaves before one of them is
/// chosen.
struct ShareBotPage: View {
  let bot: Slug
  let workspace: Workspace
  let stage: Stage
  @State private var model: ShareBotModel
  @State private var hasCopied = false

  init(bot: Slug, workspace: Workspace, stage: Stage) {
    self.bot = bot
    self.workspace = workspace
    self.stage = stage
    _model = State(initialValue: ShareBotModel(bot, workspace))
  }

  var body: some View {
    SidePage("Share bot", id: "share_bot") {
      content.padding(.top, Space.l)
    } buttons: {
      if let answer = model.answer { buttons(answer) }
    }
    .rereads(workspace, stage) { await model.read() }
    .onChange(of: model.answer) { hasCopied = false }
  }

  @ViewBuilder private var content: some View {
    if let answer = model.answer {
      VStack(alignment: .leading, spacing: Space.l) {
        Hero(
          answer.bot.face, title: Text(MarkedText.attributed(answer.bot.name)).exactly(),
          line: answer.bot.role.isEmpty
            ? nil : Text(MarkedText.attributed(answer.bot.role)).exactly())
        TileRow(
          "lock.shield", title: Text(SharedBotWords.promise),
          line: Text("They get a copy of what you see here. Yours does not change.")
        )
        .padding(.horizontal, Space.page).accessibilityIdentifier("share_bot.promise")
        SharedBotDetails(bot: answer.bot)
        if !answer.leftOut.isEmpty {
          VStack(alignment: .leading, spacing: Space.s) {
            GroupLabel("What stays here")
            ForEach(Array(answer.leftOut.enumerated()), id: \.offset) { _, words in
              Text(verbatim: words).font(Letters.message).foregroundStyle(Tint.text2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, Space.page)
            }
          }
          .accessibilityElement(children: .contain).accessibilityIdentifier("share_bot.stays")
        }
      }
    } else if let problem = model.problem {
      VStack(alignment: .leading, spacing: Space.s) {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("share_bot.problem")
        QuietAction(.tryNow, id: "share_bot.again") { Task { await model.read() } }
      }
      .padding(.horizontal, Space.page)
    } else if !workspace.link.isLive {
      Text("Your Mac cannot be reached. You can share this bot when it is back.")
        .font(Letters.second).foregroundStyle(Tint.text2).padding(.horizontal, Space.page)
        .accessibilityIdentifier("share_bot.offline")
    } else {
      ComingRows("What can be shared is on its way")
    }
  }

  @ViewBuilder private func buttons(_ answer: BotShareAnswer) -> some View {
    let file = SharedBotDocument(name: answer.fileName, text: answer.file)
    if let link = answer.link {
      SharePill(
        "Share link", symbol: "square.and.arrow.up", size: .large, id: "share_bot.link",
        words: SharedBotWords.message(name: answer.bot.name, link: link))
      Pill(.pale, size: .large, id: "share_bot.copy") {
        Compat.copy(link)
        hasCopied = true
      } words: {
        PillWords(
          title: Text(hasCopied ? "Copied" : "Copy link"),
          symbol: hasCopied ? "checkmark" : "doc.on.doc")
      }
      ShareFilePill(
        "Send as a file", symbol: "doc", .pale, size: .large, id: "share_bot.file", item: file,
        name: answer.fileName)
    } else {
      Text("This bot is too large for a link. A file holds all of it.")
        .font(Letters.second).foregroundStyle(Tint.text2).multilineTextAlignment(.center)
        .accessibilityIdentifier("share_bot.no_link")
      ShareFilePill(
        "Send as a file", symbol: "square.and.arrow.up", size: .large, id: "share_bot.file",
        item: file, name: answer.fileName)
    }
  }
}

@MainActor @Observable
final class ShareBotModel {
  private(set) var answer: BotShareAnswer?
  private(set) var problem: String?
  @ObservationIgnored private let bot: Slug
  @ObservationIgnored private let workspace: Workspace

  init(_ bot: Slug, _ workspace: Workspace) { (self.bot, self.workspace) = (bot, workspace) }

  /// An older answer never stays beside a failure: what is shown is what goes.
  func read() async {
    do {
      answer = try await workspace.load("/bots/\(bot)/share")
      problem = nil
    } catch is CancellationError {} catch {
      (answer, problem) = (nil, SharedBotWords.problem(error))
    }
  }
}
