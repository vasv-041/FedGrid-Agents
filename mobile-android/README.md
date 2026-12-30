# FedGrid Android App (APK Source Project)

This folder contains a complete native Android wrapper project for **FedGrid EV Charging** (`in.fedgrid.evcharging`).

## Option 1: Build APK with Android Studio (Fastest Local Build)

1. Open **Android Studio** and select **Open**.
2. Choose this folder (`mobile-android`).
3. Wait for Gradle sync to finish.
4. Click **Build > Build Bundle(s) / APK(s) > Build APK(s)**.
5. Your installable file will be saved to:
   `app/build/outputs/apk/debug/app-debug.apk`
6. Copy the `.apk` to your Android phone (or host it at `public/downloads/FedGrid.apk` on the FedGrid server so the **Download APK** page serves it directly) and tap to install.

## Option 2: Build APK Automatically on GitHub (No Android Studio Needed)

1. Push the contents of this folder to a new GitHub repository.
2. Open the **Actions** tab and run **Build FedGrid Android APK**.
3. Download the generated `FedGrid-v1.0.0-apk` artifact and install it on your Android phone.

## Configuration

The target web URL is stored in:
`app/src/main/res/values/strings.xml` (`fedgrid_app_url`).

When downloaded from the FedGrid **Download APK** page, this URL is automatically set to the active FedGrid server URL.
