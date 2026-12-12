package com.friends.app

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalContext
import com.google.firebase.FirebaseException
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.PhoneAuthCredential
import com.google.firebase.auth.PhoneAuthOptions
import com.google.firebase.auth.PhoneAuthProvider
import io.socket.client.IO
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.text.NumberFormat
import java.util.Locale

private val colors = lightColorScheme(
    primary = Color(0xff20543f), onPrimary = Color.White, primaryContainer = Color(0xffdcebd5),
    secondaryContainer = Color(0xffe6eedf), surface = Color(0xfff7f8f2), background = Color(0xfff7f8f2)
)
class MainActivity : ComponentActivity() {
    private var notification by mutableStateOf<String?>(null)
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        notification = intent.getStringExtra("call")
        val prefs = getSharedPreferences("friends", MODE_PRIVATE)
        setContent {
            MaterialTheme(colorScheme = colors) {
                var token by remember { mutableStateOf(prefs.getString("session", "").orEmpty()) }
                Surface(Modifier.fillMaxSize()) {
                    if (token.isBlank()) Login { value ->
                        prefs.edit().putString("session", value).apply()
                        token = value
                    } else key(token) {
                        FriendsApp(token, notification, { notification = null }) {
                            prefs.edit().remove("session").apply()
                            token = ""
                        }
                    }
                }
            }
        }
    }
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        notification = intent.getStringExtra("call")
    }
}
internal typealias Run = (suspend () -> Unit) -> Unit

