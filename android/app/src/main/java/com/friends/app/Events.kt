package com.friends.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

@OptIn(ExperimentalLayoutApi::class)
@Composable internal fun CelebrityScreen(api: Api, account: JSONObject, revision: Int, run: Run, subscribe: suspend (JSONObject) -> Unit, media: (JSONObject, String) -> Unit) {
    var products by remember { mutableStateOf(emptyList<JSONObject>()) }
    var bookings by remember { mutableStateOf(emptyList<JSONObject>()) }
    var slots by remember { mutableStateOf(emptyList<JSONObject>()) }
    var chosen by remember { mutableStateOf<JSONObject?>(null) }
    var time by remember { mutableStateOf("") }
    suspend fun load() {
        products = api.list("/products").filter { it.string("celebrity_id").isNotBlank() }
        bookings = api.list("/bookings")
    }
    LaunchedEffect(revision) { run { load() } }
    Heading("Celebrity calls")
    OutlinedButton(onClick = { run { load() } }) { Text("Refresh") }
    if (products.isEmpty()) Text("No celebrity profiles available.")
    products.forEach { plan ->
        Tile(plan.string("name"), "${displayPrice(plan.optInt("amount_paise"))} / month · One 15-minute call")
        if (plan.optBoolean("subscribed")) Button(onClick = { run {
            slots = api.list("/celebrities/${plan.string("celebrity_id")}/slots"); chosen = plan
        } }) { Text("Choose a time") }
        else Button(enabled = plan.string("play_product").isNotBlank(), onClick = { run { subscribe(plan) } }) { Text("Subscribe") }
    }
    if (account.string("role") == "celebrity") {
        Text("Publish a 15-minute slot", style = MaterialTheme.typography.titleMedium)
        Field("Local date and time (YYYY-MM-DD HH:mm)", time, { time = it })
        Button(enabled = time.isNotBlank(), onClick = { run { api.call("/slots", payload = obj("starts" to localTime(time))); time = "" } }) { Text("Publish") }
    }
    Text("My bookings", style = MaterialTheme.typography.titleLarge)
    if (bookings.isEmpty()) Text("Your booked calls will appear here.")
    bookings.forEach { call ->
        val starts = Instant.parse(call.getString("starts"))
        val now = Instant.now()
        val cancelled = call.optBoolean("cancelled")
        Tile(call.string("name"), "${displayTime(call.string("starts"))} · ${if (cancelled) "Cancelled" else if (call.optBoolean("video")) "Video" else "Audio"}")
        if (!cancelled && starts > now) TextButton(onClick = { run { api.call("/bookings/${call.id()}/cancel"); load() } }) { Text("Cancel") }
        if (!cancelled && now >= starts && now < starts.plusSeconds(900)) Button(onClick = { run {
            media(api.call("/bookings/${call.id()}/join"), call.string("name"))
        } }) { Text("Join") }
    }
    chosen?.let { person ->
        var video by remember { mutableStateOf(true) }
        AlertDialog(onDismissRequest = { chosen = null }, title = { Text("Book ${person.string("name")}") }, text = {
            Column(Modifier.heightIn(max = 400.dp).verticalScroll(rememberScrollState())) {
                Check("Video call", video) { video = it }
                if (slots.isEmpty()) Text("No available times.")
                slots.forEach { slot ->
                    OutlinedButton(onClick = { run {
                        api.call("/slots/${slot.id()}/book", payload = obj("video" to video)); chosen = null; load()
                    } }) { Text(displayTime(slot.string("starts"))) }
                }
            }
        }, confirmButton = { TextButton(onClick = { chosen = null }) { Text("Close") } })
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable internal fun EventScreen(api: Api, account: String, revision: Int, run: Run, subscribe: suspend (JSONObject) -> Unit, media: (JSONObject, String) -> Unit) {
    val context = LocalContext.current
    var mode by remember { mutableStateOf("nearby") }
    var radius by remember { mutableStateOf("25") }
    var city by remember { mutableStateOf("") }
    var coords by remember { mutableStateOf<Location?>(null) }
    var status by remember { mutableStateOf("") }
    var events by remember { mutableStateOf(emptyList<JSONObject>()) }
    var plan by remember { mutableStateOf<JSONObject?>(null) }
    var edit by remember { mutableStateOf<JSONObject?>(null) }
    var cancel by remember { mutableStateOf<JSONObject?>(null) }
    suspend fun load() {
        val point = coords
        val query = when {
            mode != "nearby" -> ""
            point != null -> "&lat=${point.latitude}&lng=${point.longitude}"
            city.isNotBlank() -> "&city=${city.trim().query()}"
            else -> ""
        }
        events = api.list("/events?mode=$mode&radius=$radius$query")
        plan = api.list("/products").firstOrNull { it.id() == "organizer" }
    }
    LaunchedEffect(mode, radius, coords, revision) { run { load() } }
    fun locate() {
        val manager = context.getSystemService(LocationManager::class.java)
        val enabled = manager.getProviders(true).filter { it in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER) }
        val latest = enabled.mapNotNull { provider -> runCatching { manager.getLastKnownLocation(provider) }.getOrNull() }
            .maxByOrNull { it.time }
        if (latest != null && System.currentTimeMillis() - latest.time < 600_000) { coords = latest; status = ""; return }
        val provider = enabled.firstOrNull()
        if (provider == null || android.os.Build.VERSION.SDK_INT < 30) { status = "Location unavailable. Search by city."; return }
        status = "Finding your location…"
        runCatching {
            manager.getCurrentLocation(provider, null, context.mainExecutor) { point ->
                coords = point
                status = if (point == null) "Location unavailable. Search by city." else ""
            }
        }.onFailure { status = "Location unavailable. Search by city." }
    }
    val grant = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted.values.any { it }) locate() else status = "Location unavailable. Search by city."
    }
    Heading("Events")
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        listOf("nearby" to "Nearby", "online" to "Online", "mine" to "My events").forEach { (id, label) ->
            FilterChip(mode == id, { mode = id }, label = { Text(label) })
        }
    }
    if (mode == "nearby") {
        Field("City", city, { city = it })
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf("5", "25", "50").forEach { distance ->
                FilterChip(radius == distance, { radius = distance }, label = { Text("$distance km") })
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Button(onClick = { if (coords != null) coords = null else run { load() } }) { Text("Search by city") }
            OutlinedButton(onClick = {
                if (context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) locate()
                else grant.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
            }) { Text("Use location") }
        }
        if (status.isNotBlank()) Text(status)
    }
    val organizer = plan
    if (organizer?.optBoolean("subscribed") == true) Button(onClick = { edit = JSONObject() }) { Text("Create event") }
    else if (mode == "mine" && organizer != null) {
        Tile("Organizer subscription", "${displayPrice(organizer.optInt("amount_paise"))} / month")
        Button(enabled = organizer.string("play_product").isNotBlank(), onClick = { run { subscribe(organizer) } }) { Text("Subscribe") }
        TextButton(onClick = { run { load() } }) { Text("Refresh") }
    }
    if (events.isEmpty()) Text(if (mode == "mine") "No events yet." else "No events found.")
    events.forEach { event ->
        val own = event.string("owner") == account
        val attending = event.optBoolean("attending")
        val online = event.optBoolean("online")
        val published = event.string("status") == "published"
        val format = if (online) "Online" else event.string("city")
        val distance = if (event.isNull("distance")) "" else " · ${String.format(java.util.Locale.getDefault(), "%.1f", event.optDouble("distance") / 1000)} km"
        Tile(event.string("title"), "$format$distance · ${displayTime(event.string("starts"))}\n${event.string("organizer")}\n${event.string("description")}")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (!online && !event.isNull("lat")) TextButton(onClick = { run {
                val map = Uri.parse("https://www.google.com/maps/search/?api=1&query=${event.optDouble("lat")},${event.optDouble("lng")}")
                context.startActivity(Intent(Intent.ACTION_VIEW, map))
            } }) { Text(event.string("venue")) }
            if (own) {
                Text(event.string("status"), modifier = Modifier.padding(vertical = 13.dp))
                if (event.string("status") != "cancelled") {
                    if (organizer?.optBoolean("subscribed") == true && Instant.parse(event.string("starts")) > Instant.now()) {
                        TextButton(onClick = { edit = event }) { Text("Edit") }
                        if (!published) Button(onClick = { run { api.call("/events/${event.id()}/publish"); load() } }) { Text("Publish") }
                    }
                    TextButton(onClick = { cancel = event }) { Text("Cancel event") }
                }
            } else Button(onClick = { run {
                api.call("/events/${event.id()}/rsvp", if (attending) "DELETE" else "POST"); load()
            } }) { Text(if (attending) "Cancel RSVP" else "RSVP for free") }
            if (online && published && (own || attending)) OutlinedButton(onClick = { run {
                media(api.call("/events/${event.id()}/join"), event.string("title"))
            } }) { Text("Join") }
        }
    }
    edit?.let { event -> EventEditor(event, { edit = null }) { data -> run {
        val id = event.string("id")
        if (id.isBlank()) api.call("/events", payload = data) else api.call("/events/$id", "PUT", data)
        edit = null
        if (mode == "mine") load() else mode = "mine"
    } } }
    cancel?.let { event ->
        AlertDialog(onDismissRequest = { cancel = null }, title = { Text("Cancel ${event.string("title")}?") },
            confirmButton = { Button(onClick = { run { api.call("/events/${event.id()}/cancel"); cancel = null; load() } }) { Text("Cancel event") } },
            dismissButton = { TextButton(onClick = { cancel = null }) { Text("Keep event") } })
    }
}

