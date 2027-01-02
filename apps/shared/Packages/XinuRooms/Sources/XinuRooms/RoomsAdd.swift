import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// Adds a device: what is heard at home, the code it wants, and the new thing with its name and its room.
public struct RoomsAdd: View {
  public typealias Camera = @MainActor (@escaping (String) -> Void) -> AnyView

  private let rooms: RoomsModel
  private let camera: Camera?
  private let close: () -> Void
  @State private var model: AddingModel
  @State private var isTyping = false
  /// The camera may not look. Then the code is typed, and nothing points at one.
  @State private var isRefused = false

  /// `camera` hands over what it reads. The Mac has none, and the code is typed there.
  public init(rooms: RoomsModel, camera: Camera?, close: @escaping () -> Void) {
    self.init(
      rooms: rooms, model: rooms.left ?? AddingModel(rooms: rooms), camera: camera, close: close)
  }

  init(rooms: RoomsModel, model: AddingModel, camera: Camera?, close: @escaping () -> Void) {
    self.rooms = rooms
    self.camera = camera
    self.close = close
    _model = State(initialValue: model)
  }

  public var body: some View {
    ScrollView {
      AddingStep(
        rooms: rooms, model: model, camera: isRefused ? nil : camera, isTyping: $isTyping,
        close: close
      )
      .padding(.bottom, Space.xxl)
      .onPreferenceChange(CameraRefused.self) { if $0 { isRefused = true } }
    }
    .scrollBounceBehavior(.basedOnSize)
    .scrollDismissesKeyboard(.interactively)
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        if canGoBack {
          RoundButton("Back", "chevron.left", id: "add.back") {
            isTyping = false
            model.backToList()
          }
          .keyboardShortcut(.cancelAction)
        } else {
          RoundButton("Close", "xmark", id: "add.close", action: close)
            .keyboardShortcut(.cancelAction)
        }
        TitlePill(title)
      }
      .padding(.bottom, Space.tight)
    }
    .background(Tint.canvas)
    // Also when they have just said that this is their home: then it begins to listen.
    .task(id: rooms.view?.place) { if model.step == .list { await model.listen() } }
    .onAppear { rooms.left = nil }
    .onDisappear { model.close() }
    .accessibilityIdentifier("add")
  }

  private var canGoBack: Bool {
    switch model.step {
    case .steps, .code, .failed, .notKnown: true
    default: false
    }
  }

  private var title: LocalizedStringKey {
    if case .code(let thing?, _) = model.step, let kind = thing.kind {
      return "Add the \(HouseWords.kind(kind))"
    }
    return "Add a device"
  }
}

/// The page of the step at which the adding stands.
struct AddingStep: View {
  let rooms: RoomsModel
  let model: AddingModel
  let camera: RoomsAdd.Camera?
  @Binding var isTyping: Bool
  let close: () -> Void

  var body: some View {
    switch model.step {
    case .list: HeardList(rooms: rooms, model: model, button: button)
    case .steps(let app): steps(app)
    case .code(let thing, let app): code(thing, app)
    case .adding:
      Hero(
        .app, state: .working,
        title: model.isForButton ? Text("Press the button on the bridge") : Text("Adding it"),
        line: model.isForButton
          ? Text("It is the round one on top. I wait for it for 30 seconds.")
          : Text("This can take a minute. It goes on when you close this page.")
      )
      .padding(.horizontal, Space.page).padding(.top, Space.xxl).accessibilityElement(
        children: .combine
      )
      .accessibilityIdentifier("add.adding")
    case .notKnown:
      Hero(
        .app, state: .waiting, title: Text("Not known yet"),
        line: Text(
          "No word came back whether it is added. The app asks again as soon as there is a way to the server."
        )
      )
      .padding(.horizontal, Space.page).padding(.top, Space.xxl)
      .accessibilityElement(children: .combine).accessibilityIdentifier("add.not_known")
    case .added: AddedThings(rooms: rooms, model: model, close: close)
    case .failed(let words, _, _):
      VStack(spacing: Space.xl) {
        Hero(.app, state: .asleep, title: Text("Not added"), line: Text(verbatim: words))
          .accessibilityElement(children: .combine).accessibilityIdentifier("add.failed")
        Pill("Try again", size: .large, id: "add.again") {
          isTyping = false
          model.tryAgain()
        }
      }
      .padding(.horizontal, Space.page).padding(.top, Space.xxl)
    }
  }

  /// The words of the button that the last step names.
  private var button: String { camera == nil ? "Type the code" : "Scan the code" }

  private func steps(_ app: HomeApp) -> some View {
    VStack(alignment: .leading, spacing: Space.xl) {
      Text(verbatim: "Share it from \(app == .other ? "the app it lives in" : app.mid)")
        .font(Letters.heading).foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
      NumberedSteps(app.steps(button: button))
      Text("It stays in that app as well.").font(Letters.second).foregroundStyle(Tint.text2)
      Pill(
        LocalizedStringKey(button), symbol: camera == nil ? nil : "qrcode", size: .large,
        id: "add.code", action: model.askForCode)
    }
    .padding(.horizontal, Space.page).padding(.top, Space.l)
  }

