import SwiftUI
import XinuCards
import XinuCompat

/// A new bot in two steps: how it looks, then its name and its job in one sentence. It only collects; `make` gets what
/// the owner chose.
public struct Maker: View {
  public struct Wish: Equatable, Sendable {
    public var shape = AvatarShape.bloom
    public var colour = AvatarColour.honey
    public var name = ""
    public var job = ""

    public init() {}
    var look: BotLook { BotLook(slug: "", name: name, shape: shape, colour: colour) }
  }

  private let suggestions: [String]
  private let close: () -> Void
  private let make: (Wish) -> Void
  @State private var wish: Wish
  @State private var isNaming: Bool
  /// It looks up while the owner chooses and writes.
  @State private var hears = false
  @FocusState private var field: Field?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  private enum Field { case name, job }

  public init(
    _ wish: Wish = Wish(), isNaming: Bool = false, suggestions: [String],
    close: @escaping () -> Void, make: @escaping (Wish) -> Void
  ) {
    _wish = State(initialValue: wish)
    _isNaming = State(initialValue: isNaming)
    self.suggestions = suggestions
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
          Avatar(wish.look, state: state, size: Size.Avatar.maker).padding(
            .top, Space.xxl + Space.l)
          Spacer(minLength: 0)
          ShapePicker($wish.shape, colour: wish.colour)
          ColourPicker($wish.colour)
        }
        .frame(minHeight: room.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar { RoundButton("Close", "xmark", id: "maker.close", action: close) }
    }
    .safeAreaInset(edge: .bottom, spacing: Space.xl) {
      StepButtons { Pill("Next", size: .large, id: "maker.next") { turn(true) } }
    }
  }

  // MARK: Its name and its job

  private var naming: some View {
    ScrollView {
      VStack(spacing: Space.m) {
        VStack(spacing: Space.ten) {
          Avatar(wish.look, state: state, size: Size.Avatar.pin)
          TextField("Its name", text: $wish.name).textFieldStyle(.plain).heroLetters()
            .multilineTextAlignment(.center).focused($field, equals: .name).submitLabel(.next)
            .onSubmit { field = .job }
            .accessibilityIdentifier("maker.name")
        }
        TextField("What should it do for you?", text: $wish.job, axis: .vertical)
          .textFieldStyle(.plain).font(Letters.message).lineLimit(Self.lines)
          .padding(.horizontal, Space.l).padding(.vertical, Space.m).ground(.bubble)
          .focused($field, equals: .job)
          .accessibilityIdentifier("maker.job")
          .padding(.horizontal, Space.page).padding(.top, Space.tight)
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
      .foregroundStyle(Tint.ink)
      .padding(.top, Space.xl).padding(.bottom, Space.page)
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar { RoundButton("Back", "chevron.left", id: "maker.back") { turn(false) } }
    }
    .safeAreaInset(edge: .bottom) {
      StepButtons {
        Pill(size: .large, id: "maker.make") {
          make(wish)
        } words: {
          Text(name.isEmpty ? "Make it" : "Make \(name)")
        }
        .disabled(name.isEmpty)
      }
      .padding(.bottom, Space.s)
    }
    .onAppear { field = name.isEmpty ? .name : .job }
  }

  private var name: String { wish.name.trimmingCharacters(in: .whitespacesAndNewlines) }
  private static let lines = 1...6
}
