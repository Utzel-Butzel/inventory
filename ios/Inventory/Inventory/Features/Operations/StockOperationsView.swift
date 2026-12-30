import SwiftUI

struct StockOperationLinks: View {
    @EnvironmentObject private var state: AppState
    var resource: String? = nil

    var body: some View {
        ForEach(StockModule.allCases.filter { state.canAccess($0) }) { module in
            NavigationLink {
                StockOperationsView(module: module, resource: resource)
                    .id(state.organizationContextIdentifier)
            } label: { Label(module.title, systemImage: module.symbol) }
        }
    }
}

struct OperationScanner: View {
    @Environment(\.dismiss) private var dismiss
    @StateObject private var camera = CameraService()
    let receive: (String) -> Void

    var body: some View {
        NavigationStack {
            ZStack {
                CameraPreview(camera: camera)
                switch camera.state {
                case .denied, .unavailable: Text(L10n.text("ops_scanner_error")).padding().background(.regularMaterial)
                default: EmptyView()
                }
            }
            .navigationTitle(L10n.text("ops_scan"))
            .toolbar { Button(L10n.text("ops_dismiss")) { dismiss() } }
            .onAppear {
                camera.scanningEnabled = true
                camera.onCode = { raw in
                    camera.scanningEnabled = false
                    camera.onCode = nil
                    receive(operationSearch(raw))
                    dismiss()
                }
                camera.start()
            }
            .onDisappear { camera.onCode = nil; camera.stop() }
        }
    }
}

struct StockOperationsView: View {
    @EnvironmentObject private var state: AppState
    let module: StockModule
    let resource: String?
    var detail: String? = nil
    @State private var response: StockOperations?
    @State private var error: String?
    @State private var query = ""
    @State private var filter = ""
    @State private var scanner = false
    @State private var draft: StockOperationDraft?
    @State private var request = UUID()
    @State private var created: String?
    @State private var export: OperationExport?
    @State private var saved = false

