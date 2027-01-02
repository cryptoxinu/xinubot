import Look
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// From a wish to a bot that answers. The Mac writes the bot, the owner signs it, and then it is there.
@MainActor @Observable
final class NewBotModel {
  private(set) var isBusy = false
  private(set) var problem: Maker.Problem?
  /// What the Mac wrote and waits for a signature.
  @ObservationIgnored private var asked: (wish: Maker.Wish, starter: Slug?, answer: NewBotAnswer)?
  @ObservationIgnored private let workspace: Workspace

  init(_ workspace: Workspace) { self.workspace = workspace }

  /// What a new bot begins with. A name that a bot has already gets a number.
  static func wish(from starter: StarterBot?, bots: [BotFace]) -> Maker.Wish {
    var wish = Maker.Wish()
    guard let starter else { return wish }
    let face = BotFace(
      slug: starter.slug, name: starter.name, shape: starter.look.shape,
      colour: starter.look.colour)
    (wish.shape, wish.colour) = (face.shape, face.colour)
    let taken = Set(bots.map { $0.name.lowercased() })
    var (name, number) = (starter.name, 2)
    while taken.contains(name.lowercased()) {
      name = "\(starter.name) \(number)"
      number += 1
    }
    wish.name = name
    if !starter.spaces.isEmpty { wish.spaces = starter.spaces }
    return wish
  }

  func forget() { problem = nil }

  /// What the owner has to sign for this wish, or nil when the Mac did not take it.
  func ask(for wish: Maker.Wish, from starter: StarterBot?) async -> OwnerBody? {
    guard !isBusy else { return nil }
    // The same wish again: what waits is signed, and nothing is asked twice.
    if let asked, asked.wish == wish, asked.starter == starter?.slug {
      return asked.answer.proposal.yes
    }
    isBusy = true
    defer { isBusy = false }
    problem = nil
    do {
      let answer = try await workspace.ask(
        for: BotWish(
          name: wish.name, job: wish.job, starter: starter?.slug,
          look: NewBotLook(
            shape: wish.shape.rawValue, colour: wish.colour.rawValue, picture: wish.picture),
          spaces: wish.spaces, agent: wish.agent))
      guard let proposed = NewBotText(answer.proposal.diff), proposed.picture == wish.picture else {
        problem = .init(words: "The picture changed. Choose it again before signing.", wish: wish)
        return nil
      }
      asked = (wish, starter?.slug, answer)
      return answer.proposal.yes
    } catch is CancellationError { return nil } catch {
      problem = Self.problem(error, wish)
      return nil
    }
  }

  /// After the signing sheet has closed: where the new bot is, or nil when it was not made.
  func finish() async -> Place? {
    guard let (wish, _, answer) = asked, !isBusy else { return nil }
    isBusy = true
    defer { isBusy = false }
    do {
      let now: BotsAnswer = try await workspace.load("/bots")
      if now.bots.contains(where: { $0.slug == answer.slug }) {
        asked = nil
        return await Self.place(of: answer.slug, in: wish.spaces, workspace)
      }
      // One that was answered elsewhere cannot be signed any more. The next try asks anew.
      if try await workspace.suggestion(answer.proposal.id) == nil { asked = nil }
      problem = .init(
        words: "Not made yet. \(wish.name) is made as soon as your signature counts.", wish: wish)
    } catch is CancellationError {} catch {
      problem = .init(
        words: "Your Mac did not say whether \(wish.name) was made. If it was, it is in your list.",
        wish: wish)
    }
    return nil
  }

  /// The bot is there in any case. Without a talk its page is the way on.
  static func place(of bot: Slug, in spaces: [Slug], _ workspace: Workspace) async -> Place {
    guard let space = spaces.first,
      let thread = try? await workspace.newThread(bot: bot, space: space)
    else { return .bot(bot) }
    return .thread(thread.id)
  }

  private static func problem(_ error: any Error, _ wish: Maker.Wish) -> Maker.Problem {
    guard case DaemonError.refused(let body) = error else {
      return .init(words: Words.problem(error), wish: wish)
    }
    if body.details?["reason"] == .string("name_in_use") {
      let free: String? =
        if case .string(let name)? = body.details?["proposed"] { name } else { nil }
      return .init(
        words: "You have a bot with this name, or with one that looks like it.", name: free,
        wish: wish)
    }
    if body.code == .invalidArgument, body.details?["field"] == .string("name") {
      return .init(words: "This name does not work. Try one with plain letters.", wish: wish)
    }
    return .init(words: Words.problem(error), wish: wish)
  }
}
