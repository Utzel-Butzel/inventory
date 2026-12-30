package de.internetderdinge.inventory.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import de.internetderdinge.inventory.AppModel
import de.internetderdinge.inventory.L10n
import de.internetderdinge.inventory.R
import de.internetderdinge.inventory.data.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONObject

@Composable fun OperationMenu(session: Session, navigate: (String) -> Unit) {
    val modules = StockModule.entries.filter { it.visible(session) }
    if (modules.isEmpty()) return
    var expanded by remember { mutableStateOf(false) }
    Box {
        IconButton(onClick = { expanded = true }) { Icon(Icons.Outlined.Checklist, L10n.text(R.string.ops_section)) }
        DropdownMenu(expanded, { expanded = false }) {
            modules.forEach { module ->
                DropdownMenuItem(text = { Text(L10n.text(module.title)) }, onClick = {
                    expanded = false
                    navigate(module.route())
                })
            }
        }
    }
}

@Composable fun OperationLinks(session: Session, navigate: (String) -> Unit, resource: String = "") {
    StockModule.entries.filter { it.visible(session) }.forEach { module ->
        LinkRow(L10n.text(module.title)) { navigate(module.route(resource)) }
    }
}

@Composable fun OperationsScreen(
    model: AppModel, api: Api, module: StockModule, resource: String, detail: String, navigate: (String) -> Unit
) {
    var data by remember { mutableStateOf<OperationData?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var revision by remember { mutableIntStateOf(0) }
    var search by rememberSaveable { mutableStateOf("") }
    var filter by rememberSaveable { mutableStateOf(if (module == StockModule.Maintenance) "active" else "all") }
    var scanner by remember { mutableStateOf(false) }
    var editor by remember { mutableStateOf<OperationEdit?>(null) }
    var saved by remember { mutableStateOf(false) }

    LaunchedEffect(revision) {
        do {
            try {
                if (editor == null) {
                    val query = if (detail.isBlank()) emptyMap() else mapOf("id" to detail)
                    data = OperationData(api.call("stock/" + module.path, query = query))
                    error = null
                    saved = false
                }
            } catch (e: CancellationException) { throw e }
            catch (e: Exception) {
                data = null
                error = if (saved) L10n.text(R.string.ops_errors_refresh) else operationFailure(e)
                break
            }
            if (detail.isBlank() || module != StockModule.Counts) break
            delay(12_000)
        } while (true)
    }

    val d = data
    if (d == null) {
        Box(Modifier.fillMaxSize().padding(20.dp), contentAlignment = Alignment.Center) {
            if (error == null) CircularProgressIndicator()
            else Column { Notice(error.orEmpty(), true); Button(onClick = { error = null; revision++ }) { Text(L10n.text(R.string.ops_retry)) } }
        }
        return
    }
    val manage = d.permissions.optBoolean("manage")
    val price = d.permissions.optBoolean("price")
    fun open(row: JSONObject) = navigate(module.route(resource, row.getString("id")))
    fun edit(action: String, row: JSONObject = obj()) {
        editor = OperationEdit(module, action, row, row.s("resourceId", resource))
    }
    fun matches(vararg fields: String?) = search.isBlank() || opsJoin(*fields).contains(search, ignoreCase = true)
    fun inScope(row: JSONObject) = resource.isBlank() || resource == row.s("resourceId")

    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(search, { search = it }, Modifier.weight(1f), label = { Text(L10n.text(R.string.ops_search)) }, singleLine = true,
                    trailingIcon = {
                        if (search.isNotBlank()) IconButton(onClick = { search = "" }) { Icon(Icons.Outlined.Clear, L10n.text(R.string.ops_dismiss)) }
                        else if (detail.isBlank() || module == StockModule.Counts)
                            IconButton(onClick = { scanner = true }) { Icon(Icons.Outlined.QrCodeScanner, L10n.text(R.string.ops_scan)) }
                    })
                IconButton(onClick = { revision++ }) { Icon(Icons.Outlined.Refresh, L10n.text(R.string.ops_reload)) }
                if (detail.isNotEmpty() && d.permissions.optBoolean("export")) OperationExport(d, module, detail)
            }
        }
        if (detail.isEmpty()) {
            item {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (resource.isNotBlank()) Text(d.name(resource), style = MaterialTheme.typography.titleLarge)
                    Text(L10n.text(module.intro), style = MaterialTheme.typography.bodyMedium)
                    if (manage) when (module) {
                        StockModule.Counts -> Button(onClick = { edit("create") }) { Text(L10n.text(R.string.ops_stocktakes_new)) }
                        StockModule.Lots -> if (d.items[resource]?.s("mode") != "serialized")
                            Button(onClick = { edit("create") }) { Text(L10n.text(R.string.ops_lots_new)) }
                        StockModule.Maintenance -> {
                            if (d.templates.isNotEmpty()) Button(onClick = { edit("plan") }) { Text(L10n.text(R.string.ops_maintenance_newplan)) }
                            TextButton(onClick = { edit("template") }) { Text(L10n.text(R.string.ops_maintenance_newtemplate)) }
                            if (d.templates.isNotEmpty()) TextButton(onClick = { edit("import") }) { Text(L10n.text(R.string.ops_maintenance_newimport)) }
                        }
                    }
                    val filters = when (module) {
                        StockModule.Counts -> listOf("all","open","paused","closed","cancelled")
                        StockModule.Lots -> listOf("all","remaining","expired","soon","low")
                        StockModule.Maintenance -> listOf("active","all","due","mine","repair","retest","archived")
                    }
                    Choice(L10n.text(R.string.ops_filter), filter, filters.map { it to operationCaption(it) }) { filter = it }
                }
            }
            when (module) {
                StockModule.Counts -> {
                    val rows = d.sessions.filter { (filter == "all" || it.s("state") == filter) && matches(it.s("title"), it.s("lead")) }
                    if (rows.isEmpty()) item { Notice(L10n.text(R.string.ops_stocktakes_empty)) }
                    items(rows, key = { it.s("id") }) { s ->
                        LinkRow(s.s("title"), opsJoin(operationCaption(s.s("state")), operationCaption(s.s("kind")),
                            if (s.optBoolean("blind")) L10n.text(R.string.ops_stocktakes_blind) else "", s.s("lead"), s.s("createdAt").take(10))) { open(s) }
                    }
                }
                StockModule.Lots -> {
                    val rows = d.lots.filter { l ->
                        val qty = d.total(l.s("id"))
                        inScope(l) && matches(l.s("number"), l.s("supplier"), d.items[l.s("resourceId")]?.searchText()) &&
                            when (filter) {
                                "remaining" -> qty > 0
                                "low" -> qty < l.optLong("minimum")
                                "expired" -> l.expired()
                                "soon" -> l.expiresSoon()
                                else -> true
                            }
                    }
                    if (rows.isEmpty()) item { Notice(L10n.text(R.string.ops_lots_empty)) }
                    items(rows, key = { it.s("id") }) { l ->
                        val qty = d.total(l.s("id"))
                        LinkRow(opsJoin(l.s("number"), d.items[l.s("resourceId")]?.itemTitle()),
                            opsJoin(L10n.text(R.string.ops_quantity) + " $qty", l.s("expiresOn"), l.s("supplier"),
                                if (l.expired()) L10n.text(R.string.ops_lots_expired) else if (l.expiresSoon()) L10n.text(R.string.ops_lots_soon) else "",
                                if (qty < l.optLong("minimum")) L10n.text(R.string.ops_lots_low) else "")) { open(l) }
                    }
                }
                StockModule.Maintenance -> {
                    val rows = d.plans.filter { p ->
                        inScope(p) && matches(d.items[p.s("resourceId")]?.searchText(), p.s("unitId"), d.units[p.s("unitId")]?.s("code"),
                            d.templates[p.s("templateId")]?.s("title"), p.s("assignee")) && when (filter) {
                            "all" -> true
                            "mine" -> p.s("state") != "archived" && p.s("assignee").equals(d.subject, true)
                            "due" -> p.inspectionDue()
                            "active" -> p.s("state") != "archived"
                            else -> p.s("state") == filter
                        }
                    }
                    if (rows.isEmpty()) item { Notice(if (d.templates.isEmpty()) L10n.text(R.string.ops_maintenance_empty) else L10n.text(R.string.ops_empty)) }
                    items(rows, key = { it.s("id") }) { p ->
                        LinkRow(opsJoin(d.items[p.s("resourceId")]?.itemTitle(), d.units[p.s("unitId")]?.s("code"),
                            d.templates[p.s("templateId")]?.s("title")), opsJoin(operationCaption(p.s("state")),
                            if (p.inspectionDue()) L10n.text(R.string.ops_maintenance_due) else "", p.s("dueOn"), p.s("assignee"))) { open(p) }
                    }
                }
            }
        } else when (module) {
            StockModule.Counts -> countDetail(d, detail, search, filter, { filter = it }, ::edit)
            StockModule.Lots -> lotDetail(d, detail, search, manage, price, ::edit)
            StockModule.Maintenance -> inspectionDetail(d, detail, search, manage, price, ::edit)
        }
    }
    if (scanner) OperationScan({ scanner = false }) { search = it; filter = "all"; scanner = false }
    editor?.let { input ->
        OperationEditor(api, d, input, { editor = null; revision++ }) { result ->
            editor = null
            saved = true
            model.revision++
            if (detail.isEmpty() && input.action != "template") navigate(module.route(resource, result))
            else { data = null; revision++ }
        }
    }
}