private fun toInput(value: String) = if (value.isEmpty()) "" else DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
    .withZone(ZoneId.systemDefault()).format(Instant.parse(value))

@Composable private fun EventEditor(event: JSONObject, close: () -> Unit, save: (JSONObject) -> Unit) {
    var name by remember { mutableStateOf(event.string("title")) }
    var description by remember { mutableStateOf(event.string("description")) }
    var organizer by remember { mutableStateOf(event.string("organizer")) }
    var online by remember { mutableStateOf(event.optBoolean("online")) }
    var city by remember { mutableStateOf(event.string("city")) }
    var venue by remember { mutableStateOf(event.string("venue")) }
    var lat by remember { mutableStateOf(event.string("lat")) }
    var lng by remember { mutableStateOf(event.string("lng")) }
    var capacity by remember { mutableStateOf(event.optInt("capacity", 30).toString()) }
    var starts by remember { mutableStateOf(toInput(event.string("starts"))) }
    var ends by remember { mutableStateOf(toInput(event.string("ends"))) }
    var error by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest = close, title = { Text(if (event.has("id")) "Edit event" else "Create event") }, text = {
        Column(Modifier.heightIn(max = 430.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Field("Event name", name, { name = it })
            Field("Organizer", organizer, { organizer = it })
            Field("Description", description, { description = it })
            Check("Online event", online) { online = it }
            Field("Capacity", capacity, { capacity = it }, KeyboardType.Number)
            Field("Starts (YYYY-MM-DD HH:mm)", starts, { starts = it })
            Field("Ends (YYYY-MM-DD HH:mm)", ends, { ends = it })
            if (!online) {
                Field("City", city, { city = it }); Field("Venue", venue, { venue = it })
                Field("Latitude", lat, { lat = it }); Field("Longitude", lng, { lng = it })
            }
            if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
        }
    }, confirmButton = { Button(onClick = {
        runCatching {
            obj("title" to name, "description" to description, "organizer" to organizer, "online" to online,
                "city" to city.takeUnless { online }, "venue" to venue.takeUnless { online },
                "lat" to if (online) null else lat.toDouble(), "lng" to if (online) null else lng.toDouble(),
                "capacity" to capacity.toInt(), "starts" to localTime(starts), "ends" to localTime(ends))
        }.onSuccess(save).onFailure { error = "Enter valid dates, coordinates, and capacity." }
    }) { Text("Save") } }, dismissButton = { TextButton(onClick = close) { Text("Cancel") } })
}
