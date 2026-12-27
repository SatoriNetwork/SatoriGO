package com.satori.wallet.satorinative

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactMethod
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.satori.wallet.KeystoreKey
import com.satori.wallet.MagicFixture
import com.satori.wallet.PhoneKeystore
import com.satori.wallet.VaultCrypto
import java.io.File
import java.io.IOException
import java.lang.reflect.Proxy
import java.security.GeneralSecurityException
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The Satori keys on the phone. Every address and key here is made up for the test. */
class SatoriKeysTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val phone = PhoneKeystore()
    private val folder by lazy { File(tmp.root, "satori-keys") }

    /** As the plugin and the module each have it, over this phone's key store. */
    private fun store() = SatoriKeysStore(folder, VaultCrypto(KeystoreKey.satoriKeys(folder, phone.store, phone.make)))

    private val savings = "0x" + "aB".repeat(20)
    private val spending = "0x" + "Cd".repeat(20)

    private fun given(address: String = savings, created: Long = 100, name: String = "Savings", alias: String = "1a".repeat(32)) =
        JSONObject()
            .put("address", address)
            .put("name", name)
            .put("alias", alias)
            .put("nostr", "2b".repeat(32))
            .put("link", JSONObject().put("message", "link this").put("signature", "0x" + "3c".repeat(65)))
            .put("created", created)

    private fun disk() = MagicFixture.snapshot(tmp.root)

    private fun names(json: JSONObject) = json.keys().asSequence().toSet()

    /** `accounts()` as pairs, and nothing but those two fields in any of them. */
    private fun accounts(): List<Pair<String, String>> {
        val list = JSONArray(store().accounts())
        return (0 until list.length()).map { list.getJSONObject(it) }.map {
            assertEquals(setOf("address", "name"), names(it))
            it.getString("address") to it.getString("name")
        }
    }

    @Test
    fun anEntryIsReadBackSealedAndHoldsNothingButItsOwnFields() {
        val more = given().put("v", 7).put("mnemonic", "some words").put("privateKey", "4d".repeat(32)).put("password", "pw")
        more.getJSONObject("link").put("password", "pw")
        store().put(more)

        val entry = JSONObject(store().read(savings)!!)
        assertEquals(setOf("v", "address", "name", "alias", "nostr", "link", "created"), names(entry))
        assertEquals(setOf("message", "signature"), names(entry.getJSONObject("link")))
        assertEquals(1, entry.getInt("v"))
        assertEquals(savings, entry.getString("address"))
        assertEquals("Savings", entry.getString("name"))
        assertEquals("1a".repeat(32), entry.getString("alias"))
        assertEquals("2b".repeat(32), entry.getString("nostr"))
        assertEquals("link this", entry.getJSONObject("link").getString("message"))
        assertEquals("0x" + "3c".repeat(65), entry.getJSONObject("link").getString("signature"))
        assertEquals(100L, entry.getLong("created"))

        val onDisk = String(folder.listFiles()!!.single().readBytes(), Charsets.ISO_8859_1)
        for (plain in listOf("1a1a1a", "2b2b2b", "Savings", "link this")) assertFalse(plain, onDisk.contains(plain))
    }

    @Test
    fun anAccountWithNoEntryIsOff() {
        assertNull(store().read(savings))
        assertEquals("[]", store().accounts())
        assertEquals(emptyList<String>(), store().list())
        assertEquals(0, phone.made)
    }

    @Test
    fun aNameThatIsNotAnAddressIsRefusedSoNothingElseCanBeReached() {
        File(tmp.root, "vault").mkdirs()
        File(tmp.root, "vault/6c69766557616c6c657473").writeText("the wallets")
        store().put(given())
        val before = disk()
        val others = listOf(
            "../vault/6c69766557616c6c657473", "../outside", "liveWallets", "", savings.substring(2), "$savings/../..",
            "$savings\n", "0x" + "g".repeat(40), "0x" + "a".repeat(39), "0x" + "a".repeat(41),
        )
        for (other in others) {
            assertThrows(other, IllegalArgumentException::class.java) { store().read(other) }
            assertThrows(other, IllegalArgumentException::class.java) { store().remove(other) }
            assertThrows(other, IllegalArgumentException::class.java) { store().put(given(address = other)) }
            assertThrows(other, IllegalArgumentException::class.java) { store().keep(listOf(spending, other)) }
        }
        assertEquals(before, disk())
    }

    @Test
    fun turningOnAgainReplacesTheEntry() {
        store().put(given())
        store().put(given(address = savings.lowercase(), created = 200, alias = "5e".repeat(32)))
        assertEquals("5e".repeat(32), JSONObject(store().read(savings)!!).getString("alias"))
        assertEquals(1, folder.listFiles()!!.size)
    }

    @Test
    fun theAccountTurnedOnLastIsFirst() {
        store().put(given(savings, created = 100))
        store().put(given(spending, created = 200, name = "Spending"))
        assertEquals(listOf(spending to "Spending", savings to "Savings"), accounts())
        store().put(given(savings, created = 300))
        assertEquals(listOf(savings to "Savings", spending to "Spending"), accounts())
    }

    @Test
    fun aKeyStoreThatDoesNotAnswerFailsTheReadAndIsNeverOffOrNoAccounts() {
        store().put(given())
        phone.answers = false
        assertThrows(GeneralSecurityException::class.java) { store().read(savings) }
        assertThrows(GeneralSecurityException::class.java) { store().accounts() }
        phone.answers = true
        assertNotNull(store().read(savings))
        assertEquals(1, phone.made)
    }

    @Test
    fun aDamagedEntryOrAnotherAccountsFileFailsTheRead() {
        store().put(given(savings))
        val first = folder.listFiles()!!.single()
        store().put(given(spending, created = 200))
        val second = folder.listFiles()!!.single { it != first }

        second.writeBytes(first.readBytes())
        assertThrows(GeneralSecurityException::class.java) { store().read(spending) }
        assertThrows(GeneralSecurityException::class.java) { store().accounts() }
        second.writeBytes(ByteArray(3))
        assertThrows(GeneralSecurityException::class.java) { store().read(spending) }
        assertThrows(GeneralSecurityException::class.java) { store().accounts() }
        assertNotNull(store().read(savings))
    }

    @Test
    fun aFolderThatCannotBeListedIsNeitherOffNorEmpty() {
        folder.writeText("no folder to list")
        assertThrows(IOException::class.java) { store().read(savings) }
        assertThrows(IOException::class.java) { store().accounts() }
        assertThrows(IOException::class.java) { store().list() }
        assertThrows(IOException::class.java) { store().keep(listOf(savings)) }
    }

    @Test
    fun aNewKeyIsMadeOnlyWhileTheFolderHoldsNoEntry() {
        store().put(given())
        assertEquals(setOf("com.satori.wallet.satori-keys.v1"), phone.keys.keys)
        val before = disk()
        phone.answers = false
        assertThrows(GeneralSecurityException::class.java) { store().put(given(alias = "5e".repeat(32))) }
        assertThrows(GeneralSecurityException::class.java) { store().put(given(spending)) }
        assertEquals(1, phone.made)
        assertEquals(before, disk())

        // The key truly gone: refused while the entry is there, made once it has been turned off.
        phone.answers = true
        phone.keys.clear()
        assertThrows(GeneralSecurityException::class.java) { store().put(given()) }
        assertEquals(1, phone.made)
        store().remove(savings)
        store().put(given())
        assertEquals(2, phone.made)
        assertNotNull(store().read(savings))
    }

    @Test
    fun anEntryThatIsNotWholeIsRefusedAndTheOldOneStays() {
        store().put(given())
        val before = disk()
        val link = { message: Any, signature: Any -> JSONObject().put("message", message).put("signature", signature) }
        val broken: List<Pair<String, Any?>> = listOf(
            "address" to null, "name" to null, "name" to 5,
            "alias" to null, "alias" to "1A".repeat(32), "alias" to "1a".repeat(31), "nostr" to null, "nostr" to "xy".repeat(32),
            "link" to null, "link" to "a link", "link" to link("", "s"), "link" to link("m", ""), "link" to link("m", 5),
            "created" to null, "created" to "100", "created" to 0, "created" to 1.5,
        )
        for ((field, value) in broken) {
            val entry = given()
            if (value == null) entry.remove(field) else entry.put(field, value)
            val refused = assertThrows("$field $value", IllegalArgumentException::class.java) { store().put(entry) }
            assertFalse(refused.message!!.contains("2b2b"))
        }
        assertEquals(before, disk())
    }

    @Test
    fun keepRemovesTheOthersAndAnEmptyListRemovesNothing() {
        store().put(given(savings))
        store().put(given(spending))
        store().keep(emptyList())
        assertEquals(listOf(savings.lowercase(), spending.lowercase()), store().list())
        store().keep(listOf(savings))
        assertEquals(listOf(savings.lowercase()), store().list())
    }

    @Test
    fun noFileOfAnAccountThatIsGoneIsLeftACutWriteIncluded() {
        fun entry(address: String) = address.lowercase().toByteArray().joinToString("") { "%02x".format(it) }
        fun files() = folder.list()!!.toSet()
        // What a write cut before its rename leaves: the sealed entry under its temporary name, beside the old one or alone.
        fun cutBesideAnEntry(address: String) {
            store().put(given(address))
            File(folder, entry(address)).copyTo(File(folder, entry(address) + ".tmp"))
        }
        fun cutAlone(address: String) {
            store().put(given(address))
            assertEquals(true, File(folder, entry(address)).renameTo(File(folder, entry(address) + ".tmp")))
        }
        val third = "0x" + "eF".repeat(20)
        val fourth = "0x" + "12".repeat(20)

        cutBesideAnEntry(savings)
        cutAlone(spending)
        store().remove(savings)
        store().remove(spending)
        assertEquals(emptySet<String>(), files())

        store().put(given(third))
        cutBesideAnEntry(savings)
        cutAlone(spending)
        cutBesideAnEntry(fourth)
        val before = files()
        store().keep(emptyList())
        assertEquals(before, files())
        store().keep(listOf(third, fourth))
        assertEquals(setOf(entry(third), entry(fourth)), files() - (entry(fourth) + ".tmp"))
        assertNotNull(store().read(third))
        assertNotNull(store().read(fourth))
    }

    @Test
    fun turningOffAndResettingNeedNoKey() {
        store().put(given(savings))
        store().put(given(spending))
        File(folder, "7661.tmp").writeText("left by a write that was cut")
        phone.answers = false
        assertEquals(listOf(savings.lowercase(), spending.lowercase()), store().list())
        store().remove(spending)
        store().remove(spending)
        assertEquals(listOf(savings.lowercase()), store().list())
        store().removeAll()
        store().removeAll()
        assertFalse(folder.exists())
    }

    @Test
    fun theSectionCanOnlyReadAndTheWalletNeverGetsAKeyBack() {
        fun marked(type: Class<*>, mark: Class<out Annotation>) =
            type.declaredMethods.filter { it.isAnnotationPresent(mark) }.map { it.name }.toSet()
        assertEquals(setOf("accounts", "read"), marked(SatoriKeysModule::class.java, ReactMethod::class.java))
        assertEquals(setOf("put", "remove", "keep", "list", "removeAll"), marked(SatoriKeysPlugin::class.java, PluginMethod::class.java))
    }

    @Test
    fun aFailedReadRejectsAndOffResolvesNull() {
        fun answered(read: () -> String?): List<Pair<String, Any?>> {
            val calls = mutableListOf<Pair<String, Any?>>()
            val promise = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(Promise::class.java)) { _, method, args ->
                calls += method.name to args?.firstOrNull()
                null
            } as Promise
            promise.answer(read)
            return calls
        }
        assertEquals(listOf("resolve" to "[]"), answered { "[]" })
        assertEquals(listOf("resolve" to null), answered { null })
        assertEquals(listOf("reject" to "satori-keys"), answered { throw GeneralSecurityException("no key") })
        store().put(given())
        phone.answers = false
        assertEquals(listOf("reject" to "satori-keys"), answered { store().read(savings) })
    }

    private class Call(data: JSONObject) : PluginCall(null, "SatoriKeys", "1", "test", JSObject(data.toString())) {
        var answer: JSONObject? = null
        var refused: String? = null
        override fun resolve() { answer = JSONObject() }
        override fun resolve(data: JSObject?) { answer = data }
        override fun reject(msg: String?) { refused = msg }
        override fun reject(msg: String?, ex: Exception?) { refused = msg }
    }

    @Test
    fun theWalletPutsListsKeepsAndRemovesThroughThePlugin() {
        val plugin = SatoriKeysPlugin().apply { open = { store() } }
        fun call(data: JSONObject = JSONObject(), method: SatoriKeysPlugin.(PluginCall) -> Unit) =
            Call(data).also { plugin.method(it) }
        fun listed(): List<String> {
            val list = call { list(it) }.answer!!.getJSONArray("addresses")
            return (0 until list.length()).map(list::getString)
        }
        fun addresses(vararg some: String) = JSONObject().put("addresses", JSONArray(some.toList()))

        assertNotNull(call(given()) { put(it) }.answer)
        assertNotNull(call(given(spending)) { put(it) }.answer)
        assertEquals(listOf(savings.lowercase(), spending.lowercase()), listed())
        assertNotNull(call(addresses()) { keep(it) }.answer)
        assertEquals(2, listed().size)
        assertNotNull(call { keep(it) }.refused)
        assertNotNull(call(addresses(savings)) { keep(it) }.answer)
        assertEquals(listOf(savings.lowercase()), listed())
        assertNotNull(call(JSONObject().put("address", "liveWallets")) { remove(it) }.refused)
        assertNotNull(call { remove(it) }.refused)
        assertNotNull(call(given(address = "liveWallets")) { put(it) }.refused)
        assertNotNull(call(JSONObject().put("address", savings)) { remove(it) }.answer)
        assertEquals(emptyList<String>(), listed())
        call(given()) { put(it) }
        assertNotNull(call { removeAll(it) }.answer)
        assertEquals(emptyList<String>(), listed())
    }
}
