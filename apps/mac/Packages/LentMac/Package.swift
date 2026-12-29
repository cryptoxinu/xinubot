// swift-tools-version: 6.4
import PackageDescription

// What a further Mac of the owner needs to lend one program or its screen for a piece of work (R-730). The hands and the eyes
// are those of the bot's own Mac.
let package = Package(
  name: "LentMac",
  platforms: [.macOS("27.0")],
  products: [.library(name: "LentMac", targets: ["LentMac"])],
  dependencies: [.package(path: "../HelperCore"), .package(path: "../OwnMac")],
  targets: [
    .target(
      name: "LentMac",
      dependencies: [
        .product(name: "GuestCore", package: "OwnMac"),
        .product(name: "HostLine", package: "HelperCore"),
        .product(name: "MacCore", package: "OwnMac"),
      ],
      path: "Sources"),
    .testTarget(
      name: "LentMacTests",
      dependencies: [
        "LentMac", .product(name: "GuestCore", package: "OwnMac"),
        .product(name: "HelperTestSupport", package: "HelperCore"),
        .product(name: "MacCore", package: "OwnMac"),
      ],
      path: "Tests"),
  ]
)
