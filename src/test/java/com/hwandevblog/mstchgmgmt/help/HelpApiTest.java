package com.hwandevblog.mstchgmgmt.help;

import com.hwandevblog.mstchgmgmt.DatabaseBootstrap;
import com.hwandevblog.mstchgmgmt.PostgresIntegrationTest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

/**
 * 실제 세션과 역할에 따라 도움말을 제공하는지 HTTP 수준에서 확인한다.
 */
@SpringBootTest
@AutoConfigureMockMvc
class HelpApiTest extends PostgresIntegrationTest {
    @Autowired MockMvc mvc;
    @MockitoBean GeminiHelpClient gemini;

    @Test void anonymousAndMissingCsrfCannotReachProvider() throws Exception {
        mvc.perform(get("/api/help")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/help/ask").with(csrf()).contentType("application/json")
                .content("{\"question\":\"어떻게 제출해요?\"}")).andExpect(status().isUnauthorized());
        mvc.perform(post("/api/help/ask").session(login("requester_a")).contentType("application/json")
                .content("{\"question\":\"어떻게 제출해요?\"}")).andExpect(status().isForbidden());
        verifyNoInteractions(gemini);
    }

    @Test void rejectsBlankAndOversizedQuestionsBeforeCallingProvider() throws Exception {
        var session = login("requester_a");
        for (String invalid : new String[]{"", "   ", "가".repeat(301)}) {
            mvc.perform(post("/api/help/ask").session(session).with(csrf()).contentType("application/json")
                    .content("{\"question\":\"" + invalid + "\"}")).andExpect(status().isBadRequest());
        }
        verifyNoInteractions(gemini);
    }

    @Test void disabledModeStillProvidesOnlyRoleAllowedTopics() throws Exception {
        var session = login("viewer");
        mvc.perform(get("/api/help").session(session)).andExpect(status().isOk())
                .andExpect(jsonPath("$.aiEnabled").value(false))
                .andExpect(jsonPath("$.topics[?(@.id == 'csv-upload')]").isEmpty())
                .andExpect(jsonPath("$.topics[0].id").value("catalog"));
        ask(session, "장비 목록은 어디에 있나요?", "DISABLED");
        verify(gemini, never()).classify(anyString(), anyList());
    }

    @Test void detectsPrivateInputAndValidatesTheProviderSelection() throws Exception {
        when(gemini.available()).thenReturn(true);
        when(gemini.classify(eq("어디서 장비 버전을 봐요?"), anyList())).thenReturn(java.util.List.of("catalog"));
        when(gemini.classify(eq("제출된 대상을 처리하는 방법을 알려 주세요."), anyList())).thenReturn(java.util.List.of("decision"));
        var session = login("viewer");

        ask(session, "문의 주소는 user@example.com이에요", "PRIVATE_INPUT");
        verify(gemini, never()).classify(contains("@"), anyList());

        mvc.perform(post("/api/help/ask").session(session).with(csrf())
                .contentType("application/json").content("{\"question\":\"어디서 장비 버전을 봐요?\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("AI"))
                .andExpect(jsonPath("$.topics[0].id").value("catalog"))
                .andExpect(jsonPath("$.topics[0].answer").isNotEmpty());
        ask(session, "제출된 대상을 처리하는 방법을 알려 주세요.", "UNAVAILABLE");
    }

    private MockHttpSession login(String user) throws Exception {
        var result = mvc.perform(post("/api/auth/login").with(csrf()).param("username", user)
                .param("password", DatabaseBootstrap.DEMO_PASSWORD)).andExpect(status().isNoContent()).andReturn();
        return (MockHttpSession) result.getRequest().getSession(false);
    }

    private void ask(MockHttpSession session, String question, String status) throws Exception {
        mvc.perform(post("/api/help/ask").session(session).with(csrf()).contentType("application/json")
                .content("{\"question\":\"" + question + "\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value(status))
                .andExpect(jsonPath("$.topics").isEmpty());
    }
}
