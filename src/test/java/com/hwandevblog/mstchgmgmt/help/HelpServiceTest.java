package com.hwandevblog.mstchgmgmt.help;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.hwandevblog.mstchgmgmt.domain.RevisionPolicy.Role;
import com.hwandevblog.mstchgmgmt.security.SessionUser;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * 외부 호출 한도와 예외 처리 중에도 권한에 맞는 도움말을 제공하는지 검증한다.
 */
class HelpServiceTest {
    @Test void appLimitsResetAtTheMinuteAndPacificMidnight() throws Exception {
        var gemini = mock(GeminiHelpClient.class);
        when(gemini.available()).thenReturn(true);
        when(gemini.classify(anyString(), anyList())).thenReturn(List.of("overview"));
        var clock = mock(Clock.class);
        var start = Instant.parse("2026-12-16T07:54:30Z");
        when(clock.instant()).thenReturn(start);
        var help = new HelpService(new ObjectMapper(), gemini, clock);
        var requester = new SessionUser(1, "requester", "", true, Set.of(Role.REQUESTER));
        var other = new SessionUser(2, "other", "", true, Set.of(Role.REQUESTER));
        var third = new SessionUser(3, "third", "", true, Set.of(Role.REQUESTER));
        String question = "여기는 어떤 업무를 처리하는 서비스인가요?";

        assertThat(help.ask(requester, question).status()).isEqualTo(HelpService.Status.AI);
        assertThat(help.ask(requester, question).status()).isEqualTo(HelpService.Status.AI);
        assertThat(help.ask(other, question).status()).isEqualTo(HelpService.Status.MINUTE_LIMIT);
        verify(gemini, times(2)).classify(anyString(), anyList());

        for (int minute = 1; minute <= 4; minute++) {
            when(clock.instant()).thenReturn(start.plusSeconds(minute * 60L));
            SessionUser first = minute <= 3 ? requester : other;
            assertThat(help.ask(first, question).status()).isEqualTo(HelpService.Status.AI);
            assertThat(help.ask(other, question).status()).isEqualTo(HelpService.Status.AI);
            if (minute == 3) assertThat(help.ask(requester, question).status()).isEqualTo(HelpService.Status.DAILY_LIMIT);
        }
        when(clock.instant()).thenReturn(start.plusSeconds(300));
        assertThat(help.ask(third, question).status()).isEqualTo(HelpService.Status.DAILY_LIMIT);
        assertThat(help.ask(requester, "이 사이트는 뭐 하는 곳이야?").status()).isEqualTo(HelpService.Status.LOCAL);

        when(clock.instant()).thenReturn(Instant.parse("2026-12-16T08:00:00Z"));
        assertThat(help.ask(requester, question).status()).isEqualTo(HelpService.Status.AI);
        verify(gemini, times(11)).classify(anyString(), anyList());
    }

    @Test void stopsConcurrentCallsAcrossMinuteBoundaries() throws Exception {
        var gemini = mock(GeminiHelpClient.class);
        var clock = mock(Clock.class);
        var start = Instant.parse("2026-12-16T09:00:00Z");
        when(clock.instant()).thenReturn(start);
        when(gemini.available()).thenReturn(true);
        var started = new CountDownLatch(2);
        var finish = new CountDownLatch(1);
        when(gemini.classify(anyString(), anyList())).thenAnswer(call -> {
            started.countDown();
            if (!finish.await(5, TimeUnit.SECONDS)) throw new AssertionError("Timed out waiting for test");
            return List.of("overview");
        });
        var help = new HelpService(new ObjectMapper(), gemini, clock);
        var requester = new SessionUser(1, "requester", "", true, Set.of(Role.REQUESTER));
        String question = "여기는 어떤 업무를 처리하는 서비스인가요?";

        try (var pool = Executors.newFixedThreadPool(2)) {
            var first = pool.submit(() -> help.ask(requester, question));
            var second = pool.submit(() -> help.ask(requester, question));
            try {
                assertThat(started.await(5, TimeUnit.SECONDS)).isTrue();
                when(clock.instant()).thenReturn(start.plusSeconds(60));
                assertThat(help.ask(requester, question).status()).isEqualTo(HelpService.Status.BUSY);
            } finally {
                finish.countDown();
            }
            assertThat(first.get(5, TimeUnit.SECONDS).status()).isEqualTo(HelpService.Status.AI);
            assertThat(second.get(5, TimeUnit.SECONDS).status()).isEqualTo(HelpService.Status.AI);
        }
        assertThat(help.ask(requester, question).status()).isEqualTo(HelpService.Status.AI);
    }

    @Test void providerQuotaPausesCallsAcrossAccounts() throws Exception {
        var gemini = mock(GeminiHelpClient.class);
        when(gemini.available()).thenReturn(true);
        when(gemini.classify(anyString(), anyList())).thenThrow(new GeminiHelpClient.ProviderFailure(true));
        var clock = mock(Clock.class);
        var start = Instant.parse("2026-12-16T09:00:00Z");
        when(clock.instant()).thenReturn(start);
        var help = new HelpService(new ObjectMapper(), gemini, clock);
        var requester = new SessionUser(1, "requester", "", true, Set.of(Role.REQUESTER));
        var approver = new SessionUser(2, "approver", "", true, Set.of(Role.APPROVER));

        assertThat(help.ask(requester, "파일을 어떻게 검증해요?").status()).isEqualTo(HelpService.Status.GEMINI_LIMIT);
        assertThat(help.ask(approver, "어떻게 승인해요?").status()).isEqualTo(HelpService.Status.GEMINI_LIMIT);
        assertThat(help.menu(approver).topics()).extracting(HelpService.Article::id).contains("decision");

        var overview = help.ask(requester, "넌 어떤 목적으로 만들어진 사이트야?");
        assertThat(overview.status()).isEqualTo(HelpService.Status.LOCAL);
        assertThat(overview.topics()).extracting(HelpService.Article::id).containsExactly("overview");
        var decision = help.ask(requester, "승인하거나 반려하려면 어떻게 해?");
        assertThat(decision.status()).isEqualTo(HelpService.Status.LOCAL);
        assertThat(decision.topics()).extracting(HelpService.Article::id).containsExactly("decision-access");
        assertThat(help.ask(approver, "승인하거나 반려하려면 어떻게 해?").topics())
                .extracting(HelpService.Article::id).containsExactly("decision");
        verify(gemini, times(1)).classify(anyString(), anyList());
        when(clock.instant()).thenReturn(start.plusSeconds(60));
        assertThat(help.ask(approver, "어떻게 승인해요?").status()).isEqualTo(HelpService.Status.GEMINI_LIMIT);
        verify(gemini, times(2)).classify(anyString(), anyList());
    }
}
