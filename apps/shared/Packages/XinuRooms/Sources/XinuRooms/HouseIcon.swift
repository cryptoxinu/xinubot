import XinuProtocol

/// The symbol of a thing by its kind, from the system's own set. No maker's mark and no picture of a product.
enum HouseIcon {
  static let silent = "wifi.slash"
  static let unknown = "exclamationmark.triangle"

  static func symbol(_ part: HousePart) -> String {
    switch part.kind {
    case .lock: part.told(.lock)?.word == "unlocked" ? "lock.open" : "lock"
    case .garage: part.position ?? 0 > 0 ? "door.garage.open" : "door.garage.closed"
    case .blind: part.position ?? 0 > 0 ? "blinds.horizontal.open" : "blinds.horizontal.closed"
    default: symbol(kind: part.kind, icon: part.icon, name: part.name)
    }
  }

  static func symbol(kind: HouseKind, icon: String, name: String = "") -> String {
    if icon.hasPrefix("runs:"), let runs = runs(String(icon.dropFirst(5))) { return runs }
    return switch kind {
    case .light:
      // A device says only that it is a light. What the owner calls it says which one.
      name.localizedCaseInsensitiveContains("strip")
        ? "light.strip.2"
        : name.localizedCaseInsensitiveContains("lamp") ? "lamp.table" : "lightbulb"
    case .plug: "powerplug.portrait"
    case .switch: "lightswitch.on"
    case .lock: "lock"
    case .garage: "door.garage.closed"
    case .gate: "door.sliding.left.hand.closed"
    case .thermostat: "thermometer.medium"
    case .blind: "blinds.horizontal.closed"
    case .speaker: "hifispeaker"
    case .fan: "fan"
    case .vacuum: "robotic.vacuum"
    case .sensor: "sensor"
    case .camera: "video"
    case .alarm: "shield"
    case .valve: "spigot"
    case .cooker: "cooktop"
    case .heater: "heater.vertical"
    case .siren: "light.beacon.max"
    case .other, .unknown: "square.dashed"
    }
  }

  static func symbol(heard thing: HouseCandidate) -> String {
    thing.kind.map { symbol(kind: $0, icon: "") } ?? "wifi.router"
  }

  /// What the owner says a plug runs, by a word in it. Nil for what has no symbol: it stays a plug.
  private static func runs(_ words: String) -> String? {
    symbols.first { words.localizedCaseInsensitiveContains($0.word) }?.symbol
  }

  static let symbols: [(word: String, symbol: String)] = [
    ("lamp", "lamp.table"), ("light", "lightbulb"), ("coffee", "cup.and.saucer"),
    ("kettle", "cup.and.saucer"), ("tv", "tv"), ("television", "tv"), ("fan", "fan"),
    ("fish", "fish"), ("computer", "desktopcomputer"), ("printer", "printer"),
    ("washing", "washer"), ("dryer", "dryer"), ("dishwasher", "dishwasher"),
    ("fridge", "refrigerator"), ("heater", "heater.vertical"), ("radio", "radio"),
    ("tree", "tree"),
  ]
}
