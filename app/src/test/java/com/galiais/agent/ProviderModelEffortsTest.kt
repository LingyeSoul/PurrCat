package com.galiais.agent

import com.galiais.agent.engine.CustomProvider
import com.galiais.agent.engine.ProviderAuthMode
import com.galiais.agent.engine.ProviderProtocol
import com.galiais.agent.engine.ModelOption
import com.galiais.agent.engine.ServiceTierOption
import com.galiais.agent.engine.mergeReasoningEfforts
import com.galiais.agent.engine.mergeServiceTiers
import com.galiais.agent.engine.normalizeModelOptionToken
import com.galiais.agent.engine.reasoningEfforts
import com.galiais.agent.engine.serviceTierDisplayName
import com.galiais.agent.ui.resolveConversationBaseEfforts
import org.junit.Assert.*
import org.junit.Test

class ProviderModelEffortsTest {
    private fun provider(protocol: ProviderProtocol = ProviderProtocol.OPENAI_RESPONSES) = CustomProvider(
        "test", "Test", protocol, "https://example.com/v1", ProviderAuthMode.NONE, listOf("gpt-6.1-sol"),
    )

    @Test fun effortOverridesSurviveSerializationIncludingExplicitlyDisabledModels() {
        val configured = provider().copy(modelEfforts = mapOf("gpt-6.1-sol" to listOf("high", "xhigh"), "no-thinking" to emptyList()))
        val restored = CustomProvider.fromJson(configured.toMetadataJson(), hasApiKey = false)
        assertEquals(listOf("high", "xhigh"), restored.reasoningEffortsFor("gpt-6.1-sol"))
        assertTrue(restored.reasoningEffortsFor("no-thinking").isEmpty())
        assertTrue(restored.reasoningEffortsFor("new-model").contains("xhigh"))
    }

    @Test fun suggestionsFollowSelectedProviderProtocol() {
        assertTrue(provider().reasoningEffortsFor("gpt-6.1-sol").contains("xhigh"))
        assertFalse(provider(ProviderProtocol.GOOGLE_GEMINI).reasoningEffortsFor("gemini-3-pro").contains("xhigh"))
        assertTrue(provider(ProviderProtocol.ANTHROPIC_MESSAGES).reasoningEffortsFor("claude-opus").contains("max"))
    }

    private val reported = ModelOption("gpt-6.1-sol", "GPT 6.1 Sol",
        efforts = listOf("low", "medium", "high", "xhigh", "max", "ultra"), defaultEffort = "low")

    @Test fun reportedCapabilitiesKeepHighestEffortsForOpenAiProviders() {
        for (protocol in listOf(ProviderProtocol.OPENAI_RESPONSES, ProviderProtocol.OPENAI_CHAT)) {
            val option = provider(protocol).modelOption(reported.id, listOf(reported))
            assertEquals(reported.efforts, option.efforts)
            assertEquals("low", option.defaultEffort)
        }
    }

    @Test fun aliasesResolveCapabilitiesFromTheUpstreamModel() {
        val custom = provider().copy(models = listOf("s2a-model"), modelMap = mapOf("s2a-model" to reported.id))
        val option = custom.modelOption("s2a-model", listOf(reported))
        assertEquals("s2a-model", option.id)
        assertEquals(reported.id, option.resolvedModel)
        assertEquals(reported.efforts, option.efforts)
        assertEquals(reported.efforts, custom.modelOption("s2a-model", listOf(option)).efforts)
    }

    @Test fun explicitLimitsAndDisabledReasoningOverrideReportedCapabilities() {
        for (allowed in listOf(listOf("high", "max"), emptyList())) {
            val option = provider().copy(modelEfforts = mapOf(reported.id to allowed)).modelOption(reported.id, listOf(reported))
            assertEquals(allowed, option.efforts)
            assertNull(option.defaultEffort)
        }
    }

    @Test fun modelCapabilitiesAreNotExpandedBeyondTheReportedLevels() {
        val limited = reported.copy(efforts = listOf("low", "medium", "high", "xhigh"))
        assertEquals(limited.efforts, provider().modelOption(limited.id, listOf(limited)).efforts)
        assertTrue(provider().modelOption(reported.id, listOf(reported.copy(efforts = emptyList()))).efforts.isEmpty())
    }

