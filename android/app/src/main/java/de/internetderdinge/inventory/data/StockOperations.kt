package de.internetderdinge.inventory.data

import de.internetderdinge.inventory.L10n
import de.internetderdinge.inventory.R
import org.json.JSONObject
import org.json.JSONArray
import java.time.LocalDate
import java.time.ZoneOffset

fun operationCaption(key: String): String = when (key) {
    "all" -> L10n.text(R.string.ops_all)
    "create" -> L10n.text(R.string.ops_save)
    "count" -> L10n.text(R.string.ops_stocktakes_actual)
    "template" -> L10n.text(R.string.ops_maintenance_newtemplate)
    "plan" -> L10n.text(R.string.ops_maintenance_newplan)
    "inspect" -> L10n.text(R.string.ops_maintenance_actioninspect)
    "defect" -> L10n.text(R.string.ops_maintenance_actiondefect)
    "archive" -> L10n.text(R.string.ops_maintenance_actionarchive)
    "import" -> L10n.text(R.string.ops_maintenance_import)
    "meter" -> L10n.text(R.string.ops_maintenance_meter)
    "unit" -> L10n.text(R.string.ops_maintenance_unit)
    "recount" -> L10n.text(R.string.ops_stocktakes_recount)
    "pending" -> L10n.text(R.string.ops_stocktakes_pending)
    "full" -> L10n.text(R.string.ops_stocktakes_full)
    "cycle" -> L10n.text(R.string.ops_stocktakes_cycle)
    "spot" -> L10n.text(R.string.ops_stocktakes_spot)
    "open" -> L10n.text(R.string.ops_stocktakes_open)
    "paused" -> L10n.text(R.string.ops_stocktakes_paused)
    "closed" -> L10n.text(R.string.ops_stocktakes_closed)
    "cancelled" -> L10n.text(R.string.ops_stocktakes_cancelled)
    "review" -> L10n.text(R.string.ops_stocktakes_review)
    "stale" -> L10n.text(R.string.ops_stocktakes_stale)
    "approve" -> L10n.text(R.string.ops_stocktakes_approve)
    "close" -> L10n.text(R.string.ops_stocktakes_close)
    "pause" -> L10n.text(R.string.ops_stocktakes_pause)
    "cancel" -> L10n.text(R.string.ops_stocktakes_cancel)
    "resume" -> L10n.text(R.string.ops_stocktakes_resume)
    "receipt" -> L10n.text(R.string.ops_lots_receipt)
    "issue" -> L10n.text(R.string.ops_lots_issue)
    "transfer" -> L10n.text(R.string.ops_lots_transfer)
    "waste" -> L10n.text(R.string.ops_lots_waste)
    "allocate" -> L10n.text(R.string.ops_lots_allocate)
    "release" -> L10n.text(R.string.ops_lots_release)
    "remaining" -> L10n.text(R.string.ops_lots_remaining)
    "low" -> L10n.text(R.string.ops_lots_low)
    "expired" -> L10n.text(R.string.ops_lots_expired)
    "soon" -> L10n.text(R.string.ops_lots_soon)
    "active" -> L10n.text(R.string.ops_maintenance_active)
    "mine" -> L10n.text(R.string.ops_maintenance_mine)
    "due" -> L10n.text(R.string.ops_maintenance_due)
    "scheduled" -> L10n.text(R.string.ops_maintenance_scheduled)
    "repair" -> L10n.text(R.string.ops_maintenance_repair)
    "retest" -> L10n.text(R.string.ops_maintenance_retest)
    "archived" -> L10n.text(R.string.ops_maintenance_archived)
    "pass" -> L10n.text(R.string.ops_maintenance_pass)
    "fail" -> L10n.text(R.string.ops_maintenance_fail)
    "assign" -> L10n.text(R.string.ops_maintenance_assign)
    "actionmeter" -> L10n.text(R.string.ops_maintenance_actionmeter)
    "actionassign" -> L10n.text(R.string.ops_maintenance_actionassign)
    "actionarchive" -> L10n.text(R.string.ops_maintenance_actionarchive)
    "actionrepair" -> L10n.text(R.string.ops_maintenance_actionrepair)
    "actioninspect" -> L10n.text(R.string.ops_maintenance_actioninspect)
    "actiondefect" -> L10n.text(R.string.ops_maintenance_actiondefect)
    "newimport" -> L10n.text(R.string.ops_maintenance_newimport)
    "lotCount" -> L10n.text(R.string.ops_lots_count)
    else -> key
}

