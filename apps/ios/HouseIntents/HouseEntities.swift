import AppIntents
import XinuShared

/// Something at home that goes on and off. What needs a signature is not offered.
struct SwitchEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Light or Plug"
  static let defaultQuery = SwitchQuery()

  let id: String
  let name: String
  let room: String?

  init(_ part: ShownHouse.Part) { (id, name, room) = (part.id, part.name, part.room) }

  var displayRepresentation: DisplayRepresentation {
    if let room {
      DisplayRepresentation(title: "\(name)", subtitle: "\(room)")
    } else {
      DisplayRepresentation(title: "\(name)")
    }
  }
}

struct SwitchQuery: EntityStringQuery {
  @Dependency private var door: HouseDoor

  func entities(for identifiers: [String]) async throws -> [SwitchEntity] {
    await all().filter { identifiers.contains($0.id) }
  }
  func entities(matching string: String) async throws -> [SwitchEntity] {
    await all().filter { $0.name.localizedStandardContains(string) }
  }
  func suggestedEntities() async throws -> [SwitchEntity] { await all() }

  private func all() async -> [SwitchEntity] {
    await door.read()?.parts.filter { $0.act == .switches }.map(SwitchEntity.init) ?? []
  }
}

struct LockEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Lock"
  static let defaultQuery = LockQuery()

  let id: String
  let name: String

  init(_ part: ShownHouse.Part) { (id, name) = (part.id, part.name) }

  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct LockQuery: EntityStringQuery {
  @Dependency private var door: HouseDoor

  func entities(for identifiers: [String]) async throws -> [LockEntity] {
    await all().filter { identifiers.contains($0.id) }
  }
  func entities(matching string: String) async throws -> [LockEntity] {
    await all().filter { $0.name.localizedStandardContains(string) }
  }
  func suggestedEntities() async throws -> [LockEntity] { await all() }

  private func all() async -> [LockEntity] {
    await door.read()?.parts.filter { $0.act == .locks }.map(LockEntity.init) ?? []
  }
}

struct SceneEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Scene"
  static let defaultQuery = SceneQuery()

  let id: String
  let name: String

  init(_ scene: ShownHouse.Scene) { (id, name) = (scene.id, scene.name) }

  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct SceneQuery: EntityStringQuery {
  @Dependency private var door: HouseDoor

  func entities(for identifiers: [String]) async throws -> [SceneEntity] {
    await all().filter { identifiers.contains($0.id) }
  }
  func entities(matching string: String) async throws -> [SceneEntity] {
    await all().filter { $0.name.localizedStandardContains(string) }
  }
  func suggestedEntities() async throws -> [SceneEntity] { await all() }

  private func all() async -> [SceneEntity] {
    await door.read()?.scenes.map(SceneEntity.init) ?? []
  }
}
