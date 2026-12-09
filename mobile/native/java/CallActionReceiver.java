package com.chatapp.walkie;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import org.json.JSONObject;

/** Botón "Rechazar" de la llamada entrante (funciona con la app cerrada). */
public class CallActionReceiver extends BroadcastReceiver {

    static final String ACTION_REJECT = "com.chatapp.walkie.REJECT_CALL";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!ACTION_REJECT.equals(intent.getAction())) return;
        String callId = intent.getStringExtra(Notifications.EXTRA_CALL);
        Notifications.cancelCall(context, callId);
        final PendingResult pending = goAsync();
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("callId", callId);
                Api.post(context, "/api/calls/reject", body);
            } catch (Exception ignored) {
            } finally {
                pending.finish();
            }
        }).start();
    }
}
