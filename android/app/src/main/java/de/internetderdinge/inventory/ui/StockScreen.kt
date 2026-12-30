package de.internetderdinge.inventory.ui

import de.internetderdinge.inventory.L10n
import de.internetderdinge.inventory.R

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import de.internetderdinge.inventory.AppModel
import de.internetderdinge.inventory.data.*
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException

@Composable fun StockScreen(model: AppModel, api: Api, id: String, navigate: (String) -> Unit, selectedUnit: String? = null) {
    var dialog by remember { mutableStateOf("") }
    var selected by remember { mutableStateOf(obj()) }
    val manage = api.session.allows("stock.manage", "write")
    Remote(model, api, "resources/$id/stock") { data ->
        val config = data.o("config")
        LaunchedEffect(selectedUnit) {
            if (selectedUnit != null) data.a("units").objects().firstOrNull { it.s("id") == selectedUnit }?.let { selected = it; if (manage) dialog = "unit" }
        }
        fun unitName(count: Int) = config.s("unitName").let {
            if (it == "unit" || it.isBlank()) L10n.text(if (count == 1) R.string.ux_unit else R.string.ux_pieces) else it
        }
        Page {
            Heading(data.o("resource").s("name"), "${data.o("resource").s("quantity")} ${unitName(data.o("resource").optInt("quantity"))} · ${if (config.s("trackingMode") == "serialized") L10n.text(R.string.ui_individual_units_b2614fdf) else L10n.text(R.string.ui_bulk_8dff8f29)}")
            if (manage) {
                Row { Button(onClick = { dialog = "movement" }) { Text(L10n.text(R.string.ui_book_stock_e4df72bd)) }; TextButton(onClick = { dialog = "config" }) { Text(L10n.text(R.string.ui_configure_4a51c9b7)) } }
                if (api.session.allows("ai.use", "ai")) OutlinedButton(onClick = { navigate("camera/count:$id") }) { Text(L10n.text(R.string.ui_count_with_camera_21d68c90)) }
            }
            OperationLinks(api.session, navigate, id)
            Section(L10n.text(R.string.ui_planning_e6639d06)) {
                Text(L10n.text(R.string.ui_minimum_stock_0_reorder_1_a453f888, config.s("minimumStock"), config.s("reorderQuantity")))
                val f = data.o("forecast")
                Text(L10n.text(R.string.ui_average_daily_usage_0_b4b74efe, java.text.NumberFormat.getNumberInstance().format(f.optDouble("averageDailyUsage", 0.0))))
                if (!f.isNull("daysUntilStockout")) Text(L10n.text(R.string.ui_days_of_stock_0_b70acec1, f.s("daysUntilStockout")))
                if (f.optBoolean("isBelowMinimum")) Notice(L10n.text(R.string.ui_below_minimum_stock_suggestion_reorder_0_3c6c18cc, f.s("suggestedReorderQuantity")))
                Text(L10n.text(R.string.ui_ordered_0_expected_stock_1_7286a57e, data.o("procurement").s("onOrder", "0"), data.o("procurement").s("projectedQuantity", "0")))
            }
            if (config.s("trackingMode") == "serialized") Section(L10n.text(R.string.ui_units_f2e92114)) {
                if (manage) OutlinedButton(onClick = { dialog = "units" }) { Text(L10n.text(R.string.ui_add_units_6f8e267d)) }
                data.a("units").objects().forEach { unit -> LinkRow(unit.s("code"), "${label(unit.s("status"))} · ${unit.s("location")}") { if (manage) { selected = unit; dialog = "unit" } } }
            }
            Section(L10n.text(R.string.ui_movements_06e68223)) {
                val dates = DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT).withZone(ZoneId.systemDefault())
                data.a("movements").objects().forEach { move ->
                    val date = runCatching { dates.format(Instant.parse(move.s("createdAt"))) }.getOrDefault(move.s("createdAt"))
                    val delta = move.optInt("delta")
                    val title = when (move.s("type")) {
                        "opening_balance", "opening-balance" -> L10n.text(R.string.ux_opening)
                        "purchase-receipt" -> L10n.text(R.string.ux_received)
                        else -> if (move.s("reason") == "Opening balance") L10n.text(R.string.ux_opening)
                            else movementTypes().firstOrNull { it.first == move.s("type") }?.second ?: label(move.s("type"))
                    }
                    val change = when {
                        delta > 0 -> "+$delta"
                        delta < 0 -> delta.toString()
                        else -> "·"
                    }
                    ListItem(content = { Text("$title $change ${if (delta == 0) "" else "→ "}${move.s("balanceAfter")} ${unitName(move.optInt("balanceAfter"))}") },
                        supportingContent = { Text(listOf(date, move.s("note")).filter { it.isNotBlank() }.joinToString("\n")) })
                }
                if (data.a("movements").length() == 0) Text(L10n.text(R.string.ui_no_movements_yet_beb57478))
            }
        }
        when (dialog) {
            "movement" -> StockMovementDialog(model, api, id, data) { dialog = "" }
            "config" -> FormDialog(L10n.text(R.string.ui_configure_stock_c1c0c5cc), listOf(Field("trackingMode", L10n.text(R.string.ui_tracking_28e5d3d4), "choice", listOf("bulk" to L10n.text(R.string.ui_quantity_1bece813), "serialized" to L10n.text(R.string.ui_individual_units_b2614fdf))), Field("minimumStock", L10n.text(R.string.ui_minimum_stock_0c96df5c), "int", required = true), Field("reorderQuantity", L10n.text(R.string.ui_reorder_quantity_aff18853), "int", required = true), Field("leadTimeDays", L10n.text(R.string.ui_lead_time_in_days_6a859361), "int", required = true), Field("unitName", L10n.text(R.string.ui_unit_d5ba1549))), config, model.busy, { dialog = "" }) { body -> model.run { model.mutate(api, "resources/$id/stock/config", "PATCH", body); dialog = "" } }
            "units" -> FormDialog(L10n.text(R.string.ui_add_units_6f8e267d), listOf(Field("count", L10n.text(R.string.ui_count_1_100_5e45ba49), "int"), Field("codes", L10n.text(R.string.ui_codes_one_per_line_eb642f60), "multiline"), Field("location", L10n.text(R.string.ui_location_ecf34cc8))), obj("count" to 1), model.busy, { dialog = "" }) { body -> model.run {
                val codes = body.s("codes").lines().map(String::trim).filter(String::isNotBlank); body.remove("codes")
                if (codes.isNotEmpty()) { body.remove("count"); body.put("codes", JSONArray(codes)) }
                require((if (codes.isEmpty()) body.optInt("count") else codes.size) in 1..100)
                model.mutate(api, "resources/$id/stock/units", "POST", body); dialog = ""
            } }
            "unit" -> FormDialog(selected.s("code"), listOf(Field("status", L10n.text(R.string.ui_status_920e413c), "choice", (listOf("available", "reserved", "in-use", "maintenance", "consumed", "lost", "retired")).map { it to label(it) }), Field("location", L10n.text(R.string.ui_location_ecf34cc8)), Field("reason", L10n.text(R.string.ui_reason_b45f40c7)), Field("note", L10n.text(R.string.ui_note_74b487d9))), selected, model.busy, { dialog = "" }) { body -> model.run { body.put("occurredAt", Instant.now().toString()); if (body.s("location").isBlank()) body.put("location", JSONObject.NULL); model.mutate(api, "resources/$id/stock/units/${selected.s("id")}", "PATCH", body); dialog = "" } }
        }
    }
}

