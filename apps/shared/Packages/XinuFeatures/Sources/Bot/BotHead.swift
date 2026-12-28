import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The face and the name at the top of a bot's page. A picture that the owner chooses there stands at once: nothing is
/// left to save.
struct BotHead: View {
  let entry: RosterModel.Entry
  let model: RosterModel
  @State private var choice = BotPictureChoice()
  @State private var change: BotPictureChange

  init(entry: RosterModel.Entry, model: RosterModel, stage: Stage) {
    self.entry = entry
    self.model = model
    _change = State(
      initialValue: BotPictureChange(entry.id, workspace: model.workspace, stage: stage))
  }

  var body: some View {
    let name = Text(verbatim: entry.face.name)
    if entry.bot.state == .active {
      VStack(spacing: 0) {
        BotPicturePicker(
          workspace: model.workspace, face: change.face(entry.face), state: model.state(entry),
          size: Size.Avatar.page,
          picture: Binding(
            get: { change.face(entry.face).picture }, set: { change.set($0) }),
          choice: choice)
        HeroWords(title: name, line: nil).padding(.top, Space.card)
      }
      .frame(maxWidth: Compat.isPhone ? .infinity : Size.Mac.hero)
      .frame(maxWidth: .infinity).padding(.horizontal, Space.xl)
      .onChange(of: entry.face.picture) { _, now in change.stands(now) }
    } else {
      Hero(entry.face, state: model.state(entry), title: name)
    }
  }
}

/// One line of a bot's own file, written the moment the owner chose a picture or went back to the drawn face.
@MainActor @Observable
final class BotPictureChange {
  private struct Wish: Equatable { let picture: Sha256? }

  private let bot: Slug
  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private let stage: Stage
  /// What the owner chose, until the list of bots says the same.
  private var wish: Wish?
  @ObservationIgnored private var isWritten = false
  /// Two choices in a row are written in their order.
  @ObservationIgnored private var last: Task<Void, Never>?
  /// Another device may write the same file at that moment.
  private static let tries = 3

  init(_ bot: Slug, workspace: Workspace, stage: Stage) {
    (self.bot, self.workspace, self.stage) = (bot, workspace, stage)
  }

  func face(_ standing: BotFace) -> BotFace {
    wish.map { standing.with(picture: $0.picture) } ?? standing
  }

  /// What the list says after the change is what counts, also when another device was later.
  func stands(_ picture: Sha256?) { if isWritten || wish?.picture == picture { wish = nil } }

  @discardableResult
  func set(_ picture: Sha256?) -> Task<Void, Never> {
    let (new, before) = (Wish(picture: picture), last)
    (wish, isWritten) = (new, false)
    let task = Task {
      await before?.value
      let isDone = await write(picture)
      guard wish == new else { return }
      if isDone { isWritten = true } else { wish = nil }
    }
    last = task
    return task
  }

  private func write(_ picture: Sha256?) async -> Bool {
    for _ in 0..<Self.tries {
      let file = HomeFileModel(HomePath.settings(bot), workspace: workspace, stage: stage)
      await file.read()
      // A file that is not there reads as empty: another device removed the bot, and a picture does not bring it back.
      guard let settings = file.file, !settings.text.isEmpty else {
        stage.problem = file.problem ?? "This bot is no longer there."
        return false
      }
      file.set(["look", "picture"], to: picture.map(JSONValue.string))
      // The same line can bring back a picture whose bytes were gone.
      file.setNeedsResave(picture != nil)
      guard file.isChanged else { return true }
      if await file.save() { return true }
      // Anything but a newer file has said its problem.
      guard file.conflict != nil else { return false }
    }
    stage.problem = "The picture was not changed. Try again."
    return false
  }
}
