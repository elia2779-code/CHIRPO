package com.chatapp.walkie;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

/**
 * Mantiene viva la app mientras el walkie está encendido: así se sigue escuchando
 * con la app minimizada o el celular bloqueado. Muestra una notificación fija con
 * los botones "Hablar" y "Apagar".
 */
public class WalkieService extends Service {

    static final int NOTIF_ID = 7001;
    static final String ACTION_TALK = "com.chatapp.walkie.TALK";
    static final String ACTION_OFF = "com.chatapp.walkie.OFF";

    static volatile WalkieService instance;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private String title = "Walkie";
    private String status = "";
    private boolean talking = false;
    private boolean canTalk = true;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_TALK.equals(action)) {
            ChirpoPlugin.emitWalkieAction("talk");
            return START_NOT_STICKY;
        }
        if (ACTION_OFF.equals(action)) {
            ChirpoPlugin.emitWalkieAction("off");
            stopSelf();
            return START_NOT_STICKY;
        }
        if (intent != null) {
            title = orDefault(intent.getStringExtra("title"), "Walkie");
            status = orDefault(intent.getStringExtra("status"), "");
        }
        instance = this;
        Notifications.createChannels(this);
        Notification n = build();
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            } else {
                startForeground(NOTIF_ID, n);
            }
        } catch (Exception e) {
            // Sin permiso de micrófono todavía: al menos seguir escuchando
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(NOTIF_ID, n);
        }
        acquireLocks();
        return START_NOT_STICKY;
    }

    void update(String title, String status, boolean talking, boolean canTalk) {
        this.title = title;
        this.status = status;
        this.talking = talking;
        this.canTalk = canTalk;
        try {
            NotificationManagerCompat.from(this).notify(NOTIF_ID, build());
        } catch (SecurityException ignored) {}
    }

    private Notification build() {
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent openPi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        NotificationCompat.Builder b = new NotificationCompat.Builder(this, Notifications.CH_WALKIE)
            .setSmallIcon(R.drawable.ic_stat_chirpo)
            .setColor(0xFFF97316)
            .setContentTitle(title)
            .setContentText(status)
            .setContentIntent(openPi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC);

        if (talking || canTalk) {
            b.addAction(0, talking ? "Dejar de hablar" : "Hablar", servicePi(ACTION_TALK, 1));
        }
        b.addAction(0, "Apagar", servicePi(ACTION_OFF, 2));
        return b.build();
    }

    private PendingIntent servicePi(String action, int code) {
        Intent i = new Intent(this, WalkieService.class).setAction(action);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void acquireLocks() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "chirpo:walkie");
                wakeLock.acquire(12 * 60 * 60 * 1000L);
            }
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "chirpo:walkie");
                wifiLock.acquire();
            }
        } catch (Exception ignored) {}
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // Si cierras la app deslizándola, la página se cierra y el walkie se apaga
        stopSelf();
    }

    @Override
    public void onDestroy() {
        instance = null;
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
        try { if (wifiLock != null && wifiLock.isHeld()) wifiLock.release(); } catch (Exception ignored) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private static String orDefault(String s, String d) {
        return s == null ? d : s;
    }
}
