import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import HelpWidget from './HelpWidget';
import { api, ApiError } from './api';
import type { HelpTopic } from './api';

const topic: HelpTopic = {
  id: 'csv-upload', question: '검증하기 버튼이 왜 비활성화돼요?', page: 'requests',
  answer: '파일을 업로드한 뒤 검증하세요.',
};

beforeEach(() => vi.restoreAllMocks());

function open() {
  const navigate = vi.fn();
  const onSessionExpired = vi.fn();
  render(<HelpWidget page="catalog" onNavigate={navigate} onSessionExpired={onSessionExpired} />);
  const trigger = screen.getByRole('button', { name: 'AI 챗봇' });
  expect(trigger).toHaveAccessibleDescription('무엇을 도와드릴까요?');
  fireEvent.click(trigger);
  return { dialog: within(screen.getByRole('dialog')), navigate, onSessionExpired };
}

test('키 없이도 추천 도움말을 열고 관련 화면으로 이동할 수 있다', async () => {
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: false, topics: [topic] });
  const ask = vi.spyOn(api, 'askHelp');
  const { dialog, navigate } = open();

  fireEvent.click(await dialog.findByText(topic.question, { selector: 'summary' }));
  expect(dialog.getByText(topic.answer)).toBeInTheDocument();
  expect(dialog.getByRole('heading', { name: '이용 도움말' })).toBeInTheDocument();
  expect(dialog.queryByRole('textbox')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'AI 챗봇' })).not.toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: '내 변경 요청 열기' }));
  expect(navigate).toHaveBeenCalledWith('requests');
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'AI 챗봇' })).toHaveFocus();
  expect(ask).not.toHaveBeenCalled();
});

test('Gemini 응답과 한도 초과를 구분하고 추천 도움말을 계속 제공한다', async () => {
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: true, topics: [topic] });
  const ask = vi.spyOn(api, 'askHelp')
    .mockResolvedValueOnce({ status: 'AI', topics: [topic] })
    .mockResolvedValueOnce({ status: 'MINUTE_LIMIT', topics: [] })
    .mockResolvedValueOnce({ status: 'LOCAL', topics: [topic] });
  const { dialog } = open();
  const input = await dialog.findByRole('textbox', { name: '질문 입력' });
  expect(dialog.getByRole('heading', { name: '어떤 작업을 도와드릴까요?' })).toBeInTheDocument();
  expect(dialog.getByRole('heading', { name: 'AI 챗봇' })).toBeInTheDocument();
  expect(dialog.queryByText(topic.question, { selector: 'summary' })).not.toBeInTheDocument();
  expect(dialog.queryByRole('button', { name: '전체 도움말 보기' })).not.toBeInTheDocument();

  fireEvent.change(input, { target: { value: '올린 파일을 검사하고 싶어요' } });
  fireEvent.click(dialog.getByRole('button', { name: '질문 보내기' }));
  expect(await dialog.findByText('Gemini가 찾은 도움말')).toBeInTheDocument();
  expect(dialog.queryByRole('heading', { name: '어떤 작업을 도와드릴까요?' })).not.toBeInTheDocument();
  expect(ask).toHaveBeenCalledWith('올린 파일을 검사하고 싶어요', expect.any(AbortSignal));

  fireEvent.change(input, { target: { value: '다시 물어볼게요' } });
  fireEvent.click(dialog.getByRole('button', { name: '질문 보내기' }));
  expect(await dialog.findByText(/분당 Gemini 호출 한도/)).toBeInTheDocument();
  expect(dialog.getByRole('heading', { name: '이용 도움말' })).toBeInTheDocument();
  expect(dialog.queryByRole('textbox')).not.toBeInTheDocument();
  expect(dialog.queryByRole('button', { name: '전체 도움말 보기' })).not.toBeInTheDocument();
  fireEvent.click(dialog.getByText(topic.question, { selector: 'summary' }));
  expect(dialog.getByText(topic.answer)).toBeInTheDocument();

  fireEvent.click(dialog.getByRole('button', { name: '다른 질문 하기' }));
  const nextInput = dialog.getByRole('textbox', { name: '질문 입력' });
  expect(nextInput).toHaveFocus();
  fireEvent.change(nextInput, { target: { value: topic.question } });
  fireEvent.click(dialog.getByRole('button', { name: '질문 보내기' }));
  expect(await dialog.findByText(topic.answer)).toBeInTheDocument();
  expect(dialog.queryByText('Gemini가 찾은 도움말')).not.toBeInTheDocument();
});