fun operationError(key: String): String = when (key) {
    "invalid" -> L10n.text(R.string.ops_errors_invalid)
    "failed" -> L10n.text(R.string.ops_errors_failed)
    "forbidden" -> L10n.text(R.string.ops_errors_forbidden)
    "conflict" -> L10n.text(R.string.ops_errors_conflict)
    "duplicate" -> L10n.text(R.string.ops_errors_duplicate)
    "LOT_STOCK_CONFLICT" -> L10n.text(R.string.ops_errors_lot_stock_conflict)
    "INSPECTION_HOLD" -> L10n.text(R.string.ops_errors_inspection_hold)
    "empty" -> L10n.text(R.string.ops_errors_empty)
    "missing" -> L10n.text(R.string.ops_errors_missing)
    "serialized" -> L10n.text(R.string.ops_errors_serialized)
    "recipient" -> L10n.text(R.string.ops_errors_recipient)
    "sameLocation" -> L10n.text(R.string.ops_errors_samelocation)
    "noteRequired" -> L10n.text(R.string.ops_errors_noterequired)
    "shortage" -> L10n.text(R.string.ops_errors_shortage)
    "priceRange" -> L10n.text(R.string.ops_errors_pricerange)
    "unknownMember" -> L10n.text(R.string.ops_errors_unknownmember)
    "incomplete" -> L10n.text(R.string.ops_errors_incomplete)
    "stale" -> L10n.text(R.string.ops_errors_stale)
    "serializedCount" -> L10n.text(R.string.ops_errors_serializedcount)
    "lead" -> L10n.text(R.string.ops_errors_lead)
    "state" -> L10n.text(R.string.ops_errors_state)
    "unitRequired" -> L10n.text(R.string.ops_errors_unitrequired)
    "future" -> L10n.text(R.string.ops_errors_future)
    "meterBackwards" -> L10n.text(R.string.ops_errors_meterbackwards)
    "assignee" -> L10n.text(R.string.ops_errors_assignee)
    "checklist" -> L10n.text(R.string.ops_errors_checklist)
    "csv" -> L10n.text(R.string.ops_errors_csv)
    else -> L10n.text(R.string.ops_errors_failed)
}


enum class StockModule(val path: String, val title: Int, val intro: Int) {
    Counts("stocktakes", R.string.ops_stocktakes_title, R.string.ops_stocktakes_intro),
    Lots("lots", R.string.ops_lots_title, R.string.ops_lots_intro),
    Maintenance("maintenance", R.string.ops_maintenance_title, R.string.ops_maintenance_intro);

    fun visible(session: Session) = session.allows("inventory.read") &&
        session.allows(if (this == Counts) "counts.read" else "stock.read") &&
        (this == Maintenance || session.allows("inventory.location.read"))

    fun route(resource: String = "", detail: String = "") = "$path/$resource/$detail"
}

fun operationToday(): LocalDate = LocalDate.now(ZoneOffset.UTC)
fun JSONObject.held() = s("state") in setOf("repair", "retest")
fun JSONObject.inspectionDue(today: LocalDate = operationToday()) = s("state") != "archived" &&
    (held() || s("dueOn") <= today.toString() || (!isNull("nextMeter") && optLong("meter") >= optLong("nextMeter")))
