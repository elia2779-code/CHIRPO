package com.chatapp.walkie;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.Toast;
import androidx.core.content.FileProvider;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/**
 * Actualización automática de la APK: revisa en GitHub Releases si hay una versión nueva,
 * la descarga y abre el instalador de Android (Android siempre pide confirmar con "Instalar").
 */
class Updater {

    private static long lastCheck = 0;
    private static boolean busy = false;
    private static JSONObject pendingInstall = null;

    static String updateUrl(Activity a) {
        int id = a.getResources().getIdentifier("chirpo_update_url", "string", a.getPackageName());
        return id == 0 ? "" : a.getString(id);
    }

    static long currentVersion(Activity a) {
        try {
            PackageInfo p = a.getPackageManager().getPackageInfo(a.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    static String currentVersionName(Activity a) {
        try {
            return a.getPackageManager().getPackageInfo(a.getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }

    /** Revisión automática al abrir la app (máximo cada 6 horas). */
    static void autoCheck(Activity a) {
        if (pendingInstall != null && canInstall(a)) {
            JSONObject info = pendingInstall;
            pendingInstall = null;
            download(a, info);
            return;
        }
        if (System.currentTimeMillis() - lastCheck < 6 * 60 * 60 * 1000L) return;
        check(a, false);
    }

    static void check(Activity a, boolean manual) {
        String url = updateUrl(a);
        if (url.isEmpty()) {
            if (manual) toast(a, "Esta APK no tiene actualizaciones automáticas configuradas");
            return;
        }
        if (busy) return;
        busy = true;
        lastCheck = System.currentTimeMillis();
        new Thread(() -> {
            try {
                JSONObject info = new JSONObject(get(url + "?t=" + System.currentTimeMillis()));
                long latest = info.optLong("versionCode", 0);
                if (latest > currentVersion(a)) {
                    a.runOnUiThread(() -> ask(a, info));
                } else if (manual) {
                    toast(a, "Ya tienes la versión más reciente (" + currentVersionName(a) + ")");
                }
            } catch (Exception e) {
                if (manual) toast(a, "No se pudo revisar si hay actualizaciones");
            } finally {
                busy = false;
            }
        }).start();
    }

    private static void ask(Activity a, JSONObject info) {
        if (a.isFinishing()) return;
        String notes = info.optString("notes", "");
        new AlertDialog.Builder(a)
            .setTitle("Nueva versión de CHIRPO")
            .setMessage("Hay una versión nueva (" + info.optString("versionName", "") + ")."
                + (notes.isEmpty() ? "" : "\n\n" + notes)
                + "\n\n¿Quieres actualizar ahora? No pierdes tus chats.")
            .setPositiveButton("Actualizar", (d, w) -> {
                if (canInstall(a)) download(a, info);
                else askInstallPermission(a, info);
            })
            .setNegativeButton("Después", null)
            .show();
    }

    private static boolean canInstall(Activity a) {
        return Build.VERSION.SDK_INT < 26 || a.getPackageManager().canRequestPackageInstalls();
    }

    private static void askInstallPermission(Activity a, JSONObject info) {
        pendingInstall = info;
        new AlertDialog.Builder(a)
            .setTitle("Permitir actualizaciones")
            .setMessage("Para actualizarse sola, CHIRPO necesita permiso para instalar apps. "
                + "En la siguiente pantalla activa \"Permitir de esta fuente\" y regresa a CHIRPO.")
            .setPositiveButton("Ir a ajustes", (d, w) -> {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.getPackageName()));
                a.startActivity(i);
            })
            .setNegativeButton("Cancelar", (d, w) -> pendingInstall = null)
            .show();
    }

    private static void download(Activity a, JSONObject info) {
        String apkUrl = info.optString("apkUrl", "");
        if (apkUrl.isEmpty()) return;
        AlertDialog progress = new AlertDialog.Builder(a)
            .setTitle("Actualizando CHIRPO")
            .setMessage("Descargando… 0%")
            .setCancelable(false)
            .show();
        new Thread(() -> {
            try {
                File dir = new File(a.getCacheDir(), "updates");
                dir.mkdirs();
                File apk = new File(dir, "chirpo-update.apk");
                HttpURLConnection con = (HttpURLConnection) new URL(apkUrl).openConnection();
                con.setInstanceFollowRedirects(true);
                con.setConnectTimeout(15_000);
                con.setReadTimeout(30_000);
                long total = con.getContentLengthLong();
                try (InputStream in = con.getInputStream(); OutputStream out = new FileOutputStream(apk)) {
                    byte[] buf = new byte[64 * 1024];
                    long done = 0;
                    int lastPct = -1;
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        done += n;
                        int pct = total > 0 ? (int) (done * 100 / total) : -1;
                        if (pct != lastPct) {
                            lastPct = pct;
                            final String msg = pct >= 0 ? "Descargando… " + pct + "%" : "Descargando…";
                            a.runOnUiThread(() -> progress.setMessage(msg));
                        }
                    }
                }
                con.disconnect();
                a.runOnUiThread(() -> {
                    progress.dismiss();
                    install(a, apk);
                });
            } catch (Exception e) {
                a.runOnUiThread(() -> {
                    progress.dismiss();
                    toast(a, "No se pudo descargar la actualización. Intenta más tarde.");
                });
            }
        }).start();
    }

    private static void install(Activity a, File apk) {
        Uri uri = FileProvider.getUriForFile(a, a.getPackageName() + ".fileprovider", apk);
        Intent i = new Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        a.startActivity(i);
    }

    private static String get(String url) throws Exception {
        HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
        con.setInstanceFollowRedirects(true);
        con.setConnectTimeout(10_000);
        con.setReadTimeout(10_000);
        try (InputStream in = con.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        } finally {
            con.disconnect();
        }
    }

    private static void toast(Activity a, String msg) {
        a.runOnUiThread(() -> Toast.makeText(a, msg, Toast.LENGTH_LONG).show());
    }
}
