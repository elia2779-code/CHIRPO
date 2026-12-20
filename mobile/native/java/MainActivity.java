package com.chatapp.walkie;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** true mientras la app está en pantalla (para no duplicar avisos que la app ya muestra). */
    public static volatile boolean visible = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ChirpoPlugin.class);
        super.onCreate(savedInstanceState);

        // Barra de estado naranja oscuro con íconos blancos; la app ya no se dibuja debajo de ella
        getWindow().getDecorView().setBackgroundColor(Color.parseColor("#C2410C"));
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(false);
        bars.setAppearanceLightNavigationBars(false);

        fitKeyboard();

        // Que Android no "duerma" la página cuando la app está en segundo plano (walkie, llamadas)
        try {
            WebView wv = getBridge().getWebView();
            if (Build.VERSION.SDK_INT >= 26 && wv != null) {
                wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            }
        } catch (Exception ignored) {}

        Notifications.createChannels(this);
        if (Build.VERSION.SDK_INT >= 33
                && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[] { Manifest.permission.POST_NOTIFICATIONS }, 1001);
        }
        // Botón atrás: primero cierra lo que esté abierto en la app (foto, ventana, ajustes, chat).
        // En la lista de chats, manda la app al fondo sin cerrarla (así siguen el walkie y los avisos).
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView wv = getBridge() != null ? getBridge().getWebView() : null;
                if (wv == null) { moveTaskToBack(true); return; }
                wv.evaluateJavascript("(window.chirpoBack && window.chirpoBack()) ? 'y' : 'n'", result -> {
                    if (!"\"y\"".equals(result)) moveTaskToBack(true);
                });
            }
        });

        handleIntent(getIntent());
    }

    /**
     * Deja la página por encima del teclado. Capacitor solo descuenta las barras del sistema,
     * y desde Android 15 el teclado tapaba el cuadro de texto.
     */
    private void fitKeyboard() {
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        WebView wv = getBridge() != null ? getBridge().getWebView() : null;
        if (wv == null) return;
        ViewCompat.setOnApplyWindowInsetsListener(wv, (v, windowInsets) -> {
            Insets bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
            ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) v.getLayoutParams();
            lp.setMargins(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            v.setLayoutParams(lp);
            return WindowInsetsCompat.CONSUMED;
        });
        ViewCompat.requestApplyInsets(wv);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent);
    }

    /** La app se abrió desde una notificación: avisa a la página qué hacer. */
    private void handleIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getStringExtra(Notifications.EXTRA_ACTION);
        if (action == null) return;
        String chatId = intent.getStringExtra(Notifications.EXTRA_CHAT);
        String callId = intent.getStringExtra(Notifications.EXTRA_CALL);
        intent.removeExtra(Notifications.EXTRA_ACTION);

        if ("answerCall".equals(action) || "showCall".equals(action)) {
            // Mostrar la llamada aunque el celular esté bloqueado
            setCallMode(true);
            if ("answerCall".equals(action)) Notifications.cancelCall(this, callId);
        }
        ChirpoPlugin.deliverLaunch(action, chatId, callId);
    }

    public void setCallMode(boolean on) {
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(on);
            setTurnScreenOn(on);
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        visible = true;
        ChirpoPlugin.emitAppState(true);
        Notifications.clearMessages(this);
        Updater.autoCheck(this);
    }

    @Override
    public void onPause() {
        super.onPause();
        visible = false;
        ChirpoPlugin.emitAppState(false);
    }
}
