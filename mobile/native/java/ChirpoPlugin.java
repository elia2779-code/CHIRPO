package com.chatapp.walkie;

import android.Manifest;
import android.app.Activity;
import android.database.Cursor;
import android.provider.ContactsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.annotation.ActivityCallback;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.firebase.messaging.FirebaseMessaging;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/** Puente entre la página (app.js) y Android. En JavaScript se llama "Chirpo". */
@CapacitorPlugin(name = "Chirpo")
public class ChirpoPlugin extends Plugin {

    static final String PREFS = "chirpo";
    private static ChirpoPlugin instance;

    @Override
    public void load() {
        instance = this;
    }

    // ---------- Eventos hacia la página ----------

    static void deliverLaunch(String action, String chatId, String callId) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("action", action);
        o.put("chatId", chatId);
        o.put("callId", callId);
        // Si la página todavía está cargando, Capacitor lo guarda hasta que escuche
        instance.notifyListeners("launchAction", o, true);
    }

    static void emitAppState(boolean visible) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("visible", visible);
        instance.notifyListeners("appState", o);
    }

    static void emitWalkieAction(String action) {
        if (instance == null) return;
        JSObject o = new JSObject();
        o.put("action", action);
        instance.notifyListeners("walkieAction", o);
    }

    // ---------- Sesión (para que Android pueda hablar con el servidor con la app cerrada) ----------

    @PluginMethod
    public void setSession(PluginCall call) {
        prefs(getContext()).edit()
            .putString("token", call.getString("token", ""))
            .putString("server", call.getString("server", ""))
            .apply();
        call.resolve();
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        prefs(getContext()).edit().clear().apply();
        getContext().stopService(new Intent(getContext(), WalkieService.class));
        call.resolve();
    }

    @PluginMethod
    public void getState(PluginCall call) {
        JSObject o = new JSObject();
        o.put("visible", MainActivity.visible);
        call.resolve(o);
    }

    @PluginMethod
    public void consumeLaunchAction(PluginCall call) {
        call.resolve(new JSObject());
    }

    // ---------- Notificaciones push (Firebase) ----------

    @PluginMethod
    public void getPushToken(PluginCall call) {
        try {
            FirebaseMessaging.getInstance().getToken().addOnCompleteListener(task -> {
                if (task.isSuccessful() && task.getResult() != null) {
                    JSObject o = new JSObject();
                    o.put("token", task.getResult());
                    call.resolve(o);
                } else {
                    call.reject("No se pudo obtener el token de notificaciones");
                }
            });
        } catch (Throwable e) {
            call.reject("Esta APK no tiene Firebase configurado");
        }
    }

    // ---------- Walkie en segundo plano ----------

    @PluginMethod
    public void walkieStart(PluginCall call) {
        Intent i = new Intent(getContext(), WalkieService.class);
        i.putExtra("title", call.getString("title", "Walkie"));
        i.putExtra("status", call.getString("status", ""));
        try {
            ContextCompat.startForegroundService(getContext(), i);
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo iniciar el walkie en segundo plano: " + e.getMessage());
        }
    }

    @PluginMethod
    public void walkieUpdate(PluginCall call) {
        WalkieService s = WalkieService.instance;
        if (s != null) {
            s.update(
                call.getString("title", "Walkie"),
                call.getString("status", ""),
                Boolean.TRUE.equals(call.getBoolean("talking", false)),
                Boolean.TRUE.equals(call.getBoolean("canTalk", true))
            );
        }
        call.resolve();
    }

    @PluginMethod
    public void walkieStop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), WalkieService.class));
        call.resolve();
    }

    // ---------- Notificaciones que muestra la app misma (cuando no hay Firebase) ----------

    @PluginMethod
    public void showMessageNotification(PluginCall call) {
        Notifications.showMessage(getContext(), String.valueOf(call.getInt("chatId", 0)), call.getString("title", ""), call.getString("body", ""));
        call.resolve();
    }

    @PluginMethod
    public void showIncomingCall(PluginCall call) {
        Notifications.showIncomingCall(
            getContext(),
            call.getString("callId", ""),
            String.valueOf(call.getInt("chatId", 0)),
            call.getString("fromName", ""),
            Boolean.TRUE.equals(call.getBoolean("video", false))
        );
        call.resolve();
    }

    @PluginMethod
    public void cancelCallNotification(PluginCall call) {
        Notifications.cancelCall(getContext(), call.getString("callId", null));
        // Al contestar se sigue mostrando sobre la pantalla de bloqueo; al terminar ya no
        boolean keepOnTop = Boolean.TRUE.equals(call.getBoolean("keepOnTop", false));
        if (!keepOnTop && getActivity() instanceof MainActivity) {
            MainActivity a = (MainActivity) getActivity();
            a.runOnUiThread(() -> a.setCallMode(false));
        }
        call.resolve();
    }

    // ---------- Permisos (pantalla de Ajustes) ----------

    @PluginMethod
    public void getPermissions(PluginCall call) {
        Context c = getContext();
        JSObject o = new JSObject();
        o.put("notifications", NotificationManagerCompat.from(c).areNotificationsEnabled());
        boolean fullScreen = true;
        if (Build.VERSION.SDK_INT >= 34) fullScreen = c.getSystemService(NotificationManager.class).canUseFullScreenIntent();
        o.put("fullScreen", fullScreen);
        PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
        o.put("battery", Build.VERSION.SDK_INT < 23 || pm.isIgnoringBatteryOptimizations(c.getPackageName()));
        if (getActivity() != null) {
            o.put("version", Updater.currentVersionName(getActivity()));
            o.put("updates", !Updater.updateUrl(getActivity()).isEmpty());
        }
        call.resolve(o);
    }

    @PluginMethod
    public void requestNotifications(PluginCall call) {
        Context c = getContext();
        SharedPreferences p = prefs(c);
        boolean granted = Build.VERSION.SDK_INT < 33
            || ActivityCompat.checkSelfPermission(c, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
        if (!granted && !p.getBoolean("askedNotif", false) && getActivity() != null) {
            // Primera vez: Android muestra su ventanita de "Permitir"
            p.edit().putBoolean("askedNotif", true).apply();
            ActivityCompat.requestPermissions(getActivity(), new String[] { Manifest.permission.POST_NOTIFICATIONS }, 1001);
        } else {
            // Ya se negó antes: abrir los ajustes de notificaciones de la app
            Intent i = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, c.getPackageName());
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
        }
        call.resolve();
    }

    @PluginMethod
    public void openFullScreenSettings(PluginCall call) {
        Context c = getContext();
        Intent i = Build.VERSION.SDK_INT >= 34
            ? new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:" + c.getPackageName()))
            : new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, c.getPackageName());
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        c.startActivity(i);
        call.resolve();
    }

    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        Context c = getContext();
        try {
            Intent i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + c.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
        } catch (Exception e) {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + c.getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            c.startActivity(i);
        }
        call.resolve();
    }

    // ---------- Compartir un contacto del teléfono ----------
    // Abre la lista de contactos de Android; no hace falta permiso porque la persona elige uno.

    @PluginMethod
    public void pickContact(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI);
        startActivityForResult(call, i, "contactPicked");
    }

    @ActivityCallback
    private void contactPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("cancelado");
            return;
        }
        String[] cols = { ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME, ContactsContract.CommonDataKinds.Phone.NUMBER };
        try (Cursor c = getContext().getContentResolver().query(result.getData().getData(), cols, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                JSObject o = new JSObject();
                o.put("name", c.getString(0));
                JSArray phones = new JSArray();
                phones.put(c.getString(1));
                o.put("phones", phones);
                call.resolve(o);
                return;
            }
        } catch (Exception e) {
            call.reject("No se pudo leer el contacto");
            return;
        }
        call.reject("No se pudo leer el contacto");
    }

    // ---------- Actualizaciones de la APK ----------

    @PluginMethod
    public void checkUpdate(PluginCall call) {
        if (getActivity() != null) Updater.check(getActivity(), true);
        call.resolve();
    }

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    // ---------- Compartir un mensaje con otras apps (WhatsApp, Gmail…) ----------
    // Con archivo: se descarga a la caché de la app y se comparte desde ahí. Sin archivo: solo el texto.
    @PluginMethod
    public void share(PluginCall call) {
        String text = call.getString("text", "");
        String url = call.getString("url", "");
        String mime = call.getString("mime", "");
        String name = call.getString("fileName", "");
        Activity a = getActivity();
        if (url == null || url.isEmpty()) {
            Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
            a.runOnUiThread(() -> a.startActivity(Intent.createChooser(i, "Compartir")));
            call.resolve();
            return;
        }
        String server = getBridge().getConfig().getServerUrl();
        if (server == null || !url.startsWith(server.replaceAll("/+$", "") + "/uploads/")) { call.reject("Archivo no permitido"); return; }
        new Thread(() -> {
            try {
                File dir = new File(a.getCacheDir(), "compartir");
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) f.delete();
                dir.mkdirs();
                String safe = (name == null || name.isEmpty() ? url.substring(url.lastIndexOf('/') + 1) : name).replaceAll("[^\\w.\\- ]", "_");
                File out = new File(dir, safe.isEmpty() ? "archivo" : safe);
                HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
                con.setConnectTimeout(15_000);
                con.setReadTimeout(30_000);
                String type = (mime == null || mime.isEmpty()) ? con.getContentType() : mime;
                try (InputStream in = con.getInputStream(); FileOutputStream fo = new FileOutputStream(out)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) > 0) fo.write(buf, 0, n);
                } finally { con.disconnect(); }
                Uri uri = FileProvider.getUriForFile(a, a.getPackageName() + ".fileprovider", out);
                Intent i = new Intent(Intent.ACTION_SEND)
                    .setType(type == null ? "*/*" : type)
                    .putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                if (text != null && !text.isEmpty()) i.putExtra(Intent.EXTRA_TEXT, text);
                a.runOnUiThread(() -> a.startActivity(Intent.createChooser(i, "Compartir")));
                call.resolve();
            } catch (Exception e) {
                call.reject("No se pudo compartir");
            }
        }).start();
    }
}