@Composable private fun Login(done: (String) -> Unit) {
    val scope = rememberCoroutineScope()
    val api = remember { Api() }
    val activity = LocalContext.current as Activity
    val firebase = remember { if (BuildConfig.FIREBASE_PHONE_AUTH) FirebaseAuth.getInstance() else null }
    var verificationId by remember { mutableStateOf<String?>(null) }
    var number by remember { mutableStateOf("") }
    var code by remember { mutableStateOf("") }
    var sent by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    fun acceptCredential(credential: PhoneAuthCredential) {
        val auth = requireNotNull(firebase)
        busy = true
        auth.signInWithCredential(credential).addOnSuccessListener { result ->
            val account = result.user
            if (account == null) { busy = false; error = "Could not verify this number"; return@addOnSuccessListener }
            account.getIdToken(false).addOnSuccessListener { id ->
                scope.launch {
                    try { done(api.call("/auth/firebase", payload = obj("idToken" to requireNotNull(id.token))).getString("token")) }
                    catch (problem: Exception) { if (problem is CancellationException) throw problem; error = problem.message.orEmpty() }
                    finally { busy = false; auth.signOut() }
                }
            }.addOnFailureListener { busy = false; auth.signOut(); error = "Could not verify this number" }
        }.addOnFailureListener { busy = false; error = "Incorrect or expired code" }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(24.dp), verticalArrangement = Arrangement.spacedBy(13.dp)) {
        Spacer(Modifier.height(45.dp))
        Text("Friends", style = MaterialTheme.typography.displayMedium, color = MaterialTheme.colorScheme.primary)
        Text(if (sent) "Check your messages" else "Welcome to Friends", style = MaterialTheme.typography.headlineSmall)
        Text(if (sent) "Enter the code sent to ${mobileNumber(number)}." else "Sign in with your mobile number.")
        if (sent) Field("Six-digit verification code", code, { code = it.take(6) }, KeyboardType.Number)
        else Field("Mobile number", number, { number = it }, KeyboardType.Phone)
        Button(enabled = !busy && if (sent) code.length == 6 else number.isNotBlank(), onClick = {
            if (firebase != null) {
                error = ""
                if (sent) {
                    verificationId?.let { acceptCredential(PhoneAuthProvider.getCredential(it, code)) }
                } else {
                    busy = true
                    try {
                        val mobile = mobileNumber(number)
                        require(Regex("""\+91[6-9]\d{9}""").matches(mobile)) { "Enter a valid Indian mobile number" }
                        PhoneAuthProvider.verifyPhoneNumber(
                            PhoneAuthOptions.newBuilder(firebase)
                                .setPhoneNumber(mobile)
                                .setTimeout(60L, java.util.concurrent.TimeUnit.SECONDS)
                                .setActivity(activity)
                                .setCallbacks(object : PhoneAuthProvider.OnVerificationStateChangedCallbacks() {
                                    override fun onVerificationCompleted(credential: PhoneAuthCredential) = acceptCredential(credential)
                                    override fun onVerificationFailed(problem: FirebaseException) {
                                        busy = false
                                        error = problem.localizedMessage ?: "SMS verification unavailable"
                                    }
                                    override fun onCodeSent(id: String, token: PhoneAuthProvider.ForceResendingToken) {
                                        verificationId = id; busy = false; sent = true
                                    }
                                }).build()
                        )
                    } catch (problem: Exception) { busy = false; error = problem.message.orEmpty() }
                }
            } else scope.launch {
                busy = true; error = ""
                try {
                    if (sent) done(api.call("/auth/verify", payload = obj("phone" to mobileNumber(number), "code" to code)).getString("token"))
                    else { api.call("/auth/request", payload = obj("phone" to mobileNumber(number))); sent = true }
                } catch (problem: Exception) { if (problem is CancellationException) throw problem; error = problem.message.orEmpty() }
                finally { busy = false }
            }
        }) { Text(if (busy) "Please wait…" else if (sent) "Verify and sign in" else "Send verification code") }
        if (sent) TextButton(onClick = { sent = false; code = ""; error = "" }) { Text("Change number or resend code") }
        if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable private fun FriendsApp(token: String, notification: String?, notificationHandled: () -> Unit, signOut: () -> Unit) {
    val api = remember(token) { Api(token) }
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbar = remember { SnackbarHostState() }
    var me by remember { mutableStateOf<JSONObject?>(null) }
    var tab by remember { mutableStateOf("Chats") }
    var friends by remember { mutableStateOf(emptyList<JSONObject>()) }
    var chats by remember { mutableStateOf(emptyList<JSONObject>()) }
    var calls by remember { mutableStateOf(emptyList<JSONObject>()) }
    var conversation by remember { mutableStateOf<JSONObject?>(null) }
    var messages by remember { mutableStateOf(emptyList<JSONObject>()) }
    var incoming by remember { mutableStateOf<JSONObject?>(null) }
    var media by remember { mutableStateOf<ActiveMedia?>(null) }
    var revision by remember { mutableIntStateOf(0) }
    var device by remember { mutableStateOf("") }
    var report by remember { mutableStateOf<JSONObject?>(null) }
    var newGroup by remember { mutableStateOf(false) }
    val run: Run = { work -> scope.launch {
        try { work() }
        catch (problem: Exception) {
            if (problem is CancellationException) throw problem
            snackbar.showSnackbar(problem.message ?: "Something went wrong")
        }
    } }
    suspend fun refresh() {
        friends = api.list("/friends"); chats = api.list("/conversations"); calls = api.list("/calls")
        incoming = calls.firstOrNull { it.string("status") == "ringing" }
        if (conversation != null && chats.none { it.id() == conversation?.id() }) conversation = null
    }
    val store = remember(token) {
        Store(context as Activity, { receipt -> run { api.call("/play/verify", payload = obj("token" to receipt)); revision++ } },
            { error -> scope.launch { snackbar.showSnackbar(error) } })
    }
    suspend fun buy(product: JSONObject) {
        val checkout = api.call("/products/${product.id()}/checkout", payload = obj("platform" to "play"))
        store.buy(checkout.getString("productId"), checkout.getString("accountId"))
    }
    DisposableEffect(store) { onDispose { store.close() } }
    val notifyPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(Unit) {
        try {
            me = api.get("/me"); refresh()
            deviceToken(context) { value -> device = value; run { api.call("/devices", "PUT", obj("token" to value)) } }
            if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
                notifyPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } catch (problem: Exception) {
            if (problem is CancellationException) throw problem
            if (problem.message == "Sign in to continue") signOut() else snackbar.showSnackbar(problem.message ?: "Could not load your account")
        }
    }
    val currentChat by rememberUpdatedState(conversation)
    val activeMedia by rememberUpdatedState(media)
    DisposableEffect(token) {
        val socket = IO.socket(BuildConfig.API_URL, IO.Options.builder().setAuth(mapOf("token" to token)).build())
        socket.on("connect") { run { refresh() } }
        socket.on("changed") { run { refresh() } }
        socket.on("incoming") { run { refresh() } }
        socket.on("message") { args ->
            val chat = (args.firstOrNull() as? JSONObject)?.string("conversation")
            run {
                refresh()
                if (chat != null && currentChat?.id() == chat) messages = mergeMessages(messages, api.list("/conversations/$chat/messages"))
            }
        }
        socket.on("call-ended") { args ->
            val call = (args.firstOrNull() as? JSONObject)?.string("id")
            run { if (activeMedia?.callId == call) media = null; refresh() }
        }
        socket.connect()
        onDispose { socket.off(); socket.disconnect() }
    }
    LaunchedEffect(notification) {
        if (notification != null) {
            tab = "Calls"; notificationHandled(); run { refresh() }
        }
    }
    LaunchedEffect(incoming?.id()) {
        val call = incoming ?: return@LaunchedEffect
        val remaining = Instant.parse(call.getString("expires")).toEpochMilli() - System.currentTimeMillis()
        delay(remaining.coerceAtLeast(1))
        run { refresh() }
    }
    LaunchedEffect(conversation?.id()) {
        messages = emptyList()
        conversation?.id()?.let { id ->
            try { messages = api.list("/conversations/$id/messages") }
            catch (problem: Exception) { if (problem is CancellationException) throw problem; snackbar.showSnackbar(problem.message.orEmpty()) }
        }
    }
    suspend fun createChat(peers: List<String>, title: String? = null) {
        val record = api.call("/conversations", payload = obj("peers" to JSONArray(peers), "title" to title))
        refresh(); conversation = chats.firstOrNull { it.id() == record.id() }; newGroup = false; tab = "Chats"
    }
    suspend fun join(call: JSONObject, title: String) {
        val session = api.call("/calls/${call.id()}/join")
        media = ActiveMedia(session, title, call.id()); incoming = null
    }
    fun leave() {
        val current = media
        media = null
        if (current?.callId != null) run { api.call("/calls/${current.callId}/leave"); refresh() }
    }
    Scaffold(snackbarHost = { SnackbarHost(snackbar) }) { padding ->
        Column(Modifier.padding(padding).fillMaxSize().padding(horizontal = 16.dp)) {
            Text("Friends", style = MaterialTheme.typography.headlineMedium, color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(top = 10.dp, bottom = 6.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("Chats", "Friends", "Calls", "Events", "Celebrities", "Settings").forEach { name ->
                    FilterChip(selected = tab == name, onClick = { tab = name }, label = { Text(name) })
                }
            }
            HorizontalDivider(Modifier.padding(vertical = 8.dp))
            val account = me
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (account == null) {
                    Text("Loading your profile…")
                    OutlinedButton(onClick = { run { me = api.get("/me"); refresh() } }) { Text("Retry") }
                    TextButton(onClick = signOut) { Text("Sign out") }
                } else when (tab) {
                    "Chats" -> {
                        val chat = conversation
                        if (chat == null) {
                            Heading("Chats")
                            OutlinedButton(onClick = { newGroup = true }) { Text("New group") }
                            if (chats.isEmpty()) Text("Start a chat from your friends list.")
                            chats.forEach { entry -> Tile(entry.string("title"), entry.string("preview").ifBlank { "Start a conversation" }) { conversation = entry } }
                        } else {
                            TextButton(onClick = { conversation = null }) { Text("Back to chats") }
                            Heading(chat.string("title"))
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                listOf(false, true).forEach { video ->
                                    OutlinedButton(onClick = { run {
                                        val call = api.call("/conversations/${chat.id()}/calls", payload = obj("video" to video))
                                        try { join(call, chat.string("title")) }
                                        catch (problem: Exception) {
                                            if (problem is CancellationException) throw problem
                                            runCatching { api.call("/calls/${call.id()}/leave") }; throw problem
                                        }
                                    } }) { Text(if (video) "Video call" else "Audio call") }
                                }
                            }
                            if (messages.size >= 50) TextButton(onClick = { run {
                                messages = mergeMessages(api.list("/conversations/${chat.id()}/messages?before=${messages.first().id()}"), messages)
                            } }) { Text("Load earlier messages") }
                            messages.forEach { message ->
                                Tile(if (message.string("author") == account.id()) "You" else message.string("name"), message.string("content"))
                                if (message.string("author") != account.id()) TextButton(onClick = { report = obj("message" to message.id()) }) { Text("Report message") }
                            }
                            var draft by remember(chat.id()) { mutableStateOf("") }
                            Field("Message", draft, { draft = it.take(4000) })
                            Button(enabled = draft.isNotBlank(), onClick = { run {
                                val content = draft.trim()
                                val posted = api.call("/conversations/${chat.id()}/messages", payload = obj("content" to content))
                                messages = mergeMessages(messages, listOf(posted))
                                if (draft.trim() == content) draft = ""
                            } }) { Text("Send") }
                        }
                    }
                    "Friends" -> FriendsList(api, account.id(), friends, run, { refresh() }, { createChat(listOf(it)) }, { report = it })
                    "Calls" -> {
                        Heading("Recent calls")
                        TextButton(onClick = { run { refresh() } }) { Text("Refresh") }
                        if (calls.isEmpty()) Text("No recent calls.")
                        calls.forEach { call ->
                            Tile(call.string("name"), "${if (call.optBoolean("video")) "Video" else "Audio"} · ${call.string("status")} · ${displayTime(call.string("expires"))}")
                            if (call.string("status") == "ringing") Button(onClick = { run { join(call, call.string("name")) } }) { Text("Answer") }
                        }
                    }
                    "Events" -> EventScreen(api, account.id(), revision, run, { buy(it) }, { credentials, title -> media = ActiveMedia(credentials, title) })
                    "Celebrities" -> CelebrityScreen(api, account, revision, run, { buy(it) }, { credentials, title -> media = ActiveMedia(credentials, title) })
                    "Settings" -> {
                        Profile(api, account, run, { me = it }, { store.restore() }) {
                            run { api.call("/logout", payload = obj("device" to device)); signOut() }
                        }
                    }
                }
                Spacer(Modifier.height(12.dp))
            }
        }
    }
    val ringing = incoming
    if (ringing != null && media == null) {
        fun decline() { incoming = null; run { api.call("/calls/${ringing.id()}/leave"); refresh() } }
        AlertDialog(onDismissRequest = { decline() }, title = { Text("Incoming ${if (ringing.optBoolean("video")) "video" else "audio"} call") },
            text = { Text(ringing.string("name")) }, confirmButton = {
                Button(onClick = { run { join(ringing, ringing.string("name")) } }) { Text("Answer") }
            }, dismissButton = { TextButton(onClick = { decline() }) { Text("Decline") } })
    }
    media?.let { MediaDialog(it, { leave() }) }
    if (newGroup) {
        var title by remember { mutableStateOf("") }
        var peers by remember { mutableStateOf(setOf<String>()) }
        AlertDialog(onDismissRequest = { newGroup = false }, title = { Text("New group") }, text = {
            Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                Field("Group name", title, { title = it.take(80) })
                friends.filter { it.optBoolean("accepted") }.forEach { friend ->
                    Check(friend.string("name"), friend.id() in peers) { checked -> peers = if (checked) peers + friend.id() else peers - friend.id() }
                }
            }
        }, confirmButton = { Button(enabled = title.isNotBlank() && peers.size >= 2, onClick = { run { createChat(peers.toList(), title) } }) { Text("Create") } },
            dismissButton = { TextButton(onClick = { newGroup = false }) { Text("Cancel") } })
    }
    report?.let { data ->
        var reason by remember(data) { mutableStateOf("") }
        AlertDialog(onDismissRequest = { report = null }, title = { Text("Send a report") }, text = { Field("Reason", reason, { reason = it.take(500) }) },
            confirmButton = { Button(enabled = reason.isNotBlank(), onClick = { run {
                api.call("/reports", payload = data.put("reason", reason)); report = null; snackbar.showSnackbar("Report submitted")
            } }) { Text("Send") } })
    }
}
private fun mergeMessages(previous: List<JSONObject>, latest: List<JSONObject>) = (previous + latest)
    .associateBy { it.id() }.values.sortedWith(compareBy({ it.string("created") }, { it.id() }))

