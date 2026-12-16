import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { api, ApiError } from './api';
import type { HelpAnswer, HelpMenu, HelpPage, HelpTopic } from './api';
import './help.css';

const pages: Record<HelpPage, string> = {
  catalog: '기준정보 목록', requests: '내 변경 요청', approvals: '승인 대기', history: '반영 이력',
};
const notices: Record<Exclude<HelpAnswer['status'], 'AI' | 'LOCAL'>, string> = {
  OUT_OF_SCOPE: '관련 안내를 찾지 못했어요. MstChgMgmt의 메뉴나 사용 절차를 질문해 주세요.',
  DISABLED: '현재 AI 질문을 이용할 수 없습니다.',
  MINUTE_LIMIT: '이 앱의 분당 Gemini 호출 한도에 도달했습니다. 잠시 후 다시 질문해 주세요.',
  DAILY_LIMIT: '이 앱의 일일 Gemini 호출 한도에 도달했습니다.',
  GEMINI_LIMIT: 'Gemini가 요청을 제한했습니다. 잠시 후 다시 시도하거나 도움말을 이용해 주세요.',
  LIMIT: 'AI 이용 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.',
  BUSY: 'AI가 다른 질문을 처리 중입니다. 잠시 후 다시 시도해 주세요.',
  PRIVATE_INPUT: '요청 번호나 연락처, 인증 정보 등을 빼고 사용 방법만 질문해 주세요.',
  UNAVAILABLE: '현재 AI에 연결할 수 없습니다.',
};

type Props = {
  page: HelpPage;
  onNavigate: (page: HelpPage) => void;
  onSessionExpired: (error: ApiError) => void;
};

type Reply = { question: string; topics?: HelpTopic[]; fromAi?: boolean; message?: string };

function HelpAnswerText({ answer }: { answer: string }) {
  const blocks = answer.trim().split(/\r?\n[ \t]*\r?\n/);
  return <div className="ai-help-answer-text">
    {blocks.map((block, blockIndex) => {
      const lines = block.split(/\r?\n/);
      const ordered = lines.every(line => /^\d+\.\s+/.test(line));
      const bulleted = lines.every(line => /^-\s+/.test(line));
      if (ordered || bulleted) {
        const List = ordered ? 'ol' : 'ul';
        const marker = ordered ? /^\d+\.\s+/ : /^-\s+/;
        return <List key={blockIndex}>{lines.map((line, lineIndex) =>
          <li key={lineIndex}>{line.replace(marker, '')}</li>)}</List>;
      }
      return <p key={blockIndex}>{block}</p>;
    })}
  </div>;
}

function RobotAvatar() {
  return <span className="ai-help-avatar" aria-hidden="true">
    <span className="ai-help-robot">
      <span className="ai-help-robot-face"><span /><span /></span>
    </span>
  </span>;
}

export default function HelpWidget(props: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useLayoutEffect(() => {
    if (!open && restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus();
    }
  }, [open]);

  function close() {
    restoreFocus.current = true;
    setOpen(false);
  }

  return <div className="ai-help">
    <button ref={trigger} className="primary ai-help-trigger" type="button" hidden={open}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? 'ai-help-panel' : undefined}
      aria-labelledby="ai-help-trigger-title" aria-describedby="ai-help-trigger-greeting"
      onClick={() => setOpen(true)}>
      <RobotAvatar />
      <span className="ai-help-trigger-copy">
        <span id="ai-help-trigger-title" className="ai-help-trigger-title">AI 챗봇</span>
        <span id="ai-help-trigger-greeting">무엇을 도와드릴까요?</span>
      </span>
    </button>
    {open && <HelpPanel {...props} onClose={close} />}
  </div>;
}

