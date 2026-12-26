// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "XinuCards",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [
    .library(name: "XinuCards", targets: ["XinuCards"]),
    .library(name: "XinuCardsTesting", targets: ["XinuCardsTesting"]),
  ],
  dependencies: [
    .package(path: "../Look"), .package(path: "../XinuSeal"),
    .package(path: "../XinuProtocol"), .package(path: "../XinuPlatform"),
    .package(path: "../XinuSecurity"), .package(path: "../XinuStore"),
    .package(path: "../XinuSync"),
  ],
  targets: [
    .target(
      name: "XinuCards",
      dependencies: [
        "Look", "XinuProtocol", "XinuStore", "XinuSync",
        .product(name: "XinuCompat", package: "XinuPlatform"),
        .product(name: "XinuPlatform", package: "XinuPlatform"),
        .product(name: "XinuVerify", package: "XinuSecurity"),
      ]),
    // Draws every card of a module and looks for the colour of the mark on it. Empty in a release build.
    .target(
      name: "XinuCardsTesting",
      dependencies: [
        "XinuCards", "Look", "XinuSeal", "XinuProtocol", "XinuStore", "XinuSync",
        .product(name: "XinuPlatform", package: "XinuPlatform"),
      ],
      path: "Testing"),
    .testTarget(
      name: "XinuCardsTests",
      dependencies: [
        "XinuCards", "XinuCardsTesting", "XinuSeal",
        .product(name: "XinuCompat", package: "XinuPlatform"),
        .product(name: "XinuPlatform", package: "XinuPlatform"),
      ]),
  ],
  swiftLanguageModes: [.v6])
