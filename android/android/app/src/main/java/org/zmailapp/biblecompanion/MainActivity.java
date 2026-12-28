package org.zmailapp.biblecompanion;

import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    private static final String PREFERENCES_NAME = "CapacitorStorage";
    private static final String INSTANCE_URL_KEY = "instanceUrl";
    public static final String INSTANCE_URL_EXTRA = LoginActivity.INSTANCE_URL_EXTRA;
    public static final String START_URL_EXTRA = "start_url";

    private boolean initialized;
    private String activeInstanceUrl;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        initialized = true;
        hideSystemBars();
        handleIntent(getIntent());
    }

    @Override
    protected void load() {
        activeInstanceUrl = LoginActivity.normalizeInstanceUrl(
                getIntent().getStringExtra(START_URL_EXTRA));
        super.load();
        if (getBridge() == null) {
            return;
        }
        WebView webView = getBridge().getWebView();
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        installInstanceWebViewClient();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // BridgeActivity calls this while creating the bridge; the real intent is
        // handled after onCreate has finished initializing the activity.
        if (initialized) {
            handleIntent(intent);
        }
    }

    private void handleIntent(Intent intent) {
        if (intent == null) {
            return;
        }

        String instanceUrl = LoginActivity.normalizeInstanceUrl(
                intent.getStringExtra(INSTANCE_URL_EXTRA));
        if (instanceUrl != null) {
            saveInstance(instanceUrl);
            Intent loginIntent = new Intent(this, LoginActivity.class);
            loginIntent.putExtra(LoginActivity.INSTANCE_URL_EXTRA, instanceUrl);
            startActivity(loginIntent);
            finish();
            return;
        }

        String startUrl = LoginActivity.normalizeInstanceUrl(
                intent.getStringExtra(START_URL_EXTRA));
        if (startUrl != null) {
            activeInstanceUrl = startUrl;
            saveInstance(startUrl);
            loadStartUrl(startUrl);
        }
    }

    private void loadStartUrl(String startUrl) {
        Bridge bridge = getBridge();
        if (bridge == null || bridge.getWebView() == null) {
            return;
        }
        WebView webView = bridge.getWebView();
        // BridgeActivity creates the bridge synchronously in load(). Posting the
        // navigation keeps it ordered after Capacitor's initial WebView setup.
        webView.post(() -> {
            if (!isFinishing() && !isDestroyed()) {
                webView.loadUrl(startUrl);
            }
        });
    }

    private void installInstanceWebViewClient() {
        Bridge bridge = getBridge();
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (isInstanceUrl(request.getUrl())) {
                    return false;
                }
                return super.shouldOverrideUrlLoading(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (isInstanceUrl(Uri.parse(url))) {
                    return false;
                }
                return super.shouldOverrideUrlLoading(view, url);
            }
        });
    }

    private boolean isInstanceUrl(Uri url) {
        if (url == null || !"https".equalsIgnoreCase(url.getScheme()) || url.getHost() == null) {
            return false;
        }
        String instanceUrl = activeInstanceUrl;
        if (instanceUrl == null) {
            instanceUrl = getSharedPreferences(PREFERENCES_NAME, MODE_PRIVATE)
                    .getString(INSTANCE_URL_KEY, null);
        }
        if (instanceUrl == null) {
            return false;
        }
        Uri instance = Uri.parse(instanceUrl);
        if (instance.getHost() == null) {
            return false;
        }
        int urlPort = url.getPort() == -1 ? 443 : url.getPort();
        int instancePort = instance.getPort() == -1 ? 443 : instance.getPort();
        return url.getHost().equalsIgnoreCase(instance.getHost()) && urlPort == instancePort;
    }

    private void saveInstance(String instanceUrl) {
        // @capacitor/preferences uses this group and plain keys.
        getSharedPreferences(PREFERENCES_NAME, MODE_PRIVATE)
                .edit()
                .putString(INSTANCE_URL_KEY, instanceUrl)
                .apply();
    }

    @Override
    public void onBackPressed() {
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            if (webView.canGoBack()) {
                webView.goBack();
                return;
            }
        }
        super.onBackPressed();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            hideSystemBars();
        }
    }

    private void hideSystemBars() {
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.systemBars());
                controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                            | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
        }
    }
}