test('Enter는 전송하고 Shift+Enter와 한글 조합 중 Enter는 입력을 유지한다', async () => {
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: true, topics: [topic] });
  const ask = vi.spyOn(api, 'askHelp').mockResolvedValue({ status: 'AI', topics: [topic] });
  const { dialog } = open();
  const input = await dialog.findByRole('textbox', { name: '질문 입력' });

  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
  fireEvent.change(input, { target: { value: 'CSV를 올렸어요' } });
  expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true })).toBe(true);
  expect(fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })).toBe(true);
  expect(ask).not.toHaveBeenCalled();

  const question = 'CSV를 올렸어요\n어떻게 검증해요?';
  fireEvent.change(input, { target: { value: question } });
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
  fireEvent.keyDown(input, { key: 'Enter', repeat: true });
  expect(await dialog.findByText('Gemini가 찾은 도움말')).toBeInTheDocument();
  expect(ask).toHaveBeenCalledExactlyOnceWith(question, expect.any(AbortSignal));
});

test('답변의 문단과 절차 단계를 구분해 표시한다', async () => {
  const formattedTopic = { ...topic, answer: '파일을 업로드하세요.\n\n1. 파일을 선택합니다.\n2. 검증하기를 누릅니다.\n\n오류를 확인하세요.' };
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: true, topics: [formattedTopic] });
  vi.spyOn(api, 'askHelp').mockResolvedValue({ status: 'LOCAL', topics: [formattedTopic] });
  const { dialog } = open();
  const input = await dialog.findByRole('textbox', { name: '질문 입력' });

  fireEvent.change(input, { target: { value: topic.question } });
  fireEvent.click(dialog.getByRole('button', { name: '질문 보내기' }));
  const steps = await dialog.findByRole('list');
  expect(steps.tagName).toBe('OL');
  expect(within(steps).getAllByRole('listitem').map(item => item.textContent))
    .toEqual(['파일을 선택합니다.', '검증하기를 누릅니다.']);
  expect(dialog.getByText('파일을 업로드하세요.', { selector: 'p' })).toBeInTheDocument();
  expect(dialog.getByText('오류를 확인하세요.', { selector: 'p' })).toBeInTheDocument();
  expect(input).toHaveAccessibleDescription(/개인정보를 입력하지 마세요\./);
});

test('이전 서버의 단일 도움말 응답도 표시한다', async () => {
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: true, topics: [topic] });
  vi.spyOn(api, 'askHelp').mockResolvedValue({ status: 'AI', topic });
  const { dialog } = open();
  const input = await dialog.findByRole('textbox', { name: '질문 입력' });

  fireEvent.change(input, { target: { value: topic.question } });
  fireEvent.click(dialog.getByRole('button', { name: '질문 보내기' }));
  expect(await dialog.findByText(topic.answer)).toBeInTheDocument();
  expect(dialog.getByText('Gemini가 찾은 도움말')).toBeInTheDocument();
});

test('범위 밖 질문은 안내 후 다시 질문할 수 있다', async () => {
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: true, topics: [topic] });
  vi.spyOn(api, 'askHelp').mockResolvedValue({ status: 'OUT_OF_SCOPE', topics: [] });
  const { dialog } = open();
  const input = await dialog.findByRole('textbox', { name: '질문 입력' });

  fireEvent.change(input, { target: { value: '오늘 저녁 메뉴 추천해줘' } });
  fireEvent.click(dialog.getByRole('button', { name: '질문 보내기' }));
  expect(await dialog.findByText(/MstChgMgmt의 메뉴나 사용 절차를 질문/)).toBeInTheDocument();
  expect(input).toBeInTheDocument();
  expect(dialog.queryByRole('heading', { name: '추천 도움말' })).not.toBeInTheDocument();
});

