package org.zmailapp.biblecompanion;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

public class LoginActivityTest {
    @Test
    public void normalizeInstanceUrlAcceptsHttpsAndRemovesTrailingSlash() {
        assertEquals("https://bible.zmailapp.org",
                LoginActivity.normalizeInstanceUrl(" https://bible.zmailapp.org/ "));
        assertEquals("https://example.com/reader",
                LoginActivity.normalizeInstanceUrl("https://example.com/reader/"));
    }

    @Test
    public void normalizeInstanceUrlRejectsUnsafeOrInvalidValues() {
        assertNull(LoginActivity.normalizeInstanceUrl("http://example.com"));
        assertNull(LoginActivity.normalizeInstanceUrl("https://example.com/?next=/"));
        assertNull(LoginActivity.normalizeInstanceUrl("https://user@example.com"));
        assertNull(LoginActivity.normalizeInstanceUrl("not a URL"));
    }
}
