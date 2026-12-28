package org.zmailapp.biblecompanion;

import android.content.Intent;
import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final String PREFERENCES_NAME = "CapacitorStorage";
    private static final String INSTANCE_URL_KEY = "instanceUrl";
    private static final String INSTANCE_URL_EXTRA = "instance_url";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        saveInstanceFromIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        saveInstanceFromIntent(intent);
    }

    private void saveInstanceFromIntent(Intent intent) {
        if (intent == null) {
            return;
        }

        String instanceUrl = intent.getStringExtra(INSTANCE_URL_EXTRA);
        if (instanceUrl == null || instanceUrl.isEmpty()) {
            return;
        }

        // @capacitor/preferences uses this group and stores strings under their plain keys.
        getSharedPreferences(PREFERENCES_NAME, MODE_PRIVATE)
                .edit()
                .putString(INSTANCE_URL_KEY, instanceUrl)
                .apply();
    }
}
