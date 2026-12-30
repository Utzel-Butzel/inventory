import SwiftUI
import UIKit
import CoreText

struct OperationExport: Identifiable {
    let id = UUID()
    let filename: String
    let rows: [[String]]

    init(data: StockOperations, module: StockModule, id: String, pdf: Bool = false) {
        filename = "\(module.rawValue)-\(id)." + (pdf ? "pdf" : "csv")
        var table = [[String]]()
        switch module {
        case .stocktakes:
            let title = data.sessions?.first { $0.id == id }?.title ?? ""
            table.append([L10n.text("ops_stocktakes_title"), L10n.text("ops_item"), L10n.text("ops_location"), L10n.text("ops_number"), L10n.text("ops_stocktakes_expected"), L10n.text("ops_stocktakes_actual"),
                          L10n.text("ops_stocktakes_delta"), L10n.text("ops_stocktakes_counter"), L10n.text("ops_date"), L10n.text("ops_stocktakes_approver"), L10n.text("ops_stocktakes_approvaltime"), L10n.text("ops_note")])
            for l in data.lines ?? [] {
                table.append([title, l.label, l.locationName ?? "", l.lotNumber ?? "", l.expected.map(String.init) ?? "",
                              l.counted.map(String.init) ?? "", l.delta.map(String.init) ?? "", l.countedBy ?? "",
                              l.countedAt ?? "", l.approvedBy ?? "", l.approvedAt ?? "", l.note])
            }
        case .lots:
            let lot = data.lots?.first { $0.id == id }
            let name = data.location(lot?.resourceId)
            table.append([L10n.text("ops_number"), L10n.text("ops_item"), L10n.text("ops_lots_supplier"), L10n.text("ops_lots_expiry"), L10n.text("ops_date"), L10n.text("ops_booking"), L10n.text("ops_location"), L10n.text("ops_quantity"),
                          L10n.text("ops_lots_recipient"), L10n.text("ops_actor"), L10n.text("ops_note")])
            for e in data.entries ?? [] {
                table.append([lot?.number ?? "", name, lot?.supplier ?? "", lot?.expiresOn ?? "", e.createdAt,
                              operationCaption(e.kind == "count" ? "lotCount" : e.kind), data.location(e.locationResourceId),
                              String(e.delta), e.recipient, e.actor, e.note])
            }
        case .maintenance:
            let plan = data.plans?.first { $0.id == id }
            let name = data.location(plan?.resourceId)
            let unit = plan.flatMap { data.unit($0)?.code } ?? ""
            let title = plan.flatMap { data.template($0)?.title } ?? ""
            table.append([L10n.text("ops_maintenance_template"), L10n.text("ops_item"), L10n.text("ops_maintenance_unit"), L10n.text("ops_date"), L10n.text("ops_status"), L10n.text("ops_actor"),
                          L10n.text("ops_maintenance_assignee"), L10n.text("ops_maintenance_meter"), L10n.text("ops_note"), L10n.text("ops_maintenance_results")] +
                         (data.permissions.price ? [L10n.text("ops_maintenance_cost")] : []))
            for r in data.reports ?? [] {
                let checks = r.results.map { opsJoin($0.point, $0.ok ? L10n.text("ops_maintenance_pass") : L10n.text("ops_maintenance_fail"), $0.value) }
                var row = [title, name, unit, r.performedOn, operationCaption(r.kind), r.actor, r.assignee, String(r.meter),
                           r.note, checks.joined(separator: "\n")]
                if data.permissions.price { row.append(opsJoin(r.costCents.map { String(describing: Decimal($0) / 100) }, r.currency)) }
                table.append(row)
            }
        }
        rows = table
    }

    @MainActor func pdfData() -> Data {
        let bounds = CGRect(x: 0, y: 0, width: 595, height: 842)
        let path = CGPath(rect: bounds.insetBy(dx: 38, dy: 42), transform: nil)
        let content = NSMutableAttributedString(string: "")
        for (index, row) in rows.enumerated() {
            let font = index == 0 ? UIFont.boldSystemFont(ofSize: 12) : UIFont.systemFont(ofSize: 11)
            content.append(NSAttributedString(string: row.joined(separator: " · ") + "\n\n", attributes: [.font: font]))
        }
        let framesetter = CTFramesetterCreateWithAttributedString(content)
        return UIGraphicsPDFRenderer(bounds: bounds).pdfData { renderer in
            var start = 0
            while start < content.length {
                renderer.beginPage()
                let context = renderer.cgContext
                context.textMatrix = .identity
                context.translateBy(x: 0, y: bounds.height)
                context.scaleBy(x: 1, y: -1)
                let frame = CTFramesetterCreateFrame(framesetter, CFRange(location: start, length: 0), path, nil)
                CTFrameDraw(frame, context)
                let length = CTFrameGetVisibleStringRange(frame).length
                guard length > 0 else { break }
                start += length
            }
        }
    }

    static func csvField(_ value: String) -> String {
        let start = value.trimmingCharacters(in: .whitespacesAndNewlines).first
        let prefix = start.map { "=+-@".contains($0) } == true && Int(value) == nil ? "'" : ""
        return "\"" + prefix + value.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }
}

struct OperationShare: UIViewControllerRepresentable {
    let report: OperationExport
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(report.id.uuidString + "-" + report.filename)
        let bytes: Data
        if url.pathExtension == "pdf" {
            bytes = report.pdfData()
        } else {
            let csv = "\u{FEFF}" + report.rows.map { $0.map(OperationExport.csvField).joined(separator: ";") }.joined(separator: "\r\n")
            bytes = Data(csv.utf8)
        }
        let item: Any
        do {
            try bytes.write(to: url, options: [.atomic, .completeFileProtection])
            item = url
        } catch { item = bytes }
        let controller = UIActivityViewController(activityItems: [item], applicationActivities: nil)
        controller.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: url) }
        return controller
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
