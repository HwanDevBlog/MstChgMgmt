package com.hwandevblog.mstchgmgmt.help;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.hwandevblog.mstchgmgmt.domain.RevisionPolicy.Role;
import com.hwandevblog.mstchgmgmt.security.SessionUser;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 세션 권한에 맞는 도움말을 제공하고 무료 시연의 외부 호출 한도를 적용한다.
 */
@Service
class HelpService {
    private static final ZoneId QUOTA_ZONE = ZoneId.of("America/Los_Angeles");
    private static final Pattern SENSITIVE_INPUT = Pattern.compile(
            "(?i)(?:@|https?://|www\\.|\\b(?:bearer|password|api[ _-]?key|token|AIza[\\w-]{8,}|EQ-[A-Z0-9]+)\\b"
                    + "|(?:비밀번호|토큰|시크릿)\\s*[:=]|(?:요청\\s*#?\\s*|#)\\d+|\\d(?:[ .-]?\\d){6,})");
    private final List<Topic> topics;
    private final GeminiHelpClient gemini;
    private final Clock clock;
    private final Map<Long, Integer> dailyByUser = new HashMap<>();
    private long day = Long.MIN_VALUE;
    private long minute = Long.MIN_VALUE;
    private int dailyCount;
    private int minuteCount;
    private int activeCalls;
    private Instant providerLimitedUntil = Instant.MIN;

    @Autowired
    HelpService(ObjectMapper json, GeminiHelpClient gemini) throws IOException {
        this(json, gemini, Clock.systemUTC());
    }

    HelpService(ObjectMapper json, GeminiHelpClient gemini, Clock clock) throws IOException {
        this.gemini = gemini;
        this.clock = clock;
        try (var source = HelpService.class.getResourceAsStream("/help/topics.json")) {
            if (source == null) throw new IOException("Missing help/topics.json");
            topics = List.copyOf(json.readValue(source, new TypeReference<List<Topic>>() {}));
        }
    }

    Menu menu(SessionUser user) {
        return new Menu(gemini.available(), allowed(user).stream().map(Topic::article).toList());
    }

    Answer ask(SessionUser user, String question) {
        var allowed = allowed(user);
        if (SENSITIVE_INPUT.matcher(question).find()) return noArticles(Status.PRIVATE_INPUT);
        if (!gemini.available()) return noArticles(Status.DISABLED);

        // 검수된 질문과 별칭이 정확히 일치하면 외부 호출 전에 답한다.
        String normalized = normalize(question);
        var matched = allowed.stream()
                .filter(topic -> normalize(topic.question()).equals(normalized)
                        || (topic.aliases() != null && topic.aliases().stream().anyMatch(alias -> normalize(alias).equals(normalized))))
                .toList();
        if (matched.size() == 1) return new Answer(Status.LOCAL, List.of(matched.getFirst().article()));

        var limit = reserve(user.id(), clock.instant());
        if (limit != null) return noArticles(limit);
        try {
            var ids = gemini.classify(question, allowed);
            if (ids.isEmpty()) return noArticles(Status.OUT_OF_SCOPE);
            var articles = ids.stream()
                    .flatMap(id -> allowed.stream().filter(topic -> topic.id().equals(id)))
                    .map(Topic::article)
                    .toList();
            if (articles.size() != ids.size()) return noArticles(Status.UNAVAILABLE);
            return new Answer(Status.AI, articles);
        } catch (GeminiHelpClient.ProviderFailure failure) {
            if (failure.limited) {
                pauseProvider();
                return noArticles(Status.GEMINI_LIMIT);
            }
            return noArticles(Status.UNAVAILABLE);
        } finally {
            release();
        }
    }

    private List<Topic> allowed(SessionUser user) {
        return topics.stream()
                .filter(topic -> topic.roles().stream().anyMatch(user.roles()::contains))
                .filter(topic -> topic.excludedRoles() == null
                        || topic.excludedRoles().stream().noneMatch(user.roles()::contains))
                .toList();
    }

    private static String normalize(String question) {
        return question.strip().toLowerCase(Locale.ROOT).replaceAll("\\s+", " ")
                .replaceFirst("[?!？！？.]+$", "").stripTrailing();
    }

    private static Answer noArticles(Status status) {
        return new Answer(status, List.of());
    }

    // 호출 전 사용량을 차감하고 외부 응답을 기다리는 동안 잠금을 보유하지 않는다.
    private synchronized Status reserve(long userId, Instant now) {
        long today = now.atZone(QUOTA_ZONE).toLocalDate().toEpochDay();
        long currentMinute = now.getEpochSecond() / 60;
        if (day != today) {
            day = today;
            dailyCount = 0;
            dailyByUser.clear();
        }
        if (minute != currentMinute) {
            minute = currentMinute;
            minuteCount = 0;
        }
        if (now.isBefore(providerLimitedUntil)) return Status.GEMINI_LIMIT;
        if (dailyCount >= 10 || dailyByUser.getOrDefault(userId, 0) >= 5) return Status.DAILY_LIMIT;
        if (minuteCount >= 2) return Status.MINUTE_LIMIT;
        if (activeCalls >= 2) return Status.BUSY;
        dailyByUser.merge(userId, 1, Integer::sum);
        dailyCount++;
        minuteCount++;
        activeCalls++;
        return null;
    }

    private synchronized void pauseProvider() {
        providerLimitedUntil = clock.instant().plusSeconds(60);
    }

    private synchronized void release() {
        activeCalls--;
    }

    enum Status { AI, LOCAL, OUT_OF_SCOPE, DISABLED, MINUTE_LIMIT, DAILY_LIMIT, GEMINI_LIMIT, BUSY, PRIVATE_INPUT, UNAVAILABLE }
    record Topic(String id, String question, String page, Set<Role> roles, String answer,
                 List<String> aliases, Set<Role> excludedRoles) {
        Article article() { return new Article(id, question, page, answer); }
    }
    record Article(String id, String question, String page, String answer) {}
    record Menu(boolean aiEnabled, List<Article> topics) {}
    record Answer(Status status, List<Article> topics) {}
}
