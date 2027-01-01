import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// A new bot in two steps: how it looks, then its name and its job in one sentence. It only collects; `make` gets what
/// the owner chose. One that begins as a starter has a look already, so it begins with the name.
public struct Maker: View {
  public struct Wish: Equatable, Sendable {
    public var shape = AvatarShape.bloom
    public var colour = AvatarColour.honey
    var picture: Sha256?
    public var name = ""
    public var job = ""
    public var spaces: [Slug] = ["personal"]
    var agent = AgentWish()

    public init() {}
    var look: BotFace {
      BotFace(slug: "", name: name, shape: shape, colour: colour, picture: picture)
    }
  }

  /// Why the last wish was not taken. It stands there until the owner changes the wish.
  struct Problem: Equatable {
    let words: String
    /// A name that is free, when the one of the wish is not.
    var name: String?
    let wish: Wish
  }

  private let suggestions: [String]
  /// What a starter does. Nil for a bot of the owner's own.
  private let role: String?
  private let problem: Problem?
  private let isBusy: Bool
  private let isLive: Bool
  private let workspace: Workspace?
  /// The agents to pick from. Nil where none can be told.
  private let models: ModelPickerAnswer?
  @State private var choice = BotPictureChoice()
  private let startsWithName: Bool
  private let close: () -> Void
  private let make: (Wish) -> Void
  @State private var wish: Wish
  @State private var isNaming: Bool
  /// It looks up while the owner chooses and writes.
  @State private var hears = false
  @FocusState private var field: Field?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.dynamicTypeSize) private var textSize

  private enum Field { case name, job }

  public init(
    _ wish: Wish = Wish(), isNaming: Bool = false, suggestions: [String],
    close: @escaping () -> Void, make: @escaping (Wish) -> Void
  ) {
    self.init(
      wish, isNaming: isNaming, role: nil, suggestions: suggestions, problem: nil, isBusy: false,
      isLive: true, close: close, make: make)
  }

  init(
    _ wish: Wish, isNaming: Bool, role: String?, suggestions: [String], problem: Problem?,
    isBusy: Bool, isLive: Bool, workspace: Workspace? = nil, models: ModelPickerAnswer? = nil,
    close: @escaping () -> Void,
    make: @escaping (Wish) -> Void
  ) {
    _wish = State(initialValue: wish)
    _isNaming = State(initialValue: isNaming)
    startsWithName = isNaming
    self.role = role
    self.suggestions = suggestions
    self.problem = problem
    self.isBusy = isBusy
    self.isLive = isLive
    self.workspace = workspace
    self.models = models
    self.close = close
    self.make = make
  }

  public var body: some View {
    Group { if isNaming { naming } else { looks } }
      .background(Tint.canvas)
      .onChange(of: wish) { hears = true }
      .task(id: wish) {
        try? await Task.sleep(for: .seconds(1))
        if !Task.isCancelled { hears = false }
      }
  }

  private var state: AvatarState { hears ? .heard : .idle }

  private func turn(_ on: Bool) {
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) { isNaming = on }
  }

  // MARK: How it looks

  private var looks: some View {
    GeometryReader { room in
      ScrollView {
        VStack(spacing: Space.xl) {
          Group {
            if let workspace {
              BotPicturePicker(
                workspace: workspace, face: wish.look, state: state, size: Size.Avatar.maker,
                picture: $wish.picture, choice: choice)
            } else {
              Avatar(wish.look, state: state, size: Size.Avatar.maker)
            }
          }
          .padding(.top, Space.xxl + Space.l).padding(.horizontal, Space.page)
          Spacer(minLength: 0)
          // A picture has neither. They are there again with the drawn face.
          if wish.picture == nil {
            ShapePicker($wish.shape, colour: wish.colour)
            ColourPicker($wish.colour)
          }
        }
        .frame(minHeight: room.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        RoundButton("Close", "xmark", id: "maker.close") { startsWithName ? turn(true) : close() }
          .disabled(startsWithName && choice.preparing)
      }
    }
    .safeAreaInset(edge: .bottom, spacing: Space.xl) {
      StepButtons { Pill("Next", size: .large, id: "maker.next") { turn(true) } }
        .disabled(choice.preparing)
    }
  }

  // MARK: Its name and its job

  private var naming: some View {
    ScrollView {
      VStack(spacing: Space.m) {
        VStack(spacing: Space.ten) {
          Button {
            turn(false)
          } label: {
            Avatar(wish.look, state: state, size: Size.Avatar.pin, preview: choice.preview)
          }
          .buttonStyle(.plain).accessibilityLabel("Change how it looks")
          .accessibilityIdentifier("maker.look")
          TextField("Its name", text: $wish.name, axis: .vertical).textFieldStyle(.plain)
            .heroLetters()
            .multilineTextAlignment(.center).focused($field, equals: .name).submitLabel(.next)
            .onChange(of: wish.name) { _, now in
              // A field of more lines takes Return as a letter. Here it means "on".
              guard now.contains(where: \.isNewline) else { return }
              wish.name = now.filter { !$0.isNewline }
              field = .job
            }
            .onSubmit { field = .job }
            .padding(.horizontal, Space.page)
            .accessibilityIdentifier("maker.name")
          if let role {
            Text(MarkedText.attributed(role)).font(Letters.second).foregroundStyle(Tint.text2)
              .multilineTextAlignment(.center).padding(.horizontal, Space.page)
          }
        }
        TextField(
          role == nil
            ? "What should it do for you?" : "Anything it should know? You can skip this.",
          text: $wish.job, axis: .vertical
        )
        .takesClicks(across: Space.l, down: Space.m)
        .textFieldStyle(.plain).font(Letters.message).lineLimit(Self.lines)
        .padding(.horizontal, Space.l).padding(.vertical, Space.m).ground(.bubble)
        .focused($field, equals: .job)
        .accessibilityIdentifier("maker.job")
        .padding(.horizontal, Space.page).padding(.top, Space.tight)
        if !suggestions.isEmpty { ideas }
        place
        if let models, !models.agents.isEmpty {
          AgentPicks(wish: wish.agent, models: models) { wish.agent = $0 }
            .padding(.horizontal, Space.page).padding(.top, Space.m)
        }
        if textSize.isAccessibilitySize { foot.padding(.top, Space.l) }
      }
      .foregroundStyle(Tint.ink)
      .padding(.top, Space.xl).padding(.bottom, Space.page)
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        RoundButton("Back", "chevron.left", id: "maker.back") {
          startsWithName ? close() : turn(false)
        }
      }
    }
    .safeAreaInset(edge: .bottom) {
      if !textSize.isAccessibilitySize { foot.padding(.bottom, Space.s) }
    }
    .onAppear {
      // A starter has all that it needs, and what it does would be behind the keyboard.
      if role == nil { field = name.isEmpty ? .name : .job }
    }
  }

  private var ideas: some View {
    ScrollView(.horizontal) {
      HStack(spacing: Space.s) {
        ForEach(suggestions, id: \.self) { words in
          Pill(.pale, id: "maker.suggestion") {
            wish.job = [wish.job, words + "."].filter { !$0.isEmpty }.joined(separator: " ")
          } words: {
            Text(verbatim: words)
          }
        }
      }
      .padding(.horizontal, Space.page)
    }
    .scrollIndicators(.hidden)
  }

  private var place: some View {
    Sentence(alignment: .center) {
      Text("It works in")
      InlinePill(NewBotWords.spaces(wish.spaces), id: "maker.spaces") {
        ForEach(Self.places, id: \.self) { spaces in
          Button(NewBotWords.spaces(spaces)) { wish.spaces = spaces }
        }
      }
    }
    .font(Letters.message)
    .padding(.horizontal, Space.page)
  }

  private var foot: some View {
    StepButtons {
      if let note {
        Text(verbatim: note).font(Letters.second).foregroundStyle(Tint.text2)
          .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
          .accessibilityIdentifier("maker.note")
      }
      if let free = shown?.name {
        Pill(.pale, size: .large, id: "maker.other_name") {
          wish.name = free
        } words: {
          Text("Call it \(free)")
        }
      }
      Pill(size: .large, id: "maker.make") {
        field = nil
        make(chosen)
      } words: {
        Text(isBusy ? "One moment" : name.isEmpty ? "Make it" : "Make \(name)")
      }
      .disabled(!canMake)
    }
  }

  // MARK: What holds it up

  private var shown: Problem? { problem?.wish == chosen ? problem : nil }

  private var note: String? {
    if !isLive { return "Your Mac cannot be reached. The bot can be made when it is back." }
    if nameIsTooLong { return "This name is too long. It can have \(Self.longestName) letters." }
    if extra > 0 {
      return "This is \(extra) \(extra == 1 ? "letter" : "letters") too long for a start. "
        + "You can tell your bot more when it is there."
    }
    return shown?.words
  }

  private var canMake: Bool {
    isLive && !isBusy && !name.isEmpty && !nameIsTooLong && extra <= 0
      && (role != nil || !chosen.job.isEmpty) && shown?.name == nil
  }

  private var chosen: Wish {
    var chosen = wish
    chosen.name = name
    chosen.job = wish.job.trimmingCharacters(in: .whitespacesAndNewlines)
    return chosen
  }

  private var name: String { wish.name.trimmingCharacters(in: .whitespacesAndNewlines) }
  // Counted as the Mac counts.
  private var nameIsTooLong: Bool { name.unicodeScalars.count > Self.longestName }
  private var extra: Int { chosen.job.unicodeScalars.count - Self.longestJob }

  private static let lines = 1...6
  private static let longestName = 40
  private static let longestJob = 900
  private static let places: [[Slug]] =
    SignInFlow.usualSpaces.map { [$0] } + [SignInFlow.usualSpaces]
}
