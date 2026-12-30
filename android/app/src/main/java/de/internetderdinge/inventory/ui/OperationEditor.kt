package de.internetderdinge.inventory.ui

import android.Manifest
import android.app.DatePickerDialog
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import de.internetderdinge.inventory.L10n
import de.internetderdinge.inventory.R
import de.internetderdinge.inventory.data.*
import java.time.LocalDate
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

@Composable internal fun OperationScan(close: () -> Unit, onResult: (String) -> Unit) {
    val context = LocalContext.current
    var granted by remember { mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    var failed by remember { mutableStateOf(false) }
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it; failed = !it }
    LaunchedEffect(Unit) { if (!granted) permission.launch(Manifest.permission.CAMERA) }
    Dialog(onDismissRequest = close) {
        Surface(shape = MaterialTheme.shapes.large) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(L10n.text(R.string.ops_scan), style = MaterialTheme.typography.titleLarge)
                if (failed) Notice(L10n.text(R.string.ops_scanner_error), true)
                else if (granted) CameraPreview(Modifier.fillMaxWidth().height(340.dp), true, false, false, {},
                    { code, _ -> onResult(operationSearch(code)) }, { failed = true })
                TextButton(onClick = close) { Text(L10n.text(R.string.ops_dismiss)) }
            }
        }
    }
}

@Composable private fun ItemPicker(
    data: OperationData, module: StockModule, selection: List<String>, close: () -> Unit, choose: (String, String) -> Unit
) {
    var search by remember { mutableStateOf("") }
    var scan by remember { mutableStateOf(false) }
    val matches = if (search.isBlank()) emptyList() else data.units.values.filter { opsJoin(it.s("code"), it.s("id")).contains(search, true) }
    val targets = matches.map { it.s("resourceId") }.toSet()
    val items = data.items.values.filter {
        (module != StockModule.Lots || it.s("mode") != "serialized") &&
            (it.searchText().contains(search, true) || it.s("id") in targets)
    }
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.padding(18.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(search, { search = it }, Modifier.fillMaxWidth(), singleLine = true, label = { Text(L10n.text(R.string.ops_search)) },
                    trailingIcon = { IconButton(onClick = { scan = true }) { Icon(Icons.Outlined.QrCodeScanner, L10n.text(R.string.ops_scan)) } })
                if (items.isEmpty()) Notice(L10n.text(R.string.ops_empty))
                LazyColumn(Modifier.weight(1f)) {
                    items(items, key = { it.s("id") }) { item ->
                        val id = item.s("id")
                        LinkRow(opsJoin(if (id in selection) "✓" else "", item.itemTitle())) {
                            val unit = matches.firstOrNull { it.s("resourceId") == id && (it.s("id") == search || it.s("code") == search) }
                            choose(id, unit?.s("id").orEmpty())
                        }
                    }
                }
                Button(onClick = close) { Text(L10n.text(R.string.ui_done_25d52d7e)) }
            }
        }
        if (scan) OperationScan({ scan = false }) { search = it; scan = false }
    }
}