  // MARK: The code

  @ViewBuilder private func code(_ thing: HouseCandidate?, _ app: HomeApp?) -> some View {
    if let camera, !isTyping {
      VStack(spacing: Space.page) {
        CodeWindow {
          camera { text in
            if case .code = model.step, let code = AddingModel.code(in: text) {
              model.add(thing, code: code)
            }
          }
          .accessibilityLabel("Camera, looking for the code")
        }
        codeWords("Point at the code", thing, app)
        WordButton("Type the eleven digits", .ink, id: "add.type") { isTyping = true }
      }
      .padding(.horizontal, Space.page).padding(.top, Space.s)
    } else {
      TypedCode(words: codeWords("Type the eleven digits", thing, app)) {
        model.add(thing, code: $0)
      }
      .padding(.horizontal, Space.page).padding(.top, Space.xl)
    }
  }

  private func codeWords(
    _ title: LocalizedStringKey, _ thing: HouseCandidate?, _ app: HomeApp?
  ) -> some View {
    VStack(spacing: Space.xs) {
      Text(title).font(Letters.heading).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      Text(verbatim: AddingModel.place(of: thing, from: app))
        .font(Letters.message).foregroundStyle(Tint.text2)
    }
    .multilineTextAlignment(.center)
  }
}

/// The field for a code. What is in it is gone as soon as it is on its way.
private struct TypedCode<Words: View>: View {
  let words: Words
  let add: (String) -> Void
  @State private var text = ""
  @FocusState private var isWriting: Bool

  var body: some View {
    let code = AddingModel.code(in: text)
    VStack(spacing: Space.page) {
      words
      CodeField("Eleven digits", text: $text, id: "add.digits") { send(code) }
        .focused($isWriting)
        // The Mac has no keyboard that would cover the page.
        .onAppear { if !Compat.isPhone { isWriting = true } }
      Pill("Add", size: .large, id: "add.send") { send(code) }.disabled(code == nil)
    }
  }

  private func send(_ code: String?) {
    guard let code else { return }
    text = ""
    add(code)
  }
}

// MARK: What is heard

private struct HeardList: View {
  let rooms: RoomsModel
  let model: AddingModel
  let button: String
  @Environment(\.newDevices) private var newDevices

  var body: some View {
    if let network = model.network, network.asks != .no {
      VStack(alignment: .leading, spacing: 0) {
        if !model.houses.isEmpty { house }
        HomeQuestion(model: rooms, network: network)
          .padding(.horizontal, Space.l).padding(.top, Space.l)
      }
    } else {
      heard
    }
  }

  private var heard: some View {
    VStack(alignment: .leading, spacing: 0) {
      if !model.houses.isEmpty { house }
      Text(verbatim: model.sentence).font(Letters.heading).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("add.sentence")
        .padding(.horizontal, Space.page).padding(.top, Space.l).padding(.bottom, Space.m)
      ForEach(model.new, id: \.key) { new($0).padding(.horizontal, Space.l).padding(.top, Space.s) }
      if !model.shared.isEmpty {
        ListRow(
          Text(verbatim: Self.shared(model.shared.count)),
          line: Text("In another home app. Share each from there.")
        ) {
          Tile("square.split.2x2")
        }
      }
      ForEach(model.others, id: \.key) { thing in
        ListRow(Text(verbatim: HouseWords.title(thing)), line: Text(verbatim: thing.says)) {
          Tile(HouseIcon.symbol(heard: thing))
        }
      }
      if let network = model.network {
        HomeAfterAll(model: rooms, network: network).padding(.horizontal, Space.page)
      } else if !model.isAway, !model.isDiscoveryOff {
        share
      }
      if let problem = model.problem {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
          .padding(.horizontal, Space.page).padding(.top, Space.l)
          .accessibilityIdentifier("add.problem")
      }
    }
  }

  /// In which house it is added.
  private var house: some View {
    Sentence {
      Text("Add it in").font(Letters.message).foregroundStyle(Tint.ink)
      InlinePill(model.houses.first { $0.home == model.home }?.name ?? "Home", id: "add.house") {
        ForEach(model.houses, id: \.name) { house in
          Button(house.name) { Task { await model.look(in: house.home) } }
        }
      }
    }
    .disabled(model.isListening)
    .padding(.horizontal, Space.page).padding(.top, Space.l)
  }

  /// "5 things that speak Matter"
  private static func shared(_ count: Int) -> String {
    count == 1 ? "1 thing that speaks Matter" : "\(count) things that speak Matter"
  }

