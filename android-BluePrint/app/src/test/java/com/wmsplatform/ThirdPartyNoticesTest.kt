package com.wmsplatform

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class ThirdPartyNoticesTest {
    /**
     * Only the libraries named in build.gradle.kts. What they bring along is not checked here: after a change take the
     * full list from the command at the top of the notices.
     */
    @Test
    fun directReleaseDependenciesAreInTheNotices() {
        val notices = File("src/main/assets/third_party_notices.txt").readText()
        val shipped = Regex("""^\s+implementation\("([^":]+:[^":]+)(:[^"]+)?"\)""", RegexOption.MULTILINE)
            .findAll(File("build.gradle.kts").readText()).toList()
        assertTrue("the build file is read", shipped.size > 8)
        val missing = shipped.filter {
            val (library, version) = it.destructured
            !Regex(Regex.escape(library) + "(-android|-jvm)?" + if (version.isEmpty()) ":" else Regex.escape(version) + "\\s")
                .containsMatchIn(notices)
        }
        assertTrue("not in third_party_notices.txt: ${missing.map { it.value.trim() }}", missing.isEmpty())
    }
}
