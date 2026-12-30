import SwiftUI
import UniformTypeIdentifiers

struct OperationEditor: View {
    @EnvironmentObject private var state: AppState
    @State var draft: StockOperationDraft
    let data: StockOperations
    let finish: (String?) -> Void
    @State private var error: String?
    @State private var busy = false
    @State private var retry = OperationRetry()
    @State private var showingFile = false
    @State private var csv = ""
    @State private var pending: Data?
    @State private var confirmation = ""

    private var template: StockOperations.Template? { data.templates?.first { $0.id == draft.template } }
    private var item: StockOperations.Item? { data.items.first { $0.id == draft.resource } }
    private var lot: StockOperations.Lot? { data.lots?.first { $0.id == draft.recordID } }
    private var action: String { draft.action }

    var body: some View {
        NavigationStack {
            Form {
                switch draft.module {
                case .stocktakes: stocktakeFields
                case .lots: lotFields
                case .maintenance: maintenanceFields
                }
                Section {
                    Button(action == "import" ? L10n.text("ops_preview") : L10n.text("ops_save")) { prepare() }
                        .disabled(busy)
                }
            }
            .disabled(busy)
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(draft.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L10n.text("ops_dismiss")) { finish(nil) }.disabled(busy) }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() }
                    else { Button(action == "import" ? L10n.text("ops_preview") : L10n.text("ops_save")) { prepare() } }
                }
            }
            .alert(L10n.text("ops_review"), isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), presenting: pending) { command in
                Button(L10n.text("ops_confirm"), role: action == "cancel" ? .destructive : nil) {
                    submit(command)
                }
                Button(L10n.text("ops_dismiss"), role: .cancel) {}
            } message: { _ in Text(confirmation) }
            .alert(L10n.text("ops_errors_failed"), isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
                Button("OK") {}
            } message: { Text(error ?? "") }
        }
        .interactiveDismissDisabled(busy)
    }

    private func number(_ label: String, _ value: Binding<String>, decimal: Bool = false) -> some View {
        LabeledContent(label) {
            TextField(label, text: value).multilineTextAlignment(.trailing).keyboardType(decimal ? .decimalPad : .numberPad)
        }
    }

    @ViewBuilder private func location(_ selection: Binding<String>, destination: Bool = false) -> some View {
        let outbound = !destination && draft.module == .lots && ["issue","release","transfer","waste"].contains(action)
        Picker(destination ? L10n.text("ops_lots_destination") : L10n.text("ops_location"), selection: selection) {
            if outbound, let lot {
                let positions = data.available(lot)
                ForEach(positions.indices, id: \.self) { i in
                    let p = positions[i]
                    Text(opsJoin(data.location(p.locationResourceId), String(p.quantity))).tag(p.locationResourceId ?? "")
                }
            } else {
                Text(draft.module == .stocktakes ? L10n.text("ops_allplaces") : L10n.text("ops_unassigned")).tag("")
                ForEach(data.items.filter { $0.container }) { item in Text(item.title).tag(item.id) }
            }
        }
    }

    private var chooseItem: some View {
        NavigationLink {
            OperationItems(data: data, draft: $draft)
        } label: { LabeledContent(L10n.text("ops_item"), value: item?.title ?? L10n.text("ops_choose")) }
    }

    @ViewBuilder private var stocktakeFields: some View {
        if action == "create" {
            Section {
                TextField(L10n.text("ops_name"), text: $draft.name)
                Picker(L10n.text("ops_stocktakes_scope"), selection: $draft.kind) {
                    ForEach(["full","cycle","spot"], id: \.self) { Text(operationCaption($0)).tag($0) }
                }
                if draft.kind == "spot" {
                    NavigationLink(L10n.text("ops_stocktakes_selected", draft.selected.count)) {
                        OperationItems(data: data, draft: $draft)
                    }
                }
                location($draft.location)
                Toggle(L10n.text("ops_stocktakes_blind"), isOn: $draft.blind)
                TextField(L10n.text("ops_stocktakes_members"), text: $draft.participants, axis: .vertical)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
            } footer: { Text(L10n.text("ops_stocktakes_everyone")) }
            Section {
                number(L10n.text("ops_stocktakes_units"), $draft.tolerance)
                number(L10n.text("ops_stocktakes_percent"), $draft.percent, decimal: true)
            } footer: { Text(L10n.text("ops_stocktakes_rules")) }
        } else if let l = data.lines?.first(where: { $0.id == draft.recordID }) {
            Text(l.label).font(.headline)
            Text(l.subtitle)
            if let expected = l.expected { LabeledContent(L10n.text("ops_stocktakes_expected"), value: String(expected)) }
            if action == "count" {
                number(L10n.text("ops_stocktakes_actual"), $draft.amount)
                TextField(L10n.text("ops_note"), text: $draft.note, axis: .vertical)
            } else {
                if let counted = l.counted { LabeledContent(L10n.text("ops_stocktakes_actual"), value: String(counted)) }
                if action == "recount" { Text(L10n.text("ops_stocktakes_recountconfirm")) }
            }
        } else {
            Text(data.sessions?.first { $0.id == draft.recordID }?.title ?? "")
            if action == "cancel" { Text(L10n.text("ops_stocktakes_cancelconfirm")) }
            if action == "close" { Text(L10n.text("ops_stocktakes_closeconfirm")) }
        }
    }

    @ViewBuilder private var lotFields: some View {
        if action == "create" {
            Section {
                chooseItem
                TextField(L10n.text("ops_number"), text: $draft.name).autocorrectionDisabled()
                TextField(L10n.text("ops_lots_supplier"), text: $draft.supplier)
                Toggle(L10n.text("ops_expiry_toggle"), isOn: $draft.hasExpiry)
                if draft.hasExpiry { DatePicker(L10n.text("ops_lots_expiry"), selection: $draft.date, displayedComponents: .date) }
                number(L10n.text("ops_lots_minimum"), $draft.minimum)
                if data.permissions.price { number(opsJoin(L10n.text("ops_lots_unitprice"), item?.currency), $draft.price, decimal: true) }
                Picker(L10n.text("ops_booking"), selection: $draft.kind) {
                    ForEach(["receipt", "allocate"], id: \.self) { Text(operationCaption($0)).tag($0) }
                }
            } footer: { Text(L10n.text("ops_lots_help")) }
        } else { Text(opsJoin(item?.name, lot?.number)).font(.headline) }
        Section {
            number(L10n.text("ops_quantity"), $draft.amount)
            location($draft.location)
            if action == "transfer" { location($draft.destination, destination: true) }
            if action == "issue" { TextField(L10n.text("ops_lots_recipient"), text: $draft.recipient) }
            TextField(["waste","release"].contains(action) ? L10n.text("ops_notes_required") : L10n.text("ops_note"), text: $draft.note, axis: .vertical)
        }
    }

    @ViewBuilder private var maintenanceFields: some View {
        if action == "template" {
            TextField(L10n.text("ops_name"), text: $draft.name)
            number(L10n.text("ops_maintenance_days"), $draft.days)
            number(L10n.text("ops_maintenance_interval"), $draft.interval)
            TextField(L10n.text("ops_maintenance_meterunit"), text: $draft.meterUnit)
            Section(L10n.text("ops_maintenance_checklist")) { TextEditor(text: $draft.checklist).frame(minHeight: 140) }
        } else {
            if ["plan","import"].contains(action) {
                Picker(L10n.text("ops_maintenance_template"), selection: $draft.template) {
                    ForEach(data.templates ?? []) { Text($0.title).tag($0.id) }
                }
            } else { Text(opsJoin(item?.title, template?.title)).font(.headline) }
            if action == "plan" {
                chooseItem
                if item?.mode == "serialized" {
                    Picker(L10n.text("ops_maintenance_unit"), selection: $draft.unit) {
                        Text(L10n.text("ops_choose")).tag("")
                        ForEach((data.units ?? []).filter { $0.resourceId == draft.resource }) { Text($0.code).tag($0.id) }
                    }
                }
                DatePicker(L10n.text("ops_maintenance_dueon"), selection: $draft.date, displayedComponents: .date)
            }
            if ["plan","import","assign"].contains(action) {
                TextField(L10n.text("ops_maintenance_assignee"), text: $draft.assignee).textInputAutocapitalization(.never)
            }
            if action == "import" {
                Section {
                    Button(opsJoin(L10n.text("ops_maintenance_csv"), csv.isEmpty ? nil : "✓")) { showingFile = true }
                        .fileImporter(isPresented: $showingFile, allowedContentTypes: [.commaSeparatedText, .plainText]) { result in
                            csv = ""
                            do {
                                let url = try result.get()
                                let granted = url.startAccessingSecurityScopedResource()
                                defer { if granted { url.stopAccessingSecurityScopedResource() } }
                                let file = try FileHandle(forReadingFrom: url)
                                defer { try? file.close() }
                                guard let bytes = try file.read(upToCount: 2_000_001), bytes.count <= 2_000_000,
                                      let source = String(data: bytes, encoding: .utf8) else { throw OperationError("csv") }
                                csv = source
                            } catch { self.error = L10n.text("ops_errors_csv") }
                        }
                } footer: { Text(L10n.text("ops_maintenance_csvhelp")) }
            } else if action == "archive" { Text(L10n.text("ops_maintenance_confirmarchive")) }
            else {
                if let template, template.meterInterval != nil && action != "assign" {
                    number(opsJoin(L10n.text("ops_maintenance_meter"), template.meterUnit), $draft.meter)
                }
                if action == "inspect", let template {
                    ForEach(template.checklist.indices, id: \.self) { i in
                        Section(template.checklist[i]) {
                            Picker(template.checklist[i], selection: $draft.results[i]) {
                                Text(L10n.text("ops_choose")).tag(nil as Bool?)
                                Text(L10n.text("ops_maintenance_pass")).tag(Optional(true))
                                Text(L10n.text("ops_maintenance_fail")).tag(Optional(false))
                            }.pickerStyle(.segmented)
                            TextField(L10n.text("ops_maintenance_measure"), text: Binding(get: { draft.values[i] ?? "" }, set: { draft.values[i] = $0 }))
                        }
                    }
                }
                if action != "plan" {
                    if data.permissions.price && ["inspect","repair","defect"].contains(action) {
                        number(opsJoin(L10n.text("ops_maintenance_cost"), item?.currency), $draft.price, decimal: true)
                    }
                    TextField(L10n.text("ops_maintenance_notes"), text: $draft.note, axis: .vertical)
                }
            }
        }
    }

    private func prepare() {
        guard !busy, let client = state.client else { return }
        if action == "import" {
            guard !csv.isEmpty else { error = L10n.text("ops_errors_csv"); return }
            busy = true
            Task {
                defer { busy = false }
                do {
                    let bytes = try await client.inspectionPreview(template: draft.template, assignee: draft.assignee, csv: csv)
                    guard let obj = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                          obj["action"] as? String == "import", obj["templateId"] as? String == draft.template,
                          let rows = obj["rows"] as? [[String: Any]], !rows.isEmpty else { throw OperationError("csv") }
                    confirmation = L10n.text("ops_maintenance_confirmimport", rows.count, rows.filter { $0["passed"] as? Bool == false }.count)
                    pending = bytes
                } catch { self.error = operationFailure(error) }
            }
            return
        }
        do {
            if action == "plan" && item?.mode == "serialized" && draft.unit.isEmpty { throw OperationError("unitRequired") }
            let bytes = try draft.command(points: template?.checklist ?? [])
            if draft.module == .lots {
                let warning = action == "issue" && lot?.expired == true ? L10n.text("ops_lots_confirmexpired") : nil
                confirmation = opsJoin(item?.title, lot?.number ?? draft.name, operationCaption(action == "create" ? draft.kind : action),
                                       draft.amount, data.location(draft.location), action == "transfer" ? data.location(draft.destination) : nil, warning)
                pending = bytes
            } else { submit(bytes) }
        } catch { self.error = operationFailure(error) }
    }

    private func submit(_ bytes: Data) {
        guard !busy, let client = state.client else { return }
        busy = true
        let key = retry.key(for: bytes)
        Task {
            defer { busy = false }
            do {
                let result = try await client.submitOperation(draft.module, body: bytes, key: key)
                finish(result.id)
            } catch { self.error = operationFailure(error) }
        }
    }
}

