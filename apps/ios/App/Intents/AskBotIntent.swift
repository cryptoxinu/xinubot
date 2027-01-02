#if SURFACES
  import AppIntents
  import XinuProtocol

  /// "Ask my bot": the words go to the bot, and what it says comes back. An answer that needs the owner opens the app.
  struct AskBotIntent: AppIntent {
    static let title: LocalizedStringResource = "Ask a Bot"
    static let description = IntentDescription(
      "Sends your words to a bot and says its answer. What needs your approval opens the app.")
    static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]
    /// On the phone itself: a watch or a speaker nearby is not enough.
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    @Parameter(title: "Bot", description: "Without one it is your first bot.")
    var bot: BotEntity?

    @Parameter(
      title: "Words", description: "What you say to the bot. Without them you are asked.",
      inputConnectionBehavior: .never)
    var text: String?

    @Parameter(
      title: "Text to Look At",
      description:
        "Something for the bot to read, such as a page. It does not count as your words.",
      inputConnectionBehavior: .connectToPreviousIntentResult)
    var quoted: String?

    @Dependency private var desk: IntentDesk

    static var parameterSummary: some ParameterSummary {
      Summary("Ask \(\.$bot) \(\.$text)") { \.$quoted }
    }

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult & ReturnsValue<String?> & ProvidesDialog {
      let words: TextBlock
      // A previous action may have filled the field. Only the answer to our own question is known to be spoken here.
      let isHanded = text?.isBlank == false
      if let text, isHanded {
        words = TextBlock(text: text, inputKind: .typed)
      } else {
        words = TextBlock(
          text: try await $text.requestValue("What do you want to say?"), inputKind: .spoken)
      }
      guard !words.text.isBlank else {
        return .result(value: String?.none, dialog: "Nothing was sent.")
      }
      let reply = await desk.ask(words, quoted: quoted, of: bot?.id, isHanded: isHanded)
      if let link = reply.link {
        do {
          try await continueInForeground("\(reply.words)", alwaysConfirm: false)
          desk.open(link)
        } catch {
          // The owner stays where they are. It waits in the app all the same.
        }
      }
      return .result(value: reply.answer, dialog: "\(reply.words)")
    }
  }

  /// Quick capture: the app opens at the talk, with the words in its field. Only a tap there sends them.
  struct WriteToBotIntent: AppIntent {
    static let title: LocalizedStringResource = "Write to a Bot"
    static let description = IntentDescription(
      "Opens the talk with a bot and puts your words into the field. You send them yourself.")
    static let supportedModes: IntentModes = .foreground(.immediate)
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication

    @Parameter(title: "Bot", description: "Without one it is your first bot.")
    var bot: BotEntity?

    @Parameter(
      title: "Words", description: "They can be left out.", inputConnectionBehavior: .never)
    var text: String?

    @Parameter(
      title: "Text to Look At",
      description:
        "Something for the bot to read, such as a page. It does not count as your words.",
      inputConnectionBehavior: .connectToPreviousIntentResult)
    var quoted: String?

    @Dependency private var desk: IntentDesk

    static var parameterSummary: some ParameterSummary {
      Summary("Write \(\.$text) to \(\.$bot)") { \.$quoted }
    }

    init() {}

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog {
      let isThere = await desk.write(text ?? "", quoted: quoted, to: bot?.id)
      return .result(
        dialog: isThere
          ? "It is not sent yet." : "There is no talk for this yet. Begin one in Xinu Bot.")
    }
  }

  extension String {
    fileprivate var isBlank: Bool { allSatisfy(\.isWhitespace) }
  }
#endif