@Composable internal fun Heading(title: String) = Text(title, style = MaterialTheme.typography.headlineSmall)
@Composable internal fun Field(title: String, value: String, updated: (String) -> Unit, keyboard: KeyboardType = KeyboardType.Text) {
    OutlinedTextField(value, updated, label = { Text(title) }, keyboardOptions = KeyboardOptions(keyboardType = keyboard), modifier = Modifier.fillMaxWidth())
}
@Composable internal fun Check(title: String, value: Boolean, updated: (Boolean) -> Unit) {
    Row(Modifier.fillMaxWidth().clickable { updated(!value) }, verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
        Checkbox(value, updated); Text(title)
    }
}
@Composable internal fun Tile(title: String, subtitle: String, click: (() -> Unit)? = null) {
    val modifier = Modifier.fillMaxWidth().then(if (click == null) Modifier else Modifier.clickable(onClick = click))
    Card(modifier) {
        Column(Modifier.padding(13.dp)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            if (subtitle.isNotBlank()) Text(subtitle, style = MaterialTheme.typography.bodyMedium)
        }
    }
}
internal fun localTime(value: String) = LocalDateTime.parse(value.trim().replace(' ', 'T')).atZone(ZoneId.systemDefault()).toInstant().toString()
internal fun displayPrice(paise: Int): String = NumberFormat.getCurrencyInstance(Locale.forLanguageTag("en-IN")).format(paise / 100.0)

