import Foundation

struct StockOperationDraft: Identifiable {
    let id = UUID()
    let module: StockModule
    let action: String
    let recordID: String
    let version: Int
    var name = "", note = "", supplier = "", recipient = "", amount = "", price = "", minimum = "0"
    var resource = "", unit = "", location = "", destination = "", kind = "receipt"
    var date = Date(), hasExpiry = false, blind = false
    var participants = "", tolerance = "0", percent = "0", selected: Set<String> = []
    var template = "", assignee = "", meter = "0", interval = "", days = "365"
    var meterUnit = L10n.text("ops_maintenance_hours"), checklist = ""
    var results: [Int: Bool] = [:]
    var values: [Int: String] = [:]

    init(_ module: StockModule, _ action: String, id: String = "", version: Int = 0, resource: String? = nil) {
        self.module = module
        self.action = action
        self.recordID = id
        self.version = version
        self.resource = resource ?? ""
        if module == .stocktakes {
            kind = resource == nil ? "full" : "spot"
            if let resource { selected.insert(resource) }
        }
        if module == .lots { amount = "1" }
    }

    var title: String {
        if action == "create" { return module == .lots ? L10n.text("ops_lots_new") : L10n.text("ops_stocktakes_new") }
        if action == "import" { return L10n.text("ops_maintenance_newimport") }
        if module == .maintenance && !recordID.isEmpty { return operationCaption("action" + action) }
        return operationCaption(action)
    }

    static func whole(_ value: String, minimum: Int = 0, maximum: Int = 2_000_000_000) throws -> Int {
        guard let n = Int(value), (minimum...maximum).contains(n) else { throw OperationError("invalid") }
        return n
    }

    static func cents(_ value: String) throws -> Int {
        guard value.wholeMatch(of: /[0-9]+([.,][0-9]{1,2})?/) != nil,
              let n = Decimal(string: value.replacingOccurrences(of: ",", with: "."), locale: Locale(identifier: "en_US_POSIX")),
              n <= 20_000_000 else { throw OperationError("invalid") }
        return NSDecimalNumber(decimal: n * 100).intValue
    }

    static func isoDay(_ date: Date) -> String {
        let local = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", local.year!, local.month!, local.day!)
    }

    func command(points: [String] = []) throws -> Data {
        func nullable(_ value: String) -> Any { value.isEmpty ? NSNull() as Any : value }
        func required(_ value: String, _ reason: String = "invalid") throws -> String {
            let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { throw OperationError(reason) }
            return text
        }
        var body: [String: Any] = ["action": action]
        if !recordID.isEmpty { body["id"] = recordID }
        switch module {
        case .stocktakes:
            if action == "create" {
                guard let pct = Double(percent.replacingOccurrences(of: ",", with: ".")), (0...100).contains(pct)
                else { throw OperationError("invalid") }
                if kind == "spot" && selected.isEmpty { throw OperationError("empty") }
                body["title"] = try required(name)
                body["blind"] = blind
                body["kind"] = kind
                body["toleranceUnits"] = try Self.whole(tolerance)
                body["tolerancePercent"] = pct
                body["locationResourceId"] = nullable(location)
                body["resourceIds"] = kind == "spot" ? selected.sorted() : []
                body["participants"] = participants.split { ",;\n".contains($0) }
                    .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
            } else if ["count", "approve", "recount"].contains(action) {
                body["version"] = version
                if action == "count" {
                    body["counted"] = try Self.whole(amount)
                    body["note"] = note
                }
            }
        case .lots:
            body["quantity"] = try Self.whole(amount, minimum: 1)
            body["locationResourceId"] = nullable(location)
            body["note"] = try ["release", "waste"].contains(action) ? required(note, "noteRequired") : note
            if action == "create" {
                body["number"] = try required(name)
                body["resourceId"] = try required(resource)
                body["kind"] = kind
                body["expiresOn"] = hasExpiry ? Self.isoDay(date) as Any : NSNull()
                body["supplier"] = supplier
                body["minimum"] = try Self.whole(minimum)
                body["unitPriceCents"] = price.isEmpty ? NSNull() as Any : try Self.cents(price)
            }
            if action == "issue" { body["recipient"] = try required(recipient, "recipient") }
            if action == "transfer" {
                guard location != destination else { throw OperationError("sameLocation") }
                body["destination"] = nullable(destination)
            }
        case .maintenance:
            if action == "template" {
                body["title"] = try required(name)
                body["intervalDays"] = try Self.whole(days, minimum: 1, maximum: 3650)
                body["meterUnit"] = try required(meterUnit)
                body["meterInterval"] = interval.isEmpty ? NSNull() as Any : try Self.whole(interval, minimum: 1)
                let checks = checklist.components(separatedBy: .newlines)
                    .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                guard (1...80).contains(checks.count) else { throw OperationError("checklist") }
                body["checklist"] = checks
            } else {
                body["meter"] = try Self.whole(meter)
                if action == "plan" || action == "assign" { body["assignee"] = try required(assignee, "assignee") }
                if action == "plan" {
                    body["templateId"] = try required(template)
                    body["resourceId"] = try required(resource)
                    body["unitId"] = nullable(unit)
                    body["dueOn"] = Self.isoDay(date)
                } else {
                    body["version"] = version
                    body["costCents"] = price.isEmpty ? 0 : try Self.cents(price)
                    if action == "inspect" {
                        guard !points.isEmpty else { throw OperationError("checklist") }
                        body["results"] = try points.indices.map { index -> [String: Any] in
                            guard let ok = results[index] else { throw OperationError("checklist") }
                            return ["ok": ok, "value": values[index] ?? ""]
                        }
                    }
                    let needed = ["defect", "repair"].contains(action) || results.values.contains(false)
                    body["note"] = try needed ? required(note, "noteRequired") : note
                }
            }
        }
        return try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])
    }
}
