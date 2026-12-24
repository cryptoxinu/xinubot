// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "XinuCards",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [.library(name: "XinuCards", targets: ["XinuCards"])],
  dependencies: [
    .package(path: "../XinuProtocol"), .package(path: "../XinuPlatform"),
    .package(path: "../XinuSecurity"), .package(path: "../XinuStore"),
    .package(path: "../XinuSync"),
  ],
  targets: [
    .target(
      name: "XinuCards",
      dependencies: [
        "XinuProtocol", "XinuStore", "XinuSync",
        .product(name: "XinuCompat", package: "XinuPlatform"),
        .product(name: "XinuPlatform", package: "XinuPlatform"),
        .product(name: "XinuVerify", package: "XinuSecurity"),
      ]),
    .testTarget(name: "XinuCardsTests", dependencies: ["XinuCards"]),
  ],
  swiftLanguageModes: [.v6])
