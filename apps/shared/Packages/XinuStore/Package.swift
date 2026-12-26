// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "XinuStore",
  platforms: [.iOS("27.0"), .macOS("27.0")],
  products: [.library(name: "XinuStore", targets: ["XinuStore"])],
  dependencies: [
    .package(path: "../XinuProtocol"),
    .package(path: "../XinuPlatform"),
    .package(url: "https://github.com/groue/GRDB.swift.git", exact: "7.12.1"),
  ],
  targets: [
    .target(
      name: "XinuStore",
      dependencies: [
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
        .product(name: "XinuPlatform", package: "XinuPlatform"),
        .product(name: "GRDB", package: "GRDB.swift"),
      ]),
    .testTarget(name: "XinuStoreTests", dependencies: ["XinuStore"]),
  ],
  swiftLanguageModes: [.v6]
)
