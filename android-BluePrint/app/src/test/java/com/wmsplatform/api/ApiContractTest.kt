package com.wmsplatform.api

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class ApiContractTest {
    @Test
    fun normalizeBaseUrlTrimsWhitespaceAndTrailingSlash() {
        assertEquals("https://api.example.test/api/v1", normalizeBaseUrl("  https://api.example.test/api/v1/ "))
    }

    @Test
    fun normalizeBaseUrlRejectsMissingScheme() {
        assertThrows(ApiException::class.java) { normalizeBaseUrl("api.example.test/api/v1") }
    }

    @Test
    fun debugBuildAcceptsEmulatorCleartextDefault() {
        // Unit tests run as a debug build; the release-only https rule is covered by the release BuildConfig check.
        assertEquals("http://10.0.2.2:3030/api/v1", normalizeBaseUrl(DEFAULT_API_BASE_URL))
    }
}
