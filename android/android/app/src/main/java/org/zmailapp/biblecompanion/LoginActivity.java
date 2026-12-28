package org.zmailapp.biblecompanion;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.webkit.CookieManager;
import android.widget.AdapterView;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.Spinner;
import android.widget.TextView;

import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Native sign-in screen which establishes the session cookie used by the WebView. */
public class LoginActivity extends AppCompatActivity {
    public static final String INSTANCE_URL_EXTRA = "instance_url";

    private static final String PREFERENCES_NAME = "CapacitorStorage";
    private static final String INSTANCE_URL_KEY = "instanceUrl";
    private static final String PRODUCTION_URL = "https://bible.zmailapp.org";
    private static final String TEST_URL = "https://testbible.zmailapp.org";
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 15000;
    // The server issues MFA challenges with a five-minute lifetime.
    private static final long MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000L;

    private final ExecutorService networkExecutor = Executors.newSingleThreadExecutor();

    private Spinner instanceSpinner;
    private EditText customUrlInput;
    private EditText usernameInput;
    private EditText passwordInput;
    private Button loginButton;
    private LinearLayout loginForm;
    private View mfaSection;
    private EditText mfaCodeInput;
    private Button mfaButton;
    private Button passwordAgainButton;
    private TextView statusView;
    private ProgressBar progressBar;
    private CookieManager cookieManager;

