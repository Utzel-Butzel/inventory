package de.internetderdinge.inventory.ui

import android.graphics.pdf.PdfDocument
import androidx.core.graphics.withSave
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.FileDownload
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import de.internetderdinge.inventory.L10n
import de.internetderdinge.inventory.R
import de.internetderdinge.inventory.data.*
import java.io.OutputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal fun csvCell(value: String): String {
    val prefix = if (value.trimStart().firstOrNull() in listOf('=', '+', '-', '@') && value.toLongOrNull() == null) "'" else ""
    return "\"" + prefix + value.replace("\"", "\"\"") + "\""
}

internal fun reportRows(d: OperationData, module: StockModule, id: String): List<List<String>> = buildList {
    when (module) {
        StockModule.Counts -> {
            val title = d.sessions.first { it.s("id") == id }.s("title")
            add(listOf(L10n.text(R.string.ops_stocktakes_title), L10n.text(R.string.ops_item), L10n.text(R.string.ops_location), L10n.text(R.string.ops_number), L10n.text(R.string.ops_stocktakes_expected), L10n.text(R.string.ops_stocktakes_actual),
                L10n.text(R.string.ops_stocktakes_delta), L10n.text(R.string.ops_stocktakes_counter), L10n.text(R.string.ops_date), L10n.text(R.string.ops_stocktakes_approver), L10n.text(R.string.ops_stocktakes_approvaltime), L10n.text(R.string.ops_note)))
            d.lines.forEach { line ->
                add(listOf(title, line.s("label"), line.s("locationName"), line.s("lotNumber"), line.s("expected"), line.s("counted"),
                    line.difference(), line.s("countedBy"), line.s("countedAt"), line.s("approvedBy"), line.s("approvedAt"), line.s("note")))
            }
        }
        StockModule.Lots -> {
            val lot = d.lots.first { it.s("id") == id }
            add(listOf(L10n.text(R.string.ops_number), L10n.text(R.string.ops_item), L10n.text(R.string.ops_lots_supplier), L10n.text(R.string.ops_lots_expiry), L10n.text(R.string.ops_date), L10n.text(R.string.ops_booking), L10n.text(R.string.ops_location), L10n.text(R.string.ops_quantity),
                L10n.text(R.string.ops_lots_recipient), L10n.text(R.string.ops_actor), L10n.text(R.string.ops_note)))
            d.entries.forEach { e ->
                add(listOf(lot.s("number"), d.name(lot.s("resourceId")), lot.s("supplier"), lot.s("expiresOn"), e.s("createdAt"),
                    operationCaption(if (e.s("kind") == "count") "lotCount" else e.s("kind")), d.name(e.s("locationResourceId")),
                    e.s("delta"), e.s("recipient"), e.s("actor"), e.s("note")))
            }
        }
        StockModule.Maintenance -> {
            val p = d.plans.first { it.s("id") == id }
            val price = d.permissions.optBoolean("price")
            add(listOf(L10n.text(R.string.ops_maintenance_template), L10n.text(R.string.ops_item), L10n.text(R.string.ops_maintenance_unit), L10n.text(R.string.ops_date), L10n.text(R.string.ops_status), L10n.text(R.string.ops_actor),
                L10n.text(R.string.ops_maintenance_assignee), L10n.text(R.string.ops_maintenance_meter), L10n.text(R.string.ops_note), L10n.text(R.string.ops_maintenance_results)) +
                if (price) listOf(L10n.text(R.string.ops_maintenance_cost)) else emptyList())
            d.reports.forEach { r ->
                val checks = r.a("results").objects().joinToString("\n") {
                    opsJoin(it.s("point"), if (it.optBoolean("ok")) L10n.text(R.string.ops_maintenance_pass) else L10n.text(R.string.ops_maintenance_fail), it.s("value"))
                }
                add(listOf(d.templates[p.s("templateId")]?.s("title").orEmpty(), d.name(p.s("resourceId")),
                    d.units[p.s("unitId")]?.s("code").orEmpty(), r.s("performedOn"), operationCaption(r.s("kind")), r.s("actor"),
                    r.s("assignee"), r.s("meter"), r.s("note"), checks) +
                    if (price) listOf(operationMoney(r.optLong("costCents"), r.s("currency"))) else emptyList())
            }
        }
    }
}

private fun writePdf(rows: List<List<String>>, output: OutputStream) {
    val paint = TextPaint().apply { textSize = 11f; isAntiAlias = true }
    val pdf = PdfDocument()
    try {
        var pageNumber = 0
        fun newPage() = pdf.startPage(PdfDocument.PageInfo.Builder(595, 842, ++pageNumber).create())
        var page = newPage()
        var y = 40
        rows.forEachIndexed { index, row ->
            paint.isFakeBoldText = index == 0
            val text = row.joinToString(" · ")
            val layout = StaticLayout.Builder.obtain(text, 0, text.length, paint, 515)
                .setAlignment(Layout.Alignment.ALIGN_NORMAL).build()
            var line = 0
            while (line < layout.lineCount) {
                val top = layout.getLineTop(line)
                if (y + layout.getLineBottom(line) - top > 802) {
                    pdf.finishPage(page)
                    page = newPage()
                    y = 40
                }
                var end = line + 1
                while (end < layout.lineCount && y + layout.getLineBottom(end) - top <= 802) end++
                val height = layout.getLineBottom(end - 1) - top
                page.canvas.withSave {
                    clipRect(40, y, 555, y + height)
                    translate(40f, (y - top).toFloat())
                    layout.draw(this)
                }
                y += height
                line = end
            }
            y += 12
        }
        pdf.finishPage(page)
        pdf.writeTo(output)
    } finally { pdf.close() }
}

@Composable internal fun OperationExport(d: OperationData, module: StockModule, id: String) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var expanded by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    fun write(uri: android.net.Uri?, pdf: Boolean) {
        if (uri == null) return
        scope.launch {
            try {
                withContext(Dispatchers.IO) {
                    val rows = reportRows(d, module, id)
                    context.contentResolver.openOutputStream(uri, "wt")!!.use { out ->
                        if (pdf) writePdf(rows, out)
                        else out.bufferedWriter().use { writer ->
                            writer.write("\uFEFF")
                            rows.forEach { writer.write(it.joinToString(";", transform = ::csvCell) + "\r\n") }
                        }
                    }
                }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { failed = true }
        }
    }
    val csv = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("text/csv")) { write(it, false) }
    val pdf = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/pdf")) { write(it, true) }
    val filename = module.path + "-" + id
    androidx.compose.foundation.layout.Box {
        IconButton(onClick = { expanded = true }) { Icon(Icons.Outlined.FileDownload, L10n.text(R.string.ops_export)) }
        DropdownMenu(expanded, { expanded = false }) {
            DropdownMenuItem(text = { Text(L10n.text(R.string.ops_csv)) }, onClick = { expanded = false; csv.launch("$filename.csv") })
            DropdownMenuItem(text = { Text(L10n.text(R.string.ops_print)) }, onClick = { expanded = false; pdf.launch("$filename.pdf") })
        }
    }
    if (failed) AlertDialog(onDismissRequest = { failed = false }, text = { Text(L10n.text(R.string.ops_errors_failed)) },
        confirmButton = { TextButton(onClick = { failed = false }) { Text("OK") } })
}
