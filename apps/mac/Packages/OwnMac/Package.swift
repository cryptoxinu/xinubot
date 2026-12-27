// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "OwnMac",
  platforms: [.macOS("27.0")],
  products: [
    .library(name: "OwnMac", targets: ["OwnMac"]),
    // What Xinu Host needs too: the messages and the files, without the virtualization of macOS.
    .library(name: "MacCore", targets: ["MacCore"]),
    // The helper inside the guest.
    .library(name: "GuestCore", targets: ["GuestCore"]),
  ],
  dependencies: [.package(path: "../HelperCore")],
  targets: [
    .target(name: "MacCore", path: "Sources/MacCore"),
    .target(
      name: "OwnMac",
      dependencies: ["MacCore", .product(name: "HelperCore", package: "HelperCore")],
      path: "Sources/OwnMac"),
    .target(
      name: "GuestCore",
      dependencies: ["MacCore", .product(name: "HelperCore", package: "HelperCore")],
      path: "Sources/GuestCore"),
    .testTarget(
      name: "OwnMacTests",
      dependencies: [
        "GuestCore", "MacCore", "OwnMac",
        .product(name: "HelperCore", package: "HelperCore"),
        .product(name: "HelperTestSupport", package: "HelperCore"),
      ],
      path: "Tests"),
  ]
)