    private boolean busy;
    private String mfaChallenge;
    private long mfaChallengeCreatedAt;
    private String loginInstanceUrl;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_login);

        cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);

        instanceSpinner = findViewById(R.id.instance_spinner);
        customUrlInput = findViewById(R.id.custom_url);
        usernameInput = findViewById(R.id.username);
        passwordInput = findViewById(R.id.password);
        loginButton = findViewById(R.id.login_button);
        loginForm = findViewById(R.id.login_form);
        mfaSection = findViewById(R.id.mfa_section);
        mfaCodeInput = findViewById(R.id.mfa_code);
        mfaButton = findViewById(R.id.mfa_button);
        passwordAgainButton = findViewById(R.id.password_again_button);
        statusView = findViewById(R.id.status);
        progressBar = findViewById(R.id.progress);

        instanceSpinner.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
            @Override
            public void onItemSelected(AdapterView<?> parent, View view, int position, long id) {
                updateCustomUrlVisibility();
            }

            @Override
            public void onNothingSelected(AdapterView<?> parent) {
                updateCustomUrlVisibility();
            }
        });
        loginButton.setOnClickListener(view -> submitPassword());
        mfaButton.setOnClickListener(view -> submitMfa());
        passwordAgainButton.setOnClickListener(view ->
                resetToPassword(getString(R.string.enter_password_again)));

        String requestedInstance = getIntent().getStringExtra(INSTANCE_URL_EXTRA);
        String savedInstance = getSharedPreferences(PREFERENCES_NAME, MODE_PRIVATE)
                .getString(INSTANCE_URL_KEY, PRODUCTION_URL);
        if (requestedInstance != null) {
            String normalized = normalizeInstanceUrl(requestedInstance);
            if (normalized != null) {
                savedInstance = normalized;
            }
        }
        String initialInstance = normalizeInstanceUrl(savedInstance);
        if (initialInstance == null) {
            initialInstance = PRODUCTION_URL;
        }
        selectInstance(initialInstance);
        updateCustomUrlVisibility();
        checkExistingSession(initialInstance);
    }

    private void selectInstance(String value) {
        String instanceUrl = normalizeInstanceUrl(value);
        if (PRODUCTION_URL.equals(instanceUrl)) {
            instanceSpinner.setSelection(0);
        } else if (TEST_URL.equals(instanceUrl)) {
            instanceSpinner.setSelection(1);
        } else if (instanceUrl != null) {
            customUrlInput.setText(instanceUrl);
            instanceSpinner.setSelection(2);
        } else {
            instanceSpinner.setSelection(0);
        }
    }

    private void updateCustomUrlVisibility() {
        customUrlInput.setVisibility(instanceSpinner.getSelectedItemPosition() == 2
                ? View.VISIBLE : View.GONE);
    }

    private String getSelectedInstanceUrl() {
        int position = instanceSpinner.getSelectedItemPosition();
        if (position == 0) {
            return PRODUCTION_URL;
        }
        if (position == 1) {
            return TEST_URL;
        }
        return normalizeInstanceUrl(customUrlInput.getText().toString());
    }

    private void checkExistingSession(String instanceUrl) {
        if (instanceUrl == null) {
            showLoginForm();
            showError(getString(R.string.invalid_instance));
            return;
        }

        loginForm.setVisibility(View.GONE);
        mfaSection.setVisibility(View.GONE);
        setBusy(true);
        statusView.setText(R.string.checking_session);
        executeRequest(instanceUrl, "/api/auth/me", "GET", null, response -> {
            if (response.status == 200) {
                openMainActivity(instanceUrl);
                return;
            }
            showLoginForm();
            if (response.status == 401) {
                statusView.setText("");
            } else if (response.status == -1) {
                showError(getString(R.string.network_error));
            } else {
                showError(getString(R.string.session_check_failed, response.status));
            }
        });
    }

    private void submitPassword() {
        if (busy) {
            return;
        }
        String instanceUrl = getSelectedInstanceUrl();
        if (instanceUrl == null) {
            showError(getString(R.string.invalid_instance));
            return;
        }
        String username = usernameInput.getText().toString().trim();
        String password = passwordInput.getText().toString();
        if (username.isEmpty() || password.isEmpty()) {
            showError(getString(R.string.credentials_required));
            return;
        }

        loginInstanceUrl = instanceUrl;
        mfaChallenge = null;
        mfaChallengeCreatedAt = 0;
        mfaSection.setVisibility(View.GONE);
        JSONObject body = new JSONObject();
        try {
            body.put("username", username);
            body.put("password", password);
        } catch (JSONException e) {
            showError(getString(R.string.invalid_response));
            return;
        }
        setBusy(true);
        statusView.setText(R.string.signing_in);
        executeRequest(instanceUrl, "/api/auth/login", "POST", body.toString(),
                response -> handlePasswordResponse(instanceUrl, response));
    }

    private void handlePasswordResponse(String instanceUrl, ApiResponse response) {
        setBusy(false);
        if (response.status == 200) {
            try {
                JSONObject json = new JSONObject(response.body);
                if (json.optBoolean("mfa_required")) {
                    String challenge = json.optString("challenge", "");
                    if (challenge.isEmpty()) {
                        showError(getString(R.string.invalid_response));
                        return;
                    }
                    mfaChallenge = challenge;
                    mfaChallengeCreatedAt = System.currentTimeMillis();
                    mfaCodeInput.setText("");
                    mfaSection.setVisibility(View.VISIBLE);
                    instanceSpinner.setEnabled(false);
                    statusView.setText(R.string.enter_code);
                    mfaCodeInput.requestFocus();
                    return;
                }
                if (json.optBoolean("ok")) {
                    completeLogin(instanceUrl, response.sessionCookie);
                    return;
                }
            } catch (JSONException e) {
                showError(getString(R.string.invalid_response));
                return;
            }
            showError(getString(R.string.invalid_response));
            return;
        }
        handleErrorResponse(response, false);
    }

    private void submitMfa() {
        if (busy) {
            return;
        }
        if (mfaChallenge == null || loginInstanceUrl == null) {
            resetToPassword(getString(R.string.enter_password_again));
            return;
        }
        if (System.currentTimeMillis() - mfaChallengeCreatedAt >= MFA_CHALLENGE_TTL_MS) {
            resetToPassword(getString(R.string.challenge_expired));
            return;
        }
        String code = mfaCodeInput.getText().toString().trim();
        if (code.isEmpty()) {
            showError(getString(R.string.code_required));
            return;
        }

        JSONObject body = new JSONObject();
        try {
            body.put("challenge", mfaChallenge);
            body.put("code", code);
        } catch (JSONException e) {
            showError(getString(R.string.invalid_response));
            return;
        }
        setBusy(true);
        statusView.setText(R.string.verifying_code);
        executeRequest(loginInstanceUrl, "/api/auth/login/mfa", "POST", body.toString(),
                this::handleMfaResponse);
    }

    private void handleMfaResponse(ApiResponse response) {
        setBusy(false);
        if (response.status == 200) {
            try {
                JSONObject json = new JSONObject(response.body);
                if (json.optBoolean("ok")) {
                    completeLogin(loginInstanceUrl, response.sessionCookie);
                    return;
                }
            } catch (JSONException e) {
                showError(getString(R.string.invalid_response));
                return;
            }
            showError(getString(R.string.invalid_response));
            return;
        }
        if (response.status == 400) {
            String detail = responseDetail(response.body).toLowerCase();
            if (detail.contains("expir")) {
                resetToPassword(getString(R.string.challenge_expired));
            } else {
                showError(getString(R.string.invalid_code));
            }
            return;
        }
        handleErrorResponse(response, true);
    }

    private void handleErrorResponse(ApiResponse response, boolean mfaRequest) {
        if (response.status == -1) {
            showError(getString(R.string.network_error));
        } else if (response.status == 401) {
            if (mfaRequest) {
                resetToPassword(getString(R.string.enter_password_again));
            } else {
                showError(getString(R.string.invalid_credentials));
            }
        } else if (response.status == 429) {
            String retryAfter = response.retryAfter;
            if (retryAfter == null || retryAfter.trim().isEmpty()) {
                showError(getString(R.string.rate_limited_generic));
            } else {
                showError(getString(R.string.rate_limited, retryAfter.trim()));
            }
        } else {
            showError(getString(R.string.server_error, response.status));
        }
    }

    private void completeLogin(String instanceUrl, String sessionCookie) {
        if (sessionCookie == null || sessionCookie.trim().isEmpty()) {
            showError(getString(R.string.missing_session_cookie));
            return;
        }
        // android.webkit.CookieManager is the store shared with the WebView.
        cookieManager.setCookie(instanceUrl, sessionCookie);
        cookieManager.flush();
        openMainActivity(instanceUrl);
    }

    private void openMainActivity(String instanceUrl) {
        getSharedPreferences(PREFERENCES_NAME, MODE_PRIVATE)
                .edit()
                .putString(INSTANCE_URL_KEY, instanceUrl)
                .apply();
        passwordInput.setText("");
        mfaCodeInput.setText("");
        mfaChallenge = null;
        Intent intent = new Intent(this, MainActivity.class);
        intent.putExtra(MainActivity.START_URL_EXTRA, instanceUrl);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        startActivity(intent);
        finish();
    }

    private void resetToPassword(String message) {
        mfaChallenge = null;
        mfaChallengeCreatedAt = 0;
        loginInstanceUrl = null;
        mfaSection.setVisibility(View.GONE);
        mfaCodeInput.setText("");
        passwordInput.setText("");
        instanceSpinner.setEnabled(true);
        loginForm.setVisibility(View.VISIBLE);
        setBusy(false);
        statusView.setText(message);
        passwordInput.requestFocus();
    }

    private void showLoginForm() {
        loginForm.setVisibility(View.VISIBLE);
        setBusy(false);
    }

    private void setBusy(boolean value) {
        busy = value;
        progressBar.setVisibility(value ? View.VISIBLE : View.GONE);
        loginButton.setEnabled(!value);
        mfaButton.setEnabled(!value);
        passwordAgainButton.setEnabled(!value);
        instanceSpinner.setEnabled(!value && mfaChallenge == null);
        customUrlInput.setEnabled(!value);
        usernameInput.setEnabled(!value);
        passwordInput.setEnabled(!value);
        mfaCodeInput.setEnabled(!value);
    }

    private void showError(String message) {
        statusView.setText(message);
    }

    private void executeRequest(String instanceUrl, String path, String method, String jsonBody,
                                ResponseCallback callback) {
        networkExecutor.execute(() -> {
            ApiResponse response;
            try {
                response = performRequest(instanceUrl, path, method, jsonBody);
            } catch (IOException e) {
                response = ApiResponse.networkError();
            }
            ApiResponse result = response;
            runOnUiThread(() -> {
                if (!isFinishing() && !isDestroyed()) {
                    callback.onResponse(result);
                }
            });
        });
    }

    private ApiResponse performRequest(String instanceUrl, String path, String method,
                                       String jsonBody) throws IOException {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(instanceUrl + path);
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setRequestMethod(method);
            connection.setRequestProperty("Accept", "application/json");
            connection.setUseCaches(false);
            String cookie = cookieManager.getCookie(instanceUrl);
            if (cookie != null && !cookie.isEmpty()) {
                connection.setRequestProperty("Cookie", cookie);
            }
            if ("POST".equals(method)) {
                byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream output = connection.getOutputStream()) {
                    output.write(bytes);
                }
            }

            int status = connection.getResponseCode();
            InputStream stream = status >= 400
                    ? connection.getErrorStream() : connection.getInputStream();
            if (stream == null) {
                stream = connection.getErrorStream();
            }
            String body = stream == null ? "" : readResponse(stream);
            return new ApiResponse(status, body, findSessionCookie(connection),
                    connection.getHeaderField("Retry-After"));
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private static String readResponse(InputStream stream) throws IOException {
        try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) != -1) {
                output.write(buffer, 0, count);
            }
            return output.toString(StandardCharsets.UTF_8.name());
        }
    }

    private static String findSessionCookie(HttpURLConnection connection) {
        for (Map.Entry<String, List<String>> header : connection.getHeaderFields().entrySet()) {
            if (!"Set-Cookie".equalsIgnoreCase(header.getKey()) || header.getValue() == null) {
                continue;
            }
            for (String value : header.getValue()) {
                if (value != null && value.startsWith("bc_session=")) {
                    return value;
                }
            }
        }
        return null;
    }

    private static String responseDetail(String body) {
        try {
            return new JSONObject(body).optString("detail", "");
        } catch (JSONException e) {
            return "";
        }
    }

    /** Accepts an HTTPS origin (or base path), never credentials, queries, or fragments. */
    public static String normalizeInstanceUrl(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        if (trimmed.isEmpty()) {
            return null;
        }
        try {
            URI uri = new URI(trimmed);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                    || uri.getUserInfo() != null || uri.getQuery() != null
                    || uri.getFragment() != null) {
                return null;
            }
            String normalized = trimmed;
            while (normalized.endsWith("/")) {
                normalized = normalized.substring(0, normalized.length() - 1);
            }
            return normalized;
        } catch (URISyntaxException e) {
            return null;
        }
    }

    @Override
    protected void onDestroy() {
        networkExecutor.shutdownNow();
        super.onDestroy();
    }

    private interface ResponseCallback {
        void onResponse(ApiResponse response);
    }

    private static final class ApiResponse {
        final int status;
        final String body;
        final String sessionCookie;
        final String retryAfter;

        ApiResponse(int status, String body, String sessionCookie, String retryAfter) {
            this.status = status;
            this.body = body;
            this.sessionCookie = sessionCookie;
            this.retryAfter = retryAfter;
        }

        static ApiResponse networkError() {
            return new ApiResponse(-1, "", null, null);
        }
    }
}