private fun LazyListScope.countDetail(
    d: OperationData, id: String, search: String, filter: String, onFilter: (String) -> Unit, edit: (String, JSONObject) -> Unit
) {
    val s = d.sessions.firstOrNull { it.s("id") == id }
    if (s == null) { item { Notice(L10n.text(R.string.ops_errors_missing), true) }; return }
    val lead = d.permissions.optBoolean("manage") && s.s("lead") == d.subject
    val active = s.s("state") == "open" && d.permissions.optBoolean("manage")
    val done = d.lines.count { !it.isNull("counted") }
    item {
        Section(s.s("title")) {
            Text(opsJoin(operationCaption(s.s("state")), operationCaption(s.s("kind")), if (s.optBoolean("blind")) L10n.text(R.string.ops_stocktakes_blind) else ""))
            Text(opsJoin(L10n.text(R.string.ops_lead), s.s("lead")))
            Text(opsJoin(L10n.text(R.string.ops_stocktakes_units), s.s("toleranceUnits"), L10n.text(R.string.ops_stocktakes_percent), s.s("tolerancePercent")))
            Text(L10n.text(R.string.ops_stocktakes_progress, done, d.lines.size))
            LinearProgressIndicator(progress = { done.toFloat() / d.lines.size.coerceAtLeast(1) }, Modifier.fillMaxWidth())
            if (lead && (active || s.s("state") == "paused")) {
                if (active) Button(enabled = d.canPost(s), onClick = { edit("close", s) }) { Text(L10n.text(R.string.ops_stocktakes_close)) }
                Row {
                    TextButton(onClick = { edit(if (active) "pause" else "resume", s) }) {
                        Text(if (active) L10n.text(R.string.ops_stocktakes_pause) else L10n.text(R.string.ops_stocktakes_resume))
                    }
                    TextButton(onClick = { edit("cancel", s) }) { Text(L10n.text(R.string.ops_stocktakes_cancel), color = MaterialTheme.colorScheme.error) }
                }
            }
            Choice(L10n.text(R.string.ops_filter), filter, listOf("all","pending","review","stale").map { it to operationCaption(it) }, onFilter)
        }
    }
    val rows = d.lines.filter { l ->
        opsJoin(l.s("label"), l.s("locationName"), l.s("lotNumber"), l.s("code"), d.items[l.s("resourceId")]?.searchText())
            .contains(search, true) && when (filter) {
                "pending" -> l.isNull("counted")
                "review" -> l.pendingApproval()
                "stale" -> l.optBoolean("stale")
                else -> true
            }
    }
    if (rows.isEmpty()) item { Notice(L10n.text(R.string.ops_empty)) }
    items(rows, key = { it.s("id") }) { l ->
        Card(Modifier.fillMaxWidth()) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(l.s("label"), style = MaterialTheme.typography.titleMedium)
                Text(opsJoin(l.s("locationName", L10n.text(R.string.ops_unassigned)), l.s("lotNumber"), l.s("code")))
                if (l.optBoolean("serialized")) Text(L10n.text(R.string.ops_stocktakes_serial))
                if (!l.isNull("expected")) Text(opsJoin(L10n.text(R.string.ops_stocktakes_expected), l.s("expected")))
                if (!l.isNull("counted")) {
                    Text(opsJoin(L10n.text(R.string.ops_stocktakes_actual), l.s("counted"), l.s("countedBy"), l.s("note")))
                    if (l.difference().isNotBlank()) Text(opsJoin(L10n.text(R.string.ops_stocktakes_delta), l.difference()))
                }
                val stale = l.optBoolean("stale")
                if (stale) Notice(L10n.text(R.string.ops_stocktakes_stale), true)
                else if (l.pendingApproval()) Notice(L10n.text(R.string.ops_stocktakes_review))
                else if (!l.isNull("approvedBy")) Text(opsJoin(L10n.text(R.string.ops_stocktakes_approved), l.s("approvedBy")))
                if (active && !stale && l.isNull("counted")) Button(onClick = { edit("count", l) }) { Text(L10n.text(R.string.ops_stocktakes_actual)) }
                if (lead && active && (stale || !l.isNull("counted"))) {
                    if (!stale && l.pendingApproval()) Button(onClick = { edit("approve", l) }) { Text(L10n.text(R.string.ops_stocktakes_approve)) }
                    TextButton(onClick = { edit("recount", l) }) { Text(L10n.text(R.string.ops_stocktakes_recount)) }
                }
            }
        }
    }
}

