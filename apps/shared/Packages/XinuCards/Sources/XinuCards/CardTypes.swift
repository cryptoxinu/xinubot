import Look
import SwiftUI
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// One kind of card. The framework draws the frame, the state and the actions; a module draws content only.
public protocol CardModule {
  associatedtype Model: Sendable
  associatedtype Row: View
  associatedtype Detail: View
  /// Exactly one module for each kind.
  static var kind: CardKind { get }
  /// A throw shows the fallback card.
  static func model(_ card: CardRecord) throws -> Model
  /// Pure. The framework draws them.
  static func actions(_ model: Model, _ status: CardStatus) -> [CardAction]
  /// What the framework draws around the row in a thread.
  static var look: CardLook { get }
  /// It opens as a page of the app, as a talk does, and not as a sheet over the talk.
  static var opensAsPage: Bool { get }
  /// In a thread and in the inbox.
  @MainActor static func row(_ model: Model, _ context: CardContext) -> Row
  /// The full screen, which a deep link opens too.
  @MainActor static func detail(_ model: Model, _ context: CardContext) -> Detail
}

public enum CardLook: Sendable {
  case card
  /// A card whose one action stands in the corner beside its title.
  case headed
  /// Words that read like any other words of the bot.
  case bubble
  /// The module brings its own shape, or needs none.
  case bare
}

extension CardModule {
  public static var look: CardLook { .card }
  public static var opensAsPage: Bool { false }
}

/// More actions for a kind that another lane built. Never for a kind that is signed.
public protocol CardPart {
  static var id: String { get }
  static var kind: CardKind { get }
  /// Empty when the part does not apply to this card.
  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction]
}

/// A screen that is no card.
public protocol Surface {
  associatedtype Screen: View
  static var id: String { get }
  /// On the phone it opens as a page, as a talk does, and not as a sheet over it.
  static var opensAsPage: Bool { get }
  /// Where the window of the Mac has it.
  static var place: SurfacePlace { get }
  @MainActor static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> Screen
}

public enum SurfacePlace: Sendable, Equatable {
  /// A page or a sheet, as on the phone.
  case sheet
  /// In the place of the talk.
  case middle
  /// Beside the talk, one at a time: `width` while there is room, and never less than `least`.
  case beside(width: CGFloat = Size.panelWide, least: CGFloat = Size.panelLeast)
}

extension Surface {
  public static var opensAsPage: Bool { false }
  public static var place: SurfacePlace { .sheet }
}

@MainActor
public struct SurfaceContext {
  public let stage: Stage
}

public struct CardStatus: Sendable, Equatable {
  public var state: CardState
  public var outbox: OutboxState?
  /// The answer on this device that only the owner can send now, from before a new pairing or a restore.
  public var held: String?
  /// What that answer says, so that the owner sees what "Send again" sends.
  public var heldWords: String?
  public var link: LinkState
  public var draft: DraftState?
  public var action: ActionState?
  /// Why the daemon refused the last answer.
  public var refusal: ErrorCode?
  /// The edit itself, so an editor can tell a refusal of its save from one of another tap.
  public var refusedEdit: OutboxItem?
  /// The owner said no here, and the answer of another device was first.
  public var saidNo: Bool
  public var canApprove: Bool
  /// It stands in a try-out, where nobody signs (R-569).
  public var isTryOut: Bool
  /// Why the daemon takes no OK of this device here. A "no" it takes.
  public var noOK: String?
  /// Whether Messages can be opened with a text in it here. Else the text is copied, and the button says so.
  public var fillsInMessages: Bool
  public var now: Date

  public init(
    state: CardState = .open, outbox: OutboxState? = nil, held: String? = nil,
    heldWords: String? = nil, link: LinkState = .live, draft: DraftState? = nil,
    action: ActionState? = nil,
    refusal: ErrorCode? = nil, saidNo: Bool = false,
    canApprove: Bool = true, isTryOut: Bool = false, noOK: String? = nil,
    fillsInMessages: Bool = true, now: Date = Date()
  ) {
    self.state = state
    self.outbox = outbox
    self.held = held
    self.heldWords = heldWords
    self.link = link
    self.draft = draft
    self.action = action
    self.refusal = refusal
    self.saidNo = saidNo
    self.canApprove = canApprove
    self.isTryOut = isTryOut
    self.noOK = noOK
    self.fillsInMessages = fillsInMessages
    self.now = now
  }

  /// An answer to this card is on this device and not yet with the daemon.
  public var isWaiting: Bool {
    switch outbox {
    case .queued, .sending, .accepted, .held: true
    case .refused, .expired, .kept, nil: false
    }
  }
}

public enum ActionStyle: Sendable, Equatable {
  case main, plain, destructive
  /// One answer of several, drawn as a list.
  case choice
}

public struct CardAction: Sendable, Identifiable {
  public let id: String
  public let title: LocalizedStringResource
  /// Beside a word that is no caption but leads back or on.
  public let symbol: String?
  public let style: ActionStyle
  public let effect: ActionEffect
  /// Asked before the effect runs.
  public let confirm: LocalizedStringResource?
  /// Drawn on an expired card, where every other action is gone.
  public let afterExpiry: Bool
  /// Drawn on a card that has its answer, too, as Undo is for as long as the daemon keeps it on the card.
  public let afterAnswer: Bool
  /// It ends what the card is about. Its title says so, and is never "Not now".
  public let ends: Bool

  public init(
    id: String, title: LocalizedStringResource, symbol: String? = nil, style: ActionStyle = .plain,
    effect: ActionEffect, confirm: LocalizedStringResource? = nil, afterExpiry: Bool = false,
    afterAnswer: Bool = false, ends: Bool = false
  ) {
    self.id = id
    self.title = title
    self.symbol = symbol
    self.style = style
    self.effect = effect
    self.confirm = confirm
    self.afterExpiry = afterExpiry
    self.afterAnswer = afterAnswer
    self.ends = ends
  }

