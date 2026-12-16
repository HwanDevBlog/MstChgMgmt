package com.hwandevblog.mstchgmgmt.help;

import com.hwandevblog.mstchgmgmt.security.SessionUser;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * 로그인 사용자의 추천 도움말과 자연어 문의를 처리한다.
 */
@RestController
@RequestMapping("/api/help")
class HelpController {
    private final HelpService help;

    HelpController(HelpService help) {
        this.help = help;
    }

    @GetMapping
    HelpService.Menu menu(@AuthenticationPrincipal SessionUser user) {
        return help.menu(user);
    }

    @PostMapping("/ask")
    HelpService.Answer ask(@AuthenticationPrincipal SessionUser user, @Valid @RequestBody Question input) {
        return help.ask(user, input.question().strip());
    }

    record Question(@NotBlank @Size(max = 300) String question) {}
}