private fun movementTypes() = listOf(
    "receipt" to L10n.text(R.string.ui_goods_receipt_d84ec7ae),
    "issue" to L10n.text(R.string.ui_goods_issue_6a5beb89),
    "adjustment" to L10n.text(R.string.ui_adjustment_62bc7c7f),
    "return" to L10n.text(R.string.ui_return_6223760a),
    "waste" to L10n.text(R.string.ui_waste_295b9e6f),
    "transfer" to L10n.text(R.string.ui_transfer_dde8bef7)
)

@Composable
private fun StockMovementDialog(model: AppModel, api: Api, id: String, data: JSONObject, close: () -> Unit) {
    var kind by remember { mutableStateOf("receipt") }
    var amount by remember { mutableStateOf("1") }
    var reason by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var location by remember { mutableStateOf("") }
    var review by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var places by remember { mutableStateOf<JSONObject?>(null) }
    var from by remember { mutableStateOf("") }
    var to by remember { mutableStateOf("") }
    val transfer = kind == "transfer"
    val types = movementTypes()
    val resource = data.o("resource")
    val stock = resource.optInt("quantity")
    val units = amount.toIntOrNull() ?: 0
    val change = when (kind) {
        "issue", "waste" -> -units
        "transfer" -> 0
        else -> units
    }
    val breakdown = places?.o("breakdown")
    val options = listOf("" to L10n.text(R.string.ux_unassigned)) +
        places?.a("availableLocations")?.objects().orEmpty().filter { it.s("id") != id }.map { it.s("id") to it.s("name") }
    val balances = breakdown?.a("locations")?.objects().orEmpty().associate {
        it.s("locationResourceId") to it.optInt("quantity")
    } + ("" to (breakdown?.optInt("unassignedQuantity") ?: 0))
    val source = balances[from] ?: 0
    val target = balances[to] ?: 0
    val allowed = api.session.allows("inventory.location.read") && data.o("config").s("trackingMode") == "bulk"
    LaunchedEffect(transfer) {
        if (!transfer || !allowed) return@LaunchedEffect
        places = null
        try {
            val result = api.call("resources/$id/stock/locations")
            places = result
            val split = result.o("breakdown")
            from = if (split.optInt("unassignedQuantity") > 0) "" else
                split.a("locations").objects().firstOrNull { it.optInt("quantity") > 0 }?.s("locationResourceId").orEmpty()
            to = if (from.isNotBlank()) "" else result.a("availableLocations").objects().firstOrNull { it.s("id") != id }?.s("id").orEmpty()
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { error = e.message ?: L10n.text(R.string.ui_loading_failed_e6f70b64) }
    }
    val invalid = when {
        transfer && (!allowed || (places != null && options.size < 2)) -> L10n.text(R.string.ux_transfer_requires)
        transfer && places == null -> ""
        units !in -2000000000..2000000000 || units == 0 || (kind != "adjustment" && units < 0) ->
            L10n.text(if (kind == "adjustment") R.string.ui_the_stock_change_must_not_be_zero_d6e19580 else R.string.ux_positive)
        transfer && from == to -> L10n.text(R.string.ux_distinct)
        transfer && units > source -> L10n.text(R.string.ux_available, source)
        change < 0 && stock.toLong() + change < 0 && !api.session.capabilities.o("organization").optBoolean("allowNegativeStock") ->
            L10n.text(R.string.ux_available, stock.coerceAtLeast(0))
        else -> null
    }
    fun name(key: String) = options.firstOrNull { it.first == key }?.second.orEmpty()
    val summary = if (transfer) {
        "${name(from)}   $source → ${source - units}\n${name(to)}   $target → ${target.toLong() + units}"
    } else {
        "${types.first { it.first == kind }.second} ${if (change > 0) "+" else ""}$change · $stock → ${stock.toLong() + change}"
    }
    AlertDialog(
        onDismissRequest = { if (!model.busy) close() },
        title = { Text(L10n.text(if (review) R.string.ui_review_stock_change_6bb00922 else R.string.ui_stock_movement_e740ea2d)) },
        text = {
            key(review) {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(resource.s("name"))
                    error?.let { Notice(it, true) }
                    if (!review) {
                        Choice(L10n.text(R.string.ui_kind_75df3579), kind, types) { kind = it; error = null }
                        if (transfer && options.size > 1) {
                            Choice(L10n.text(R.string.ux_from), from, options) {
                                if (it == to) to = from
                                from = it
                            }
                            Choice(L10n.text(R.string.ux_to), to, options.filter { it.first != from }) { to = it }
                        }
                        TextInput(L10n.text(if (kind == "adjustment") R.string.ui_change_43f9b762 else R.string.ui_quantity_1bece813), amount, { amount = it; error = null }, number = kind != "adjustment")
                    }
                    if (invalid == null) Text(summary, style = MaterialTheme.typography.titleMedium)
                    else if (invalid.isNotEmpty()) Notice(invalid, true)
                    else if (error == null) LinearProgressIndicator()
                    if (!review) {
                        TextInput(L10n.text(R.string.ui_reason_b45f40c7), reason, { reason = it })
                        TextInput(L10n.text(R.string.ui_note_74b487d9), note, { note = it })
                        if (!transfer) TextInput(L10n.text(R.string.ui_location_ecf34cc8), location, { location = it })
                    } else listOf(reason, note, if (transfer) "" else location).filter { it.isNotBlank() }.forEach { Text(it) }
                }
            }
        },
        dismissButton = {
            TextButton(enabled = !model.busy, onClick = { if (review) review = false else close() }) {
                Text(L10n.text(if (review) R.string.ui_edit_84e45ee7 else R.string.ui_cancel_f7ff1178))
            }
        },
        confirmButton = {
            Button(enabled = invalid == null && !model.busy, onClick = {
                if (!review) review = true
                else {
                    val body = obj("type" to kind, "delta" to change, "expectedQuantity" to stock, "reason" to reason, "note" to note)
                    if (transfer) {
                        body.put("quantity", units)
                        body.put("fromLocationResourceId", from.ifEmpty { JSONObject.NULL })
                        body.put("toLocationResourceId", to.ifEmpty { JSONObject.NULL })
                    } else body.put("location", location)
                    model.run {
                        try {
                            model.mutate(api, "resources/$id/stock/movements", "POST", body, true)
                            close()
                        } catch (e: CancellationException) { throw e }
                        catch (e: Exception) { error = e.message ?: L10n.text(R.string.ui_operation_failed_544e92c9); review = false }
                    }
                }
            }) { Text(L10n.text(if (review) R.string.ui_book_stock_e4df72bd else R.string.ui_review_a1ca1357)) }
        }
    )
}
