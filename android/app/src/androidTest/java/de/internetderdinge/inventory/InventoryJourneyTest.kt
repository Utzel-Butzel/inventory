package de.internetderdinge.inventory

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import de.internetderdinge.inventory.data.*
import okhttp3.mockwebserver.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import java.util.concurrent.CopyOnWriteArrayList
import androidx.compose.ui.graphics.asAndroidBitmap
import java.io.File
import androidx.test.platform.app.InstrumentationRegistry
import android.os.ParcelFileDescriptor

@RunWith(AndroidJUnit4::class)
class InventoryJourneyTest {
    @get:Rule val ui = createEmptyComposeRule()
    private lateinit var server: MockWebServer
    private lateinit var scenario: ActivityScenario<MainActivity>
    private val writes = CopyOnWriteArrayList<RecordedRequest>()
    private val resource = obj("id" to "3f2504e0-4f89-41d3-9a0c-0305e82c3301", "name" to "Akku-Bohrschrauber", "type" to "tool", "status" to "available", "quantity" to 12, "sku" to "WERK-0042", "location" to "Werkstatt · Regal A", "description" to "Kompakter Bohrschrauber für Montagearbeiten.")
    private lateinit var session: Session
    @Before fun setup() {
        val app = ApplicationProvider.getApplicationContext<InventoryApplication>()
        app.credentials.clear()
        server = MockWebServer()
        val caps = obj("name" to "Android Test", "principal" to "test-user", "scopes" to JSONArray(listOf("read", "write")), "organization" to obj("id" to "test-org", "name" to "Werkstatt", "slug" to "werkstatt"))
        session = Session(server.url("/").toString(), "test-token", "test-org", "test-user", caps)
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                if (request.method !in listOf("GET", "HEAD")) writes += request
                val path = request.requestUrl!!.encodedPath
                val value = when {
                    path.endsWith("/organizations/select") -> obj("organization" to caps.o("organization"))
                    path.endsWith("/organizations") -> obj("organizations" to JSONArray(listOf(caps.o("organization"))), "activeOrganizationId" to "test-org")
                    path.endsWith("/auth/capabilities") -> caps
                    path.startsWith("/api/v1/stock/") -> operationReply(path, request.method == "POST")
                    path.endsWith("/resources") -> obj("resources" to JSONArray(listOf(resource)), "pagination" to obj("page" to 1, "pageSize" to 24, "total" to 1, "pages" to 1))
                    path.endsWith("/stock/movements") -> obj("resource" to resource.copy().put("quantity", 13))
                    path.endsWith("/stock") -> obj("resource" to resource, "config" to obj("trackingMode" to "bulk", "unitName" to "Stück", "minimumStock" to 2, "reorderQuantity" to 5), "forecast" to obj("averageDailyUsage" to 0), "procurement" to obj())
                    path.endsWith("/${resource.s("id")}") -> obj("resource" to resource, "access" to obj("update" to true, "stock" to true))
                    path.endsWith("/inventory-types") -> obj("types" to JSONArray(listOf(obj("key" to "tool", "label" to "Werkzeug"))))
                    path.endsWith("/custom-fields") -> obj("definitions" to JSONArray())
                    else -> obj()
                }
                return MockResponse().setHeader("Content-Type", "application/json").setBody(value.toString())
            }
        }
        app.credentials.write(session)
        scenario = ActivityScenario.launch(MainActivity::class.java)
        ui.waitUntil(30_000) { ui.onAllNodesWithText("Akku-Bohrschrauber").fetchSemanticsNodes().isNotEmpty() }
    }
    @After fun teardown() {
        if (::scenario.isInitialized) scenario.close()
        ApplicationProvider.getApplicationContext<InventoryApplication>().credentials.clear()
        if (::server.isInitialized) server.shutdown()
    }
    @Test fun stockChangesAreReviewedBeforeSendingAndUseWorkspaceAndKey() {
        screenshot("inventory")
        ui.onNodeWithText("Akku-Bohrschrauber").performClick()
        ui.waitUntil(15_000) { ui.onAllNodesWithText(L10n.text(R.string.ui_stock_units_a61769ad)).fetchSemanticsNodes().isNotEmpty() }
        screenshot("details")
        ui.onNodeWithText(L10n.text(R.string.ui_stock_units_a61769ad)).performScrollTo().performClick()
        ui.waitUntil(15_000) { ui.onAllNodesWithText(L10n.text(R.string.ui_book_stock_e4df72bd)).fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText(L10n.text(R.string.ui_book_stock_e4df72bd)).performClick()
        ui.onNodeWithText(L10n.text(R.string.ui_review_a1ca1357)).performClick()
        ui.onNodeWithText(L10n.text(R.string.ui_review_stock_change_6bb00922)).assertIsDisplayed()
        screenshot("stock-confirmation")
        assertTrue(writes.none { it.path!!.contains("/stock/movements") })
        ui.onNode(hasText(L10n.text(R.string.ui_book_stock_e4df72bd)) and hasAnyAncestor(isDialog())).performClick()
        ui.waitUntil(15_000) { writes.any { it.path!!.contains("/stock/movements") } }
        val request = writes.first { it.path!!.contains("/stock/movements") }
        assertEquals("test-org", request.getHeader("X-Organization-ID"))
        assertEquals("Bearer test-token", request.getHeader("Authorization"))
        assertNotNull(request.getHeader("Idempotency-Key"))
        val movement = JSONObject(request.body.clone().readUtf8())
        assertEquals("receipt", movement.getString("type"))
        assertEquals(12, movement.getInt("expectedQuantity"))
        assertEquals(1, movement.getInt("delta"))
    }
    private fun operationReply(path: String, write: Boolean): JSONObject {
        if (write) return obj("id" to "record")
        fun one(row: JSONObject) = JSONArray(listOf(row))
        val data = obj("subject" to "test-user", "items" to one(resource),
            "permissions" to obj("manage" to true, "price" to true, "export" to true))
        val row = obj("id" to "record", "resourceId" to resource.s("id"))
        return when (path.substringAfterLast('/')) {
            "stocktakes" -> data.put("sessions", one(row.put("title", "Count-42").put("state", "open")
                .put("lead", "test-user").put("blind", true).put("kind", "spot")))
                .put("lines", one(obj("id" to "line", "resourceId" to resource.s("id"), "label" to "Tool-42",
                    "counted" to null, "expected" to null, "version" to 4)))
            "lots" -> data.put("lots", one(row.put("number", "Batch-24").put("expiresOn", "2020-04-04")))
                .put("balances", one(obj("lotId" to "record", "quantity" to 12)))
            else -> data.put("templates", one(obj("id" to "t", "title" to "Check-17", "checklist" to JSONArray(listOf("Cable")))))
                .put("plans", one(row.put("templateId", "t").put("dueOn", "2020-03-01").put("state", "scheduled")
                    .put("assignee", "Alex").put("version", 5).put("meter", 2)))
        }
    }

    private fun openModule(module: StockModule, title: String) {
        ui.onNodeWithContentDescription(L10n.text(R.string.ops_section)).performClick()
        ui.onNodeWithText(L10n.text(module.title)).performClick()
        ui.waitUntil(15_000) { ui.onAllNodesWithText(title, substring = true).fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText(title, substring = true).performClick()
    }

    private fun waitForAction(key: Int): SemanticsNodeInteraction {
        val label = L10n.text(key)
        ui.waitUntil(15_000) { ui.onAllNodesWithText(label).fetchSemanticsNodes().isNotEmpty() }
        return ui.onNodeWithText(label)
    }

    private fun sent(module: StockModule): JSONObject {
        val path = "/api/v1/stock/" + module.path
        ui.waitUntil(15_000) { writes.any { it.path == path } }
        val post = writes.single { it.path == path }
        assertEquals("test-org", post.getHeader("X-Organization-ID"))
        assertEquals("Bearer test-token", post.getHeader("Authorization"))
        assertNotNull(post.getHeader("Idempotency-Key"))
        return JSONObject(post.body.clone().readUtf8())
    }

    @Test fun blindStocktakeSendsCountWithOriginalLineVersion() {
        openModule(StockModule.Counts, "Count-42")
        waitForAction(R.string.ops_stocktakes_actual).performScrollTo().performClick()
        ui.onAllNodesWithText(L10n.text(R.string.ops_stocktakes_expected), substring = true).assertCountEquals(0)
        ui.onNode(hasSetTextAction() and hasAnyAncestor(isDialog()) and hasText(L10n.text(R.string.ops_stocktakes_actual))).performTextInput("7")
        ui.onNodeWithText(L10n.text(R.string.ops_save)).performClick()
        val post = sent(StockModule.Counts)
        assertEquals("line", post.s("id"))
        assertEquals(4, post.getInt("version"))
        assertEquals(7, post.getInt("counted"))
    }

    @Test fun lotReceiptMustBeConfirmed() {
        openModule(StockModule.Lots, "Batch-24")
        waitForAction(R.string.ops_lots_expired).assertExists()
        waitForAction(R.string.ops_book).performScrollTo().performClick()
        waitForAction(R.string.ops_lots_receipt).performClick()
        waitForAction(R.string.ops_save).performClick()
        assertTrue(writes.none { it.path == "/api/v1/stock/lots" })
        waitForAction(R.string.ui_confirm_15b63b4d).performClick()
        val post = sent(StockModule.Lots)
        assertEquals("receipt", post.s("action"))
        assertEquals(1, post.getInt("quantity"))
    }

    @Test fun inspectionSendsExplicitChecklistResult() {
        openModule(StockModule.Maintenance, "Check-17")
        waitForAction(R.string.ops_maintenance_actioninspect).performScrollTo().performClick()
        waitForAction(R.string.ops_maintenance_pass).performClick()
        waitForAction(R.string.ops_save).performClick()
        val post = sent(StockModule.Maintenance)
        assertEquals("inspect", post.s("action"))
        assertEquals(5, post.getInt("version"))
        assertTrue(post.a("results").getJSONObject(0).getBoolean("ok"))
    }

    private fun screenshot(name: String) {
        val context = ApplicationProvider.getApplicationContext<InventoryApplication>()
        val directory = File(context.getExternalFilesDir(null), "screenshots").apply { mkdirs() }
        ui.waitForIdle()
        val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
        val file = File(directory, "$name.png")
        file.outputStream().use { automation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        // Preserve synthetic QA images after Gradle uninstalls the test app.
        ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand("mkdir -p /sdcard/Download/inventory-qa")).use { it.readBytes() }
        ParcelFileDescriptor.AutoCloseInputStream(automation.executeShellCommand("cp ${file.absolutePath} /sdcard/Download/inventory-qa/$name.png")).use { it.readBytes() }
    }
    @Test fun listAndDetailSurviveActivityRecreation() {
        ui.onNodeWithText("Akku-Bohrschrauber").performClick()
        ui.waitUntil(15_000) { ui.onAllNodesWithText(L10n.text(R.string.ui_edit_84e45ee7)).fetchSemanticsNodes().isNotEmpty() }
        scenario.recreate()
        ui.waitUntil(15_000) { ui.onAllNodesWithText(L10n.text(R.string.ui_edit_84e45ee7)).fetchSemanticsNodes().isNotEmpty() }
        ui.onNodeWithText("Akku-Bohrschrauber").assertExists()
    }
}
