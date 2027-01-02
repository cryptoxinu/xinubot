// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "HelperCore",
  platforms: [.macOS("27.0")],
  products: [
    .library(name: "HelperCore", targets: ["HelperCore"]),
    // The channel and the clock, for a program that has no other part of Xinu Host in it: those of the bot's Mac.
    .library(name: "HostLine", targets: ["HostLine"]),
    .library(name: "HelperTestSupport", targets: ["HelperTestSupport"]),
    .library(name: "MediaWork", targets: ["MediaWork"]),
  ],
  dependencies: [
    .package(path: "../../../shared/Packages/XinuProtocol"), .package(path: "../Installations"),
  ],
  targets: [
    .target(
      name: "HelperCore",
      dependencies: [
        "HostLine", .product(name: "Installations", package: "Installations"),
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
        .product(name: "XinuVaultBox", package: "XinuProtocol"),
      ],
      path: "Sources"
    ),
    .target(name: "HostLine", path: "HostLine"),
    .target(name: "MediaWork", path: "MediaWork"),
    .executableTarget(name: "MediaTool", dependencies: ["MediaWork"], path: "MediaTool"),
    .target(name: "HelperTestSupport", dependencies: ["HelperCore"], path: "TestSupport"),
    .testTarget(
      name: "HelperCoreTests",
      dependencies: [
        "HelperCore", "HelperTestSupport", "MediaWork", "MediaTool",
        .product(name: "Installations", package: "Installations"),
      ],
      path: "Tests"),
  ]
)
