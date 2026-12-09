package com.chatapp.walkie;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.Person;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Canales y notificaciones: mensajes, llamada entrante y walkie. */
public class Notifications {

    static final String CH_MESSAGES = "messages";
    static final String CH_CALLS = "calls_v1";
    static final String CH_WALKIE = "walkie";
    static final String CH_WALKIE_ALERTS = "walkie_alerts";

    static final String EXTRA_ACTION = "chirpoAction";
    static final String EXTRA_CHAT = "chatId";
    static final String EXTRA_CALL = "callId";

    static final int CALL_NOTIF_ID = 4242;
    private static String currentCallId = null;
    private static final Map<String, List<String>> recent = new HashMap<>();

    static void createChannels(Context c) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);

        NotificationChannel messages = new NotificationChannel(CH_MESSAGES, "Mensajes", NotificationManager.IMPORTANCE_HIGH);
        messages.setDescription("Mensajes nuevos");
        messages.enableVibration(true);
        nm.createNotificationChannel(messages);

        NotificationChannel calls = new NotificationChannel(CH_CALLS, "Llamadas", NotificationManager.IMPORTANCE_HIGH);
        calls.setDescription("Llamadas entrantes");
        calls.enableVibration(true);
        calls.setVibrationPattern(new long[] { 0, 800, 600, 800, 600 });
        Uri ring = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        calls.setSound(ring, new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build());
        calls.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        nm.createNotificationChannel(calls);

        NotificationChannel walkieAlerts = new NotificationChannel(CH_WALKIE_ALERTS, "Avisos del walkie", NotificationManager.IMPORTANCE_HIGH);
        walkieAlerts.setDescription("Cuando alguien enciende el walkie contigo");
        nm.createNotificationChannel(walkieAlerts);

        NotificationChannel walkie = new NotificationChannel(CH_WALKIE, "Walkie-talkie", NotificationManager.IMPORTANCE_LOW);
        walkie.setDescription("Walkie encendido en segundo plano");
        walkie.setShowBadge(false);
        nm.createNotificationChannel(walkie);
    }

    static Intent appIntent(Context c, String action, String chatId, String callId) {
        Intent i = new Intent(c, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        i.putExtra(EXTRA_ACTION, action);
        if (chatId != null) i.putExtra(EXTRA_CHAT, chatId);
        if (callId != null) i.putExtra(EXTRA_CALL, callId);
        return i;
    }

    private static int flags() {
        return PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
    }

    // ---------- Mensajes ----------

    static synchronized void showMessage(Context c, String chatId, String title, String body) {
        createChannels(c);
        if (chatId == null) chatId = "0";
        List<String> lines = recent.get(chatId);
        if (lines == null) { lines = new ArrayList<>(); recent.put(chatId, lines); }
        lines.add(body == null ? "" : body);
        while (lines.size() > 6) lines.remove(0);

        int id = 5000 + Math.abs(chatId.hashCode() % 100000);
        PendingIntent open = PendingIntent.getActivity(c, id, appIntent(c, "openChat", chatId, null), flags());

        NotificationCompat.InboxStyle style = new NotificationCompat.InboxStyle();
        for (String l : lines) style.addLine(l);
        if (lines.size() > 1) style.setSummaryText(lines.size() + " mensajes nuevos");

        Notification n = new NotificationCompat.Builder(c, CH_MESSAGES)
            .setSmallIcon(R.drawable.ic_stat_chirpo)
            .setColor(0xFFF97316)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(style)
            .setNumber(lines.size())
            .setContentIntent(open)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setGroup("chirpo_messages")
            .build();
        try { NotificationManagerCompat.from(c).notify(id, n); } catch (SecurityException ignored) {}
    }

    // ---------- Alguien encendió el walkie ----------

    static void showWalkieAlert(Context c, String chatId, String title, String body) {
        createChannels(c);
        if (chatId == null) chatId = "0";
        int id = 6000 + Math.abs(chatId.hashCode() % 100000);
        PendingIntent open = PendingIntent.getActivity(c, id, appIntent(c, "openChat", chatId, null), flags());
        Notification n = new NotificationCompat.Builder(c, CH_WALKIE_ALERTS)
            .setSmallIcon(R.drawable.ic_stat_chirpo)
            .setColor(0xFFF97316)
            .setContentTitle(title)
            .setContentText(body)
            .setContentIntent(open)
            .setAutoCancel(true)
            .setTimeoutAfter(10 * 60 * 1000)
            .setCategory(NotificationCompat.CATEGORY_SOCIAL)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setGroup("chirpo_messages")
            .build();
        try { NotificationManagerCompat.from(c).notify(id, n); } catch (SecurityException ignored) {}
    }

    /** Al abrir la app se quitan los avisos de mensajes (ya los vas a ver en pantalla). */
    static synchronized void clearMessages(Context c) {
        recent.clear();
        if (Build.VERSION.SDK_INT < 23) return;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        for (android.service.notification.StatusBarNotification sbn : nm.getActiveNotifications()) {
            if ("chirpo_messages".equals(sbn.getNotification().getGroup())) nm.cancel(sbn.getId());
        }
    }

    // ---------- Llamada entrante ----------

    static synchronized void showIncomingCall(Context c, String callId, String chatId, String fromName, boolean video) {
        createChannels(c);
        currentCallId = callId;
        String who = (fromName == null || fromName.isEmpty()) ? "Alguien" : fromName;

        PendingIntent fullScreen = PendingIntent.getActivity(c, 1, appIntent(c, "showCall", chatId, callId), flags());
        PendingIntent answer = PendingIntent.getActivity(c, 2, appIntent(c, "answerCall", chatId, callId), flags());
        Intent rejectI = new Intent(c, CallActionReceiver.class).setAction(CallActionReceiver.ACTION_REJECT).putExtra(EXTRA_CALL, callId);
        PendingIntent reject = PendingIntent.getBroadcast(c, 3, rejectI, flags());

        Person caller = new Person.Builder().setName(who).setImportant(true).build();
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, CH_CALLS)
            .setSmallIcon(R.drawable.ic_stat_chirpo)
            .setColor(0xFFF97316)
            .setContentTitle(who)
            .setContentText(video ? "Videollamada entrante" : "Llamada de voz entrante")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setTimeoutAfter(45_000)
            .setFullScreenIntent(fullScreen, true)
            .setContentIntent(fullScreen)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, reject, answer).setIsVideo(video));
        Notification n = b.build();
        n.flags |= Notification.FLAG_INSISTENT; // el timbre se repite hasta contestar
        try { NotificationManagerCompat.from(c).notify(CALL_NOTIF_ID, n); } catch (SecurityException ignored) {}
    }

    static synchronized void cancelCall(Context c, String callId) {
        if (callId == null || currentCallId == null || callId.equals(currentCallId)) {
            NotificationManagerCompat.from(c).cancel(CALL_NOTIF_ID);
            currentCallId = null;
        }
    }
}