@OptIn(ExperimentalLayoutApi::class)
@Composable private fun FriendsList(api: Api, id: String, friends: List<JSONObject>, run: Run, refresh: suspend () -> Unit,
    chat: suspend (String) -> Unit, report: (JSONObject) -> Unit) {
    var number by remember { mutableStateOf("") }
    var found by remember { mutableStateOf<JSONObject?>(null) }
    var searched by remember { mutableStateOf(false) }
    var block by remember { mutableStateOf<JSONObject?>(null) }
    Heading("Friends")
    Field("Find by mobile number", number, { number = it; searched = false; found = null }, KeyboardType.Phone)
    Button(enabled = number.isNotBlank(), onClick = { run {
        found = api.get("/friends/search?number=${mobileNumber(number).query()}").optJSONObject("user")
        searched = true
    } }) { Text("Search") }
    found?.let { person ->
        Tile(person.string("name"), "")
        Button(onClick = { run { api.call("/friends/${person.id()}"); found = null; searched = false; refresh() } }) { Text("Add friend") }
    }
    if (searched && found == null) Text("No discoverable account found.")
    friends.forEach { friend ->
        val accepted = friend.optBoolean("accepted")
        val sent = friend.string("sender") == id
        Tile(friend.string("name"), if (accepted) "" else if (sent) "Request sent" else "Friend request")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (accepted) Button(onClick = { run { chat(friend.id()) } }) { Text("Message") }
            if (!accepted && !sent) Button(onClick = { run { api.call("/friends/${friend.id()}/accept"); refresh() } }) { Text("Accept") }
            if (!accepted) TextButton(onClick = { run { api.call("/friends/${friend.id()}", "DELETE"); refresh() } }) { Text(if (sent) "Withdraw" else "Decline") }
            TextButton(onClick = { block = friend }) { Text("Block") }
            TextButton(onClick = { report(obj("target" to friend.id())) }) { Text("Report") }
        }
    }
    block?.let { person ->
        AlertDialog(onDismissRequest = { block = null }, title = { Text("Block ${person.string("name")}?") },
            confirmButton = { Button(onClick = { run { api.call("/blocks/${person.id()}"); block = null; refresh() } }) { Text("Block") } },
            dismissButton = { TextButton(onClick = { block = null }) { Text("Cancel") } })
    }
}

