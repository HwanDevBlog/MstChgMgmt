package com.hwandevblog.mstchgmgmt.help;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.hwandevblog.mstchgmgmt.domain.RevisionPolicy.Role;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

import java.util.List;
import java.util.Set;

import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.*;
import static org.springframework.test.web.client.response.MockRestResponseCreators.*;

/**
 * 실제 키나 네트워크 없이 Gemini 요청과 외부 응답 처리 계약을 확인한다.
 */
class GeminiHelpClientTest {
    private final RestClient.Builder builder = RestClient.builder().baseUrl("https://generativelanguage.googleapis.com");
    private final MockRestServiceServer provider = MockRestServiceServer.bindTo(builder).build();
    private final GeminiHelpClient client = new GeminiHelpClient(builder.build(), new ObjectMapper(), true, "mock-key");
    private final List<HelpService.Topic> topics = List.of(new HelpService.Topic(
            "csv-upload", "파일을 어떻게 검증해요?", "requests", Set.of(Role.REQUESTER), "답변 본문은 서버에 둔다.", List.of(), Set.of()),
            new HelpService.Topic("submit", "어떻게 제출해요?", "requests", Set.of(Role.REQUESTER), "제출 안내", List.of(), Set.of()));

    @Test void sendsOnlyQuestionAndCandidateTitlesAndAcceptsMultipleKnownIds() {
        provider.expect(requestTo("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent"))
                .andExpect(header("x-goog-api-key", "mock-key"))
                .andExpect(jsonPath("$.contents[0].parts[0].text").value("올린 파일을 검사하고 싶어요"))
                .andExpect(jsonPath("$.generationConfig.maxOutputTokens").value(128))
                .andExpect(jsonPath("$.generationConfig.responseJsonSchema.properties.topicIds.items.enum[0]").value("csv-upload"))
                .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("답변 본문"))))
                .andRespond(withSuccess("""
                        {"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"{\\"topicIds\\":[\\"csv-upload\\",\\"submit\\"]}"}]}}]}
                        """, MediaType.APPLICATION_JSON));

        assertThat(client.classify("올린 파일을 검사하고 싶어요", topics)).containsExactly("csv-upload", "submit");
        provider.verify();
    }

    @Test void mapsProviderQuotaAndRejectsUnknownOutput() {
        provider.expect(requestTo(org.hamcrest.Matchers.endsWith(":generateContent")))
                .andRespond(withStatus(HttpStatus.TOO_MANY_REQUESTS));
        provider.expect(requestTo(org.hamcrest.Matchers.endsWith(":generateContent")))
                .andRespond(withSuccess("""
                        {"candidates":[{"finishReason":"STOP","content":{"parts":[{"text":"{\\"topicIds\\":[\\"csv-upload\\",\\"decision\\"]}"}]}}]}
                        """, MediaType.APPLICATION_JSON));

        assertThatExceptionOfType(GeminiHelpClient.ProviderFailure.class)
                .isThrownBy(() -> client.classify("어떻게 해요?", topics))
                .satisfies(error -> assertThat(error.limited).isTrue());
        assertThatExceptionOfType(GeminiHelpClient.ProviderFailure.class)
                .isThrownBy(() -> client.classify("어떻게 해요?", topics))
                .satisfies(error -> assertThat(error.limited).isFalse());
        provider.verify();
    }
}