    @Test fun highestOverrideSurvivesProviderReload() {
        val configured = provider().copy(modelEfforts = mapOf(reported.id to listOf("max", "ultra")))
        val restored = CustomProvider.fromJson(configured.toMetadataJson(), hasApiKey = false)
        assertEquals(listOf("max", "ultra"), restored.modelOption(reported.id, listOf(reported)).efforts)
    }

    @Test fun manualModelListUsesNativeCapabilitiesWithoutAddingModels() {
        val custom = provider().copy(models = listOf("s2a-model"), modelMap = mapOf("s2a-model" to reported.id))
        val result = custom.configuredModels(listOf(reported, reported.copy(id = "unconfigured")))
        assertEquals(listOf("s2a-model"), result.map { it.id })
        assertEquals(reported.efforts, result.single().efforts)
    }

    @Test fun mappedOverridesApplyToManualModels() {
        val alias = reported.copy(id = "alias", resolvedModel = reported.id)
        val custom = provider().copy(models = listOf(alias.id), modelMap = mapOf(alias.id to reported.id),
            modelEfforts = mapOf(reported.id to listOf("max")))
        assertEquals(listOf("max"), custom.configuredModels(listOf(reported)).single().efforts)
    }

    @Test fun customEffortsAndUltrafastServiceTiersSurviveSerializationAndMerge() {
        val configured = provider().copy(
            modelEfforts = mapOf("gpt-6.1-sol" to listOf("high", "deep_think", "turbo-1")),
            modelServiceTiers = mapOf("gpt-6.1-sol" to listOf("priority", "ultrafast", "custom_fast")),
        )
        val restored = CustomProvider.fromJson(configured.toMetadataJson(), hasApiKey = false)
        assertEquals(listOf("high", "deep_think", "turbo-1"), restored.reasoningEffortsFor("gpt-6.1-sol"))
        val tiers = restored.serviceTiersFor("gpt-6.1-sol")
        assertEquals(listOf("priority", "ultrafast", "custom_fast"), tiers.map { it.id })
        assertEquals(listOf("Fast", "Ultrafast", "custom_fast"), tiers.map { it.name })

        // 默认合并内置 Fast / Ultrafast / Flex 及用户自定义速度档位
        val mergedTiers = mergeServiceTiers(
            reported = listOf(ServiceTierOption("priority", "Fast")),
            extraCustomIds = listOf("batch_v2", "ultrafast", "bad value!"),
        )
        assertEquals(listOf("priority", "ultrafast", "flex", "batch_v2"), mergedTiers.map { it.id })
        assertEquals("Ultrafast", serviceTierDisplayName("ultrafast"))
        assertEquals("Fast", serviceTierDisplayName("priority"))
        assertEquals("Flex", serviceTierDisplayName("flex"))
        assertEquals("batch_v2", serviceTierDisplayName("batch_v2"))

        // Token 校验与去重
        assertEquals("custom_1.0", normalizeModelOptionToken("  custom_1.0  "))
        assertNull(normalizeModelOptionToken("bad/path"))
        assertNull(normalizeModelOptionToken("has space"))
        assertEquals(listOf("low", "high", "deep"), mergeReasoningEfforts(listOf("low", "high"), listOf("deep", "high", "bad/id")))
    }

    @Test fun nonOpenAiProtocolsDoNotAdvertiseOpenAiServiceTiersUnlessExplicitlyConfigured() {
        val anthropic = provider(ProviderProtocol.ANTHROPIC_MESSAGES)
        val gemini = provider(ProviderProtocol.GOOGLE_GEMINI)
        assertTrue(anthropic.serviceTiersFor("claude-sonnet").isEmpty())
        assertTrue(gemini.serviceTiersFor("gemini-3-pro").isEmpty())
        assertFalse(anthropic.hasExplicitServiceTiers("claude-sonnet"))

        val explicitAnthropic = anthropic.copy(modelServiceTiers = mapOf("claude-sonnet" to listOf("ultrafast")))
        assertTrue(explicitAnthropic.hasExplicitServiceTiers("claude-sonnet"))
        assertEquals(listOf("ultrafast"), explicitAnthropic.serviceTiersFor("claude-sonnet").map { it.id })

        val openAi = provider(ProviderProtocol.OPENAI_RESPONSES)
        assertEquals(listOf("priority", "ultrafast", "flex"), openAi.serviceTiersFor("gpt-6.2-astra").map { it.id })
    }

