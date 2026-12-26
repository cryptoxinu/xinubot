#if DEBUG
  import Look
  import SwiftUI
  import XinuFeatures

  /// Pages whose data no contract has yet, filled with samples, so that the design can be seen and judged. Nothing in
  /// the app leads here.
  public enum DemoPage: String {
    case look = "sample.look"
    case name = "sample.name"
    case bot = "sample.bot"
    case you = "sample.you"
    case lookAlike = "sample.lookalike"

    @MainActor @ViewBuilder public var view: some View {
      switch self {
      case .look:
        Maker(suggestions: Self.jobs) {
        } make: { _ in
        }
      case .name:
        Maker(Self.pantry, isNaming: true, suggestions: Self.jobs) {
        } make: { _ in
        }
      case .bot: SampleBot()
      case .you: SampleYou()
      case .lookAlike:
        Tint.canvas.ignoresSafeArea().sheet(isPresented: .constant(true)) {
          LookAlikeSheet(
            name: "Northbank", asking: "northbenk.example", belongs: "northbank.example",
            story:
              "One letter differs. A mail sent Ledger there. Your login has not left the vault."
          ) {
          } insist: {
          }
          .sheetLook()
        }
      }
    }

    private static let jobs = ["Use what’s in the fridge", "No fish", "Under 90 EUR a week"]
    private static let pantry: Maker.Wish = {
      var wish = Maker.Wish()
      wish.name = "Pantry"
      wish.job =
        "Plan dinners for the week, keep the shopping list, and order the usual on Fridays."
      return wish
    }()
  }

  private struct SampleBot: View {
    private let poppy = BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)

    var body: some View {
      ScrollView {
        VStack(spacing: Space.page) {
          Hero(
            poppy, title: Text(verbatim: "Poppy"),
            line: Text(
              verbatim:
                "Runs your day: mail, calendar, errands. Asks before it spends or sends."))
          PageCards {
            PageCard("book.closed", "Memory", line: "214 things, 3 new this week", id: "memory") {}
            PageCard("repeat", "Routines", line: "4. Next: morning brief, 8:00", id: "routines") {}
            PageCard(
              "bolt", "Can do", line: "12 things. Learnt “Book a table” yesterday", id: "can_do"
            ) {}
            PageCard("waveform", "Voice", line: "Warm and brief. Calm.", id: "voice") {}
            PageCard("display", "Computer", line: "In use for 2 minutes", id: "computer") {
            } mark: {
              Avatar(poppy, state: .working, size: Size.Avatar.sentence)
            }
            PageCard(
              "key.horizontal", "May use", line: "Mail, calendar and 2 vault items", id: "may_use"
            ) {}
          }
        }
        .padding(.top, Space.xl)
      }
      .safeAreaBar(edge: .top, spacing: 0) {
        HeaderBar {
          RoundButton("Back", "chevron.left", id: "header.back") {}
        } trailing: {
          RoundButton("More", "ellipsis", id: "bot.menu") {}
        }
        .padding(.bottom, Space.tight)
      }
      .background(Tint.canvas)
    }
  }

  private struct SampleYou: View {
    @State private var isOpen = true
    private let bots = [
      BotFace(slug: "mara", name: "Mara", shape: .spark, colour: .tangerine),
      BotFace(slug: "ledger", name: "Ledger", shape: .hex, colour: .leaf),
      BotFace(slug: "atlas", name: "Atlas", shape: .drop, colour: .teal),
    ]

    var body: some View {
      Tint.canvas.ignoresSafeArea().sheet(isPresented: $isOpen) {
        ScrollView {
          VStack(alignment: .leading, spacing: Space.page) {
            Text("You").titleLetters().padding(.horizontal, Space.page)
            PageCards {
              PageCard("tray", "Needs you", line: "3 things wait", id: "needs") {
              } mark: {
                AvatarStack(bots: bots, size: Size.Avatar.sentence)
              }
              PageCard(
                "lock", "Vault", line: "9 items. Bots may use 4 without asking.", id: "vault"
              ) {}
              PageCard("repeat", "Routines", line: "7. Next at 18:00", id: "routines") {}
              PageCard("lightbulb", "Ideas", line: "5 new", id: "ideas") {}
              PageCard("cpu", "Models", line: "31.20 EUR this month", id: "models") {}
              PageCard("link", "Connections", line: "Mail, calendar and 4 more", id: "links") {}
              PageCard(
                "display", "This Mac", line: "Everything works. Connected directly.", id: "mac"
              ) {}
              PageCard(
                "faceid", "This phone", line: "Face ID is on. Previews are off.", id: "device"
              ) {}
            }
          }
          .padding(.top, Space.xxl)
        }
        .presentationDetents([.large]).sheetLook()
      }
    }
  }
#endif