private struct OperationItems: View {
    let data: StockOperations
    @Binding var draft: StockOperationDraft
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var scanning = false
    var body: some View {
        let unitMatches = search.isEmpty ? [] : (data.units ?? []).filter { opsJoin($0.code, $0.id).localizedCaseInsensitiveContains(search) }
        let targets = Set(unitMatches.map(\.resourceId))
        let items = data.items.filter {
            (draft.module != .lots || $0.mode != "serialized") &&
                (search.isEmpty || $0.codes.localizedCaseInsensitiveContains(search) || targets.contains($0.id))
        }
        List {
            if items.isEmpty { Text(L10n.text("ops_empty")) }
            ForEach(items) { item in
                Button {
                    if draft.kind == "spot" {
                        if !draft.selected.insert(item.id).inserted { draft.selected.remove(item.id) }
                    } else {
                        draft.resource = item.id
                        draft.unit = unitMatches.first { $0.resourceId == item.id && ($0.code == search || $0.id == search) }?.id ?? ""
                        dismiss()
                    }
                } label: {
                    HStack {
                        Text(item.title)
                        Spacer()
                        if draft.selected.contains(item.id) || (draft.kind != "spot" && item.id == draft.resource) { Image(systemName: "checkmark") }
                    }
                }
            }
        }
        .navigationTitle(L10n.text("ops_item"))
        .searchable(text: $search, prompt: L10n.text("ops_search"))
        .toolbar { Button { scanning = true } label: { Label(L10n.text("ops_scan"), systemImage: "barcode.viewfinder") } }
        .sheet(isPresented: $scanning) { OperationScanner { search = $0 } }
    }
}
