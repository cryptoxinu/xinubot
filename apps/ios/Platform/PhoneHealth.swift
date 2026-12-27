import Foundation
import HealthKit
import XinuPlatform

/// The one place that reads Apple Health: four kinds, only to read, and out of it comes one value for each day (R-642).
struct PhoneHealth: DayNumbers {
  private let store: HKHealthStore

  /// Nil on a device without Apple Health.
  init?() {
    guard HKHealthStore.isHealthDataAvailable() else { return nil }
    store = HKHealthStore()
  }

  private static func type(of number: DayNumber) -> HKSampleType {
    switch number {
    case .steps: HKQuantityType(.stepCount)
    case .sleep: HKCategoryType(.sleepAnalysis)
    case .pulse: HKQuantityType(.restingHeartRate)
    case .training: HKObjectType.workoutType()
    }
  }

  private static func types(of numbers: [DayNumber]) -> Set<HKObjectType> {
    Set(numbers.map { type(of: $0) as HKObjectType })
  }

  func wasAsked(for numbers: [DayNumber]) async -> Bool {
    await withCheckedContinuation { said in
      store.getRequestStatusForAuthorization(toShare: [], read: Self.types(of: numbers)) {
        status, _ in
        said.resume(returning: status == .unnecessary)
      }
    }
  }

  func ask(for numbers: [DayNumber]) async throws {
    try await store.requestAuthorization(toShare: [], read: Self.types(of: numbers))
  }

  func read(_ number: DayNumber, of days: [CalendarDay]) async throws -> [DayValue] {
    let type = Self.type(of: number)
    // The owner can open recent days alone. An earlier one is then not known, and a day that begins before it only in
    // part.
    let earliest = try await store.earliestAuthorizedSampleDate(for: [type])[type]
    let days = days.filter { day in
      let start = number == .sleep ? day.night.start : day.time.start
      return earliest.map { start >= $0 } ?? true
    }
    guard let first = days.first, let last = days.last else { return [] }
    let value: (CalendarDay) -> Int?
    switch number {
    case .steps:
      let sums = try await statistics(.stepCount, .cumulativeSum, first, last)
      value = { sums.statistics(for: $0.noon)?.sumQuantity()?.rounded(.count()) }
    case .pulse:
      let averages = try await statistics(.restingHeartRate, .discreteAverage, first, last)
      let beats = HKUnit.count().unitDivided(by: .minute())
      value = { averages.statistics(for: $0.noon)?.averageQuantity()?.rounded(beats) }
    case .sleep:
      let nights = try await asleep(from: first.night.start, to: last.night.end)
      value = { $0.night.minutes(coveredBy: nights) }
    case .training:
      let workouts = try await workouts(from: first.time.start, to: last.time.end)
      value = { $0.time.minutes(coveredBy: workouts) }
    }
    // Zero says nothing by itself: a phone that lay at home wrote nothing down.
    return days.map { day in
      DayValue(day: day.name, value: value(day).flatMap { $0 > 0 ? $0 : nil })
    }
  }

  /// Health counts what a watch and a phone both have once.
  private func statistics(
    _ kind: HKQuantityTypeIdentifier, _ options: HKStatisticsOptions, _ first: CalendarDay,
    _ last: CalendarDay
  ) async throws -> HKStatisticsCollection {
    let when = HKQuery.predicateForSamples(withStart: first.time.start, end: last.time.end)
    return try await HKStatisticsCollectionQueryDescriptor(
      predicate: .quantitySample(type: HKQuantityType(kind), predicate: when), options: options,
      anchorDate: first.time.start, intervalComponents: DateComponents(day: 1)
    ).result(for: store)
  }

  private func asleep(from start: Date, to end: Date) async throws -> [DateInterval] {
    let when = HKQuery.predicateForSamples(withStart: start, end: end)
    let samples = try await HKSampleQueryDescriptor(
      predicates: [.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: when)],
      sortDescriptors: []
    ).result(for: store)
    let asleep = Set(HKCategoryValueSleepAnalysis.allAsleepValues.map(\.rawValue))
    return samples.filter { asleep.contains($0.value) }.map(\.span)
  }

  private func workouts(from start: Date, to end: Date) async throws -> [DateInterval] {
    let when = HKQuery.predicateForSamples(withStart: start, end: end)
    return try await HKSampleQueryDescriptor(
      predicates: [.workout(when)], sortDescriptors: []
    ).result(for: store).map(\.span)
  }
}

extension HKSample {
  fileprivate var span: DateInterval { DateInterval(start: startDate, end: endDate) }
}

extension HKQuantity {
  fileprivate func rounded(_ unit: HKUnit) -> Int { Int(doubleValue(for: unit).rounded()) }
}

extension CalendarDay {
  /// Surely inside the day, also when the clocks change.
  fileprivate var noon: Date { time.start.addingTimeInterval(time.duration / 2) }
}