function HelpPanel({ page, onNavigate, onSessionExpired, onClose }: Props & { onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const questionInput = useRef<HTMLTextAreaElement>(null);
  const restoreQuestionFocus = useRef(false);
  const body = useRef<HTMLDivElement>(null);
  const requests = useRef<AbortController | null>(null);
  const sessionExpired = useRef(onSessionExpired);
  sessionExpired.current = onSessionExpired;
  const [menu, setMenu] = useState<HelpMenu | null>(null);
  const [menuError, setMenuError] = useState(false);
  const [question, setQuestion] = useState('');
  const [reply, setReply] = useState<Reply | null>(null);
  const [pending, setPending] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [unavailableReason, setUnavailableReason] = useState<string | null>(null);
  const aiAvailable = !!menu?.aiEnabled && !unavailableReason;
  const showGuides = !!menu && !aiAvailable;

  useLayoutEffect(() => {
    if ((reply || unavailableReason) && body.current) body.current.scrollTop = 0;
    if (unavailableReason) closeButton.current?.focus();
  }, [reply, unavailableReason]);

  useLayoutEffect(() => {
    if (aiAvailable && restoreQuestionFocus.current) {
      restoreQuestionFocus.current = false;
      questionInput.current?.focus();
    }
  }, [aiAvailable]);

  function loadMenu(signal: AbortSignal) {
    setMenuError(false);
    api.helpMenu(signal).then(value => {
      if (!signal.aborted) setMenu(value);
    }).catch(error => {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) sessionExpired.current(error);
      else setMenuError(true);
    });
  }

  useEffect(() => {
    const controller = new AbortController();
    requests.current = controller;
    closeButton.current?.focus();
    loadMenu(controller.signal);
    return () => {
      controller.abort();
      requests.current = null;
    };
  }, []);

  function handleQuestionKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // 일부 브라우저는 한글 조합을 확정하는 Enter에서 isComposing 대신 229를 전달한다.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!event.repeat && !pending && aiAvailable && question.trim()) {
      event.currentTarget.form?.requestSubmit();
    }
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = question.trim();
    const signal = requests.current?.signal;
    if (!text || pending || !aiAvailable || !signal) return;
    setPending(true);
    setQuestion('');
    setReply({ question: text });
    try {
      const answer = await api.askHelp(text, signal);
      if (signal.aborted) return;
      switch (answer.status) {
        case 'AI':
        case 'LOCAL': {
          // 실행 중인 Eclipse 서버가 이전 형식으로 응답해도 기존 안내를 표시한다.
          const articles = answer.topics ?? (answer.topic ? [answer.topic] : []);
          if (articles.length) setReply({ question: text, topics: articles, fromAi: answer.status === 'AI' });
          else setUnavailableReason('도움말 응답을 읽을 수 없습니다.');
          break;
        }
        case 'OUT_OF_SCOPE':
        case 'PRIVATE_INPUT':
          setReply({ question: text, message: notices[answer.status] });
          break;
        default:
          setUnavailableReason(notices[answer.status]);
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof ApiError && error.status === 401) sessionExpired.current(error);
      else setUnavailableReason(notices.UNAVAILABLE);
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }

  const topics = menu?.topics ?? [];
  const isRelevant = (topic: HelpTopic) => topic.page === page ||
    (topic.id === 'conflict' && (page === 'requests' || page === 'approvals'));
  const ordered = [...topics.filter(isRelevant), ...topics.filter(topic => !isRelevant(topic))];
  const recommended = ordered.slice(0, 3);
  const remaining = ordered.slice(3);

  return <section id="ai-help-panel" className="ai-help-panel" role="dialog" aria-labelledby="ai-help-title"
    onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
    <header className="ai-help-header">
      <h2 id="ai-help-title">{showGuides ? '이용 도움말' : 'AI 챗봇'}</h2>
      <button ref={closeButton} type="button" className="quiet" onClick={onClose}>닫기</button>
    </header>
    <div ref={body} className="ai-help-body">
      {!menu && !menuError && <p role="status">도움말을 불러오고 있어요…</p>}
      {menuError && <p role="alert">도움말을 불러오지 못했어요.{' '}
        <button className="quiet" type="button" onClick={() => {
          if (requests.current) loadMenu(requests.current.signal);
        }}>다시 시도</button></p>}
      {aiAvailable && !reply && <div className="ai-help-intro">
        <span className="ai-help-intro-icon" aria-hidden="true">✦</span>
        <h3>어떤 작업을 도와드릴까요?</h3>
        <p>CSV 검증이나 승인 절차를 물어보세요.</p>
      </div>}
      {aiAvailable && <div className="ai-help-exchange" aria-live="polite">
        {reply && <>
          <p className="ai-help-question">{reply.question}</p>
          {reply.topics && <div className="ai-help-answer">
            <p className="ai-help-source">{reply.fromAi ? 'Gemini가 찾은 도움말' : '이용 도움말'}</p>
            {reply.topics.map(topic => <div key={topic.id} className="ai-help-answer-item">
              {(reply.topics?.length ?? 0) > 1 && <h3>{topic.question}</h3>}
              <HelpAnswerText answer={topic.answer} />
              {topic.page && topic.page !== page && <button className="quiet" type="button"
                onClick={() => { if (topic.page) onNavigate(topic.page); onClose(); }}>
                {pages[topic.page]} 열기
              </button>}
            </div>)}
          </div>}
          {reply.message && <p className="ai-help-answer">{reply.message}</p>}
        </>}
        {pending && <p className="muted">도움말을 찾고 있어요…</p>}
      </div>}
      {aiAvailable && <form className="ai-help-form" onSubmit={ask}>
        <label htmlFor="ai-help-question">질문 입력</label>
        <textarea ref={questionInput} id="ai-help-question" aria-describedby="ai-help-input-note" rows={2} maxLength={300}
          placeholder="궁금한 사용 방법을 입력하세요"
          value={question} onChange={event => setQuestion(event.target.value)}
          onKeyDown={handleQuestionKeyDown} />
        <button type="submit" className="primary" disabled={pending || !question.trim()}>질문 보내기</button>
        <p id="ai-help-input-note" className="muted">
          <span>Gemini로 전송될 수 있습니다.</span>{' '}
          <span>개인정보를 입력하지 마세요.</span>
        </p>
      </form>}
      {showGuides && <>
        <p className="ai-help-status" role="status">{unavailableReason ?? notices.DISABLED}</p>
        {recommended.length > 0 && <div className="ai-help-suggestions">
          <h3 id="ai-help-suggestions-title">추천 도움말</h3>
          <ul id="ai-help-topics" className="ai-help-topics" aria-labelledby="ai-help-suggestions-title">
            {(showAll ? ordered : recommended).map(topic => <li key={topic.id}>
              <details className="ai-help-topic">
                <summary>{topic.question}</summary>
                <div className="ai-help-topic-answer">
                  <HelpAnswerText answer={topic.answer} />
                  {topic.page && topic.page !== page && <button className="quiet" type="button"
                    onClick={() => { if (topic.page) onNavigate(topic.page); onClose(); }}>
                    {pages[topic.page]} 열기
                  </button>}
                </div>
              </details>
            </li>)}
          </ul>
          {remaining.length > 0 && <button type="button" className="quiet ai-help-more"
            aria-expanded={showAll} aria-controls="ai-help-topics"
            onClick={() => setShowAll(value => !value)}>
            {showAll ? '전체 도움말 접기' : '전체 도움말 보기'}
          </button>}
        </div>}
        {menu?.aiEnabled && unavailableReason && <button type="button" className="quiet ai-help-more"
          onClick={() => {
            restoreQuestionFocus.current = true;
            setReply(null);
            setShowAll(false);
            setUnavailableReason(null);
          }}>다른 질문 하기</button>}
      </>}
    </div>
  </section>;
}
