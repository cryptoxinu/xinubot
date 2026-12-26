// swift-tools-version: 6.4
import PackageDescription

// What draws the screens that bots compose. It links nothing of the signing sheet, nothing that holds a key and nothing
// that reaches the network: `PackageGraphTests` watches the first, and what a tap asks for leaves through one protocol.
let package = Package(
  name: "XinuKit",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [.library(name: "XinuKit", targets: ["XinuKit"])],
  dependencies: [
    .package(path: "../Look"), .package(path: "../XinuProtocol"),
    .package(path: "../XinuPlatform"),
  ],
  targets: [
    .target(
      name: "XinuKit",
      dependencies: [
        "Look", "XinuProtocol", .product(name: "XinuCompat", package: "XinuPlatform"),
      ]),
    .testTarget(name: "XinuKitTests", dependencies: ["XinuKit", "Look"], exclude: ["Pictures"]),
  ],
  swiftLanguageModes: [.v6])