  /// The same in a try-out: it says that the owner would be asked, and nobody can press it.
  var wouldAsk: CardAction {
    CardAction(
      id: id, title: "Would ask you here", style: style, effect: effect, afterExpiry: afterExpiry,
      afterAnswer: afterAnswer)
  }
}

public struct CardAnswerBody: Sendable, Equatable {
  public let answer: JSONValue

  public init(_ answer: JSONValue) { self.answer = answer }
  public init(action: String, _ fields: JSONObject = [:]) {
    answer = .object(fields.merging(["action": .string(action)]) { $1 })
  }

  var action: String? {
    guard case .object(let fields) = answer, case .string(let action)? = fields["action"] else {
      return nil
    }
    return action
  }
}

public enum ActionEffect: Sendable {
  /// `POST /cards/{id}/answer`, through the outbox unless stopping a second opinion.
  case answer(CardAnswerBody)
  /// Another route: through the outbox, or only on a live, verified link.
  case queue(Mutation)
  /// With `orSign`, the sheet opens when the daemon says that this needs a signature.
  case now(Mutation, orSign: SigningRequest? = nil)
  /// It moves things that stand in a room: within 3 seconds, or not at all.
  case atHome(Mutation)
  /// It opens a way into the home or lets something heat there. The face is asked at once, and it goes at once (R-477).
  case openAtHome(HouseOpening)
  /// The text of a draft, as this revision has it, in the Messages of this device. The owner sends it there.
  case openInMessages(rev: Int)
  /// A post, an answer, a follow or a like on X's own page, filled in. The owner presses there.
  case openOnX(rev: Int)
  /// Words that the owner takes along to another app.
  case copy(String)
  /// An item of the outbox, by its id: sent once more, or dropped.
  case sendAgain(String)
  case discard(String)
  /// The signing sheet, the only way to the approval key.
  case sign(SigningRequest)
  case open(surface: String, [String: String])
  /// Leaves the app and may come back with one more effect.
  case system(any SystemAction)
}

/// One act on one thing at home, as the owner reads it and signs it.
public struct HouseOpening: Sendable, Equatable {
  public let part: PartId
  public let name: String
  public let setting: HouseSetting
  /// What stands beside the face: "Unlock Front door".
  public let reason: String

  public init(part: PartId, name: String, setting: HouseSetting, reason: String) {
    (self.part, self.name, self.setting, self.reason) = (part, name, setting, reason)
  }
}

public protocol SystemAction: Sendable {
  func run() async throws -> ActionEffect?
}

public enum SigningRequest: Sendable {
  case textOrder(TextWorkCard)
  case decision(VerifiedApproval, ApprovalDecision)
  case renewal(CardRecord)
  case owner(OwnerBody)
  /// All that was read from one account, which `name` names as the owner saw it. Its id would say nothing to them.
  case purge(OwnerPurge, of: String)
  /// Work that the owner did not just begin may use one of their plans, which `of` names as they saw it.
  case planLeave(OwnerPlanLeave, of: String)
  /// The Mac whose code was scanned.
  case device(OfferCode)
  /// Sheets of what a bot may do alone.
  case mandate([VerifiedOffer])
  /// One form, with every line that would be typed into it.
  case errand(VerifiedErrand)
  /// One call to a business. One signature, one dialling.
  case call(VerifiedCall)
  /// Several amounts of money, each a request of its own, with one look at the face for all.
  case limits([OwnerLimit])
  /// Prepare, verify, sign and decide.
  case draft(
    draftId: DraftId, rev: Int, target: SendTarget, text: String, signature: String? = nil)
}

extension ActionEffect {
  /// Needs the daemon now, so a queue is of no use.
  var needsLink: Bool {
    switch self {
    case .now, .atHome, .openAtHome, .sign, .openInMessages, .openOnX: true
    case .answer, .queue, .sendAgain, .discard, .open, .system, .copy: false
    }
  }

  /// The sheet of an approval opens without a key too: it says which device can sign (L35, rule 23).
  var needsApprovalKey: Bool {
    switch self {
    case .sign(.decision): false
    case .sign, .openAtHome: true
    default: false
    }
  }
}

/// What a module gets to draw with.
@MainActor
public struct CardContext {
  public let card: CardRecord
  public let status: CardStatus
  public let bot: BotFace
  public let stage: Stage
  /// A row between messages, and not the full screen.
  public let isInTalk: Bool
  /// How wide the box is that the module draws in. Nothing it draws is seen or tapped outside of that box. A bubble is
  /// only as wide as its content, so there it is the width that the content took.
  public let width: CGFloat
  public let textSize: DynamicTypeSize

  public init(
    card: CardRecord, status: CardStatus, bot: BotFace, stage: Stage, isInTalk: Bool = true,
    width: CGFloat = Size.column, textSize: DynamicTypeSize = .large
  ) {
    self.isInTalk = isInTalk
    self.card = card
    self.status = status
    self.bot = bot
    self.stage = stage
    self.width = width
    self.textSize = textSize
  }

  /// The card takes an answer now. A field or a switch that a module draws itself asks this.
  public var isOpen: Bool { status.state == .open && !status.isWaiting }

  /// The card on a screen of its own, where all of it is shown.
  public func open() { stage.open(card) }

  public func perform(_ effect: ActionEffect) {
    let stage = stage
    let card = card
    Task { await stage.perform(effect, card: card) }
  }
}

extension CardRecord {
  public var isSecondOpinion: Bool {
    guard createdBy == .engine, case .notice(let notice) = body else { return false }
    return notice.code == "second_opinion"
  }
}
