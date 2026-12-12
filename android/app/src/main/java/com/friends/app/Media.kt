package com.friends.app

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import io.livekit.android.LiveKit
import io.livekit.android.events.RoomEvent
import io.livekit.android.events.collect
import io.livekit.android.renderer.TextureViewRenderer
import io.livekit.android.room.Room
import io.livekit.android.room.track.VideoTrack
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

internal data class ActiveMedia(val data: JSONObject, val title: String, val callId: String? = null)

@OptIn(ExperimentalLayoutApi::class)
@Composable internal fun MediaDialog(active: ActiveMedia, leave: () -> Unit) {
    val context = LocalContext.current
    val credentials = active.data
    val room = remember(credentials) { LiveKit.create(context.applicationContext) }
    val scope = rememberCoroutineScope()
    val publish = credentials.optBoolean("publish", true)
    val end by rememberUpdatedState(leave)
    var status by remember { mutableStateOf("Connecting…") }
    var connected by remember { mutableStateOf(false) }
    var mic by remember { mutableStateOf(false) }
    var camera by remember { mutableStateOf(false) }
    var videos by remember { mutableStateOf(emptyList<VideoTrack>()) }
    var permissionAction by remember { mutableStateOf<(suspend () -> Unit)?>(null) }
    fun updateVideos() {
        videos = (listOf(room.localParticipant) + room.remoteParticipants.values)
            .flatMap { person -> person.trackPublications.values.filterNot { it.muted }.mapNotNull { it.track as? VideoTrack } }
    }
    fun perform(action: suspend () -> Unit) {
        scope.launch {
            try { action(); updateVideos() }
            catch (error: Exception) {
                if (error is CancellationException) throw error
                status = error.message ?: "Media unavailable"
            }
        }
    }
    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val action = permissionAction
        permissionAction = null
        if (action != null) perform(action)
    }
    fun allowed(permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED
    fun withPermission(requested: List<String>, action: suspend () -> Unit) {
        val missing = requested.filterNot { allowed(it) }
        if (missing.isEmpty()) perform(action)
        else { permissionAction = action; permissions.launch(missing.toTypedArray()) }
    }
    LaunchedEffect(room) {
        room.events.collect { event ->
            when (event) {
                is RoomEvent.Reconnecting -> { connected = false; status = "Reconnecting…" }
                is RoomEvent.Reconnected -> { connected = true; status = "Connected"; updateVideos() }
                is RoomEvent.Disconnected -> { connected = false; status = "Disconnected"; videos = emptyList() }
                else -> updateVideos()
            }
        }
    }
    LaunchedEffect(room) {
        try {
            room.connect(credentials.getString("url"), credentials.getString("token"))
            connected = true
            status = "Connected"
            updateVideos()
            if (publish) {
                val requested = listOf(Manifest.permission.RECORD_AUDIO) +
                    if (credentials.optBoolean("video")) listOf(Manifest.permission.CAMERA) else emptyList()
                withPermission(requested) {
                    if (allowed(Manifest.permission.RECORD_AUDIO)) mic = room.localParticipant.setMicrophoneEnabled(true)
                    if (credentials.optBoolean("video") && allowed(Manifest.permission.CAMERA)) camera = room.localParticipant.setCameraEnabled(true)
                    if (requested.any { !allowed(it) }) status = "Some media permissions are unavailable"
                }
            }
        } catch (error: Exception) {
            if (error is CancellationException) throw error
            status = "Could not connect to the call"
        }
    }
    LaunchedEffect(room) {
        if (credentials.has("seconds")) { delay(credentials.optLong("seconds").coerceAtLeast(1) * 1000); end() }
    }
    DisposableEffect(room) { onDispose { room.disconnect(); room.release() } }
    AlertDialog(onDismissRequest = leave, title = { Text(active.title) }, text = {
        Column(Modifier.heightIn(max = 440.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(status)
            videos.forEach { track -> key(track) { Video(room, track) } }
            if (publish) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                OutlinedButton(enabled = connected, onClick = {
                    withPermission(listOf(Manifest.permission.RECORD_AUDIO)) {
                        if (allowed(Manifest.permission.RECORD_AUDIO)) {
                            if (room.localParticipant.setMicrophoneEnabled(!mic)) mic = !mic
                        } else status = "Microphone permission unavailable"
                    }
                }) { Text(if (mic) "Mute" else "Unmute") }
                OutlinedButton(enabled = connected, onClick = {
                    withPermission(listOf(Manifest.permission.CAMERA)) {
                        if (allowed(Manifest.permission.CAMERA)) {
                            if (room.localParticipant.setCameraEnabled(!camera)) camera = !camera
                        } else status = "Camera permission unavailable"
                    }
                }) { Text(if (camera) "Camera off" else "Camera on") }
            }
        }
    }, confirmButton = { Button(onClick = leave) { Text("Leave") } })
}
@Composable private fun Video(room: Room, track: VideoTrack) {
    AndroidView(
        factory = { context -> TextureViewRenderer(context).also { renderer -> room.initVideoRenderer(renderer); track.addRenderer(renderer) } },
        onRelease = { renderer -> track.removeRenderer(renderer); renderer.release() },
        modifier = Modifier.fillMaxWidth().aspectRatio(16f / 9f),
    )
}