private fun LazyListScope.lotDetail(
    d: OperationData, id: String, search: String, manage: Boolean, price: Boolean, edit: (String, JSONObject) -> Unit
) {
    val lot = d.lots.firstOrNull { it.s("id") == id }
    if (lot == null) { item { Notice(L10n.text(R.string.ops_errors_missing), true) }; return }
    val total = d.total(id)
    item {
        Section(opsJoin(lot.s("number"), d.name(lot.s("resourceId")))) {
            if (lot.s("supplier").isNotBlank()) Text(opsJoin(L10n.text(R.string.ops_lots_supplier), lot.s("supplier")))
            if (!lot.isNull("expiresOn")) Text(opsJoin(L10n.text(R.string.ops_lots_expiry), lot.s("expiresOn")))
            if (lot.expired()) Notice(L10n.text(R.string.ops_lots_expired), true) else if (lot.expiresSoon()) Notice(L10n.text(R.string.ops_lots_soon))
            Text(opsJoin(L10n.text(R.string.ops_quantity), total.toString(), L10n.text(R.string.ops_lots_minimum), lot.s("minimum")))
            if (total < lot.optLong("minimum")) Notice(L10n.text(R.string.ops_lots_low))
            if (price && !lot.isNull("unitPriceCents")) {
                val cents = lot.getLong("unitPriceCents")
                Text(opsJoin(L10n.text(R.string.ops_lots_unitprice), operationMoney(cents, lot.s("currency"))))
                Text(opsJoin(L10n.text(R.string.ops_lots_worth), operationMoney(total * cents, lot.s("currency"))))
            }
            d.available(id).forEach { b -> Text(opsJoin(d.name(b.s("locationResourceId")), b.s("quantity"))) }
            if (manage) {
                val actions = listOf("receipt","allocate") + if (total > 0) listOf("issue","transfer","waste","release") else emptyList()
                Choice(L10n.text(R.string.ops_book), "", actions.map { it to operationCaption(it) }) { edit(it, lot) }
            }
        }
    }
    item { Text(L10n.text(R.string.ops_lots_trace), style = MaterialTheme.typography.titleLarge) }
    items(d.entries.filter { opsJoin(it.s("recipient"), it.s("actor"), it.s("note"), d.name(it.s("locationResourceId"))).contains(search, true) }) { e ->
        Section(opsJoin(operationCaption(if (e.s("kind") == "count") "lotCount" else e.s("kind")), e.s("delta"))) {
            Text(opsJoin(d.name(e.s("locationResourceId")), e.s("recipient"), e.s("note")))
            Text(opsJoin(e.s("createdAt").take(16), e.s("actor")), style = MaterialTheme.typography.bodySmall)
            HorizontalDivider()
        }
    }
}

