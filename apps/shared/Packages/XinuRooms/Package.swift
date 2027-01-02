// swift-tools-version: 6.4
import PackageDescription

// Rooms: the owner's devices at home, for both apps, the card `house` and the widget. It is the app's own page, so it
// links nothing of the kit that bots make views with.
let package = Package(
  name: "XinuRooms",
  defaultLocalization: "en",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [.library(name: "XinuRooms", targets: ["XinuRooms"])],
  dependencies: [
    .package(path: "../Look"), .package(path: "../XinuPlatform"),
    .package(path: "../XinuProtocol"), .package(path: "../XinuStore"),
    .package(path: "../XinuSync"),
  ],
  targets: [
    .target(
      name: "XinuRooms",
      dependencies: [
        "Look", "XinuProtocol", "XinuStore", "XinuSync",
        .product(name: "XinuPlatform", package: "XinuPlatform"),
        .product(name: "XinuCompat", package: "XinuPlatform"),
      ]),
    .testTarget(name: "XinuRoomsTests", dependencies: ["XinuRooms"], exclude: ["Pictures"]),
  ],
  swiftLanguageModes: [.v6]
)
