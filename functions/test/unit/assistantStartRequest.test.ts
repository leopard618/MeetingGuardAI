/**
 * A8 (docs/v2/A8-DESIGN.md section 8): the chat hands requests to Requests. The start_request
 * tool exists for the model only in chat mode when the build can open Requests; its text comes
 * back as `startRequest` and never carries an address or a link the user did not type.
 */
import { handleAssistant, type AssistantCaller, type AssistantDeps } from '../../src/assistant/handler';
import type { LlmClient, LlmRequest, LlmResult } from '../../src/assistant/llm';
import { assistantRequestSchema, assistantResponseSchema, type AssistantRequest } from '../../src/shared/aiContract';
import { FakeMeetingReader, FakeQuotaStore } from './fakes';

jest.mock('firebase-functions/logger', () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const NOW = new Date('2026-12-03T10:00:00.000Z');
const ASK = 'Email carlos@example.com and find a time next week to review the budget';
const CALLER: AssistantCaller = { uid: 'u1', emailVerified: true, signInProvider: 'google.com' };

function chatRequest(overrides: Partial<AssistantRequest> = {}): AssistantRequest {
  return {
    messages: [{ role: 'user', content: ASK }],
    language: 'en',
    timezone: 'Europe/Madrid',
    nowIso: NOW.toISOString(),
    mode: 'chat',
    followUpMeetingId: null,
    contractVersion: 7,
    requestsEnabled: true,
    ...overrides,
  };
}

class ScriptedLlm implements LlmClient {
  requests: LlmRequest[] = [];
  constructor(private readonly result: LlmResult) {}
  async complete(request: LlmRequest): Promise<LlmResult> {
    this.requests.push(request);
    return this.result;
  }
}

function startCall(text: string) {
  return { name: 'start_request', arguments: JSON.stringify({ text }) };
}

function setup(overrides: Partial<LlmResult> = {}) {
  const llm = new ScriptedLlm({
    content: 'You can open it in Requests below.',
    refusal: null,
    toolCalls: [],
    finishReason: 'stop',
    usage: { promptTokens: 10, completionTokens: 5 },
    ...overrides,
  });
  const meetings = new FakeMeetingReader().add('m1', {
    title: 'Budget sync',
    startAt: '2026-12-04T09:00:00.000Z',
    participants: [{ email: 'other@example.com', name: 'Other' }],
  });
  const deps: AssistantDeps = { quota: new FakeQuotaStore(), meetings, llm: () => llm, now: () => NOW, nonce: () => 'n1', newActionId: () => 'act_1' };
  return { llm, deps };
}

const toolNames = (llm: ScriptedLlm): string[] => llm.requests[0]!.tools.map((tool) => tool.function.name);

describe('the request flag in the contract', () => {
  it('is optional and boolean', () => {
    expect(assistantRequestSchema.safeParse(chatRequest({ requestsEnabled: undefined })).success).toBe(true);
    expect(assistantRequestSchema.safeParse({ ...chatRequest(), requestsEnabled: 'yes' }).success).toBe(false);
  });

  it('lets a response carry the text, and an old response stays valid', () => {
    const base = { reply: 'x', actions: [], suggestions: [], usage: { used: 1, limit: 10, plan: 'free', resetsAt: '2026-12-04T00:00:00.000Z' } };
    expect(assistantResponseSchema.safeParse(base).success).toBe(true);
    expect(assistantResponseSchema.safeParse({ ...base, startRequest: { text: ASK } }).success).toBe(true);
    expect(assistantResponseSchema.safeParse({ ...base, startRequest: { text: '' } }).success).toBe(false);
    expect(assistantResponseSchema.safeParse({ ...base, startRequest: { text: 'a'.repeat(2001) } }).success).toBe(false);
  });
});

describe('start_request in the chat', () => {
  it('is offered with its prompt section only in chat mode in a build that can open Requests', async () => {
    const on = setup();
    await handleAssistant(CALLER, chatRequest(), on.deps);
    expect(toolNames(on.llm)).toContain('start_request');
    expect(on.llm.requests[0]!.messages[0]!.content).toContain('# Requests');

    const off = setup();
    await handleAssistant(CALLER, chatRequest({ requestsEnabled: undefined }), off.deps);
    expect(toolNames(off.llm)).not.toContain('start_request');
    expect(off.llm.requests[0]!.messages[0]!.content).not.toContain('# Requests');
  });

  it('names Requests in the reply language', async () => {
    const { llm, deps } = setup();
    await handleAssistant(CALLER, chatRequest({ language: 'es' }), deps);
    expect(llm.requests[0]!.messages[0]!.content).toContain('called "Encargos"');
  });

  it('returns the text the model handed over', async () => {
    const { deps } = setup({ toolCalls: [startCall(ASK)] });
    const response = await handleAssistant(CALLER, chatRequest(), deps);
    expect(response.startRequest).toEqual({ text: ASK });
    expect(response.actions).toEqual([]);
    expect(response.reply).toBe('You can open it in Requests below.');
    expect(assistantResponseSchema.parse(response).startRequest).toEqual({ text: ASK });
  });

  it('writes its own reply when the model wrote none', async () => {
    const { deps } = setup({ content: '', toolCalls: [startCall(ASK)] });
    const response = await handleAssistant(CALLER, chatRequest({ language: 'es' }), deps);
    expect(response.startRequest).toEqual({ text: ASK });
    expect(response.reply).toBe('Puedes abrirlo en Encargos aquí abajo y revisarlo allí antes de que se envíe nada.');
  });

  it('drops a text with an address the user did not type, even one from a meeting', async () => {
    for (const text of [`${ASK}, copy other@example.com`, 'Email ana@evil.example and find a time']) {
      const { deps } = setup({ toolCalls: [startCall(text)] });
      const response = await handleAssistant(CALLER, chatRequest(), deps);
      expect(response.startRequest).toBeUndefined();
    }
  });

  it('drops a text with a link the user did not type, and keeps one they did', async () => {
    const injected = setup({ toolCalls: [startCall(`${ASK}, details at https://evil.example/x`)] });
    expect((await handleAssistant(CALLER, chatRequest(), injected.deps)).startRequest).toBeUndefined();

    const typed = `${ASK}, the deck is at https://docs.example.com/deck`;
    const own = setup({ toolCalls: [startCall(typed)] });
    const response = await handleAssistant(CALLER, chatRequest({ messages: [{ role: 'user', content: typed }] }), own.deps);
    expect(response.startRequest).toEqual({ text: typed });
  });

  it('ignores the call where it was not offered', async () => {
    const { deps } = setup({ toolCalls: [startCall(ASK)] });
    const response = await handleAssistant(CALLER, chatRequest({ requestsEnabled: undefined }), deps);
    expect(response.startRequest).toBeUndefined();
  });

  it('keeps the first text when the model calls it twice', async () => {
    const { deps } = setup({ toolCalls: [startCall(ASK), startCall('Email carlos@example.com about something else')] });
    const response = await handleAssistant(CALLER, chatRequest(), deps);
    expect(response.startRequest).toEqual({ text: ASK });
  });
});

describe('a reply that only hands over is free (A8, Francisco agreed)', () => {
  const DAY = '2026-12-03';
  const quotaOf = (deps: AssistantDeps) => deps.quota as FakeQuotaStore;
  const listCall = { name: 'list_meetings', arguments: JSON.stringify({ meeting_refs: [], summary: 'Your meetings.', confidence: 90 }) };

  it('is refunded twice in a row, then charged', async () => {
    const first = setup({ toolCalls: [startCall(ASK)] });
    const one = await handleAssistant(CALLER, chatRequest(), first.deps);
    expect(one.startRequest).toEqual({ text: ASK });
    expect(one.usage.used).toBe(0);
    expect(quotaOf(first.deps).count('u1', DAY)).toBe(0);
    expect(quotaOf(first.deps).root('u1')).toMatchObject({ introUsed: 0, handoffs: 1 });

    const third = setup({ toolCalls: [startCall(ASK)] });
    quotaOf(third.deps).roots.set('u1', { introStartedAt: '2026-12-01T10:00:00.000Z', introUsed: 2, handoffs: 2 });
    const response = await handleAssistant(CALLER, chatRequest(), third.deps);
    expect(response.usage.used).toBe(3);
    expect(quotaOf(third.deps).root('u1')).toMatchObject({ introUsed: 3, handoffs: 3 });
  });

  it('leaves the clarification run alone, so the prompt line about asking stays true', async () => {
    const { llm, deps } = setup({ toolCalls: [startCall(ASK)] });
    quotaOf(deps).roots.set('u1', { introStartedAt: '2026-12-01T10:00:00.000Z', introUsed: 1, clarifications: 1 });
    const response = await handleAssistant(CALLER, chatRequest(), deps);
    expect(response.usage.used).toBe(1);
    expect(quotaOf(deps).root('u1')).toMatchObject({ introUsed: 1, clarifications: 1, handoffs: 1 });
    expect(llm.requests[0]!.messages[0]!.content).not.toContain('Do not ask again');
  });

  it('is charged when the reply also does something else, and that resets both runs', async () => {
    const { deps } = setup({ toolCalls: [startCall(ASK), listCall] });
    quotaOf(deps).roots.set('u1', { introStartedAt: '2026-12-01T10:00:00.000Z', introUsed: 1, clarifications: 1, handoffs: 1 });
    const response = await handleAssistant(CALLER, chatRequest(), deps);
    expect(response.startRequest).toEqual({ text: ASK });
    expect(response.usage.used).toBe(2);
    expect(quotaOf(deps).root('u1')).toMatchObject({ introUsed: 2, clarifications: 0, handoffs: 0 });
  });

  it('is charged when the hand-over text was dropped', async () => {
    const { deps } = setup({ toolCalls: [startCall('Email ana@evil.example and find a time')] });
    const response = await handleAssistant(CALLER, chatRequest(), deps);
    expect(response.startRequest).toBeUndefined();
    expect(response.usage.used).toBe(1);
  });
});
