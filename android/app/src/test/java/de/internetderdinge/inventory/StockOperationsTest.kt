package de.internetderdinge.inventory

import de.internetderdinge.inventory.data.*
import de.internetderdinge.inventory.ui.csvCell
import de.internetderdinge.inventory.ui.reportRows
import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import java.time.LocalDate

class StockOperationsTest {
    @Before fun initTranslations() = installLocaleResources()

    @Test fun visibilityRespectsLocationAndCountAccess() {
        val user = Session("https://example.test", "", "team", "a",
            obj("permissions" to JSONArray(listOf("stock.read", "inventory.read"))))
        assertTrue(StockModule.Maintenance.visible(user))
        assertFalse(StockModule.Lots.visible(user))
        assertFalse(StockModule.Counts.visible(user))
    }

    @Test fun blindZeroCountAndVersionAreNotConfusedWithMissingValues() {
        val line = obj("id" to "L", "version" to 3, "expected" to null, "counted" to null)
        val edit = OperationEdit(StockModule.Counts, "count", line)
        assertThrows(IllegalArgumentException::class.java) { edit.command(obj()) }
        val post = edit.command(obj("amount" to "0"))
        assertEquals(3, post.getInt("version"))
        assertEquals(0, post.getInt("counted"))
        assertFalse(post.has("expected"))
        val s = obj("id" to "s", "lead" to "team", "state" to "open")
        val data = OperationData(obj("lines" to JSONArray(listOf(line)), "sessions" to JSONArray(listOf(s)),
            "subject" to "team", "permissions" to obj("manage" to true)))
        assertFalse(data.canPost(s))
        line.put("counted", 0)
        assertTrue(data.canPost(s))
        val row = reportRows(data, StockModule.Counts, "s").last()
        assertEquals(listOf("", "0", ""), row.subList(4, 7))
        line.put("review", true)
        assertFalse(data.canPost(s))
        line.put("approvedBy", "team").put("stale", true)
        assertFalse(data.canPost(s))
    }

    @Test fun spotScopeRequiresItemsAndPreservesPercentage() {
        val edit = OperationEdit(StockModule.Counts, "create", resource = "a")
        val v = edit.initial(OperationData(obj())).put("name", "Cycle").put("percent", "0,75")
            .put("participants", "a@example.org, b@example.org")
        val post = edit.command(v)
        assertEquals("spot", post.s("kind"))
        assertEquals(0.75, post.getDouble("tolerancePercent"), 0.0001)
        assertEquals(listOf("a"), post.a("resourceIds").strings())
        assertEquals(listOf("a@example.org","b@example.org"), post.a("participants").strings())
        assertThrows(IllegalArgumentException::class.java) { edit.command(v.put("selected", JSONArray())) }
    }

    @Test fun lotAllocationUsesCentsAndRetriesOnlyIdenticalBodies() {
        val edit = OperationEdit(StockModule.Lots, "create", resource = "a")
        val v = edit.initial(OperationData(obj())).put("name", "B-23").put("price", "12,99").put("kind", "allocate")
        val post = edit.command(v)
        assertEquals(1299, post.getInt("unitPriceCents"))
        assertTrue(post.has("expiresOn") && post.isNull("expiresOn"))
        val retry = OperationRetry()
        val key = retry.keyFor(post)
        assertEquals(key, retry.keyFor(edit.command(v)))
        assertNotEquals(key, retry.keyFor(edit.command(v.put("amount", "2"))))
        assertThrows(IllegalArgumentException::class.java) { edit.command(v.put("price", "1.999")) }
    }

    @Test fun transferUsesDistinctLocationsAndIssueRequiresRecipient() {
        val edit = OperationEdit(StockModule.Lots, "transfer", obj("id" to "l"))
        val v = obj("amount" to "3")
        assertThrows(IllegalArgumentException::class.java) { edit.command(v) }
        assertTrue(edit.command(v.put("location", "shelf")).isNull("destination"))
        assertThrows(IllegalArgumentException::class.java) { edit.copy(action = "issue").command(v) }
    }

    @Test fun inspectionRequiresCompletedChecklistAndFailureNote() {
        val edit = OperationEdit(StockModule.Maintenance, "inspect", obj("id" to "p", "version" to 7))
        val v = obj("meter" to "120", "point0" to "pass")
        val points = listOf("A","B")
        assertThrows(IllegalArgumentException::class.java) { edit.command(v, points) }
        v.put("point1", "fail").put("value1", "3 mm")
        assertThrows(IllegalArgumentException::class.java) { edit.command(v, points) }
        val result = edit.command(v.put("note", "Crack"), points)
        assertEquals(7, result.getInt("version"))
        assertFalse(result.a("results").getJSONObject(1).getBoolean("ok"))
        assertEquals("3 mm", result.a("results").getJSONObject(1).s("value"))
    }

    @Test fun dueAtMeterThresholdOrDuringRepairExceptArchived() {
        val plan = obj("state" to "scheduled", "dueOn" to "2030-01-01", "meter" to 100, "nextMeter" to 100)
        val day = LocalDate.of(2028, 1, 1)
        assertTrue(plan.inspectionDue(day))
        assertFalse(plan.put("meter", 90).inspectionDue(day))
        assertTrue(plan.put("state", "repair").inspectionDue(day))
        assertTrue(plan.put("state", "retest").held())
        assertFalse(plan.put("state", "archived").inspectionDue(LocalDate.of(2031, 1, 1)))
    }

    @Test fun csvQuotesAndRestrictsFormulas() {
        assertEquals("\"'=2+2\"", csvCell("=2+2"))
        assertEquals("\"B\"\"2\"", csvCell("B\"2"))
        assertEquals("\"-3\"", csvCell("-3"))
    }
}
