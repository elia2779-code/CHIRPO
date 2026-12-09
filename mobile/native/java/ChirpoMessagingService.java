package com.chatapp.walkie;

import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;
import java.util.Map;
import org.json.JSONObject;

/** Recibe los avisos de Firebase (llegan aunque la app esté cerrada). */
public class ChirpoMessagingService extends FirebaseMessagingService {

    @Override
    public void onMessageReceived(RemoteMessage message) {
        Map<String, String> d = message.getData();
        String type = d.get("type");
        if (type == null) return;
        switch (type) {
            case "message":
                // Si la app está en pantalla, ella misma muestra el mensaje
                if (!MainActivity.visible) Notifications.showMessage(this, d.get("chatId"), d.get("title"), d.get("body"));
                break;
            case "call":
                if (!MainActivity.visible) {
                    Notifications.showIncomingCall(this, d.get("callId"), d.get("chatId"), d.get("fromName"), "1".equals(d.get("video")));
                }
                break;
            case "walkie":
                if (!MainActivity.visible) Notifications.showWalkieAlert(this, d.get("chatId"), d.get("title"), d.get("body"));
                break;
            case "call_end":
                Notifications.cancelCall(this, d.get("callId"));
                break;
        }
    }

    @Override
    public void onNewToken(String token) {
        // El teléfono cambió de token: avisa al servidor si hay sesión iniciada
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("token", token);
                body.put("platform", "android");
                Api.post(this, "/api/push/token", body);
            } catch (Exception ignored) {}
        }).start();
    }
}