    @Test fun gatewayPrefixedModelIdsKeepExplicitMaxEffort() {
        val custom = provider(ProviderProtocol.OPENAI_CHAT).copy(
            models = listOf("gpt-6.1-sol"),
            modelEfforts = mapOf("gpt-6.1-sol" to listOf("max")),
        )
        val reported = ModelOption("gpt-6.1-sol", "GPT 6.1 Sol", efforts = listOf("low", "medium", "high", "xhigh"))
        for (id in listOf(
            "gpt-6.1-sol",
            "galiais/gpt-6.1-sol",
            "solbraid-test/gpt-6.1-sol",
            "custom_provider:solbraid-test/gpt-6.1-sol",
        )) {
            assertTrue("Explicit efforts must resolve for $id", custom.hasExplicitEfforts(id))
            assertEquals("Explicit efforts must override protocol defaults for $id", listOf("max"), custom.reasoningEffortsFor(id))
            assertEquals("Model option must keep explicit efforts for $id", listOf("max"), custom.modelOption(id, listOf(reported)).reasoningEfforts())
            assertTrue("Capability lookup must resolve $id", custom.capabilityFor(id).inputTypes.contains("text"))
        }
    }

    @Test fun explicitEffortsResolveMappedAliasesCaseAndWildcards() {
        val aliasOnly = provider(ProviderProtocol.OPENAI_CHAT).copy(
            models = listOf("alias"),
            modelMap = mapOf("alias" to "upstream"),
            modelEfforts = mapOf("alias" to listOf("max")),
        )
        assertTrue(aliasOnly.hasExplicitEfforts("upstream"))
        assertEquals(listOf("max"), aliasOnly.reasoningEffortsFor("upstream"))

        val wildcard = provider(ProviderProtocol.OPENAI_CHAT).copy(
            models = listOf("gpt-6.1-sol"),
            modelMap = mapOf("gpt-*" to "upstream"),
            modelEfforts = mapOf("upstream" to listOf("max")),
        )
        assertTrue(wildcard.hasExplicitEfforts("gpt-6.1-sol"))
        assertEquals(listOf("max"), wildcard.reasoningEffortsFor("gpt-6.1-sol"))

        val mixedCase = provider(ProviderProtocol.OPENAI_CHAT).copy(
            models = listOf("mixed-model"),
            modelEfforts = mapOf("mixed-model" to listOf("max")),
        )
        assertTrue(mixedCase.hasExplicitEfforts("MIXED-MODEL"))
        assertEquals(listOf("max"), mixedCase.reasoningEffortsFor("Mixed-Model"))
    }

    @Test fun sessionUiShowsOnlyExplicitMaxInsteadOfAgentReportedTiers() {
        val custom = provider(ProviderProtocol.OPENAI_CHAT).copy(
            models = listOf("gpt-6.1-sol"),
            modelEfforts = mapOf("gpt-6.1-sol" to listOf("max")),
        )
        val agentLevels = listOf("off", "low", "medium", "high", "xhigh")
        for (modelId in listOf("gpt-6.1-sol", "galiais/gpt-6.1-sol", "solbraid-test/gpt-6.1-sol", "custom_provider:solbraid-test/gpt-6.1-sol")) {
            for ((builtin, isAgy, hasThought) in listOf(
                Triple(false, false, true),
                Triple(true, false, false),
                Triple(false, true, true),
            )) {
                val efforts = resolveConversationBaseEfforts(
                    customProvider = custom,
                    builtin = builtin,
                    isAgy = isAgy,
                    hasThoughtOption = hasThought,
                    acpEfforts = agentLevels,
                    modelId = modelId,
                    model = ModelOption("gpt-6.1-sol", "GPT 6.1 Sol", efforts = listOf("low", "medium", "high", "xhigh")),
                )
                assertEquals("model=$modelId builtin=$builtin isAgy=$isAgy", listOf("max"), efforts)
            }
        }

        val noExplicit = provider(ProviderProtocol.OPENAI_CHAT).copy(models = listOf("custom-model"))
        assertEquals(
            agentLevels,
            resolveConversationBaseEfforts(noExplicit, builtin = false, isAgy = false, hasThoughtOption = true,
                acpEfforts = agentLevels, modelId = "custom-model", model = null),
        )
        assertTrue(
            resolveConversationBaseEfforts(noExplicit, builtin = false, isAgy = false, hasThoughtOption = true,
                acpEfforts = listOf("off"), modelId = "custom-model", model = null).isEmpty(),
        )
    }
}
