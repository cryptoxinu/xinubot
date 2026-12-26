import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// One thing of the house: its symbol in a disc, its name and one line that says how it is. A tap sets it, a hold opens
/// it, and both answer at once.
public struct RoomsTile: View {
  private let look: TileLook
  private let ground: HouseGround
  private let tap: () -> Void
  private let open: () -> Void
  @State private var taps = 0

  public init(
    _ look: TileLook, ground: HouseGround = .page, tap: @escaping () -> Void,
    open: @escaping () -> Void
  ) {
    self.look = look
    self.ground = ground
    self.tap = tap
    self.open = open
  }

  public var body: some View {
    Button {
      taps += 1
      tap()
    } label: {
      TileFace(look: look, ground: ground)
    }
    .buttonStyle(HoldStyle(hold: open))
    .sensoryFeedback(.impact(weight: .light), trigger: taps)
    .houseSpeech(look, tap: tap, open: open)
    .accessibilityIdentifier("tile.\(look.name)")
  }
}

/// The tile of a thing that a card names. A touch on what was said moves nothing: a tap and a hold both open the thing.
public struct NamedTile: View {
  private let model: RoomsModel?
  private let part: HouseCardPart
  private let card: String

  public init(_ part: HouseCardPart, on card: String, model: RoomsModel?) {
    self.part = part
    self.card = card
    self.model = model
  }

  public var body: some View {
    RoomsTile(model?.look(of: part) ?? TileLook(part), ground: .card) {
      model?.open(part.id, on: card)
    } open: {
      model?.open(part.id, on: card)
    }
    .standsUnder(model, part.id, on: card)
    // On the Mac the opened thing goes with its tile. The sheet of the phone stays.
    .onDisappear {
      guard !Compat.isPhone, let model, model.opened == part.id, model.openedOn == card else {
        return
      }
      model.opened = nil
    }
  }
}

/// How a tile looks, without what it does.
struct TileFace: View {
  let look: TileLook
  let ground: HouseGround

  var body: some View {
    HStack(spacing: Space.ten) {
      KindDisc(look.symbol, look.look, isWaiting: look.isWaiting)
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: look.name).font(Letters.second.medium).foregroundStyle(Tint.ink)
        StateLine(look: look)
      }
      .multilineTextAlignment(.leading)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.horizontal, Space.m).padding(.vertical, Space.ten)
    .frame(maxWidth: .infinity, minHeight: Size.House.tile, maxHeight: .infinity)
    .houseGround(ground)
  }
}

/// The state in words, with the colour of a lamp or the sign of a thing that does not answer before it.
struct StateLine: View {
  let look: TileLook

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.xs) {
      if let light = look.light { LampDot(light) }
      if look.isSilent {
        Image(systemName: HouseIcon.silent).font(Letters.caption).accessibilityHidden(true)
      }
      Text(verbatim: look.line)
    }
    .font(Letters.small).foregroundStyle(Tint.text2)
  }
}

extension View {
  /// What VoiceOver says of a thing and does with it, wherever the thing stands.
  func houseSpeech(
    _ look: TileLook, tap: @escaping () -> Void, open: @escaping () -> Void
  ) -> some View {
    accessibilityElement(children: .ignore)
      .accessibilityLabel(look.spoken)
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { tap() }
      .accessibilityActions {
        if look.switches { Button("Switch", action: tap) }
        Button("Open", action: open)
      }
      // What did not happen is said, also when the finger is somewhere else by then.
      .onChange(of: look.isNote ? look.spokenLine : nil) { _, words in
        if let words { AccessibilityNotification.Announcement("\(look.name). \(words)").post() }
      }
  }
}
