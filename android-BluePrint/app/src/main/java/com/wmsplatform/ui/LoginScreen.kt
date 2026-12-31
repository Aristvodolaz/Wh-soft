package com.wmsplatform.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.wmsplatform.BuildConfig
import com.wmsplatform.api.DEFAULT_API_BASE_URL
import com.wmsplatform.api.validatePin

private enum class AuthMode {
    PIN,
    PASSWORD,
}

/**
 * High-contrast warehouse worker sign-in supporting numeric PIN (default for WORKER)
 * and email+password fallback, with large glove-friendly keypad and theme toggle.
 */
@Composable
fun LoginScreen(
    initialBaseUrl: String,
    initialTenantSlug: String,
    initialEmail: String,
    darkHighContrast: Boolean,
    loading: Boolean,
    error: String?,
    onToggleTheme: () -> Unit,
    onPinSubmit: (baseUrl: String, tenantSlug: String, email: String, pin: String) -> Unit,
    onPasswordSubmit: (baseUrl: String, tenantSlug: String, email: String, password: String) -> Unit,
    /** AI service address. It is editable only here, before a token exists. */
) {
    val palette = LocalWmsColors.current
    var mode by rememberSaveable { mutableStateOf(AuthMode.PIN) }
    var baseUrl by rememberSaveable { mutableStateOf(initialBaseUrl) }
    var tenantSlug by rememberSaveable { mutableStateOf(initialTenantSlug) }
    var email by rememberSaveable { mutableStateOf(initialEmail) }
    var pin by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var localError by rememberSaveable { mutableStateOf<String?>(null) }

    val displayedError = localError ?: error

    Column(
        modifier = Modifier
            .fillMaxSize()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(WmsDimens.ScreenPadding),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "BluePrint WMS",
                    style = MaterialTheme.typography.headlineLarge,
                    color = palette.onSurface,
                )
                Text(
                    text = "Вход сотрудника склада",
                    style = MaterialTheme.typography.titleMedium,
                    color = palette.onSurfaceMuted,
                )
            }
            OutlinedButton(
                onClick = onToggleTheme,
                enabled = !loading,
                border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                modifier = Modifier.height(WmsDimens.FilterButtonHeight),
            ) {
                Text(
                    text = if (darkHighContrast) "День" else "Ночь",
                    fontWeight = FontWeight.Bold,
                )
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            ModeButton(
                label = "По PIN",
                selected = mode == AuthMode.PIN,
                enabled = !loading,
                modifier = Modifier.weight(1f),
                onClick = {
                    mode = AuthMode.PIN
                    localError = null
                },
            )
            ModeButton(
                label = "По паролю",
                selected = mode == AuthMode.PASSWORD,
                enabled = !loading,
                modifier = Modifier.weight(1f),
                onClick = {
                    mode = AuthMode.PASSWORD
                    localError = null
                },
            )
        }

        OutlinedTextField(
            value = baseUrl,
            onValueChange = {
                baseUrl = it
                localError = null
            },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Адрес сервера") },
            singleLine = true,
            enabled = !loading,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
        )
        if (BuildConfig.DEBUG) {
            Text(
                text = "Для эмулятора 10.0.2.2 — это компьютер, где запущен API.",
                style = MaterialTheme.typography.bodySmall,
                color = palette.onSurfaceMuted,
            )
        }
        OutlinedTextField(
            value = tenantSlug,
            onValueChange = {
                tenantSlug = it
                localError = null
            },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Организация") },
            singleLine = true,
            enabled = !loading,
        )
        OutlinedTextField(
            value = email,
            onValueChange = {
                email = it
                localError = null
            },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Email сотрудника") },
            singleLine = true,
            enabled = !loading,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
        )

        if (mode == AuthMode.PIN) {
            OutlinedTextField(
                value = pin,
                onValueChange = { raw ->
                    pin = raw.filter { it.isDigit() }.take(8)
                    localError = null
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("PIN-код") },
                singleLine = true,
                enabled = !loading,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
            )
            PinKeypad(
                enabled = !loading,
                onDigit = { digit ->
                    if (pin.length < 8) {
                        pin += digit
                        localError = null
                    }
                },
                onBackspace = {
                    if (pin.isNotEmpty()) {
                        pin = pin.dropLast(1)
                        localError = null
                    }
                },
                onClear = {
                    pin = ""
                    localError = null
                },
            )
        } else {
            OutlinedTextField(
                value = password,
                onValueChange = {
                    password = it
                    localError = null
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Пароль") },
                singleLine = true,
                enabled = !loading,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            )
        }

        if (!displayedError.isNullOrBlank()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = palette.dangerContainer,
                border = BorderStroke(WmsDimens.BorderWidth, palette.danger),
                shape = MaterialTheme.shapes.medium,
            ) {
                Text(
                    text = displayedError,
                    color = palette.onDangerContainer,
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(14.dp),
                )
            }
        }

        Button(
            onClick = {
                val trimmedTenant = tenantSlug.trim()
                val trimmedEmail = email.trim()
                if (trimmedTenant.isEmpty()) {
                    localError = "Укажите организацию"
                    return@Button
                }
                if (trimmedEmail.isEmpty() || !trimmedEmail.contains("@")) {
                    localError = "Укажите корректный email сотрудника"
                    return@Button
                }
                if (mode == AuthMode.PIN) {
                    val pinValidationError = validatePin(pin)
                    if (pinValidationError != null) {
                        localError = pinValidationError
                        return@Button
                    }
                    localError = null
                    onPinSubmit(baseUrl, trimmedTenant, trimmedEmail, pin)
                } else {
                    if (password.isEmpty()) {
                        localError = "Введите пароль"
                        return@Button
                    }
                    localError = null
                    onPasswordSubmit(baseUrl, trimmedTenant, trimmedEmail, password)
                }
            },
            modifier = Modifier
                .fillMaxWidth()
                .height(WmsDimens.PrimaryButtonHeight),
            enabled = !loading,
            colors = ButtonDefaults.buttonColors(
                containerColor = palette.primary,
                contentColor = palette.onPrimary,
            ),
        ) {
            if (loading) {
                CircularProgressIndicator(
                    modifier = Modifier.height(26.dp),
                    color = palette.onPrimary,
                    strokeWidth = 3.dp,
                )
            } else {
                Text(
                    text = if (mode == AuthMode.PIN) "Войти по PIN" else "Войти по паролю",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

@Composable
private fun ModeButton(
    label: String,
    selected: Boolean,
    enabled: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val palette = LocalWmsColors.current
    if (selected) {
        Button(
            onClick = onClick,
            enabled = enabled,
            colors = ButtonDefaults.buttonColors(
                containerColor = palette.primary,
                contentColor = palette.onPrimary,
            ),
            modifier = modifier.height(WmsDimens.FilterButtonHeight),
        ) {
            Text(label, fontWeight = FontWeight.Bold)
        }
    } else {
        OutlinedButton(
            onClick = onClick,
            enabled = enabled,
            border = BorderStroke(WmsDimens.BorderWidth, palette.border),
            modifier = modifier.height(WmsDimens.FilterButtonHeight),
        ) {
            Text(label, fontWeight = FontWeight.SemiBold, color = palette.onSurface)
        }
    }
}

@Composable
private fun PinKeypad(
    enabled: Boolean,
    onDigit: (String) -> Unit,
    onBackspace: () -> Unit,
    onClear: () -> Unit,
) {
    val palette = LocalWmsColors.current
    val rows = listOf(
        listOf("1", "2", "3"),
        listOf("4", "5", "6"),
        listOf("7", "8", "9"),
        listOf("Сброс", "0", "⌫"),
    )
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        rows.forEach { row ->
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                row.forEach { key ->
                    OutlinedButton(
                        onClick = {
                            when (key) {
                                "Сброс" -> onClear()
                                "⌫" -> onBackspace()
                                else -> onDigit(key)
                            }
                        },
                        enabled = enabled,
                        border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                        modifier = Modifier
                            .weight(1f)
                            .height(WmsDimens.KeypadButtonHeight),
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = palette.surface,
                            contentColor = palette.onSurface,
                        ),
                    ) {
                        Text(
                            text = key,
                            style = if (key == "Сброс") {
                                MaterialTheme.typography.labelLarge
                            } else {
                                MaterialTheme.typography.titleLarge
                            },
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}

@Preview(showBackground = true)
@Composable
private fun LoginScreenLightPreview() {
    WmsTheme(darkHighContrast = false) {
        LoginScreen(
            initialBaseUrl = DEFAULT_API_BASE_URL,
            initialTenantSlug = "blueprint-log",
            initialEmail = "stepan.worker@blueprint.com",
            darkHighContrast = false,
            loading = false,
            error = null,
            onToggleTheme = {},
            onPinSubmit = { _, _, _, _ -> },
            onPasswordSubmit = { _, _, _, _ -> },
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun LoginScreenDarkPreview() {
    WmsTheme(darkHighContrast = true) {
        Surface {
            LoginScreen(
                initialBaseUrl = DEFAULT_API_BASE_URL,
                initialTenantSlug = "blueprint-log",
                initialEmail = "stepan.worker@blueprint.com",
                darkHighContrast = true,
                loading = false,
                error = "Сессия истекла или отозвана. Войдите снова",
                onToggleTheme = {},
                onPinSubmit = { _, _, _, _ -> },
                onPasswordSubmit = { _, _, _, _ -> },
            )
        }
    }
}
