import Foundation

enum StockModule: String, CaseIterable, Identifiable, Sendable {
    case stocktakes, lots, maintenance
    var id: String { rawValue }
    var title: String {
        switch self {
        case .stocktakes: L10n.text("ops_stocktakes_title")
        case .lots: L10n.text("ops_lots_title")
        case .maintenance: L10n.text("ops_maintenance_title")
        }
    }
    var symbol: String {
        switch self {
        case .stocktakes: "checklist"
        case .lots: "shippingbox"
        case .maintenance: "wrench.and.screwdriver"
        }
    }
}

struct StockOperations: Decodable, Sendable {
    struct Permissions: Decodable, Sendable {
        let manage, price, export: Bool
    }
    struct Item: Decodable, Identifiable, Sendable {
        let id, name, aliases: String
        let mode, sku, barcode, serial, currency: String?
        let container: Bool
        var title: String { opsJoin(name, sku ?? barcode ?? serial) }
        var codes: String { opsJoin(id, name, sku, barcode, serial, aliases) }
    }
    struct Session: Decodable, Identifiable, Sendable {
        let id, title, kind, state, lead, createdAt: String
        let blind: Bool
        let toleranceUnits: Int
        let tolerancePercent: Double
        let participants: [String]
    }
    struct Line: Decodable, Identifiable, Sendable {
        let id, resourceId, label, code, note: String
        let locationName, lotNumber, countedBy, countedAt, approvedBy, approvedAt: String?
        let counted, expected: Int?
        let version: Int
        let stale, review, serialized: Bool
        var pendingApproval: Bool { review && approvedBy == nil }
        var subtitle: String { opsJoin(locationName ?? L10n.text("ops_unassigned"), lotNumber, code) }
        var delta: Int? {
            guard let actual = counted, let expected else { return nil }
            return actual - expected
        }
    }
    struct Lot: Decodable, Identifiable, Sendable {
        let id, resourceId, number, supplier: String
        let expiresOn, currency: String?
        let minimum: Int
        let unitPriceCents: Int?
        var expired: Bool { expiresOn.map { $0 < operationDate() } ?? false }
        var soon: Bool { !expired && (expiresOn.map { $0 <= operationDate(Date().addingTimeInterval(30 * 86400)) } ?? false) }
    }
    struct Balance: Decodable, Sendable {
        let lotId: String
        let locationResourceId: String?
        let quantity: Int
    }
    struct Entry: Decodable, Identifiable, Sendable {
        let id, kind, actor, note, recipient, createdAt: String
        let locationResourceId: String?
        let delta: Int
    }
    struct Template: Decodable, Identifiable, Sendable {
        let id, title, meterUnit: String
        let checklist: [String]
        let intervalDays: Int
        let meterInterval: Int?
    }
    struct Unit: Decodable, Identifiable, Sendable {
        let id, resourceId, code: String
    }
    struct Plan: Decodable, Identifiable, Sendable {
        let id, resourceId, templateId, dueOn, state, assignee: String
        let unitId: String?
        let meter, version: Int
        let nextMeter, costCents: Int?
        var held: Bool { state == "repair" || state == "retest" }
        var due: Bool {
            state != "archived" && (held || dueOn <= operationDate() || (nextMeter.map { meter >= $0 } ?? false))
        }
    }
    struct Report: Decodable, Identifiable, Sendable {
        struct Point: Decodable, Sendable {
            let ok: Bool
            let point, value: String
        }
        let id, performedOn, actor, kind, assignee, note: String
        let results: [Point]
        let meter: Int
        let costCents: Int?
        let currency: String?
    }
    let subject: String
    let permissions: Permissions
    let items: [Item]
    let sessions: [Session]?
    let lines: [Line]?
    let lots: [Lot]?
    let balances: [Balance]?
    let entries: [Entry]?
    let templates: [Template]?
    let units: [Unit]?
    let plans: [Plan]?
    let reports: [Report]?

    func location(_ id: String?) -> String {
        guard let id else { return L10n.text("ops_unassigned") }
        return items.first { $0.id == id }?.name ?? id
    }
    func template(_ plan: Plan) -> Template? { templates?.first { $0.id == plan.templateId } }
    func unit(_ plan: Plan) -> Unit? { units?.first { $0.id == plan.unitId } }
    func available(_ lot: Lot) -> [Balance] { (balances ?? []).filter { $0.lotId == lot.id && $0.quantity > 0 } }
}

func opsJoin(_ values: String?...) -> String {
    values.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
}

func operationDate(_ date: Date = Date()) -> String {
    date.ISO8601Format(.iso8601.year().month().day())
}

func operationSearch(_ raw: String) -> String {
    if let url = URL(string: raw), let link = InventoryLink(url: url) {
        return (link.unitID ?? link.resourceID).uuidString.lowercased()
    }
    return ResourceCodeParser.parse(raw).resourceID?.uuidString.lowercased() ?? raw.trimmingCharacters(in: .whitespacesAndNewlines)
}

struct OperationReceipt: Decodable, Sendable { let id: String }

struct OperationError: LocalizedError {
    let code: String
    init(_ code: String) { self.code = code }
    var errorDescription: String? { operationError(code) }
}

func operationFailure(_ error: Error) -> String {
    if case APIClientError.http(let status, let message, _, _) = error {
        return operationError(status == 403 ? "forbidden" : message)
    }
    if error is OperationError { return error.localizedDescription }
    return L10n.text("ops_errors_failed")
}