@Composable internal fun OperationEditor(api: Api, data: OperationData, edit: OperationEdit, close: () -> Unit, saved: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val retry = remember { OperationRetry() }
    val record = edit.record
    val action = edit.action
    var v by remember { mutableStateOf(edit.initial(data)) }
    var busy by remember { mutableStateOf(false) }
    var picker by remember { mutableStateOf(false) }
    var csv by remember { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var pending by remember { mutableStateOf<JSONObject?>(null) }
    var confirm by remember { mutableStateOf("") }
    val template = data.templates[v.s("template")]
    val points = template?.a("checklist")?.strings().orEmpty()
    val item = data.items[v.s("resource")]
    val price = data.permissions.optBoolean("price")
    fun set(key: String, value: Any) { v = v.copy().put(key, value) }

    val importFile = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            csv = ""
            busy = true
            scope.launch {
                try {
                    csv = withContext(Dispatchers.IO) {
                        val bytes = ByteArray(2_000_001)
                        var count = 0
                        context.contentResolver.openInputStream(uri)!!.use { input ->
                            while (count < bytes.size) {
                                val n = input.read(bytes, count, bytes.size - count)
                                if (n <= 0) break
                                count += n
                            }
                        }
                        require(count in 1..2_000_000)
                        bytes.decodeToString(0, count, throwOnInvalidSequence = true)
                    }
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { error = L10n.text(R.string.ops_errors_csv) }
                finally { busy = false }
            }
        }
    }

    fun runRequest(block: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = ""
        scope.launch {
            try { block() }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { error = operationFailure(e) }
            finally { busy = false }
        }
    }
    suspend fun post(body: JSONObject) {
        val response = api.call("stock/" + edit.module.path, "POST", body, retry.keyFor(body))
        saved(response.getString("id"))
    }
    fun prepare() = runRequest {
        if (action == "import") {
            require(csv.isNotEmpty()) { "csv" }
            val preview = api.call("stock/maintenance/import-preview", "POST",
                obj("templateId" to v.s("template"), "assignee" to v.s("assignee"), "csv" to csv))
            val rows = preview.a("rows").objects()
            require(preview.s("action") == "import" && preview.s("templateId") == v.s("template") && rows.isNotEmpty()) { "csv" }
            confirm = L10n.text(R.string.ops_maintenance_confirmimport, rows.size, rows.count { !it.optBoolean("passed") })
            pending = preview
        } else {
            if (action == "plan" && item?.s("mode") == "serialized") require(v.s("unit").isNotEmpty()) { "unitRequired" }
            val body = edit.command(v, points)
            if (edit.module == StockModule.Lots) {
                val kind = if (action == "create") v.s("kind") else action
                confirm = opsJoin(item?.itemTitle(), record.s("number", v.s("name")), operationCaption(kind), v.s("amount"),
                    data.name(v.s("location")), if (action == "transfer") data.name(v.s("destination")) else "",
                    if (action == "issue" && record.expired()) L10n.text(R.string.ops_lots_confirmexpired) else "")
                pending = body
            } else post(body)
        }
    }

    @Composable fun field(key: String, title: String, number: Boolean = false, lines: Int = 1) {
        TextInput(title, v.s(key), { set(key, it) }, number, lines)
    }
    @Composable fun choice(key: String, title: String, options: List<Pair<String, String>>) {
        Choice(title, v.s(key), options) { set(key, it) }
    }
    @Composable fun location(destination: Boolean = false) {
        val outgoing = !destination && action in listOf("issue", "release", "transfer", "waste")
        val options = if (outgoing) data.available(record.s("id")).map {
            val id = it.s("locationResourceId")
            id to opsJoin(data.name(id), it.s("quantity"))
        } else listOf("" to (if (edit.module == StockModule.Counts) L10n.text(R.string.ops_allplaces) else L10n.text(R.string.ops_unassigned))) +
            data.items.values.filter { it.optBoolean("container") }.map { it.s("id") to it.itemTitle() }
        choice(if (destination) "destination" else "location", if (destination) L10n.text(R.string.ops_lots_destination) else L10n.text(R.string.ops_location), options)
    }
    @Composable fun chooseItem() {
        OutlinedButton(onClick = { picker = true }) {
            Text(if (edit.module == StockModule.Counts) L10n.text(R.string.ops_stocktakes_selected, v.a("selected").length())
                 else opsJoin(L10n.text(R.string.ops_item), item?.itemTitle() ?: L10n.text(R.string.ops_choose)))
        }
    }
    @Composable fun day(label: String) {
        val date = LocalDate.parse(v.s("date"))
        OutlinedButton(onClick = {
            DatePickerDialog(context, { _, y, m, d -> set("date", LocalDate.of(y, m + 1, d).toString()) },
                date.year, date.monthValue - 1, date.dayOfMonth).show()
        }) { Text(opsJoin(label, date.toString())) }
    }

    Dialog(onDismissRequest = { if (!busy) close() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize()) {
            Column(Modifier.padding(18.dp).imePadding(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(edit.title, style = MaterialTheme.typography.headlineSmall)
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    when (edit.module) {
                        StockModule.Counts -> if (action == "create") {
                            field("name", L10n.text(R.string.ops_name))
                            choice("kind", L10n.text(R.string.ops_stocktakes_scope), listOf("full", "cycle", "spot").map { it to operationCaption(it) })
                            if (v.s("kind") == "spot") chooseItem()
                            location()
                            Toggle(L10n.text(R.string.ops_stocktakes_blind), v.optBoolean("blind")) { set("blind", it) }
                            field("participants", L10n.text(R.string.ops_stocktakes_members), lines = 2)
                            Text(L10n.text(R.string.ops_stocktakes_everyone))
                            field("tolerance", L10n.text(R.string.ops_stocktakes_units), true)
                            field("percent", L10n.text(R.string.ops_stocktakes_percent), true)
                            Text(L10n.text(R.string.ops_stocktakes_rules))
                        } else {
                            Text(opsJoin(record.s("title"), record.s("label"), record.s("locationName"), record.s("lotNumber")))
                            if (!record.isNull("expected")) Text(opsJoin(L10n.text(R.string.ops_stocktakes_expected), record.s("expected")))
                            if (!record.isNull("counted")) Text(opsJoin(L10n.text(R.string.ops_stocktakes_actual), record.s("counted")))
                            when (action) {
                                "count" -> { field("amount", L10n.text(R.string.ops_stocktakes_actual), true); field("note", L10n.text(R.string.ops_note), lines = 2) }
                                "close" -> Notice(L10n.text(R.string.ops_stocktakes_closeconfirm))
                                "cancel" -> Notice(L10n.text(R.string.ops_stocktakes_cancelconfirm), true)
                                "recount" -> Notice(L10n.text(R.string.ops_stocktakes_recountconfirm))
                            }
                        }
                        StockModule.Lots -> {
                            if (action == "create") {
                                chooseItem()
                                field("name", L10n.text(R.string.ops_number))
                                field("supplier", L10n.text(R.string.ops_lots_supplier))
                                Toggle(L10n.text(R.string.ops_expiry_toggle), v.optBoolean("hasExpiry")) { set("hasExpiry", it) }
                                if (v.optBoolean("hasExpiry")) day(L10n.text(R.string.ops_lots_expiry))
                                field("minimum", L10n.text(R.string.ops_lots_minimum), true)
                                if (price) field("price", opsJoin(L10n.text(R.string.ops_lots_unitprice), item?.s("currency")), true)
                                choice("kind", L10n.text(R.string.ops_booking), listOf("receipt","allocate").map { it to operationCaption(it) })
                                Text(L10n.text(R.string.ops_lots_help))
                            } else Text(opsJoin(item?.itemTitle(), record.s("number")))
                            field("amount", L10n.text(R.string.ops_quantity), true)
                            location()
                            if (action == "transfer") location(true)
                            if (action == "issue") field("recipient", L10n.text(R.string.ops_lots_recipient))
                            field("note", if (action in listOf("waste","release")) L10n.text(R.string.ops_notes_required) else L10n.text(R.string.ops_note), lines = 2)
                        }
                        StockModule.Maintenance -> if (action == "template") {
                            field("name", L10n.text(R.string.ops_name))
                            field("days", L10n.text(R.string.ops_maintenance_days), true)
                            field("interval", L10n.text(R.string.ops_maintenance_interval), true)
                            field("meterUnit", L10n.text(R.string.ops_maintenance_meterunit))
                            field("checklist", L10n.text(R.string.ops_maintenance_checklist), lines = 5)
                        } else {
                            if (action == "plan" || action == "import")
                                choice("template", L10n.text(R.string.ops_maintenance_template), data.templates.map { it.key to it.value.s("title") })
                            else Text(opsJoin(item?.itemTitle(), data.units[record.s("unitId")]?.s("code"), template?.s("title")))
                            if (action == "plan") {
                                chooseItem()
                                if (item?.s("mode") == "serialized")
                                    choice("unit", L10n.text(R.string.ops_maintenance_unit), data.units.values.filter { it.s("resourceId") == v.s("resource") }.map { it.s("id") to it.s("code") })
                                day(L10n.text(R.string.ops_maintenance_dueon))
                            }
                            if (action in listOf("plan","import","assign")) field("assignee", L10n.text(R.string.ops_maintenance_assignee))
                            if (action == "import") {
                                Text(L10n.text(R.string.ops_maintenance_csvhelp))
                                OutlinedButton(onClick = { importFile.launch(arrayOf("text/*", "application/csv", "application/vnd.ms-excel")) }) {
                                    Text(opsJoin(L10n.text(R.string.ops_maintenance_csv), if (csv.isNotBlank()) "✓" else ""))
                                }
                            } else if (action == "archive") Notice(L10n.text(R.string.ops_maintenance_confirmarchive), true)
                            else {
                                if (template != null && !template.isNull("meterInterval") && action != "assign")
                                    field("meter", opsJoin(L10n.text(R.string.ops_maintenance_meter), template.s("meterUnit")), true)
                                if (action == "inspect") points.forEachIndexed { index, point ->
                                    Section(point) {
                                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                            listOf("pass","fail").forEach { result ->
                                                FilterChip(v.s("point$index") == result, { set("point$index", result) }, { Text(operationCaption(result)) })
                                            }
                                        }
                                        field("value$index", L10n.text(R.string.ops_maintenance_measure))
                                    }
                                }
                                if (action != "plan") {
                                    if (price && action in listOf("inspect","repair","defect"))
                                        field("price", opsJoin(L10n.text(R.string.ops_maintenance_cost), item?.s("currency")), true)
                                    field("note", L10n.text(R.string.ops_maintenance_notes), lines = 2)
                                }
                            }
                        }
                    }
                }
                if (error.isNotBlank()) Notice(error, true)
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = close, enabled = !busy) { Text(L10n.text(R.string.ops_dismiss)) }
                    if (busy) CircularProgressIndicator()
                    else Button(onClick = { prepare() }) { Text(if (action == "import") L10n.text(R.string.ops_preview) else L10n.text(R.string.ops_save)) }
                }
            }
        }
        if (picker) {
            val multi = edit.module == StockModule.Counts
            val selected = if (multi) v.a("selected").strings() else listOf(v.s("resource"))
            ItemPicker(data, edit.module, selected, { picker = false }) { id, unit ->
                if (multi) set("selected", JSONArray(if (id in selected) selected - id else selected + id))
                else { set("resource", id); set("unit", unit); picker = false }
            }
        }
        pending?.let { body ->
            Confirm(L10n.text(R.string.ops_review), confirm, busy, { pending = null }) { pending = null; runRequest { post(body) } }
        }
    }
}
