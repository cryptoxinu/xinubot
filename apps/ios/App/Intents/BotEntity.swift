#if SURFACES
  import AppIntents
  import XinuProtocol

  /// A bot by its name, for Siri and the Shortcuts app.
  struct BotEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Bot"
    static let defaultQuery = BotQuery()

    let id: Slug
    let name: String

    init(_ bot: BotRecord) { (id, name) = (bot.slug, bot.name) }

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
  }

  /// Reads the list on this phone. There is nothing in it while the phone is locked or belongs to no Mac.
  struct BotQuery: EntityStringQuery {
    @Dependency private var desk: IntentDesk

    func entities(for identifiers: [Slug]) async throws -> [BotEntity] {
      await all().filter { identifiers.contains($0.id) }
    }

    func entities(matching string: String) async throws -> [BotEntity] {
      await all().filter { $0.name.localizedStandardContains(string) }
    }

    func suggestedEntities() async throws -> [BotEntity] { await all() }

    private func all() async -> [BotEntity] { await desk.bots().map(BotEntity.init) }
  }
#endif
