import Foundation
import XCTest
import PDFKit
@testable import Inventory

final class StockOperationsTests: XCTestCase {
    private func body(_ draft: StockOperationDraft, points: [String] = []) throws -> [String: Any] {
        let data = try draft.command(points: points)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    func testBlindCountHidesExpectedAndDelta() throws {
        let json = #"""
        {"subject":"team","permissions":{"manage":true,"price":false,"export":false},"items":[],
        "lines":[{"id":"l","resourceId":"r","label":"A","code":"","note":"","counted":0,"expected":null,"version":3,
        "review":false,"stale":false,"serialized":false}]}
        """#
        let snapshot = try JSONDecoder().decode(StockOperations.self, from: Data(json.utf8))
        let line = try XCTUnwrap(snapshot.lines?.first)
        XCTAssertNil(line.expected)
        XCTAssertNil(line.delta)
        XCTAssertEqual(line.counted, 0)
        var draft = StockOperationDraft(.stocktakes, "count", id: line.id, version: line.version)
        XCTAssertThrowsError(try draft.command())
        draft.amount = "0"
        let post = try body(draft)
        XCTAssertEqual(post["version"] as? Int, 3)
        XCTAssertEqual(post["counted"] as? Int, 0)
        XCTAssertNil(post["expected"])
    }

    func testSpotScopeAndParticipants() throws {
        var draft = StockOperationDraft(.stocktakes, "create", resource: "item")
        draft.name = "Cycle"
        draft.percent = "0,75"
        draft.participants = "one@example.org, two@example.org"
        draft.blind = true
        let post = try body(draft)
        XCTAssertEqual(post["kind"] as? String, "spot")
        XCTAssertEqual(post["tolerancePercent"] as? Double, 0.75)
        XCTAssertEqual(post["resourceIds"] as? [String], ["item"])
        XCTAssertEqual(post["participants"] as? [String], ["one@example.org","two@example.org"])
        XCTAssertTrue(post["locationResourceId"] is NSNull)
        draft.selected = []
        XCTAssertThrowsError(try draft.command())
    }

    func testLotValueAndIdempotency() throws {
        var draft = StockOperationDraft(.lots, "create", resource: "item")
        draft.name = "B-23"
        draft.price = "12,99"
        draft.kind = "allocate"
        XCTAssertEqual(try body(draft)["unitPriceCents"] as? Int, 1299)
        XCTAssertTrue(try body(draft)["expiresOn"] is NSNull)
        var retry = OperationRetry()
        let key = try retry.key(for: draft.command())
        XCTAssertEqual(try retry.key(for: draft.command()), key)
        draft.amount = "2"
        XCTAssertNotEqual(try retry.key(for: draft.command()), key)
        draft.price = "1.999"
        XCTAssertThrowsError(try draft.command())
        var move = StockOperationDraft(.lots, "transfer", id: "lot")
        XCTAssertThrowsError(try move.command())
        move.location = "shelf"
        XCTAssertTrue(try body(move)["destination"] is NSNull)
    }

    func testInspectionRequiresEachPointAndFailureNote() throws {
        var draft = StockOperationDraft(.maintenance, "inspect", id: "p", version: 5)
        let points = ["A","B"]
        draft.results[0] = true
        XCTAssertThrowsError(try draft.command(points: points))
        draft.results[1] = false
        XCTAssertThrowsError(try draft.command(points: points))
        draft.note = "Crack"
        draft.values[1] = "3 mm"
        XCTAssertEqual(try body(draft, points: points)["version"] as? Int, 5)
        let checks = try XCTUnwrap(try body(draft, points: points)["results"] as? [[String: Any]])
        XCTAssertEqual(checks[1]["value"] as? String, "3 mm")
        XCTAssertEqual(checks[1]["ok"] as? Bool, false)
    }

    func testMeterTriggersBeforeDateAndArchivedPlanStaysClosed() throws {
        func plan(_ state: String) throws -> StockOperations.Plan {
            let json = """
            {"id":"p","resourceId":"r","templateId":"t","dueOn":"2099-01-01","state":"\(state)",
             "assignee":"team","meter":100,"nextMeter":100,"version":1}
            """
            return try JSONDecoder().decode(StockOperations.Plan.self, from: Data(json.utf8))
        }
        XCTAssertTrue(try plan("scheduled").due)
        XCTAssertFalse(try plan("archived").due)
        XCTAssertTrue(try plan("retest").held)
        XCTAssertEqual(operationDate(Date(timeIntervalSince1970: 0)), "1970-01-01")
    }

    @MainActor func testReportPaginatesAndKeepsBlindValuesEmpty() throws {
        let line = #"""
        {"id":"l","resourceId":"r","label":"A","code":"","note":"inspection","counted":0,"expected":null,"version":3,
        "review":false,"stale":false,"serialized":false}
        """#
        let json = """
        {"subject":"team","permissions":{"manage":true,"price":false,"export":true},"items":[],
        "lines":[\(Array(repeating: line, count: 100).joined(separator: ","))]}
        """
        let data = try JSONDecoder().decode(StockOperations.self, from: Data(json.utf8))
        let report = OperationExport(data: data, module: .stocktakes, id: "s", pdf: true)
        XCTAssertEqual(Array(report.rows[1][4...6]), ["", "0", ""])
        let pdf = try XCTUnwrap(PDFDocument(data: report.pdfData()))
        XCTAssertGreaterThan(pdf.pageCount, 1)
        XCTAssertTrue(pdf.page(at: pdf.pageCount - 1)?.string?.contains("inspection") == true)
    }

    func testCsvQuotesAndRestrictsFormulaCells() {
        XCTAssertEqual(OperationExport.csvField("=2+2"), "\"'=2+2\"")
        XCTAssertEqual(OperationExport.csvField("B\"2"), "\"B\"\"2\"")
        XCTAssertEqual(OperationExport.csvField("-3"), "\"-3\"")
    }
}