private fun LazyListScope.inspectionDetail(
    d: OperationData, id: String, search: String, manage: Boolean, price: Boolean, edit: (String, JSONObject) -> Unit
) {
    val p = d.plans.firstOrNull { it.s("id") == id }
    val t = d.templates[p?.s("templateId")]
    if (p == null || t == null) { item { Notice(L10n.text(R.string.ops_errors_missing), true) }; return }
    val resource = d.items[p.s("resourceId")]
    item {
        Section(opsJoin(resource?.itemTitle(), d.units[p.s("unitId")]?.s("code"), t.s("title"))) {
            Text(opsJoin(operationCaption(p.s("state")), L10n.text(R.string.ops_maintenance_assignee), p.s("assignee")))
            if (p.held()) Notice(L10n.text(R.string.ops_maintenance_hold), true)
            Text(opsJoin(L10n.text(R.string.ops_maintenance_dueon), p.s("dueOn"), L10n.text(R.string.ops_maintenance_days), t.s("intervalDays")),
                color = if (p.inspectionDue()) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
            if (!p.isNull("nextMeter")) Text(opsJoin(t.s("meterUnit"), p.s("meter"), L10n.text(R.string.ops_meter_due), p.s("nextMeter")))
            if (price && !p.isNull("costCents")) Text(opsJoin(L10n.text(R.string.ops_maintenance_cost), operationMoney(p.getLong("costCents"), resource?.s("currency").orEmpty())))
            Text(t.a("checklist").strings().joinToString("\n"))
            if (manage && p.s("state") != "archived") {
                val action = if (p.s("state") == "repair") "repair" else "inspect"
                Button(onClick = { edit(action, p) }) { Text(operationCaption("action$action")) }
                val options = buildList {
                    add("assign")
                    if (!t.isNull("meterInterval")) add("meter")
                    if (p.s("state") == "scheduled") addAll(listOf("defect", "archive"))
                }
                Choice(L10n.text(R.string.ops_maintenance_action), "", options.map { it to operationCaption("action$it") }) { edit(it, p) }
            }
        }
    }
    item { Text(L10n.text(R.string.ops_maintenance_history), style = MaterialTheme.typography.titleLarge) }
    items(d.reports.filter { opsJoin(it.s("actor"), it.s("assignee"), it.s("note"), it.s("performedOn"), operationCaption(it.s("kind"))).contains(search, true) }) { r ->
        Section(opsJoin(r.s("performedOn"), operationCaption(r.s("kind")))) {
            Text(opsJoin(r.s("actor"), r.s("assignee"), r.s("note")))
            if (!t.isNull("meterInterval")) Text(opsJoin(r.s("meter"), t.s("meterUnit")))
            if (price && !r.isNull("costCents")) Text(operationMoney(r.getLong("costCents"), r.s("currency")))
            r.a("results").objects().forEach { result ->
                Text(opsJoin(if (result.optBoolean("ok")) L10n.text(R.string.ops_maintenance_pass) else L10n.text(R.string.ops_maintenance_fail), result.s("point"), result.s("value")))
            }
            HorizontalDivider()
        }
    }
}
