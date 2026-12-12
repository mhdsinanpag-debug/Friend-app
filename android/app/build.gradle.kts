import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}
if (file("google-services.json").exists()) apply(plugin = "com.google.gms.google-services")
val firebasePhoneAuth = providers.gradleProperty("friendsFirebasePhoneAuth").orNull == "true"
require(!firebasePhoneAuth || file("google-services.json").isFile) { "Firebase phone login requires google-services.json" }
val apiUrl = providers.gradleProperty("friendsApiUrl").get().trimEnd('/')
val endpoint = URI(apiUrl)
require(endpoint.host != null && endpoint.scheme in listOf("http", "https")) { "Provide a valid Friends API URL" }

android {
    namespace = "com.friends.app"
    compileSdk = 35
    defaultConfig {
        applicationId = "com.friends.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "0.1.0"
        buildConfigField("boolean", "FIREBASE_PHONE_AUTH", firebasePhoneAuth.toString())
        buildConfigField("String", "API_URL", "\"$apiUrl\"")
    }
    buildTypes {
        debug { manifestPlaceholders["cleartext"] = "true" }
        release { manifestPlaceholders["cleartext"] = "false" }
    }
    buildFeatures { compose = true; buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.05.01"))
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("io.socket:socket.io-client:2.1.2") { exclude(group = "org.json", module = "json") }
    implementation("io.livekit:livekit-android:2.18.2")
    implementation("com.android.billingclient:billing-ktx:8.0.0")
    implementation(platform("com.google.firebase:firebase-bom:33.16.0"))
    implementation("com.google.firebase:firebase-messaging")
    implementation("com.google.firebase:firebase-auth")
}
