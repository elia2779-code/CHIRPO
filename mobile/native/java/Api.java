package com.chatapp.walkie;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/** Llamadas sencillas al servidor desde Android (sin la página abierta). */
class Api {

    static int post(Context c, String path, JSONObject body) throws Exception {
        SharedPreferences p = ChirpoPlugin.prefs(c);
        String server = p.getString("server", "");
        String token = p.getString("token", "");
        if (server.isEmpty() || token.isEmpty()) return 0;

        HttpURLConnection con = (HttpURLConnection) new URL(server + path).openConnection();
        con.setRequestMethod("POST");
        con.setConnectTimeout(10_000);
        con.setReadTimeout(10_000);
        con.setDoOutput(true);
        con.setRequestProperty("Content-Type", "application/json");
        con.setRequestProperty("Authorization", "Bearer " + token);
        try (OutputStream os = con.getOutputStream()) {
            os.write(body.toString().getBytes(StandardCharsets.UTF_8));
        }
        int code = con.getResponseCode();
        con.disconnect();
        return code;
    }
}