fun JSONObject.expired() = !isNull("expiresOn") && s("expiresOn") < operationToday().toString()
fun JSONObject.expiresSoon() = !isNull("expiresOn") && !expired() && s("expiresOn") <= operationToday().plusDays(30).toString()
fun JSONObject.pendingApproval() = optBoolean("review") && isNull("approvedBy")
fun JSONObject.difference(): String = if (isNull("expected") || isNull("counted")) "" else (getLong("counted") - getLong("expected")).toString()
fun JSONObject.itemTitle() = opsJoin(s("name"), s("sku").ifBlank { s("barcode").ifBlank { s("serial") } })
fun JSONObject.searchText() = opsJoin(s("name"), s("id"), s("sku"), s("barcode"), s("serial"), s("aliases"))
fun opsJoin(vararg text: String?) = text.filterNotNull().filter { it.isNotBlank() }.joinToString(" · ")
fun operationSearch(raw: String) = InventoryLink.parse(raw)?.let { it.unitId ?: it.resourceId } ?: raw.trim()
fun operationFailure(e: Exception) = when (e) {
    is ApiError -> operationError(if (e.status == 403) "forbidden" else e.message.orEmpty())
    is IllegalArgumentException -> operationError(e.message ?: "invalid")
    else -> L10n.text(R.string.ops_errors_failed)
}
fun operationMoney(cents: Long, currency: String) = opsJoin(cents.toBigDecimal().movePointLeft(2).toPlainString(), currency)

class OperationData(val raw: JSONObject) {
    val subject = raw.s("subject")
    val permissions = raw.o("permissions")
    val items = raw.a("items").objects().associateBy { it.s("id") }
    val sessions = raw.a("sessions").objects()
    val lines = raw.a("lines").objects()
    val lots = raw.a("lots").objects()
    val balances = raw.a("balances").objects().groupBy { it.s("lotId") }
    val entries = raw.a("entries").objects()
    val plans = raw.a("plans").objects()
    val units = raw.a("units").objects().associateBy { it.s("id") }
    val templates = raw.a("templates").objects().associateBy { it.s("id") }
    val reports = raw.a("reports").objects()

    fun name(id: String) = if (id.isBlank()) L10n.text(R.string.ops_unassigned) else items[id]?.s("name") ?: id
    fun available(id: String) = balances[id].orEmpty().filter { it.optInt("quantity") > 0 }
    fun total(id: String) = balances[id].orEmpty().sumOf { it.optLong("quantity") }
    fun canPost(session: JSONObject) = session.s("state") == "open" && session.s("lead") == subject &&
        permissions.optBoolean("manage") && lines.isNotEmpty() &&
        lines.none { it.isNull("counted") || it.pendingApproval() || it.optBoolean("stale") }
}

class OperationRetry {
    private var last: String? = null
    private var key = uuid()
    fun keyFor(body: JSONObject): String {
        val signature = canonical(body)
        if (signature != last) {
            key = uuid()
            last = signature
        }
        return key
    }
}

data class OperationEdit(val module: StockModule, val action: String, val record: JSONObject = obj(), val resource: String = "") {
    val title get() = when {
        action == "create" -> if (module == StockModule.Lots) L10n.text(R.string.ops_lots_new) else L10n.text(R.string.ops_stocktakes_new)
        action == "import" -> L10n.text(R.string.ops_maintenance_newimport)
        module == StockModule.Maintenance && record.has("id") -> operationCaption("action" + action)
        else -> operationCaption(action)
    }

    fun initial(data: OperationData) = obj(
        "resource" to resource, "unit" to "", "template" to record.s("templateId", data.templates.keys.firstOrNull().orEmpty()),
        "kind" to when {
            module == StockModule.Lots -> "receipt"
            resource.isNotBlank() -> "spot"
            else -> "full"
        },
        "amount" to if (module == StockModule.Lots) "1" else "",
        "location" to data.available(record.s("id")).firstOrNull()?.s("locationResourceId").orEmpty(),
        "meter" to record.s("meter", "0"), "meterUnit" to L10n.text(R.string.ops_maintenance_hours), "days" to "365",
        "assignee" to record.s("assignee", data.subject), "date" to operationToday().toString(),
        "tolerance" to "0", "percent" to "0", "minimum" to "0",
        "selected" to JSONArray(listOf(resource).filter { it.isNotBlank() })
    )