    var body: some View {
        List {
            if let error {
                Section { Text(error).foregroundStyle(.red); Button(L10n.text("ops_reload")) { Task { await load() } } }
            }
            if let data = response {
                if detail == nil { overview(data) }
                else if module == .stocktakes { stocktake(data) }
                else if module == .lots { lot(data) }
                else { maintenance(data) }
            } else if error == nil { ProgressView(L10n.text("ops_loading")) }
        }
        .navigationTitle(module.title)
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, prompt: L10n.text("ops_search"))
        .toolbar {
            if detail == nil || module == .stocktakes {
                Button { scanner = true } label: { Label(L10n.text("ops_scan"), systemImage: "barcode.viewfinder") }
            }
            Menu {
                Button(L10n.text("ops_reload")) { Task { await load() } }
                if let data = response, data.permissions.export, let detail {
                    Menu(L10n.text("ops_export")) {
                        Button(L10n.text("ops_csv")) { export = OperationExport(data: data, module: module, id: detail) }
                        Button(L10n.text("ops_print")) { export = OperationExport(data: data, module: module, id: detail, pdf: true) }
                    }
                }
            } label: { Image(systemName: "ellipsis.circle") }
        }
        .refreshable { await load() }
        .task(id: state.organizationContextIdentifier) {
            await load()
            while module == .stocktakes && detail != nil && !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(12)) } catch { break }
                if draft == nil && error == nil { await load() }
            }
        }
        .navigationDestination(item: $created) { id in
            StockOperationsView(module: module, resource: resource, detail: id)
        }
        .sheet(isPresented: $scanner) { OperationScanner { query = $0; filter = "all" } }
        .sheet(item: $export) { OperationShare(report: $0) }
        .sheet(item: $draft) { input in
            if let data = response {
                OperationEditor(draft: input, data: data) { result in
                    draft = nil
                    if let result {
                        saved = true
                        error = nil
                        if detail == nil && input.action != "template" { created = result }
                    }
                    Task { await load() }
                }
            }
        }
    }

    private func load() async {
        guard let client = state.client else { return }
        let token = UUID()
        request = token
        do {
            let data = try await client.stockOperations(module, id: detail)
            guard request == token, !Task.isCancelled, state.client?.contextIdentifier == client.contextIdentifier else { return }
            response = data
            saved = false
            error = nil
        } catch {
            if request == token && !Task.isCancelled {
                response = nil
                self.error = saved ? L10n.text("ops_errors_refresh") : operationFailure(error)
            }
        }
    }

    private func filters(_ options: [String]) -> some View {
        Picker(L10n.text("ops_filter"), selection: Binding(get: { filter.isEmpty ? options[0] : filter }, set: { filter = $0 })) {
            ForEach(options, id: \.self) { Text(operationCaption($0)).tag($0) }
        }
    }

    private func matches(_ text: String) -> Bool {
        query.isEmpty || text.localizedCaseInsensitiveContains(query)
    }

    private func open(_ id: String, _ name: String, _ subtitle: String, alert: Bool = false) -> some View {
        NavigationLink {
            StockOperationsView(module: module, resource: resource, detail: id)
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                Text(name).font(.headline)
                Text(subtitle).font(.subheadline).foregroundStyle(alert ? Color.red : Color.secondary)
            }.padding(.vertical, 4)
        }
    }

    private func start(_ action: String, _ data: StockOperations) {
        var input = StockOperationDraft(module, action, resource: resource)
        input.assignee = data.subject
        input.template = data.templates?.first?.id ?? ""
        draft = input
    }

    @ViewBuilder private func overview(_ data: StockOperations) -> some View {
        let catalog = Dictionary(uniqueKeysWithValues: data.items.map { ($0.id, $0) })
        if let resource, let item = catalog[resource] { Label(item.title, systemImage: "shippingbox") }
        switch module {
        case .stocktakes:
            Section {
                if data.permissions.manage { Button(L10n.text("ops_stocktakes_new")) { start("create", data) } }
                filters(["all", "open", "paused", "closed", "cancelled"])
            } footer: { Text(L10n.text("ops_stocktakes_intro")) }
            let rows = (data.sessions ?? []).filter {
                (filter.isEmpty || filter == "all" || filter == $0.state) && matches(opsJoin($0.title, $0.lead))
            }
            if rows.isEmpty { Text(L10n.text("ops_stocktakes_empty")).foregroundStyle(.secondary) }
            ForEach(rows) { s in
                open(s.id, s.title, opsJoin(operationCaption(s.state), operationCaption(s.kind),
                                             s.blind ? L10n.text("ops_stocktakes_blind") : nil, s.lead, String(s.createdAt.prefix(10))))
            }
        case .lots:
            Section {
                if data.permissions.manage && catalog[resource ?? ""]?.mode != "serialized" {
                    Button(L10n.text("ops_lots_new")) { start("create", data) }
                }
                filters(["all", "remaining", "low", "expired", "soon"])
            } footer: { Text(L10n.text("ops_lots_intro")) }
            let totals = Dictionary(grouping: data.balances ?? [], by: \.lotId).mapValues { $0.reduce(0) { $0 + $1.quantity } }
            let rows = (data.lots ?? []).filter { l in
                let qty = totals[l.id] ?? 0
                guard resource == nil || l.resourceId == resource,
                      matches(opsJoin(l.number, l.supplier, catalog[l.resourceId]?.codes)) else { return false }
                switch filter {
                case "remaining": return qty > 0
                case "expired": return l.expired
                case "low": return qty < l.minimum
                case "soon": return l.soon
                default: return true
                }
            }
            if rows.isEmpty { Text(L10n.text("ops_lots_empty")).foregroundStyle(.secondary) }
            ForEach(rows) { l in
                let qty = totals[l.id] ?? 0
                open(l.id, opsJoin(l.number, catalog[l.resourceId]?.title),
                     opsJoin(L10n.text("ops_quantity") + " \(qty)", l.expiresOn, l.expired ? L10n.text("ops_lots_expired") : l.soon ? L10n.text("ops_lots_soon") : nil,
                             qty < l.minimum ? L10n.text("ops_lots_low") : nil, l.supplier), alert: l.expired || qty < l.minimum)
            }
        case .maintenance:
            Section {
                if data.permissions.manage {
                    if data.templates?.isEmpty == false {
                        Button(L10n.text("ops_maintenance_newplan")) { start("plan", data) }
                        Button(L10n.text("ops_maintenance_newimport")) { start("import", data) }
                    }
                    Button(L10n.text("ops_maintenance_newtemplate")) { start("template", data) }
                }
                filters(["active", "all", "due", "mine", "repair", "retest", "archived"])
            } footer: { Text(L10n.text("ops_maintenance_intro")) }
            let units = Dictionary(uniqueKeysWithValues: (data.units ?? []).map { ($0.id, $0.code) })
            let templates = Dictionary(uniqueKeysWithValues: (data.templates ?? []).map { ($0.id, $0.title) })
            let rows = (data.plans ?? []).filter { p in
                guard resource == nil || resource == p.resourceId,
                      matches(opsJoin(catalog[p.resourceId]?.codes, p.unitId, units[p.unitId ?? ""], p.assignee, templates[p.templateId])) else { return false }
                switch filter {
                case "all": return true
                case "mine": return p.state != "archived" && p.assignee.lowercased() == data.subject.lowercased()
                case "due": return p.due
                case "active", "": return p.state != "archived"
                default: return p.state == filter
                }
            }
            if rows.isEmpty { Text(data.templates?.isEmpty == true ? L10n.text("ops_maintenance_empty") : L10n.text("ops_empty")).foregroundStyle(.secondary) }
            ForEach(rows) { p in
                open(p.id, opsJoin(catalog[p.resourceId]?.title, units[p.unitId ?? ""], templates[p.templateId]),
                     opsJoin(operationCaption(p.state), p.due ? L10n.text("ops_maintenance_due") : nil, p.dueOn, p.assignee), alert: p.due)
            }
        }
    }

    @ViewBuilder private func stocktake(_ data: StockOperations) -> some View {
        if let s = data.sessions?.first(where: { $0.id == detail }) {
            let lines = data.lines ?? []
            let lead = data.permissions.manage && s.lead == data.subject
            let active = s.state == "open" && data.permissions.manage
            let counted = lines.filter { $0.counted != nil }.count
            let ready = counted == lines.count && !lines.contains { $0.stale || $0.pendingApproval }
            Section(s.title) {
                Text(opsJoin(operationCaption(s.kind), operationCaption(s.state), s.blind ? L10n.text("ops_stocktakes_blind") : nil))
                LabeledContent(L10n.text("ops_lead"), value: s.lead)
                Text(opsJoin(L10n.text("ops_stocktakes_units") + " \(s.toleranceUnits)", L10n.text("ops_stocktakes_percent") + " \(s.tolerancePercent.formatted())"))
                    .font(.footnote)
                ProgressView(L10n.text("ops_stocktakes_progress", counted, lines.count), value: Double(counted), total: Double(max(1, lines.count)))
                if lead && (active || s.state == "paused") {
                    Button(active ? L10n.text("ops_stocktakes_pause") : L10n.text("ops_stocktakes_resume")) {
                        draft = StockOperationDraft(module, active ? "pause" : "resume", id: s.id)
                    }
                    if active {
                        Button(L10n.text("ops_stocktakes_close")) { draft = StockOperationDraft(module, "close", id: s.id) }.disabled(!ready)
                    }
                    Button(L10n.text("ops_stocktakes_cancel"), role: .destructive) { draft = StockOperationDraft(module, "cancel", id: s.id) }
                }
                filters(["all", "pending", "review", "stale"])
            }
            let catalog = Dictionary(uniqueKeysWithValues: data.items.map { ($0.id, $0.codes) })
            let rows = lines.filter { l in
                matches(opsJoin(l.label, l.subtitle, catalog[l.resourceId])) &&
                    (filter.isEmpty || filter == "all" || (filter == "pending" && l.counted == nil)
                     || (filter == "review" && l.pendingApproval) || (filter == "stale" && l.stale))
            }
            if rows.isEmpty { Text(L10n.text("ops_empty")) }
            ForEach(rows) { line in
                Section {
                    Text(line.label).font(.headline)
                    Text(line.subtitle).font(.footnote).foregroundStyle(.secondary)
                    if line.serialized { Text(L10n.text("ops_stocktakes_serial")).font(.footnote) }
                    if let expected = line.expected { LabeledContent(L10n.text("ops_stocktakes_expected"), value: String(expected)) }
                    if let actual = line.counted {
                        LabeledContent(L10n.text("ops_stocktakes_actual"), value: String(actual))
                        if let delta = line.delta { LabeledContent(L10n.text("ops_stocktakes_delta"), value: String(delta)) }
                        Text(opsJoin(line.countedBy, line.note)).font(.footnote)
                    }
                    if line.stale { Text(L10n.text("ops_stocktakes_stale")).foregroundStyle(.red) }
                    else if let by = line.approvedBy { LabeledContent(L10n.text("ops_stocktakes_approved"), value: by) }
                    else if line.pendingApproval { Text(L10n.text("ops_stocktakes_review")).foregroundStyle(.orange) }
                    if active {
                        if line.counted == nil && !line.stale {
                            Button(L10n.text("ops_stocktakes_actual")) { editLine(line, "count") }
                        }
                        if lead && (line.counted != nil || line.stale) {
                            if !line.stale && line.pendingApproval {
                                Button(L10n.text("ops_stocktakes_approve")) { editLine(line, "approve") }
                            }
                            Button(L10n.text("ops_stocktakes_recount")) { editLine(line, "recount") }
                        }
                    }
                }
            }
        } else { Text(L10n.text("ops_errors_missing")) }
    }

    private func editLine(_ line: StockOperations.Line, _ action: String) {
        draft = StockOperationDraft(module, action, id: line.id, version: line.version)
    }

    @ViewBuilder private func lot(_ data: StockOperations) -> some View {
        if let l = data.lots?.first(where: { $0.id == detail }) {
            let available = data.available(l)
            let qty = available.reduce(0) { $0 + $1.quantity }
            Section(l.number) {
                Text(data.location(l.resourceId)).font(.headline)
                if !l.supplier.isEmpty { LabeledContent(L10n.text("ops_lots_supplier"), value: l.supplier) }
                if let day = l.expiresOn { LabeledContent(L10n.text("ops_lots_expiry"), value: day) }
                if l.expired || l.soon { Text(l.expired ? L10n.text("ops_lots_expired") : L10n.text("ops_lots_soon")).foregroundStyle(.red) }
                LabeledContent(L10n.text("ops_quantity"), value: String(qty))
                LabeledContent(L10n.text("ops_lots_minimum"), value: String(l.minimum))
                if qty < l.minimum { Text(L10n.text("ops_lots_low")).foregroundStyle(.orange) }
                if data.permissions.price, let price = l.unitPriceCents {
                    LabeledContent(L10n.text("ops_lots_unitprice"), value: money(price, l.currency))
                    LabeledContent(L10n.text("ops_lots_worth"), value: money(qty * price, l.currency))
                }
            }
            Section(L10n.text("ops_location")) {
                ForEach(available.indices, id: \.self) { i in
                    LabeledContent(data.location(available[i].locationResourceId), value: String(available[i].quantity))
                }
                if data.permissions.manage {
                    Menu(L10n.text("ops_book")) {
                        ForEach(["receipt", "allocate"] + (qty > 0 ? ["issue", "transfer", "waste", "release"] : []), id: \.self) { kind in
                            Button(operationCaption(kind)) {
                                var input = StockOperationDraft(module, kind, id: l.id, resource: l.resourceId)
                                input.location = available.first?.locationResourceId ?? ""
                                draft = input
                            }
                        }
                    }
                }
            }
            Section(L10n.text("ops_lots_trace")) {
                ForEach((data.entries ?? []).filter { matches(opsJoin($0.recipient, $0.actor, $0.note, data.location($0.locationResourceId))) }) { e in
                    VStack(alignment: .leading) {
                        LabeledContent(operationCaption(e.kind == "count" ? "lotCount" : e.kind), value: String(e.delta))
                        Text(opsJoin(data.location(e.locationResourceId), e.recipient, e.note))
                        Text(opsJoin(String(e.createdAt.prefix(16)), e.actor)).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        } else { Text(L10n.text("ops_errors_missing")) }
    }

    private func money(_ cents: Int, _ currency: String?) -> String {
        (Decimal(cents) / 100).formatted(.currency(code: currency ?? "EUR"))
    }

    @ViewBuilder private func maintenance(_ data: StockOperations) -> some View {
        if let plan = data.plans?.first(where: { $0.id == detail }), let t = data.template(plan) {
            let item = data.items.first { $0.id == plan.resourceId }
            Section(t.title) {
                Text(opsJoin(item?.title, data.unit(plan)?.code)).font(.headline)
                LabeledContent(L10n.text("ops_status"), value: operationCaption(plan.state))
                if plan.held { Text(L10n.text("ops_maintenance_hold")).foregroundStyle(.red) }
                LabeledContent(L10n.text("ops_maintenance_assignee"), value: plan.assignee)
                LabeledContent(L10n.text("ops_maintenance_dueon"), value: plan.dueOn).foregroundStyle(plan.due ? Color.red : Color.primary)
                LabeledContent(L10n.text("ops_maintenance_days"), value: String(t.intervalDays))
                if let next = plan.nextMeter {
                    LabeledContent(t.meterUnit, value: "\(plan.meter) / \(next)")
                }
                if data.permissions.price, let cost = plan.costCents {
                    LabeledContent(L10n.text("ops_maintenance_cost"), value: money(cost, item?.currency))
                }
                DisclosureGroup(L10n.text("ops_maintenance_results")) {
                    ForEach(t.checklist.indices, id: \.self) { i in Text(t.checklist[i]) }
                }
            }
            if data.permissions.manage && plan.state != "archived" {
                Section(L10n.text("ops_maintenance_action")) {
                    let actions = [plan.state == "repair" ? "repair" : "inspect", "assign"]
                        + (t.meterInterval == nil ? [] : ["meter"]) + (plan.state == "scheduled" ? ["defect", "archive"] : [])
                    ForEach(actions, id: \.self) { action in
                        Button(operationCaption("action" + action)) {
                            var input = StockOperationDraft(module, action, id: plan.id, version: plan.version, resource: plan.resourceId)
                            input.meter = String(plan.meter)
                            input.template = t.id
                            input.assignee = plan.assignee
                            draft = input
                        }
                    }
                }
            }
            Section(L10n.text("ops_maintenance_history")) {
                ForEach((data.reports ?? []).filter { matches(opsJoin($0.actor, $0.assignee, $0.note, $0.performedOn, operationCaption($0.kind))) }) { report in
                    VStack(alignment: .leading, spacing: 5) {
                        Text(opsJoin(report.performedOn, operationCaption(report.kind))).font(.headline)
                        Text(opsJoin(report.actor, report.assignee, report.note))
                        if t.meterInterval != nil { Text("\(report.meter) \(t.meterUnit)") }
                        if data.permissions.price, let cost = report.costCents { Text(money(cost, report.currency)) }
                        ForEach(report.results.indices, id: \.self) { i in
                            let result = report.results[i]
                            Label(opsJoin(result.point, result.value), systemImage: result.ok ? "checkmark.circle" : "xmark.circle")
                                .foregroundStyle(result.ok ? Color.secondary : Color.red)
                        }
                    }.font(.subheadline)
                }
            }
        } else { Text(L10n.text("ops_errors_missing")) }
    }
}
