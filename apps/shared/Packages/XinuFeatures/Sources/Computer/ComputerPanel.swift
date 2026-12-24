import Look
import SwiftUI
import XinuCards

/// What a bot does on its computer right now. Lane L17 fills it from the host.
public struct ComputerWork: Sendable, Equatable {
  public struct Step: Sendable, Equatable {
    public let words: String
    public let state: StepRow.State

    public init(_ words: String, _ state: StepRow.State) {
      self.words = words
      self.state = state
    }
  }

  public let site: String
  public let steps: [Step]

  public init(site: String, steps: [Step]) {
    self.site = site
    self.steps = steps
  }
}

/// The bot's computer beside the talk, and over the whole window while the owner has it.
public struct ComputerPanel<Picture: View>: View {
  private let bot: BotLook
  private let state: AvatarState
  private let work: ComputerWork
  private let stop: () -> Void
  private let picture: Picture
  @Environment(Desk.self) private var desk

  public init(
    _ bot: BotLook, state: AvatarState, work: ComputerWork, stop: @escaping () -> Void,
    @ViewBuilder picture: () -> Picture
  ) {
    self.bot = bot
    self.state = state
    self.work = work
    self.stop = stop
    self.picture = picture()
  }

  private func expand() { desk.fill(true) }

  public var body: some View {
    if desk.isFull {
      TakeOver(bot: bot) {
        desk.fill(false)
      } handBack: {
        desk.fill(false)
      } picture: {
        picture
      } items: {
        Button("Stop", role: .destructive, action: stop)
      }
    } else {
      SidePanel(
        bot, state: state, title: Text("\(bot.name)’s computer"), line: Text(verbatim: work.site),
        expand: expand, close: desk.closePanel
      ) {
        ScreenPicture { picture }.padding(.top, Space.m)
          .accessibilityElement(children: .ignore)
          .accessibilityLabel("Live picture of \(work.site)")
          .accessibilityAddTraits(.isImage)
        VStack(alignment: .leading, spacing: Corner.tileSmall) {
          ForEach(Array(work.steps.enumerated()), id: \.offset) { _, step in
            StepRow(Text(verbatim: step.words), step.state, bot: bot)
          }
        }
        .padding(.horizontal, Space.xs).padding(.top, Corner.menu)
      } foot: {
        Pill("Take over", symbol: "cursorarrow", id: "computer.take_over") { desk.fill(true) }
        Spacer(minLength: 0)
        WordButton("Stop", .danger, id: "computer.stop", action: stop)
      }
    }
  }
}