@Composable private fun Profile(api: Api, account: JSONObject, run: Run, saved: (JSONObject) -> Unit, restore: () -> Unit, signOut: () -> Unit) {
    var name by remember { mutableStateOf(account.string("name")) }
    var discovery by remember { mutableStateOf(account.optBoolean("discoverable")) }
    var blocked by remember { mutableStateOf(emptyList<JSONObject>()) }
    LaunchedEffect(Unit) { run { blocked = api.list("/blocks") } }
    Heading("Settings")
    Field("Display name", name, { name = it.take(60) })
    Check("Let people find me by my mobile number", discovery) { discovery = it }
    Button(enabled = name.isNotBlank(), onClick = { run { saved(api.call("/me", "PATCH", obj("name" to name, "discoverable" to discovery))) } }) { Text("Save profile") }
    Text("Blocked accounts", style = MaterialTheme.typography.titleLarge)
    if (blocked.isEmpty()) Text("No blocked accounts.")
    blocked.forEach { user ->
        Tile(user.string("name"), "")
        TextButton(onClick = { run { api.call("/blocks/${user.id()}", "DELETE"); blocked = api.list("/blocks") } }) { Text("Unblock") }
    }
    OutlinedButton(onClick = restore) { Text("Restore Play purchases") }
    OutlinedButton(onClick = signOut) { Text("Sign out") }
}