  private func new(_ thing: HouseCandidate) -> some View {
    let all = model.together(thing)
    return VStack(alignment: .leading, spacing: Space.m) {
      TileRow(
        HouseIcon.symbol(heard: thing),
        title: Text(verbatim: HouseWords.isHere(all)),
        line: Text(verbatim: HouseWords.ownWords(all)))
      Acts {
        // A plain word and what acts beside or below it stand 20 apart.
        WordButton("Do not offer again", id: "add.not_mine") { model.putAway(thing) }
          .padding(.trailing, Space.xs).padding(.vertical, Space.s)
      } main: {
        Pill("Add", id: "add.yes") { model.choose(thing) }
      }
    }
    .padding(Space.l).ground(.card)
  }

  @ViewBuilder private var share: some View {
    if let newDevices {
      GroupLabel("A new device, out of its box")
      Button {
        model.takeNew(newDevices)
      } label: {
        ListRow(
          Text("Set it up with this iPhone"),
          line: Text("It gets your Wi-Fi over Bluetooth, and then your server adds it.")
        ) {
          Tile("iphone")
        } end: {
          Image(systemName: "chevron.right").font(Letters.chevron).foregroundStyle(Tint.faint)
            .accessibilityHidden(true)
        }
      }
      .buttonStyle(RowStyle())
      .accessibilityIdentifier("add.new")
    }
    GroupLabel("Share each from the app it lives in")
    ForEach(HomeApp.allCases, id: \.self) { app in
      Button {
        model.show(app)
      } label: {
        ListRow(Text(verbatim: app.name), isBeside: true) {
          Tile(app.symbol)
        } end: {
          Image(systemName: "chevron.right").font(Letters.chevron).foregroundStyle(Tint.faint)
            .accessibilityHidden(true)
        }
      }
      .buttonStyle(RowStyle())
      .accessibilityIdentifier("add.app.\(app)")
    }
    Pill(LocalizedStringKey(button), size: .large, id: "add.code", action: model.askForCode)
      .padding(.horizontal, Space.page).padding(.top, Space.l)
  }
}

// MARK: The new thing

private struct AddedThings: View {
  let rooms: RoomsModel
  let model: AddingModel
  let close: () -> Void
  @State private var asks: Ask?
  @State private var text = ""

  private struct Ask: Identifiable {
    enum What { case name, room }
    let part: PartId
    let what: What
    var id: String { "\(part) \(what)" }
  }

  var body: some View {
    let parts = model.added
    VStack(alignment: .leading, spacing: Space.l) {
      if parts.isEmpty {
        Text("Added. It has not said yet what it is, and stands in Rooms as soon as it does.")
          .font(Letters.heading).foregroundStyle(Tint.ink)
      }
      ForEach(parts, id: \.id) { part in
        VStack(alignment: .leading, spacing: Space.m) {
          sentence(part)
          TileFace(look: rooms.look(of: part), ground: .card)
          if let room = rooms.roomName(of: part) {
            Text(verbatim: "It is in Rooms, under \(room).").font(Letters.second)
              .foregroundStyle(Tint.text2).accessibilityIdentifier("add.where")
          }
        }
        .padding(Space.l).ground(.card)
      }
      if model.isByPhone {
        Text("iOS lists it too, in Settings, General, Matter Accessories.").font(Letters.second)
          .foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("add.ios")
      }
      if let words = model.alsoChanged {
        Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("add.also")
      }
      if let problem = model.problem {
        Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
      }
      Pill("Done", size: .large, id: "add.done", action: close)
    }
    .padding(.horizontal, Space.l).padding(.top, Space.l)
    .accessibilityElement(children: .contain).accessibilityIdentifier("add.added")
    .alert(asks?.what == .room ? "New room" : "What is it called?", isPresented: isAsking) {
      TextField("Name", text: $text)
      Button("Cancel", role: .cancel) {}
      Button("OK") { [asks, text] in
        guard let asks else { return }
        if asks.what == .room {
          model.move(asks.part, toNew: text)
        } else {
          model.rename(asks.part, text)
        }
      }
    }
  }

  private var isAsking: Binding<Bool> {
    Binding(get: { asks != nil }, set: { if !$0 { asks = nil } })
  }

  private func sentence(_ part: HousePart) -> some View {
    // The two pills stand 20 apart, for the word between them is no space for a finger.
    Sentence(gap: Space.tight, line: Size.touch + Space.m) {
      Text("Added:").font(Letters.note).foregroundStyle(Tint.ink)
      InlinePill(part.name, id: "add.name") {
        ForEach(HouseWords.names(part.kind).filter { $0 != part.name }, id: \.self) { name in
          Button(name) { model.rename(part.id, name) }
        }
        Button("Another name…") { ask(.name, part, part.name) }
      }
      Text(", in").font(Letters.note).foregroundStyle(Tint.ink)
      InlinePill(rooms.roomName(of: part) ?? "No room yet", id: "add.room") {
        ForEach((rooms.view?.rooms ?? []).filter { $0.home == part.home }, id: \.id) { room in
          Button(room.name) { model.move(part.id, to: room.id) }
        }
        Button("New room…") { ask(.room, part, "") }
      }
    }
  }

  private func ask(_ what: Ask.What, _ part: HousePart, _ before: String) {
    text = before
    asks = Ask(part: part.id, what: what)
  }
}
