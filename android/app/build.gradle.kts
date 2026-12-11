import com.android.build.api.artifact.SingleArtifact

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "eth.winterlock.admin"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "eth.winterlock.admin"
        minSdk = 23
        targetSdk = 35
        versionCode = 3
        versionName = "0.3.0"
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
    }

    buildTypes {
        release {
            // JNA and the generated bindings find classes by name: no shrinking
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    // The Rust side and its Kotlin bindings, built by ../build-rust.sh (task buildRust)
    sourceSets["main"].jniLibs.srcDir("build/rust/jniLibs")
    sourceSets["main"].java.srcDir("build/rust/kotlin")

    // The unit tests call the bindings on this computer's JVM, through its own build of the library
    testOptions.unitTests.all {
        it.systemProperty("jna.library.path", layout.buildDirectory.dir("rust/host").get().asFile.path)
        it.systemProperty("fixtures", rootDir.resolve("rust/fixtures").path)
    }

    // No dependency metadata blob in the APK
    dependenciesInfo {
        includeInApk = false
        includeInBundle = false
    }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.camera:camera-camera2:1.4.1")
    implementation("androidx.camera:camera-lifecycle:1.4.1")
    implementation("androidx.camera:camera-view:1.4.1")
    implementation("com.google.zxing:core:3.5.3")
    implementation("net.java.dev.jna:jna:5.15.0@aar")
    testImplementation("junit:junit:4.13.2")
    // the JVM's JNA (the aar carries Android's native part only)
    testImplementation("net.java.dev.jna:jna:5.15.0")
}

val buildRust by tasks.registering(Exec::class) {
    description = "Builds the Rust side for the phone's ABIs and its Kotlin bindings (android/build-rust.sh)."
    workingDir = rootDir
    commandLine("./build-rust.sh")
    environment("ANDROID_HOME", android.sdkDirectory.path)
    inputs.files(
        fileTree("../rust") { exclude("target") },
        fileTree("../../core/src"),
        "../../core/Cargo.toml",
        fileTree("../../device/src"),
        "../../device/Cargo.toml",
        "../../Cargo.lock",
        "../build-rust.sh",
        "../rust/fixtures",
        "../rust/uniffi.toml",
    )
    outputs.dir(layout.buildDirectory.dir("rust"))
}
tasks.named("preBuild") { dependsOn(buildRust) }

/** Fails the build when the merged manifest asks for any permission beyond `allowed`: the app must
 * never get the network, whatever a library's manifest adds. */
abstract class CheckPermissions : DefaultTask() {
    @get:InputFile abstract val manifest: RegularFileProperty
    @get:Input abstract val allowed: ListProperty<String>
    @get:OutputFile abstract val report: RegularFileProperty

    @TaskAction
    fun check() {
        val text = manifest.get().asFile.readText()
        val asked = Regex("""<uses-permission(?:-sdk-23)?\s[^>]*?android:name="([^"]+)"""")
            .findAll(text).map { it.groupValues[1] }.toSortedSet()
        val extra = asked - allowed.get().toSet()
        if (extra.isNotEmpty()) throw GradleException("The merged manifest asks for more than the camera: $extra")
        report.get().asFile.writeText(asked.joinToString("\n", postfix = "\n"))
    }
}

androidComponents {
    onVariants { variant ->
        val name = variant.name.replaceFirstChar { it.uppercase() }
        val check = tasks.register<CheckPermissions>("check${name}Permissions") {
            manifest.set(variant.artifacts.get(SingleArtifact.MERGED_MANIFEST))
            // androidx.core declares a signature permission of the app's own for its receivers
            allowed.set(variant.applicationId.map { listOf("android.permission.CAMERA", "$it.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION") })
            report.set(layout.buildDirectory.file("permissions/${variant.name}.txt"))
        }
        tasks.configureEach { if (this.name == "assemble$name") dependsOn(check) }
    }
}