test('현재 화면 질문을 우선 추천하고 전체 도움말은 요청할 때 펼친다', async () => {
  const catalog: HelpTopic = {
    id: 'catalog', question: '현재 장비 값은 어디서 봐요?', page: 'catalog', answer: '기준정보 목록에서 확인하세요.',
  };
  const otherTopics = Array.from({ length: 4 }, (_, index): HelpTopic => ({
    ...topic, id: `extra-${index}`, question: `추가 질문 ${index + 1}`,
  }));
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: false, topics: [...otherTopics, catalog] });
  const { dialog } = open();
  const list = await dialog.findByRole('list', { name: '추천 도움말' });

  expect(within(list).getAllByRole('listitem')).toHaveLength(3);
  expect(within(list).getAllByRole('listitem')[0]).toHaveTextContent(catalog.question);
  const more = dialog.getByRole('button', { name: '전체 도움말 보기' });
  expect(more).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(more);
  expect(within(list).getAllByRole('listitem')).toHaveLength(5);
  expect(more).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(dialog.getByRole('button', { name: '전체 도움말 접기' }));
  expect(within(list).getAllByRole('listitem')).toHaveLength(3);
});

test.each([
  ['DAILY_LIMIT', '이 앱의 일일 Gemini 호출 한도에 도달했습니다.'],
  ['GEMINI_LIMIT', 'Gemini가 요청을 제한했습니다.'],
  ['BUSY', 'AI가 다른 질문을 처리 중입니다.'],
  ['UNAVAILABLE', '현재 AI에 연결할 수 없습니다.'],
] as const)('%s에서 이용 도움말과 질문 재진입을 제공한다', async (status, notice) => {
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: true, topics: [topic] });
  vi.spyOn(api, 'askHelp').mockResolvedValue({ status, topics: [] });
  const { dialog } = open();
  await submitQuestion(dialog, topic.question);

  expect(await dialog.findByRole('status')).toHaveTextContent(notice);
  expect(screen.getByRole('dialog', { name: '이용 도움말' })).toBeInTheDocument();
  expect(dialog.queryByRole('textbox')).not.toBeInTheDocument();
  expect(dialog.getByText(topic.question, { selector: 'summary' })).toBeInTheDocument();
  fireEvent.click(dialog.getByRole('button', { name: '다른 질문 하기' }));
  expect(dialog.getByRole('textbox')).toHaveFocus();
});

test('연결 오류로 도움말을 못 불러오면 같은 팝업에서 재시도한다', async () => {
  vi.spyOn(api, 'helpMenu')
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ aiEnabled: true, topics: [topic] });
  const { dialog } = open();
  expect(await dialog.findByRole('alert')).toHaveTextContent('도움말을 불러오지 못했어요.');
  fireEvent.click(dialog.getByRole('button', { name: '다시 시도' }));
  expect(await dialog.findByRole('textbox')).toBeInTheDocument();
});

test('질문 중 세션 만료를 상위 화면에 전달한다', async () => {
  const expired = new ApiError(401);
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: true, topics: [topic] });
  vi.spyOn(api, 'askHelp').mockRejectedValue(expired);
  const { dialog, onSessionExpired } = open();
  await submitQuestion(dialog, topic.question);
  await waitFor(() => expect(onSessionExpired).toHaveBeenCalledExactlyOnceWith(expired));
});

test('전송 대기 중 중복 전송을 막고 Escape로 닫으면 요청을 취소한다', async () => {
  vi.spyOn(api, 'helpMenu').mockResolvedValue({ aiEnabled: true, topics: [topic] });
  const ask = vi.spyOn(api, 'askHelp').mockImplementation(() => new Promise(() => {}));
  const { dialog } = open();
  await submitQuestion(dialog, topic.question);
  expect(dialog.getByText('도움말을 찾고 있어요…')).toBeInTheDocument();
  const input = dialog.getByRole('textbox');
  fireEvent.change(input, { target: { value: '두 번째 질문' } });
  expect(dialog.getByRole('button', { name: '질문 보내기' })).toBeDisabled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(ask).toHaveBeenCalledTimes(1);
  const signal = ask.mock.calls[0][1];
  fireEvent.keyDown(input, { key: 'Escape' });
  expect(signal.aborted).toBe(true);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'AI 챗봇' })).toHaveFocus();
});

async function submitQuestion(dialog: ReturnType<typeof within>, question: string) {
  const input = await dialog.findByRole('textbox', { name: '질문 입력' });
  fireEvent.change(input, { target: { value: question } });
  fireEvent.click(dialog.getByRole('button', { name: '질문 보내기' }));
}