    fun command(v: JSONObject, points: List<String> = emptyList()): JSONObject {
        fun text(name: String) = v.s(name).trim()
        fun required(name: String, reason: String = "invalid") = text(name).also { require(it.isNotBlank()) { reason } }
        fun nullable(name: String) = text(name).ifEmpty { null }
        fun quantity(name: String, min: Int = 0, max: Int = 2_000_000_000) =
            text(name).toIntOrNull()?.takeIf { it in min..max } ?: throw IllegalArgumentException("invalid")
        fun price(): Int? {
            val value = nullable("price") ?: return null
            require(value.matches(Regex("[0-9]+([.,][0-9]{1,2})?"))) { "invalid" }
            val cents = value.replace(',', '.').toBigDecimal().movePointRight(2)
            require(cents <= 2_000_000_000.toBigDecimal()) { "invalid" }
            return cents.toInt()
        }
        val id = record.s("id")
        val version = record.optInt("version")
        val base = obj("action" to action, "id" to id)
        return when (module) {
            StockModule.Counts -> when (action) {
                "create" -> {
                    val spot = text("kind") == "spot"
                    val selected = if (spot) v.a("selected") else JSONArray()
                    require(!spot || selected.length() > 0) { "empty" }
                    val percent = text("percent").replace(',', '.').toDoubleOrNull()
                    require(percent != null && percent in 0.0..100.0) { "invalid" }
                    obj("action" to action, "title" to required("name"), "kind" to required("kind"),
                        "locationResourceId" to nullable("location"), "blind" to v.optBoolean("blind"),
                        "resourceIds" to selected, "toleranceUnits" to quantity("tolerance"), "tolerancePercent" to percent,
                        "participants" to JSONArray(text("participants").split(',', ';', '\n').map(String::trim).filter(String::isNotEmpty)))
                }
                "count" -> base.put("version", version).put("counted", quantity("amount")).put("note", text("note"))
                "approve", "recount" -> base.put("version", version)
                else -> base
            }
            StockModule.Lots -> {
                val lot = obj("action" to action, "quantity" to quantity("amount", 1), "locationResourceId" to nullable("location"),
                    "note" to if (action in listOf("release", "waste")) required("note", "noteRequired") else text("note"))
                if (action == "create") {
                    lot.put("resourceId", required("resource")).put("number", required("name")).put("kind", required("kind"))
                        .put("expiresOn", if (v.optBoolean("hasExpiry")) required("date") else JSONObject.NULL)
                        .put("supplier", text("supplier")).put("unitPriceCents", price() ?: JSONObject.NULL)
                        .put("minimum", quantity("minimum"))
                } else lot.put("id", id)
                if (action == "issue") lot.put("recipient", required("recipient", "recipient"))
                if (action == "transfer") {
                    require(text("location") != text("destination")) { "sameLocation" }
                    lot.put("destination", nullable("destination") ?: JSONObject.NULL)
                }
                lot
            }
            StockModule.Maintenance -> when (action) {
                "template" -> {
                    val checks = text("checklist").lines().map(String::trim).filter(String::isNotBlank)
                    require(checks.size in 1..80) { "checklist" }
                    obj("action" to action, "title" to required("name"), "checklist" to JSONArray(checks),
                        "intervalDays" to quantity("days", 1, 3650), "meterUnit" to required("meterUnit"),
                        "meterInterval" to nullable("interval")?.let { quantity("interval", 1) })
                }
                "plan" -> obj("action" to action, "resourceId" to required("resource"), "unitId" to nullable("unit"),
                    "templateId" to required("template"), "meter" to quantity("meter"), "dueOn" to required("date"),
                    "assignee" to required("assignee", "assignee"))
                else -> {
                    base.put("version", version).put("meter", quantity("meter")).put("costCents", price() ?: 0)
                    var needsNote = action in listOf("defect", "repair")
                    if (action == "assign") base.put("assignee", required("assignee", "assignee"))
                    if (action == "inspect") {
                        require(points.isNotEmpty()) { "checklist" }
                        base.put("results", JSONArray(points.indices.map { index ->
                            val result = required("point$index", "checklist")
                            if (result == "fail") needsNote = true
                            obj("ok" to (result == "pass"), "value" to text("value$index"))
                        }))
                    }
                    base.put("note", if (needsNote) required("note", "noteRequired") else text("note"))
                }
            }
        }
    }
}
