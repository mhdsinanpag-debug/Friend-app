package com.friends.app

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import com.android.billingclient.api.*
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

fun obj(vararg pairs: Pair<String, Any?>) = JSONObject().apply { pairs.forEach { (key, value) -> if (value != null) put(key, value) } }
fun JSONArray.entries(): List<JSONObject> = (0 until length()).map { getJSONObject(it) }
fun JSONObject.string(key: String) = optString(key).takeUnless { it == "null" }.orEmpty()
fun JSONObject.id() = getString("id")
fun String.query() = URLEncoder.encode(this, "UTF-8")
fun mobileNumber(value: String): String {
    val clean = value.filterNot { it.isWhitespace() || it in "()-" }
    return if (clean.startsWith("+")) clean else "+91$clean"
}
fun displayTime(value: String): String = runCatching {
    DateTimeFormatter.ofPattern("d MMM, h:mm a").withZone(ZoneId.systemDefault()).format(Instant.parse(value))
}.getOrDefault(value)

class Api(private val token: String = "") {
    companion object { private val client = OkHttpClient() }
    private suspend fun request(path: String, method: String, payload: JSONObject?): String = withContext(Dispatchers.IO) {
        val url = BuildConfig.API_URL + "/v1" + path
        check(BuildConfig.DEBUG || url.startsWith("https://")) { "A secure API URL is required" }
        val request = Request.Builder().url(url).apply {
            if (token.isNotBlank()) header("Authorization", "Bearer $token")
            val body = when {
                payload != null -> payload.toString().toRequestBody("application/json".toMediaType())
                method in listOf("POST", "PATCH", "PUT") -> ByteArray(0).toRequestBody()
                else -> null
            }
            method(method, body)
        }.build()
        client.newCall(request).execute().use { result ->
            val content = result.body?.string().orEmpty()
            if (!result.isSuccessful) error(runCatching { JSONObject(content).getString("error") }.getOrDefault("Request failed (${result.code})"))
            content
        }
    }
    suspend fun get(path: String) = call(path, "GET")
    suspend fun list(path: String) = JSONArray(request(path, "GET", null)).entries()
    suspend fun call(path: String, method: String = "POST", payload: JSONObject? = null) = JSONObject(request(path, method, payload))
}
fun deviceToken(context: Context, obtained: (String) -> Unit) {
    if (FirebaseApp.getApps(context).isNotEmpty()) FirebaseMessaging.getInstance().token.addOnSuccessListener(obtained)
}
class IncomingCalls : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        if (getSharedPreferences("friends", MODE_PRIVATE).getString("session", "").isNullOrEmpty()) return
        val id = message.data["call"] ?: return
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel("calls", "Incoming calls", NotificationManager.IMPORTANCE_HIGH))
        val open = Intent(this, MainActivity::class.java).putExtra("call", id).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val pending = PendingIntent.getActivity(this, id.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val type = if (message.data["video"] == "true") "video" else "audio"
        val notification = Notification.Builder(this, "calls")
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle("Incoming $type call")
            .setContentText(message.data["caller"] ?: "Friends")
            .setCategory(Notification.CATEGORY_CALL)
            .setContentIntent(pending)
            .setTimeoutAfter(45_000)
            .setAutoCancel(true)
            .build()
        manager.notify(id.hashCode(), notification)
    }
}
class Store(private val activity: Activity, private val completed: (String) -> Unit, private val failed: (String) -> Unit) {
    private val billing = BillingClient.newBuilder(activity)
        .enablePendingPurchases(PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
        .setListener { result, purchases ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) sync(purchases.orEmpty())
            else if (result.responseCode != BillingClient.BillingResponseCode.USER_CANCELED) failed(result.debugMessage)
        }.build()

    private fun sync(purchases: List<Purchase>) {
        purchases.filter { it.purchaseState == Purchase.PurchaseState.PURCHASED }.forEach { completed(it.purchaseToken) }
    }
    private fun ready(action: () -> Unit) {
        if (billing.isReady) { action(); return }
        billing.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) action() else failed(result.debugMessage)
            }
            override fun onBillingServiceDisconnected() { }
        })
    }
    fun restore() = ready {
        billing.queryPurchasesAsync(QueryPurchasesParams.newBuilder().setProductType(BillingClient.ProductType.SUBS).build()) { result, purchases ->
            if (result.responseCode == BillingClient.BillingResponseCode.OK) sync(purchases)
        }
    }
    fun buy(id: String, account: String) = ready {
        val product = QueryProductDetailsParams.Product.newBuilder().setProductId(id).setProductType(BillingClient.ProductType.SUBS).build()
        billing.queryProductDetailsAsync(QueryProductDetailsParams.newBuilder().setProductList(listOf(product)).build()) { result, query ->
            val details = query.productDetailsList.firstOrNull()
            val offer = details?.subscriptionOfferDetails?.firstOrNull { it.offerId == null }
            if (result.responseCode != BillingClient.BillingResponseCode.OK || details == null || offer == null) {
                failed("This Play subscription is unavailable"); return@queryProductDetailsAsync
            }
            val selected = BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details).setOfferToken(offer.offerToken).build()
            activity.runOnUiThread {
                val launched = billing.launchBillingFlow(activity, BillingFlowParams.newBuilder().setObfuscatedAccountId(account).setProductDetailsParamsList(listOf(selected)).build())
                if (launched.responseCode != BillingClient.BillingResponseCode.OK) failed(launched.debugMessage)
            }
        }
    }
    fun close() = billing.endConnection()
}