struct OperationRetry {
    private var body: Data?
    private var key = UUID()
    mutating func key(for command: Data) -> UUID {
        if command != body {
            body = command
            key = UUID()
        }
        return key
    }
}
func operationCaption(_ key: String) -> String {
    switch key {
    case "all": L10n.text("ops_all")
    case "create": L10n.text("ops_save")
    case "count": L10n.text("ops_stocktakes_actual")
    case "template": L10n.text("ops_maintenance_newtemplate")
    case "plan": L10n.text("ops_maintenance_newplan")
    case "inspect": L10n.text("ops_maintenance_actioninspect")
    case "defect": L10n.text("ops_maintenance_actiondefect")
    case "archive": L10n.text("ops_maintenance_actionarchive")
    case "import": L10n.text("ops_maintenance_import")
    case "meter": L10n.text("ops_maintenance_meter")
    case "unit": L10n.text("ops_maintenance_unit")
    case "recount": L10n.text("ops_stocktakes_recount")
    case "pending": L10n.text("ops_stocktakes_pending")
    case "full": L10n.text("ops_stocktakes_full")
    case "cycle": L10n.text("ops_stocktakes_cycle")
    case "spot": L10n.text("ops_stocktakes_spot")
    case "open": L10n.text("ops_stocktakes_open")
    case "paused": L10n.text("ops_stocktakes_paused")
    case "closed": L10n.text("ops_stocktakes_closed")
    case "cancelled": L10n.text("ops_stocktakes_cancelled")
    case "review": L10n.text("ops_stocktakes_review")
    case "stale": L10n.text("ops_stocktakes_stale")
    case "approve": L10n.text("ops_stocktakes_approve")
    case "close": L10n.text("ops_stocktakes_close")
    case "pause": L10n.text("ops_stocktakes_pause")
    case "cancel": L10n.text("ops_stocktakes_cancel")
    case "resume": L10n.text("ops_stocktakes_resume")
    case "receipt": L10n.text("ops_lots_receipt")
    case "issue": L10n.text("ops_lots_issue")
    case "transfer": L10n.text("ops_lots_transfer")
    case "waste": L10n.text("ops_lots_waste")
    case "allocate": L10n.text("ops_lots_allocate")
    case "release": L10n.text("ops_lots_release")
    case "remaining": L10n.text("ops_lots_remaining")
    case "low": L10n.text("ops_lots_low")
    case "expired": L10n.text("ops_lots_expired")
    case "soon": L10n.text("ops_lots_soon")
    case "active": L10n.text("ops_maintenance_active")
    case "mine": L10n.text("ops_maintenance_mine")
    case "due": L10n.text("ops_maintenance_due")
    case "scheduled": L10n.text("ops_maintenance_scheduled")
    case "repair": L10n.text("ops_maintenance_repair")
    case "retest": L10n.text("ops_maintenance_retest")
    case "archived": L10n.text("ops_maintenance_archived")
    case "pass": L10n.text("ops_maintenance_pass")
    case "fail": L10n.text("ops_maintenance_fail")
    case "assign": L10n.text("ops_maintenance_assign")
    case "actionmeter": L10n.text("ops_maintenance_actionmeter")
    case "actionassign": L10n.text("ops_maintenance_actionassign")
    case "actionarchive": L10n.text("ops_maintenance_actionarchive")
    case "actionrepair": L10n.text("ops_maintenance_actionrepair")
    case "actioninspect": L10n.text("ops_maintenance_actioninspect")
    case "actiondefect": L10n.text("ops_maintenance_actiondefect")
    case "newimport": L10n.text("ops_maintenance_newimport")
    case "lotCount": L10n.text("ops_lots_count")
    default: key
    }
}

func operationError(_ key: String) -> String {
    switch key {
    case "invalid": L10n.text("ops_errors_invalid")
    case "failed": L10n.text("ops_errors_failed")
    case "forbidden": L10n.text("ops_errors_forbidden")
    case "conflict": L10n.text("ops_errors_conflict")
    case "duplicate": L10n.text("ops_errors_duplicate")
    case "LOT_STOCK_CONFLICT": L10n.text("ops_errors_lot_stock_conflict")
    case "INSPECTION_HOLD": L10n.text("ops_errors_inspection_hold")
    case "empty": L10n.text("ops_errors_empty")
    case "missing": L10n.text("ops_errors_missing")
    case "serialized": L10n.text("ops_errors_serialized")
    case "recipient": L10n.text("ops_errors_recipient")
    case "sameLocation": L10n.text("ops_errors_samelocation")
    case "noteRequired": L10n.text("ops_errors_noterequired")
    case "shortage": L10n.text("ops_errors_shortage")
    case "priceRange": L10n.text("ops_errors_pricerange")
    case "unknownMember": L10n.text("ops_errors_unknownmember")
    case "incomplete": L10n.text("ops_errors_incomplete")
    case "stale": L10n.text("ops_errors_stale")
    case "serializedCount": L10n.text("ops_errors_serializedcount")
    case "lead": L10n.text("ops_errors_lead")
    case "state": L10n.text("ops_errors_state")
    case "unitRequired": L10n.text("ops_errors_unitrequired")
    case "future": L10n.text("ops_errors_future")
    case "meterBackwards": L10n.text("ops_errors_meterbackwards")
    case "assignee": L10n.text("ops_errors_assignee")
    case "checklist": L10n.text("ops_errors_checklist")
    case "csv": L10n.text("ops_errors_csv")
    default: L10n.text("ops_errors_failed")
    }
}
